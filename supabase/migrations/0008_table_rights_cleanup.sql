-- 0008: tidy table rights for the browser roles (Talaria SOC roadmap 2.0.1 and 2.4.4).
--
-- 1. No browser role needs TRUNCATE, REFERENCES, TRIGGER or MAINTAIN on any table.
-- 2. Five internal queue and log tables are used only by server functions with the service key.
--    They already have row rules on and no policies, so browser roles see nothing today; this removes
--    the leftover table rights as well.
-- No change to the portal's reads and writes: SELECT, INSERT, UPDATE and DELETE stay as they are on
-- every other table, and row rules are unchanged.
-- Undo: supabase/rollback/0008_table_rights_cleanup_undo.sql

begin;

do $$
declare t record;
begin
  for t in select c.relname from pg_class c
           where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p')
  loop
    execute format('revoke truncate, references, trigger, maintain on public.%I from anon, authenticated', t.relname);
  end loop;
end $$;

revoke all on public.email_queue, public.hq_sync_log, public.hq_sync_outbox,
  public.onboarding_tokens, public.ops_handoff_jobs from anon, authenticated;

commit;
