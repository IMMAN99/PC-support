-- Two database users (guides/launch.md §2): `poshtiban_owner` owns the tables and runs migrations; `poshtiban` is the API and
-- only reads and writes rows. So nobody who gets into the API can switch off the triggers that protect the audit log and money lines.
-- Run as postgres on the database, after the first migration and after a restore. Running it again changes nothing.
GRANT USAGE ON SCHEMA public TO poshtiban;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO poshtiban;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO poshtiban;
-- tables that later migrations add
ALTER DEFAULT PRIVILEGES FOR ROLE poshtiban_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO poshtiban;
ALTER DEFAULT PRIVILEGES FOR ROLE poshtiban_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO poshtiban;
-- append-only tables: the triggers refuse changes, and the API has no right to try (audit_log: the retention job empties old details)
REVOKE DELETE ON audit_log, ledger_entry, tech_wallet_entry FROM poshtiban;
REVOKE UPDATE ON ledger_entry, tech_wallet_entry FROM poshtiban;
REVOKE INSERT, UPDATE, DELETE ON _prisma_migrations FROM poshtiban;
