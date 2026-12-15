-- Remove table rights no browser screen needs (Talaria SOC roadmap 2.0.1 and 2.4.4).
--
-- TRUNCATE, REFERENCES, TRIGGER and MAINTAIN are removed from anon and authenticated on the 14 tables
-- that have them today. The portal never uses these rights. SELECT, INSERT, UPDATE and DELETE and all
-- row rules are unchanged.
-- Undo: supabase/rollback/20261215110000_table_rights_cleanup_undo.sql

begin;

revoke truncate, references, trigger, maintain on
  public.audit_log, public.email_log, public.email_queue, public.hq_sync_log, public.hq_sync_outbox, public.invoice_samples, public.launch_status, public.ocr_extractions, public.onboarding_tokens, public.ops_handoff_jobs, public.retailer_onboardings, public.step_drafts, public.step_submissions, public.stored_files
  from anon, authenticated;

commit;
