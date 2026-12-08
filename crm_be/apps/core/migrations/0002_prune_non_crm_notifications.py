from django.db import migrations


ALLOWED_CATEGORIES = ("crm", "CRM", "system", "System")
ALLOWED_MODULES = ("crm", "system")


def prune_non_crm_notifications(apps, schema_editor):
    Notification = apps.get_model("core", "Notification")
    NotificationPreference = apps.get_model("core", "NotificationPreference")
    Notification.objects.exclude(category__in=ALLOWED_CATEGORIES).delete()
    NotificationPreference.objects.exclude(module__in=(*ALLOWED_MODULES, "*")).delete()


class Migration(migrations.Migration):
    dependencies = [
        ("core", "0001_initial"),
    ]

    operations = [
        migrations.RunPython(prune_non_crm_notifications, migrations.RunPython.noop),
    ]
