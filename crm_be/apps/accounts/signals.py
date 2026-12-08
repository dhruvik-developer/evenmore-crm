from django.db import transaction
from django.db.models.signals import post_save
from django.dispatch import receiver

from .models import Client
from .permission_catalogue import seed_roles


@receiver(post_save, sender=Client, dispatch_uid="accounts_seed_default_roles")
def seed_default_roles_on_client_creation(sender, instance, created, raw=False, **kwargs):
    if created and not raw:
        transaction.on_commit(lambda: seed_roles(instance))
