from django.db import migrations


def sync_support_ticket_permission(apps, schema_editor):
    from apps.accounts.permission_catalogue import sync_permissions

    sync_permissions()


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0003_sync_crm_permissions"),
    ]

    operations = [
        migrations.RunPython(sync_support_ticket_permission, migrations.RunPython.noop),
    ]
