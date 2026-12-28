# Generated for Bug 3: distinguish null ("inherit plan") from [] ("no integrations").
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("accounts", "0019_subscriptionhistory"),
    ]

    operations = [
        migrations.AlterField(
            model_name="subscription",
            name="allowed_integrations",
            field=models.JSONField(blank=True, default=None, null=True),
        ),
    ]
