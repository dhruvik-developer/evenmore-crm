"""
Tenants, users, roles and permissions (db.md §2.1 - §2.3).

``clients`` is the tenant record behind Administration -> Clients (api.md §3.3).
db.md §2.1 is explicit that the tenant notion stays separate from ``parties``:
a tenant is who is logged in, a party is who they trade with.
"""
import uuid

from django.contrib.auth.base_user import AbstractBaseUser, BaseUserManager
from django.contrib.auth.models import PermissionsMixin
from django.db import models
from django.utils import timezone

from apps.core.models import AuditedModel, TenantModel, UUIDModel


# ---------------------------------------------------------------------------
# db.md §2.1 -- Tenants
# ---------------------------------------------------------------------------
class Client(UUIDModel):
    STATUSES = [("Active", "Active"), ("Suspended", "Suspended"), ("Cancelled", "Cancelled")]

    name = models.TextField()
    slug = models.SlugField(max_length=120, unique=True)
    plan = models.TextField(default="Standard")
    status = models.TextField(choices=STATUSES, default="Active")
    timezone = models.TextField(default="Asia/Kolkata")
    currency = models.CharField(max_length=3, default="INR")
    fy_start_month = models.SmallIntegerField(default=4)
    onboarded_on = models.DateField(null=True, blank=True)

    # The 360 view (api.md §3.3) also renders these contact fields.
    contact_name = models.TextField(null=True, blank=True)
    contact_email = models.EmailField(null=True, blank=True)
    contact_phone = models.TextField(null=True, blank=True)
    industry = models.TextField(null=True, blank=True)
    notes = models.TextField(null=True, blank=True)
    is_demo = models.BooleanField(default=False)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    deleted_at = models.DateTimeField(null=True, blank=True)
    legacy_id = models.TextField(null=True, blank=True, db_index=True)

    class Meta:
        db_table = "clients"
        ordering = ["name"]
        constraints = [
            models.CheckConstraint(
                condition=models.Q(fy_start_month__gte=1, fy_start_month__lte=12),
                name="ck_clients_fy_start_month",
            )
        ]

    def __str__(self):
        return self.name


# ---------------------------------------------------------------------------
# db.md §2.2 -- Roles and permissions
# ---------------------------------------------------------------------------
class Permission(models.Model):
    """The global catalogue -- NOT tenant-scoped (db.md §2.2).

    Seeded from api.md Appendix B including the gap-filling Sales / Purchase /
    Inventory / PMS ids. ``GET /admin/permissions/`` reads this table grouped
    by module, group, sort_order, so the UI's grouping comes from data rather
    than from the hardcoded ``DEFAULT_MODULE_PERMISSIONS`` constant it uses now.
    """

    id = models.TextField(primary_key=True)
    module = models.TextField()
    group = models.TextField()
    label = models.TextField()
    description = models.TextField(null=True, blank=True)
    sort_order = models.IntegerField(default=0)

    class Meta:
        db_table = "permissions"
        ordering = ["module", "sort_order", "id"]

    def __str__(self):
        return self.id


class Role(TenantModel):
    code = models.TextField()
    name = models.TextField()
    description = models.TextField(null=True, blank=True)
    is_system = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    permissions = models.ManyToManyField(
        Permission, through="RolePermission", related_name="roles"
    )
    legacy_id = models.TextField(null=True, blank=True, db_index=True)

    class Meta:
        db_table = "roles"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "code"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_roles_code",
            )
        ]

    def __str__(self):
        return f"{self.name} ({self.code})"

    def permission_ids(self, *, plan_scoped=True):
        raw = set(
            RolePermission.objects.filter(role=self).values_list("permission_id", flat=True)
        )
        if plan_scoped and self.client_id:
            from .plans import plan_allowed_permission_ids

            raw &= plan_allowed_permission_ids(self.client_id)
        return raw


class Department(TenantModel):
    """A tenant's department list (Administration -> Departments).

    ``User.department`` and the CRM task ``department`` columns stay plain text
    for compatibility (hrms, chat and stage automation match on the name);
    this table is the managed list those pickers offer, so a department can
    exist before anyone is assigned to it.
    """

    name = models.TextField()
    description = models.TextField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "departments"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "name"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_departments_name",
            )
        ]

    def __str__(self):
        return self.name


