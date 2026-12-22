from django.db import migrations


def sync_edit_user_locations_permission(apps, schema_editor):
    from apps.accounts.permission_catalogue import sync_permissions

    sync_permissions()


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0015_seed_departments"),
    ]

    operations = [
        migrations.RunPython(sync_edit_user_locations_permission, migrations.RunPython.noop),
    ]
