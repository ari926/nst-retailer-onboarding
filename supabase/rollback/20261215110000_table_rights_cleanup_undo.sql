-- Undo for 20261215110000_table_rights_cleanup: puts the four rights back (read 2026-12-15).
begin;

grant truncate, references, trigger, maintain on
  public.audit_log, public.email_log, public.email_queue, public.hq_sync_log, public.hq_sync_outbox, public.invoice_samples, public.launch_status, public.ocr_extractions, public.onboarding_tokens, public.ops_handoff_jobs, public.retailer_onboardings, public.step_drafts, public.step_submissions, public.stored_files
  to anon, authenticated;

commit;
