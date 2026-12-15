-- Undo for 20261215114500_invoice_view_invoker.sql. Restores the exact
-- earlier options and rights.

alter view public.v_latest_invoice_sample reset (security_invoker);
grant select, maintain on public.v_latest_invoice_sample to anon;
grant maintain on public.v_latest_invoice_sample to authenticated;
