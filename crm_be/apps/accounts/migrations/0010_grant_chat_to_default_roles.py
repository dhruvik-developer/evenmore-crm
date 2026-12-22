from django.db import migrations

CHAT_PERMISSIONS = ("use_live_chat", "use_team_chat")

#: The built-in roles whose template includes chat (permission_catalogue.DEFAULT_ROLES).
ROLE_CODES = ("AD", "SMH", "SE", "TC")


def grant_chat(apps, schema_editor):
    """Chat used to be open to every employee. Requiring a permission for it
    locked out tenants whose roles were created before the permission existed,
    because the role template only applies to new tenants.

    Only built-in roles holding neither chat permission are touched; a custom
    role is whatever its admin made it.
    """
    from apps.accounts.permission_catalogue import sync_permissions
    from apps.core.tenancy import bypass_rls_context

    Role = apps.get_model("accounts", "Role")
    RolePermission = apps.get_model("accounts", "RolePermission")

    # The permission rows must exist before a role can point at them.
    sync_permissions()
    with bypass_rls_context():
        roles = Role.objects.filter(
            is_system=True, code__in=ROLE_CODES, deleted_at__isnull=True
        )
        have_chat = set(
            RolePermission.objects.filter(
                permission_id__in=CHAT_PERMISSIONS
            ).values_list("role_id", flat=True)
        )
        RolePermission.objects.bulk_create(
            [
                RolePermission(role_id=role_id, permission_id=permission_id)
                for role_id in roles.values_list("id", flat=True)
                if role_id not in have_chat
                for permission_id in CHAT_PERMISSIONS
            ],
            ignore_conflicts=True,
        )


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0009_backfill_core_plan_features"),
    ]

    operations = [
        migrations.RunPython(grant_chat, migrations.RunPython.noop),
    ]
