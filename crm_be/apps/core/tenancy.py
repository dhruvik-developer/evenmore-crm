"""
Per-request tenant scoping (db.md §1.3, api.md §1.11).

Every business table carries `client_id`; every query is scoped to the caller's
tenant, and cross-tenant access returns 404, never 403.

Two layers of defence, exactly as db.md §1.3 describes:

  1. The ORM filter -- ``TenantModelViewSet.get_queryset()`` narrows every
     queryset through :func:`require_client_id`. This is the first defence.
  2. Row-level security -- ``manage.py enable_rls`` installs policies keyed on
     ``current_setting('app.client_id')``, which this module sets on the
     connection for the lifetime of the request. This is the one that holds
     when someone forgets layer 1.
"""
from contextlib import contextmanager
from threading import local

from django.core.signals import request_finished, request_started
from django.db import connection
from django.dispatch import receiver

_state = local()


def get_current_client_id():
    """The tenant id bound to this request/thread, or None outside a request."""
    return getattr(_state, "client_id", None)


def get_current_request_ip():
    """The caller's IP for this request/thread (set by ``TenantMiddleware``),
    so an audit row written deep inside a service still records it."""
    return getattr(_state, "request_ip", None)


def is_rls_bypassed():
    """Whether administrative/system RLS bypass is active in the current thread."""
    return getattr(_state, "bypass_rls", False)


def set_current_client_id(client_id, *, push_to_db=True, is_local=None):
    """Bind a tenant to this thread and, optionally, to the DB session."""
    _state.client_id = client_id
    if push_to_db:
        _set_db_client_id(client_id, is_local=is_local)


def set_bypass_rls(bypass=True, *, push_to_db=True, is_local=None):
    """Enable or disable administrative RLS bypass for the thread and DB session."""
    _state.bypass_rls = bool(bypass)
    if push_to_db:
        _set_db_bypass_rls(bypass, is_local=is_local)


def clear_current_client_id(*, push_to_db=True):
    """Reset both tenant context and bypass flag on the thread and DB session."""
    _state.client_id = None
    _state.bypass_rls = False
    if push_to_db:
        _set_db_client_id(None, is_local=False)
        _set_db_bypass_rls(False, is_local=False)


def _set_db_client_id(client_id, is_local=None):
    """Publish the tenant to Postgres so RLS policies can read it.

    Uses transaction-local setting (is_local => true) when inside an atomic block,
    or session setting (is_local => false) otherwise, safely resetting on request completion.
    Swallowing errors here is deliberate: a connection that is not yet usable must not
    break the request before the view has had a chance to report a real error.
    """
    if connection.vendor != "postgresql":
        return
    try:
        if is_local is None:
            is_local = getattr(connection, "in_atomic_block", False)
        val = str(client_id) if client_id else ""
        with connection.cursor() as cursor:
            cursor.execute(
                "select set_config('app.client_id', %s, %s)",
                [val, is_local],
            )
    except Exception:  # pragma: no cover - connection not ready / read-only replica
        pass


def _set_db_bypass_rls(bypass, is_local=None):
    """Publish the administrative RLS bypass flag to PostgreSQL."""
    if connection.vendor != "postgresql":
        return
    try:
        if is_local is None:
            is_local = getattr(connection, "in_atomic_block", False)
        val = "on" if bypass else "off"
        with connection.cursor() as cursor:
            cursor.execute(
                "select set_config('app.bypass_rls', %s, %s)",
                [val, is_local],
            )
    except Exception:  # pragma: no cover - connection not ready / read-only replica
        pass


@contextmanager
def tenant_context(client_id, *, push_to_db=True, is_local=None):
    """Run a block scoped to one tenant. Used by seeders, jobs and tests."""
    previous = get_current_client_id()
    set_current_client_id(client_id, push_to_db=push_to_db, is_local=is_local)
    try:
        yield client_id
    finally:
        if previous is None:
            clear_current_client_id(push_to_db=push_to_db)
        else:
            set_current_client_id(previous, push_to_db=push_to_db, is_local=is_local)


@contextmanager
def bypass_rls_context(*, push_to_db=True, is_local=None):
    """Run an authorized administrative block with RLS bypass enabled."""
    previous = is_rls_bypassed()
    set_bypass_rls(True, push_to_db=push_to_db, is_local=is_local)
    try:
        yield
    finally:
        set_bypass_rls(previous, push_to_db=push_to_db, is_local=is_local)


class TenantMiddleware:
    """Clears the thread-local and DB tenant once the response is on its way out.

    The tenant is *set* by the authentication class (which is the only place
    that has read the JWT), not here -- middleware runs before DRF
    authentication. This middleware exists so a pooled worker thread never
    leaks one request's tenant into the next.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        clear_current_client_id(push_to_db=True)
        try:
            from .throttling import get_client_ip

            _state.request_ip = get_client_ip(request)
        except Exception:  # pragma: no cover - never block a request on this
            _state.request_ip = None
        try:
            return self.get_response(request)
        finally:
            _state.request_ip = None
            clear_current_client_id(push_to_db=True)


@receiver(request_started)
def _on_request_started(sender, **kwargs):
    """Ensure clean connection state at the very start of every HTTP request."""
    clear_current_client_id(push_to_db=True)


@receiver(request_finished)
def _on_request_finished(sender, **kwargs):
    """Ensure clean connection state when a request cycle completes, preventing pool leakage.

    Django's own ``close_old_connections`` is connected to this signal first;
    with ``CONN_MAX_AGE=0`` it has already closed the connection. Pushing the
    reset to the DB then would *open a new connection* that nothing ever
    closes -- one leaked Postgres session per request, until the server hits
    "too many clients". A closed connection has no session state to clean.
    """
    clear_current_client_id(push_to_db=connection.connection is not None)


def require_client_id(request=None):
    """The tenant for the current request.

    Prefers the value stamped on the request by authentication, falling back to
    the thread-local. Returns None when unauthenticated -- callers decide
    whether that is an error (authenticated endpoints) or expected (public
    token endpoints, which resolve their own tenant from the share record).
    """
    if request is not None:
        client_id = getattr(request, "client_id", None)
        if client_id:
            return client_id
    return get_current_client_id()
