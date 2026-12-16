"""Give existing company profiles their tenant's currency.

Profiles used to be created with the model default ``INR`` whatever currency
the tenant was provisioned in, and the Settings screen wrote ``INR`` back on
every save. A profile still on ``INR`` for a tenant whose ``Client.currency``
is something else is that bug, so it takes the tenant's currency. Profiles
that already hold a non-INR currency were set on purpose and are left alone.
"""
from django.db import migrations


def sync_currency(apps, schema_editor):
    CompanyProfile = apps.get_model("core", "CompanyProfile")
    rows = (
        CompanyProfile.objects.filter(currency__iexact="INR")
        .exclude(client__currency__iexact="INR")
        .exclude(client__currency__isnull=True)
        .exclude(client__currency="")
        .values_list("client_id", "client__currency")
    )
    for client_id, currency in list(rows):
        CompanyProfile.objects.filter(client_id=client_id).update(currency=currency.strip().upper())


class Migration(migrations.Migration):
    dependencies = [
        ("core", "0002_prune_non_crm_notifications"),
        ("accounts", "0015_seed_departments"),
    ]

    operations = [
        migrations.RunPython(sync_currency, migrations.RunPython.noop),
    ]
