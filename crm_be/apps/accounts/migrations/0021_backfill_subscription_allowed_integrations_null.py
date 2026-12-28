# Generated for Bug 3: preserve existing tenants' "inherit plan" behavior.
# Existing rows stored [] when [] meant "use the plan's allowed_integrations".
# Converting [] -> NULL ensures no existing tenant loses integrations once
# [] starts meaning "no integrations allowed".
from django.db import migrations


def empty_list_to_null(apps, schema_editor):
    Subscription = apps.get_model("accounts", "Subscription")
    Subscription.objects.filter(allowed_integrations=[]).update(allowed_integrations=None)


def null_to_empty_list(apps, schema_editor):
    Subscription = apps.get_model("accounts", "Subscription")
    Subscription.objects.filter(allowed_integrations__isnull=True).update(allowed_integrations=[])


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0020_subscription_allowed_integrations_nullable"),
    ]

    operations = [
        migrations.RunPython(empty_list_to_null, reverse_code=null_to_empty_list),
    ]
