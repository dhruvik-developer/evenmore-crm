from django.db import migrations

#: Core features added to the catalogue after the first plans were seeded.
CORE_KEYS = ("crm_setup", "administration")


def backfill_core_features(apps, schema_editor):
    """Plans saved before these keys existed read them as "off", which locked
    tenant admins out of CRM Setup and Administration. Only missing keys are
    added: a plan that turned one off on purpose keeps it off."""
    Plan = apps.get_model("accounts", "Plan")
    for plan in Plan.objects.all():
        features = plan.features
        if not isinstance(features, dict):
            continue
        missing = [key for key in CORE_KEYS if key not in features]
        if missing:
            plan.features = {**features, **{key: True for key in missing}}
            plan.save(update_fields=["features"])


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0008_sync_all_crm_permissions"),
    ]

    operations = [
        migrations.RunPython(backfill_core_features, migrations.RunPython.noop),
    ]
