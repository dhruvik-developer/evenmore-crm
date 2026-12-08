"""
Deals pipeline hooks.

A lead's deal follows what happens to the lead, wherever it happens (the API,
the public lead form, an import, the approval link):

    new lead                          -> a Draft deal
    estimate / quotation sent         -> the deal moves to Sent
    estimate / quotation accepted     -> the deal (and the lead) is Won
    estimate accepted                 -> a Draft contract is generated from it
"""
import logging

from django.db import transaction
from django.db.models.signals import post_save
from django.dispatch import receiver

from . import allocation, services
from .models import Lead

logger = logging.getLogger(__name__)


@receiver(post_save, sender=Lead, dispatch_uid="crm_lead_round_robin")
def lead_round_robin(sender, instance, created, raw=False, **kwargs):
    """A new lead with no owner goes to the next member of a lead calling pool,
    wherever it came from (the form, the public lead form, an import, a webhook).

    Runs before the deal is opened (on commit), so the deal gets the owner too.
    """
    if not created or raw or instance.owner_id:
        return
    try:
        with transaction.atomic():
            allocation.auto_assign_new_lead(instance, actor=instance.created_by)
    except Exception:
        # Capturing the lead matters more than routing it; it stays unassigned
        # (the Leads list's "Unassigned" tab) and the failure is logged.
        logger.exception("Round-robin allocation failed for lead %s", instance.pk)


@receiver(post_save, sender=Lead, dispatch_uid="crm_lead_opens_a_deal")
def lead_opens_a_deal(sender, instance, created, raw=False, **kwargs):
    if created and not raw:
        transaction.on_commit(lambda: services.ensure_lead_deal(instance, user=instance.created_by))
