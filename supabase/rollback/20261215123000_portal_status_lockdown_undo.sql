-- Undo for 20261215123000_portal_status_lockdown.sql. Restores the exact
-- earlier rights and options.

alter function public.sf_sync_status_summary(text) reset search_path;
grant execute on function public.sf_sync_status_summary(text) to anon, authenticated;

alter view public.v_latest_invoice_sample reset (security_invoker);
grant select, maintain on public.v_latest_invoice_sample to anon;
grant maintain on public.v_latest_invoice_sample to authenticated;