def ensure_department(client_id, name, user=None):
    """Make sure ``name`` is in the tenant's department list (case-insensitive).

    Called wherever a free-text department is saved so the managed list never
    falls behind the values actually in use. Returns the Department or None.
    """
    name = (name or "").strip()
    if not client_id or not name or name.lower() == "any":
        return None
    existing = Department.objects.filter(
        client_id=client_id, name__iexact=name, deleted_at__isnull=True
    ).first()
    if existing is not None:
        return existing
    actor = user if getattr(user, "is_authenticated", False) else None
    return Department.objects.create(
        client_id=client_id, name=name, created_by=actor, updated_by=actor
    )


class RolePermission(models.Model):
    role = models.ForeignKey(Role, on_delete=models.CASCADE, related_name="role_permissions")
    permission = models.ForeignKey(
        Permission, on_delete=models.CASCADE, related_name="role_permissions"
    )

    class Meta:
        db_table = "role_permissions"
        constraints = [
            models.UniqueConstraint(fields=["role", "permission"], name="pk_role_permissions")
        ]


# ---------------------------------------------------------------------------
# Users
# ---------------------------------------------------------------------------
class UserManager(BaseUserManager):
    use_in_migrations = True

    def _create_user(self, email, password, **extra):
        if not email:
            raise ValueError("Users must have an email address.")
        email = self.normalize_email(email).lower()
        extra.setdefault("is_active", True)
        if extra.get("status") == "Invited":
            extra["status"] = "Active"
        user = self.model(email=email, **extra)
        if password and str(password).strip():
            user.set_password(str(password).strip())
        else:
            # No default password: nothing can sign in until the owner sets one
            # through the emailed activation flow (apps/accounts/invites.py).
            user.set_unusable_password()
        user.save(using=self._db)
        return user

    def create_user(self, email, password=None, **extra):
        extra.setdefault("is_staff", False)
        extra.setdefault("is_superuser", False)
        return self._create_user(email, password, **extra)

    def create_superuser(self, email, password=None, **extra):
        extra.setdefault("is_staff", True)
        extra.setdefault("is_superuser", True)
        extra.setdefault("status", "Active")
        if extra.get("is_staff") is not True:
            raise ValueError("Superuser must have is_staff=True.")
        if extra.get("name") is None:
            extra["name"] = email.split("@")[0]
        if extra.get("client_id") is None and extra.get("client") is None:
            client = Client.objects.order_by("created_at").first()
            if client is None:
                client = Client.objects.create(name="Default Tenant", slug="default")
            extra["client"] = client
        return self._create_user(email, password, **extra)


