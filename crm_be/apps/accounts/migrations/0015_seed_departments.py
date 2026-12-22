"""Seed each tenant's department list from the free-text values already in use.

``users.department`` and the CRM task tables keep their text column; this only
copies the distinct names into ``departments`` so the new pickers offer them.
"""
from django.db import migrations


SOURCES = [
    ("accounts", "User"),
    ("crm", "MasterTask"),
    ("crm", "StageTask"),
    ("crm", "TaskAllocation"),
]


def seed(apps, schema_editor):
    Department = apps.get_model("accounts", "Department")
    seen = {}
    for client_id, name in Department.objects.filter(deleted_at__isnull=True).values_list(
        "client_id", "name"
    ):
        seen.setdefault(client_id, set()).add(name.strip().lower())

    for app_label, model_name in SOURCES:
        try:
            Model = apps.get_model(app_label, model_name)
        except LookupError:
            continue
        rows = Model.objects.exclude(department__isnull=True).exclude(department="")
        if any(f.name == "deleted_at" for f in Model._meta.fields):
            rows = rows.filter(deleted_at__isnull=True)
        if not any(f.name == "client" for f in Model._meta.fields):
            continue
        for client_id, raw in rows.values_list("client_id", "department").distinct():
            name = (raw or "").strip()
            if not client_id or not name or name.lower() == "any":
                continue
            names = seen.setdefault(client_id, set())
            if name.lower() in names:
                continue
            names.add(name.lower())
            Department.objects.create(client_id=client_id, name=name)


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0014_department"),
        ("crm", "0006_remove_leadwebhookevent_uq_crm_webhook_event_ext_id_and_more"),
    ]

    operations = [
        migrations.RunPython(seed, migrations.RunPython.noop),
    ]
