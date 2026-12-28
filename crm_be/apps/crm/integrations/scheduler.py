"""
Lightweight background scheduler for periodic polling of lead-source integrations.

Runs in a daemon thread when the Django server process starts (skipping
management commands like migrate/test and Django's outer autoreloader process).
Configurable via Django settings:
  - LEAD_AUTO_SYNC_ENABLED (bool, default True)
  - LEAD_SYNC_INTERVAL_SECONDS (int, default 300 — 5 minutes)
"""
from datetime import timedelta
import logging
import os
import sys
import threading

from django.conf import settings
from django.db import close_old_connections
from django.utils import timezone

from apps.accounts.plans import is_integration_allowed_for_client
from apps.crm.models import LeadSourceIntegration

from .catalog import POLLING_PROVIDER_KEYS
from .services import sync_integration_leads

logger = logging.getLogger(__name__)

_LOCK = threading.Lock()
_SCHEDULER_STARTED = False

_SKIP_COMMANDS = {
    "test",
    "migrate",
    "makemigrations",
    "collectstatic",
    "check",
    "shell",
    "dbshell",
    "createsuperuser",
    "sync_lead_integrations",
    "setup_meta_integration",
}


def run_scheduled_sync_cycle() -> int:
    """Poll all active, subscribed polling-capable integrations once.

    Returns the number of integrations synced successfully.
    """
    from apps.core.tenancy import bypass_rls_context, tenant_context

    close_old_connections()
    synced = 0
    try:
        with bypass_rls_context():
            integrations = list(
                LeadSourceIntegration.objects.filter(
                    is_active=True,
                    deleted_at__isnull=True,
                    provider__in=POLLING_PROVIDER_KEYS,
                    client__deleted_at__isnull=True,
                    client__status="Active",
                )
                .select_related("client")
                .order_by("last_synced_at")
            )

        for integration in integrations:
            allowed, _ = is_integration_allowed_for_client(
                integration.client, integration.provider
            )
            if not allowed:
                continue

            since = integration.last_synced_at or (timezone.now() - timedelta(days=1))
            try:
                with tenant_context(integration.client_id):
                    stats = sync_integration_leads(integration, since=since)
                synced += 1
                if stats.get("ingested"):
                    logger.info(
                        "Auto-synced %s (%s): ingested=%s duplicates=%s",
                        integration.name,
                        integration.provider,
                        stats.get("ingested"),
                        stats.get("duplicates"),
                    )
            except Exception as exc:
                logger.warning(
                    "Auto-sync failed for integration %s (%s): %s",
                    integration.id,
                    integration.provider,
                    exc,
                )
    finally:
        close_old_connections()
    return synced


def _should_start_scheduler() -> bool:
    if not getattr(settings, "LEAD_AUTO_SYNC_ENABLED", True):
        return False
    # Never start inside manage.py management commands except `runserver`.
    if sys.argv and sys.argv[0].endswith("manage.py"):
        if len(sys.argv) < 2 or sys.argv[1] != "runserver":
            return False
        if "--noreload" not in sys.argv:
            return os.environ.get("RUN_MAIN") == "true"
        return True
    if len(sys.argv) >= 2 and sys.argv[1] in _SKIP_COMMANDS:
        return False
    return True


def start_lead_sync_scheduler() -> bool:
    """Start the background daemon thread once per server process."""
    global _SCHEDULER_STARTED
    if not _should_start_scheduler():
        return False

    with _LOCK:
        if _SCHEDULER_STARTED:
            return False
        _SCHEDULER_STARTED = True

    interval = max(30, int(getattr(settings, "LEAD_SYNC_INTERVAL_SECONDS", 300)))

    def _loop():
        # Wait one interval (or short initial delay) before first run so app startup stays fast.
        stop_event = threading.Event()
        while not stop_event.wait(interval):
            try:
                run_scheduled_sync_cycle()
            except Exception:
                logger.exception("Unexpected error in lead auto-sync loop")
            try:
                from apps.crm.greetings import run_daily_greetings
                run_daily_greetings()
            except Exception:
                logger.exception("Unexpected error in daily greetings scheduler")

    thread = threading.Thread(target=_loop, name="lead_auto_sync_scheduler", daemon=True)
    thread.start()
    logger.info("Started lead auto-sync scheduler (interval=%ss)", interval)
    return True