class User(AbstractBaseUser, PermissionsMixin, AuditedModel):
    """db.md §2.2.

    ``employee_id`` is the owning side of the user <-> employee relationship;
    db.md §2.2 warns that a bidirectional pair of FKs will drift, so
    ``hrms_employees`` exposes the reverse as a join, not a column.
    """

    STATUSES = [
        ("Active", "Active"),
        ("Inactive", "Inactive"),
        ("Invited", "Invited"),
        ("Deleted", "Deleted"),
    ]

    client = models.ForeignKey(Client, on_delete=models.PROTECT, related_name="users")
    email = models.EmailField()
    name = models.TextField()
    phone = models.TextField(null=True, blank=True)
    avatar_file = models.ForeignKey(
        "core.File", null=True, blank=True, on_delete=models.SET_NULL, related_name="+"
    )
    avatar_url = models.TextField(null=True, blank=True)
    role = models.ForeignKey(
        Role, null=True, blank=True, on_delete=models.SET_NULL, related_name="users"
    )
    employee_id = models.UUIDField(null=True, blank=True)
    party = models.ForeignKey(
        "masters.Party", null=True, blank=True, on_delete=models.SET_NULL, related_name="users"
    )
    department = models.TextField(null=True, blank=True)
    location = models.TextField(null=True, blank=True)
    reporting_manager = models.ForeignKey(
        "self", null=True, blank=True, on_delete=models.SET_NULL, related_name="direct_reports"
    )
    status = models.TextField(choices=STATUSES, default="Active")
    joined_date = models.DateField(null=True, blank=True)
    date_of_birth = models.DateField(null=True, blank=True)
    greeting_opt_out = models.BooleanField(default=False)
    last_login_at = models.DateTimeField(null=True, blank=True)
    failed_login_count = models.IntegerField(default=0)
    locked_until = models.DateTimeField(null=True, blank=True)

    #: CRM stage automation resolves assignees by role + department against a
    #: team roster (api.md §9.3). The frontend hardcodes this in
    #: CRM_TEAM_MEMBERS; here it is a column on the user, exposed at
    #: GET /crm/team-roster/.
    crm_roles = models.JSONField(default=list, blank=True)

    is_staff = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    legacy_id = models.TextField(null=True, blank=True, db_index=True)

    objects = UserManager()

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = ["name"]

    class Meta:
        db_table = "users"
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(
                fields=["client", "email"],
                condition=models.Q(deleted_at__isnull=True),
                name="uq_users_email",
            )
        ]
        indexes = [models.Index(fields=["client", "status"], name="ix_users_status")]

    def __str__(self):
        return f"{self.name} <{self.email}>"

    def save(self, *args, **kwargs):
        if self.email:
            self.email = self.email.lower()
        if self.status:
            self.status = str(self.status).capitalize()
        super().save(*args, **kwargs)

    # -- permissions -------------------------------------------------------
    def effective_permissions(self):
        """Role grants union user grants minus user denies, scoped to tenant plan."""
        from .plans import plan_allowed_permission_ids

        if self.is_superuser:
            return set(Permission.objects.values_list("id", flat=True))
        plan_allowed = (
            plan_allowed_permission_ids(self.client_id)
            if self.client_id
            else set(Permission.objects.values_list("id", flat=True))
        )
        if self.role and self.role.code in ("AD", "FC"):
            return plan_allowed
        granted = set()
        if self.role_id and getattr(self.role, "is_active", True):
            granted |= set(
                RolePermission.objects.filter(role_id=self.role_id).values_list(
                    "permission_id", flat=True
                )
            )
        overrides = UserPermission.objects.filter(user_id=self.id).values_list(
            "permission_id", "effect"
        )
        for permission_id, effect in overrides:
            if effect == "grant":
                granted.add(permission_id)
            else:
                granted.discard(permission_id)
        return granted & plan_allowed
    @property
    def display_role(self):
        return self.role.name if self.role_id else None

    @property
    def is_customer(self):
        if self.role and (self.role.code == "CU" or "customer" in str(self.role.name).lower()):
            return True
        return self.party_id is not None

    def get_customer_party_ids(self):
        """The parties this login may see as a customer: its own linked
        ``party_id`` only, or an empty set when it is not linked.

        Owner decision 6: never widened by matching the login email against
        ``Party.email`` or ``PartyContact.email`` -- two customers sharing an
        address must not see each other's records. An admin links a login to
        its party on the Users screen; ``manage.py report_portal_links`` lists
        logins that need it.
        """
        from apps.core.permissions import customer_party_ids

        return customer_party_ids(self)

    def is_locked(self):
        return self.locked_until is not None and self.locked_until > timezone.now()


class UserPermission(models.Model):
    """Per-user overrides on top of the role (db.md §2.2)."""

    EFFECTS = [("grant", "grant"), ("deny", "deny")]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="permission_overrides")
    permission = models.ForeignKey(Permission, on_delete=models.CASCADE, related_name="+")
    effect = models.TextField(choices=EFFECTS)

    class Meta:
        db_table = "user_permissions"
        constraints = [
            models.UniqueConstraint(fields=["user", "permission"], name="pk_user_permissions")
        ]


