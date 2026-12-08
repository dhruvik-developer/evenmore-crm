"""
Install and manage row-level security policies (db.md §1.3).

    "Enable RLS on every tenant table with
     ``using (client_id = current_setting('app.client_id')::uuid)`` and set
     ``app.client_id`` per request from the JWT. The ORM filter is the first
     defence; RLS is the one that holds when someone forgets it."

``apps.core.tenancy`` publishes ``app.client_id`` on authenticated requests and
allows explicit administrative bypass via ``bypass_rls_context()``.

This command applies FORCE ROW LEVEL SECURITY so table owners cannot bypass
the tenant policy without setting ``app.bypass_rls = 'on'``.
"""
from django.apps import apps as django_apps
from django.core.management.base import BaseCommand
from django.db import connection

#: Tables that are deliberately not tenant-scoped (global catalogs, auth metadata, system tables).
GLOBAL_TABLES = {
    "permissions",
    "django_migrations",
    "django_content_type",
    "django_session",
    "django_admin_log",
    "auth_group",
    "auth_permission",
    "clients",
    "password_reset_tokens",
    "password_reset_otps",
    "role_permissions",
    "user_permissions",
}


class Command(BaseCommand):
    help = "Enable row-level security on every tenant-scoped table."

    def add_arguments(self, parser):
        parser.add_argument(
            "--drop", action="store_true", help="Remove the policies instead."
        )
        parser.add_argument(
            "--dry-run", action="store_true", help="Print the SQL without running it."
        )
        parser.add_argument(
            "--status", action="store_true", help="Check RLS status on all tenant tables."
        )
        parser.add_argument(
            "--table", type=str, default="", help="Apply/check for a specific table only."
        )

    def handle(self, *args, **options):
        if connection.vendor != "postgresql":
            self.stderr.write("Row-level security requires PostgreSQL.")
            return

        target_table = options.get("table", "").strip()

        if options["status"]:
            self._report_status(target_table)
            return

        all_tenant_tables = sorted(self._tenant_tables())
        if target_table:
            if target_table not in all_tenant_tables:
                self.stderr.write(f"Table '{target_table}' is not a recognized tenant table.")
                return
            tables = [target_table]
        else:
            tables = all_tenant_tables

        statements = []

        for table in tables:
            policy = f"tenant_isolation_{table}"
            if options["drop"]:
                statements.append(f'drop policy if exists "{policy}" on "{table}";')
                statements.append(f'alter table "{table}" no force row level security;')
                statements.append(f'alter table "{table}" disable row level security;')
                continue

            statements.append(f'alter table "{table}" enable row level security;')
            # FORCE ensures table owner cannot silently bypass RLS
            statements.append(f'alter table "{table}" force row level security;')
            statements.append(f'drop policy if exists "{policy}" on "{table}";')
            statements.append(
                f'create policy "{policy}" on "{table}" '
                "as permissive for all "
                "using ("
                "current_setting('app.bypass_rls', true) = 'on' "
                "or "
                "client_id = nullif(current_setting('app.client_id', true), '')::uuid"
                ") with check ("
                "current_setting('app.bypass_rls', true) = 'on' "
                "or "
                "client_id = nullif(current_setting('app.client_id', true), '')::uuid"
                ");"
            )

        if options["dry_run"]:
            for statement in statements:
                self.stdout.write(statement)
            self.stdout.write(f"\n-- {len(tables)} tenant table(s)")
            return

        with connection.cursor() as cursor:
            for statement in statements:
                cursor.execute(statement)

        verb = "Dropped" if options["drop"] else "Installed"
        self.stdout.write(
            self.style.SUCCESS(f"{verb} RLS policies on {len(tables)} table(s).")
        )

    def _report_status(self, target_table=""):
        query = """
            SELECT
                c.relname AS table_name,
                c.relrowsecurity AS rls_enabled,
                c.relforcerowsecurity AS rls_forced,
                COUNT(p.polname) AS policy_count
            FROM pg_class c
            JOIN pg_namespace n ON n.oid = c.relnamespace
            LEFT JOIN pg_policy p ON p.polrelid = c.oid
            WHERE n.nspname = 'public' AND c.relkind = 'r'
        """
        params = []
        if target_table:
            query += " AND c.relname = %s"
            params.append(target_table)
        query += " GROUP BY c.relname, c.relrowsecurity, c.relforcerowsecurity ORDER BY c.relname;"

        with connection.cursor() as cursor:
            cursor.execute(query, params)
            rows = cursor.fetchall()

        tenant_tables = set(self._tenant_tables())
        protected_count = 0
        missing_count = 0

        self.stdout.write(f"{'Table':40} | {'RLS':7} | {'FORCE':7} | {'Policies':8} | {'Type'}")
        self.stdout.write("-" * 80)
        for table, rls, force, pol_count in rows:
            is_tenant = table in tenant_tables
            is_global = table in GLOBAL_TABLES
            table_type = "TENANT" if is_tenant else ("GLOBAL" if is_global else "OTHER")

            if is_tenant:
                if rls and force and pol_count > 0:
                    protected_count += 1
                else:
                    missing_count += 1

            if target_table or is_tenant:
                status_str = f"{table:40} | {str(rls):7} | {str(force):7} | {pol_count:8} | {table_type}"
                if is_tenant and not (rls and force):
                    self.stdout.write(self.style.WARNING(status_str))
                else:
                    self.stdout.write(status_str)

        self.stdout.write("-" * 80)
        self.stdout.write(
            self.style.SUCCESS(
                f"Summary: {protected_count}/{len(tenant_tables)} tenant tables fully protected by RLS."
            )
        )
        if missing_count > 0:
            self.stdout.write(
                self.style.WARNING(f"Warning: {missing_count} tenant table(s) have RLS incomplete.")
            )

    def _tenant_tables(self):
        for model in django_apps.get_models():
            table = model._meta.db_table
            if table in GLOBAL_TABLES:
                continue
            if not any(
                field.attname == "client_id" for field in model._meta.concrete_fields
            ):
                continue
            yield table
