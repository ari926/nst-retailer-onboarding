-- Stage 3 of the portal status change. Apply only after the portal build
-- that calls the portal-sync-status function is live in production.
--
-- 1) sf_sync_status_summary accepted any account id from the browser and
--    ran with owner rights. Browser roles can no longer call it; the
--    portal-sync-status function calls it with the service role after
--    checking the portal token.
-- (The v_latest_invoice_sample part moved to 20261215114500_invoice_view_invoker.sql.)
--
-- Undo: supabase/rollback/20261215123000_portal_status_lockdown_undo.sql

alter function public.sf_sync_status_summary(text) set search_path = public;
revoke execute on function public.sf_sync_status_summary(text) from public, anon, authenticated;
grant execute on function public.sf_sync_status_summary(text) to service_role;