# ---------------------------------------------------------------------------
# db.md §2.3 -- Sessions and tokens
# ---------------------------------------------------------------------------
class UserSession(models.Model):
    """Backs ``/auth/sessions/`` and ``/auth/logout/``.

    The refresh token is stored as a sha256 hash and never in the clear.
    Deactivating a user (api.md §3.1) revokes every row.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="sessions")
    client = models.ForeignKey(Client, on_delete=models.CASCADE, related_name="sessions")
    refresh_token_hash = models.TextField(unique=True)
    user_agent = models.TextField(null=True, blank=True)
    ip = models.GenericIPAddressField(null=True, blank=True)
    device_label = models.TextField(null=True, blank=True)
    issued_at = models.DateTimeField(auto_now_add=True)
    last_seen_at = models.DateTimeField(auto_now=True)
    expires_at = models.DateTimeField()
    revoked_at = models.DateTimeField(null=True, blank=True)
    revoked_reason = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "user_sessions"
        ordering = ["-last_seen_at"]
        indexes = [
            models.Index(
                fields=["user"],
                name="ix_user_sessions_active",
                condition=models.Q(revoked_at__isnull=True),
            )
        ]

    @property
    def is_active(self):
        return self.revoked_at is None and self.expires_at > timezone.now()


class PasswordResetToken(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="reset_tokens")
    token_hash = models.TextField(unique=True)
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "password_reset_tokens"

    @property
    def is_usable(self):
        return self.used_at is None and self.expires_at > timezone.now()


class PasswordResetOTP(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name="reset_otps")
    email = models.EmailField(db_index=True)
    otp_hash = models.CharField(max_length=128)
    expires_at = models.DateTimeField()
    used_at = models.DateTimeField(null=True, blank=True)
    attempts = models.PositiveSmallIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "password_reset_otps"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["email", "expires_at"]),
            models.Index(fields=["user", "created_at"]),
        ]

    @property
    def is_usable(self):
        return self.used_at is None and self.expires_at > timezone.now() and self.attempts < 5


# ---------------------------------------------------------------------------
# SaaS Subscription Plans & Tenant Subscriptions (Global, NOT TenantModel)
# ---------------------------------------------------------------------------
class Plan(UUIDModel):
    code = models.SlugField(max_length=60, unique=True)
    name = models.TextField()
    description = models.TextField(blank=True, default="")
    price_monthly = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    price_yearly = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    currency = models.CharField(max_length=3, default="INR")
    max_users = models.PositiveIntegerField(default=5)
    price_per_extra_user = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    max_leads = models.PositiveIntegerField(default=1000)
    max_storage_mb = models.PositiveIntegerField(default=1024)
    features = models.JSONField(default=dict, blank=True)
    feature_prices = models.JSONField(default=dict, blank=True)
    allowed_integrations = models.JSONField(default=list, blank=True)
    integration_prices = models.JSONField(default=dict, blank=True)
    is_active = models.BooleanField(default=True)
    sort_order = models.PositiveSmallIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "saas_plans"
        ordering = ["sort_order", "price_monthly", "name"]

    def __str__(self):
        return f"{self.name} ({self.code})"


class CatalogItemPrice(UUIDModel):
    """Global default monthly pricing overrides for SaaS modules and integrations."""

    ITEM_TYPES = [
        ("feature", "Module / Feature"),
        ("integration", "Integration"),
    ]

    item_type = models.CharField(max_length=20, choices=ITEM_TYPES)
    item_key = models.CharField(max_length=100)
    price_monthly = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "saas_catalog_item_prices"
        unique_together = [("item_type", "item_key")]
        ordering = ["item_type", "item_key"]

    def __str__(self):
        return f"{self.item_type}:{self.item_key} = {self.price_monthly}"


class Subscription(UUIDModel):
    STATUSES = [
        ("trialing", "Trialing"),
        ("active", "Active"),
        ("past_due", "Past Due"),
        ("suspended", "Suspended"),
        ("cancelled", "Cancelled"),
        ("expired", "Expired"),
    ]
    BILLING_CYCLES = [
        ("monthly", "Monthly"),
        ("yearly", "Yearly"),
    ]

    client = models.OneToOneField(Client, on_delete=models.CASCADE, related_name="subscription")
    plan = models.ForeignKey(Plan, on_delete=models.PROTECT, related_name="subscriptions")
    status = models.TextField(choices=STATUSES, default="active")
    billing_cycle = models.TextField(choices=BILLING_CYCLES, default="monthly")
    custom_price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    trial_ends_at = models.DateTimeField(null=True, blank=True)
    current_period_start = models.DateTimeField(default=timezone.now)
    current_period_end = models.DateTimeField(null=True, blank=True)
    extra_time_until = models.DateTimeField(null=True, blank=True)
    extra_time_note = models.TextField(blank=True, default="")
    extra_users = models.PositiveIntegerField(default=0)
    extra_features = models.JSONField(default=dict, blank=True)
    # None means "inherit the plan's allowed_integrations"; [] means "no integrations allowed".
    allowed_integrations = models.JSONField(default=None, null=True, blank=True)
    notes = models.TextField(blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "saas_subscriptions"
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.client.name} -> {self.plan.name} ({self.status})"


class PlanRenewalRequest(UUIDModel):
    STATUSES = [
        ("pending", "Pending"),
        ("approved", "Approved"),
        ("rejected", "Rejected"),
        ("cancelled", "Cancelled"),
    ]

    client = models.ForeignKey(Client, on_delete=models.CASCADE, related_name="renewal_requests")
    subscription = models.ForeignKey(
        Subscription, on_delete=models.SET_NULL, null=True, blank=True, related_name="renewal_requests"
    )
    plan = models.ForeignKey(Plan, on_delete=models.PROTECT, related_name="renewal_requests")
    requested_by = models.ForeignKey(
        User, on_delete=models.SET_NULL, null=True, blank=True, related_name="submitted_renewal_requests"
    )
    billing_cycle = models.TextField(choices=Subscription.BILLING_CYCLES, default="monthly")
    duration_days = models.PositiveIntegerField(null=True, blank=True)
    status = models.TextField(choices=STATUSES, default="pending")
    tenant_notes = models.TextField(blank=True, default="")
    admin_notes = models.TextField(blank=True, default="")
    reviewed_by = models.ForeignKey(
        User, on_delete=models.SET_NULL, null=True, blank=True, related_name="reviewed_renewal_requests"
    )
    reviewed_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "saas_plan_renewal_requests"
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.client.name} -> {self.plan.name} ({self.status})"


class SubscriptionHistory(UUIDModel):
    """Immutable log of every tenant subscription & plan lifecycle change."""

    EVENT_TYPES = [
        ("subscribed", "Subscribed"),
        ("renewed", "Renewed"),
        ("plan_changed", "Plan Changed"),
        ("upgraded", "Upgraded"),
        ("downgraded", "Downgraded"),
        ("suspended", "Suspended"),
        ("activated", "Activated"),
        ("cancelled", "Cancelled"),
        ("expired", "Expired"),
        ("extra_time_granted", "Extra Time Granted"),
        ("extra_time_cleared", "Extra Time Cleared"),
        ("extra_seat_added", "Extra Seat Added"),
        ("integrations_updated", "Integrations Updated"),
        ("renewal_rejected", "Renewal Rejected"),
    ]

    client = models.ForeignKey(Client, on_delete=models.CASCADE, related_name="subscription_history")
    subscription = models.ForeignKey(
        Subscription, on_delete=models.SET_NULL, null=True, blank=True, related_name="history"
    )
    previous_plan = models.ForeignKey(
        Plan, on_delete=models.SET_NULL, null=True, blank=True, related_name="previous_subscription_history"
    )
    plan = models.ForeignKey(
        Plan, on_delete=models.SET_NULL, null=True, blank=True, related_name="subscription_history"
    )
    plan_name = models.TextField(blank=True, default="")
    previous_plan_name = models.TextField(blank=True, default="")
    event_type = models.CharField(max_length=40, choices=EVENT_TYPES)
    status = models.TextField(blank=True, default="")
    previous_status = models.TextField(blank=True, default="")
    billing_cycle = models.TextField(blank=True, default="")
    price = models.DecimalField(max_digits=12, decimal_places=2, null=True, blank=True)
    currency = models.CharField(max_length=3, default="INR")
    period_start = models.DateTimeField(null=True, blank=True)
    period_end = models.DateTimeField(null=True, blank=True)
    extra_time_until = models.DateTimeField(null=True, blank=True)
    extra_users = models.PositiveIntegerField(default=0)
    extra_features = models.JSONField(default=dict, blank=True)
    allowed_integrations = models.JSONField(default=list, blank=True)
    actor = models.ForeignKey(
        User, on_delete=models.SET_NULL, null=True, blank=True, related_name="subscription_history_actions"
    )
    actor_name = models.TextField(blank=True, default="")
    actor_email = models.TextField(blank=True, default="")
    source = models.CharField(max_length=40, default="superadmin")
    notes = models.TextField(blank=True, default="")
    metadata = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "saas_subscription_history"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["client", "-created_at"], name="saas_subhist_client_idx"),
            models.Index(fields=["event_type", "-created_at"], name="saas_subhist_event_idx"),
            models.Index(fields=["plan", "-created_at"], name="saas_subhist_plan_idx"),
        ]

    def __str__(self):
        return f"{self.client.name}: {self.event_type} -> {self.plan_name or 'N/A'}"


