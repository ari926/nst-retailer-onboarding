-- Undo for 20261215123000_portal_status_lockdown.sql. Restores the exact
-- earlier rights and options.

alter function public.sf_sync_status_summary(text) reset search_path;
grant execute on function public.sf_sync_status_summary(text) to anon, authenticated;
