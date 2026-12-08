from django.db import migrations


def sync_all_crm_permissions(apps, schema_editor):
    from apps.accounts.permission_catalogue import sync_permissions

    sync_permissions()


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0007_user_date_of_birth_user_greeting_opt_out"),
    ]

    operations = [
        migrations.RunPython(sync_all_crm_permissions, migrations.RunPython.noop),
    ]
