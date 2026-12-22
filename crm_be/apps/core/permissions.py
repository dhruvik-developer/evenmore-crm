"""
RBAC (api.md Appendix B, db.md §2.2).

Effective permissions = role grants union user grants minus user denies. They
are computed at login, cached on the session and returned by ``/auth/me/``.

api-integration.md §6 is explicit that client-side checks are UX only:
"A hidden button must still 403 if called." These classes are that 403.
api.md §1.5 also requires the permission id in the error ``code``, so the UI
can disable the action for the rest of the session without string-matching.
"""
from rest_framework.permissions import SAFE_METHODS, BasePermission

from .exceptions import NotAuthenticated, PermissionDenied


def _allows_expired_subscription(view, request):
    """Whether ``view`` opts out of subscription-expiry blocking for this request."""
    allowed = getattr(view, "allow_expired_subscription", False)
    if allowed is True:
        return True
    if not allowed:
        return False
    action = getattr(view, "action", None)
    return (action or request.method.lower()) in allowed


def is_portal_customer(user):
    """A customer-portal login (role ``CU`` or a role named "customer"; or no
    role at all but a linked party). Superusers and staff roles are never
    portal customers, even with a linked party."""
    if user is None or not getattr(user, "is_authenticated", False):
        return False
    if getattr(user, "is_superuser", False):
        return False
    role = getattr(user, "role", None) if getattr(user, "role_id", None) else None
    if role is not None:
        code = getattr(role, "code", "") or ""
        name = str(getattr(role, "name", "") or "").lower()
        return code == "CU" or "customer" in name
    return bool(getattr(user, "party_id", None))


def customer_party_ids(user):
    """The parties a customer-portal login may see: its own linked
    ``party_id`` and nothing else -- an empty set when it is not linked.
    Never widened by matching the login email against parties or contacts."""
    party_id = getattr(user, "party_id", None)
    return {party_id} if party_id else set()


def customer_portal_allows(view, request):
    """Whether ``view`` is open to customer-portal logins.

    A view opts in with ``customer_portal = True`` (every method) or with a
    set of viewset action names / lower-case HTTP methods, e.g.
    ``customer_portal = frozenset({"list", "retrieve"})``. Each such view
    still scopes its rows to :func:`customer_party_ids`.
    """
    allowed = getattr(view, "customer_portal", False)
    if allowed is True:
        return True
    if not allowed:
        return False
    action = getattr(view, "action", None)
    return (action or request.method.lower()) in allowed


class IsAuthenticatedInTenant(BasePermission):
    """Authenticated, active, and bound to a tenant.

    Raises rather than returning False so the body carries a code; DRF's own
    403-for-unauthenticated behaviour would break the client, which clears its
    token on 401 only (api.md §1.2).
    """

    def has_permission(self, request, view):
        user = getattr(request, "user", None)
        if user is None or not getattr(user, "is_authenticated", False):
            raise NotAuthenticated()
        if getattr(request, "client_id", None) is None:
            raise NotAuthenticated("Your account is not attached to a tenant.")
        status = getattr(user, "status", "Active")
        if str(status).capitalize() not in ("Active",):
            raise PermissionDenied(
                "This account is not active.", code="ACCOUNT_INACTIVE"
            )
        # Enforce tenant workspace status (Suspended / Cancelled) unless the
        # view opts out (e.g., auth endpoints, billing endpoints).
        if not getattr(user, "is_superuser", False) and not getattr(
            view, "allow_expired_subscription", False
        ):
            client_id = getattr(request, "client_id", None)
            if client_id:
                from apps.accounts.models import Client

                client = (
                    Client.objects.filter(pk=client_id, deleted_at__isnull=True)
                    .only("id", "status")
                    .first()
                )
                if client is None or client.status != "Active":
                    raise PermissionDenied(
                        "This workspace is not active. Please contact your SuperAdmin.",
                        code="TENANT_INACTIVE",
                    )
        # Owner decision 6: a customer-portal login reaches only the views
        # that opt in with ``customer_portal`` -- never a staff endpoint, even
        # one whose permission map is empty.
        if is_portal_customer(user) and not customer_portal_allows(view, request):
            raise PermissionDenied(
                "Customer portal logins can only open the customer portal.",
                code="CUSTOMER_PORTAL_ONLY",
            )

        # Enforce subscription expiry for tenant users: read-only (SAFE_METHODS)
        # is allowed so users can view past data, while all mutations are blocked
        # unless the view explicitly opts in (e.g., /auth/logout/, renewal request).
        if (
            not getattr(user, "is_superuser", False)
            and request.method not in SAFE_METHODS
            and not _allows_expired_subscription(view, request)
        ):
            sub_state = getattr(request, "_subscription_state", None)
            if sub_state is None:
                from apps.accounts.plans import get_subscription_state

                sub_state = get_subscription_state(
                    request.client_id, include_requests=False
                )
                request._subscription_state = sub_state
            if sub_state.get("isExpired"):
                raise PermissionDenied(
                    "Your subscription plan has expired. Workspace is in read-only mode — please request a plan renewal from your SuperAdmin to create, edit, or delete data.",
                    code="SUBSCRIPTION_EXPIRED",
                )
        return True


