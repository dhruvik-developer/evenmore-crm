"""Shared fixtures for tests (not a test module itself)."""


def set_company_state(client, state="Gujarat"):
    """Give a test tenant the company state that issuing a tax invoice needs.

    ``finalize_invoice`` refuses to post without it (QA 2026-11-26 P0-5).
    """
    from apps.core.models import CompanyProfile

    CompanyProfile.objects.update_or_create(client=client, defaults={"state": state})


class RestoringTransactionTestCase:
    """Mixin for a ``TransactionTestCase`` that leaves the database as it found it.

    A ``TransactionTestCase`` flushes every table when it ends, which also
    wipes the rows the migrations seeded (the permission catalogue). With
    ``--keepdb --parallel`` that flushed worker database is reused by the next
    run, so a later ``TestCase`` in that worker sees a different database
    than in a fresh one and the suite becomes order-dependent.

    ``serialized_rollback`` makes the runner serialize the migrated test
    database once; this mixin reloads that snapshot right after the flush, so
    the worker database is back to its migrated state for whatever runs next
    (this run or the next ``--keepdb`` run). Without a snapshot (a single
    test run with no serialization) it re-seeds the permission catalogue,
    the only migration-seeded data, instead.

    Use as ``class MyTests(RestoringTransactionTestCase, TransactionTestCase)``.
    """

    serialized_rollback = True

    def _fixture_teardown(self):
        from django.db import connections

        super()._fixture_teardown()
        for alias in self._databases_names(include_mirrors=False):
            connection = connections[alias]
            snapshot = getattr(connection, "_test_serialized_contents", None)
            if snapshot:
                connection.creation.deserialize_db_from_string(snapshot)
            else:
                from apps.accounts.permission_catalogue import sync_permissions

                sync_permissions()
