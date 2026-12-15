-- Stage 3 of the portal status change. Apply only after the portal build
-- that calls the portal-sync-status function is live in production.
--
-- 1) sf_sync_status_summary accepted any account id from the browser and
--    ran with owner rights. Browser roles can no longer call it; the
--    portal-sync-status function calls it with the service role after
--    checking the portal token.
-- 2) v_latest_invoice_sample ran with owner rights, so it skipped the row
--    rules on invoice_samples. It now runs with the caller's rights, and
--    anon can no longer read it. No portal code reads it today.
--
-- Undo: supabase/rollback/20261215123000_portal_status_lockdown_undo.sql

alter function public.sf_sync_status_summary(text) set search_path = public;
revoke execute on function public.sf_sync_status_summary(text) from public, anon, authenticated;
grant execute on function public.sf_sync_status_summary(text) to service_role;

alter view public.v_latest_invoice_sample set (security_invoker = on);
revoke all on public.v_latest_invoice_sample from anon;
revoke maintain on public.v_latest_invoice_sample from authenticated;