class IsAuthenticatedUser(BasePermission):
    """Authenticated and active (either a tenant user or a platform superuser)."""

    def has_permission(self, request, view):
        user = getattr(request, "user", None)
        if user is None or not getattr(user, "is_authenticated", False):
            raise NotAuthenticated()
        if getattr(request, "client_id", None) is None and not getattr(
            user, "is_superuser", False
        ):
            raise NotAuthenticated("Your account is not attached to a tenant.")
        status = getattr(user, "status", "Active")
        if str(status).capitalize() not in ("Active",):
            raise PermissionDenied(
                "This account is not active.", code="ACCOUNT_INACTIVE"
            )
        return True


class AllowPublic(BasePermission):
    """Unauthenticated endpoints: public quotation, proof approval, careers, forms."""

    def has_permission(self, request, view):
        return True


class HasModulePermission(IsAuthenticatedInTenant):
    """Checks the permission ids a view declares.

    A view declares either a flat requirement::

        required_permissions = ["view_sales"]

    or one per action, which is what most document viewsets need::

        permission_map = {
            "list": ["view_sales"],
            "create": ["create_invoice"],
            "finalize": ["finalize_invoice"],
            "cancel": ["cancel_invoice"],
        }

    An entry that is a tuple means "any one of these" -- for shared records
    such as parties, which Sales and Purchase both maintain::

        permission_map = {"write": [("create_invoice", "create_bill")]}

    A missing entry means the action is open to any authenticated tenant user
    who holds a role; that is deliberate, because api.md Appendix B has no ids
    for several read-only screens and inventing them would break the seeded
    roles. A user with neither a role nor a per-user grant gets nothing here.
    """

    def has_permission(self, request, view):
        super().has_permission(request, view)

        user = request.user
        if getattr(user, "is_superuser", False):
            return True

        required_feature = getattr(view, "required_feature", None)
        feature_map = getattr(view, "feature_map", None) or {}
        action = getattr(view, "action", None)
        if action and action in feature_map:
            required_feature = feature_map[action]
        elif request.method not in ("GET", "HEAD", "OPTIONS") and "write" in feature_map:
            required_feature = feature_map["write"]
        if required_feature and getattr(request, "client_id", None):
            features = getattr(request, "_plan_features", None)
            if features is None:
                from apps.accounts.plans import resolve_client_features_by_id

                features = resolve_client_features_by_id(request.client_id)
                request._plan_features = features
            if not features.get(required_feature, False):
                raise PermissionDenied(
                    "This module is not included in your current subscription plan.",
                    code="PLAN_FEATURE_DISABLED",
                    detail=f"Requires plan module: {required_feature}.",
                )

        granted = granted_permissions(user)
        if not user.role_id and not granted:
            raise PermissionDenied(
                "Your account has no role. Ask an administrator to assign one.",
                code="NO_ROLE",
            )

        required = self._required_for(view, getattr(view, "action", None), request.method)
        missing = missing_permissions(granted, required)
        if missing:
            raise PermissionDenied(
                "You don't have permission to do that.",
                # api.md §1.5 -- the permission id goes in `code`; for an
                # any-of entry that is its first option.
                code=missing[0][0],
                detail=f"Requires: {', '.join(' or '.join(m) for m in missing)}.",
            )
        return True

    @staticmethod
    def _required_for(view, action, method):
        permission_map = getattr(view, "permission_map", None) or {}
        if action and action in permission_map:
            return permission_map[action]
        if method in permission_map:
            return permission_map[method]
        # `write` is a convenience bucket for "any non-safe method".
        if method not in ("GET", "HEAD", "OPTIONS") and "write" in permission_map:
            return permission_map["write"]
        if method in ("GET", "HEAD", "OPTIONS") and "read" in permission_map:
            return permission_map["read"]
        return getattr(view, "required_permissions", None) or []


def granted_permissions(user):
    """The caller's effective permission ids, read once per request.

    Authentication stamps ``permission_ids`` from the database on every
    request; the fallback covers users that did not come through it (tests,
    management commands).
    """
    granted = getattr(user, "permission_ids", None)
    if granted is None:
        granted = user.effective_permissions()
        user.permission_ids = granted
    return granted


def missing_permissions(granted, required):
    """Required entries the grant does not satisfy, each as a tuple of options.

    A tuple entry is satisfied by any one of its ids.
    """
    missing = []
    for entry in required or []:
        options = tuple(entry) if isinstance(entry, (tuple, list)) else (entry,)
        if not any(option in granted for option in options):
            missing.append(options)
    return missing


def require_permission(user, permission_id, message=None):
    """Imperative gate for code paths that are not view-level.

    Used by override flows -- ``overrideCreditLimit`` (api.md §4.1) and PMS
    ``force`` completion (api.md §10.3) -- where the requirement depends on the
    request body, not the route. ``permission_id`` may be a tuple (any of).
    """
    if not has_permission(user, permission_id):
        options = permission_id if isinstance(permission_id, (tuple, list)) else (permission_id,)
        raise PermissionDenied(
            message or "You don't have permission to do that.", code=options[0]
        )
    return True


def has_permission(user, permission_id):
    if getattr(user, "is_superuser", False) and not getattr(user, "role_id", None):
        return True
    return not missing_permissions(granted_permissions(user), [permission_id])
