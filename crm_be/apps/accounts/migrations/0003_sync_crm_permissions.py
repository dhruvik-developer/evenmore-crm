from django.db import migrations


def sync_crm_permissions(apps, schema_editor):
    from apps.accounts.permission_catalogue import sync_permissions

    sync_permissions()


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0002_initial"),
    ]

    operations = [
        migrations.RunPython(sync_crm_permissions, migrations.RunPython.noop),
    ]
