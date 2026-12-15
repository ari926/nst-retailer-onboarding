-- v_latest_invoice_sample ran with owner rights, so it skipped the row rules
-- on invoice_samples. It now runs with the caller's rights, anon can no
-- longer read it, and authenticated keeps SELECT only (the invoice_samples
-- select_own rule then applies). No portal code reads this view, including
-- the current production bundle.
--
-- Undo: supabase/rollback/20261215114500_invoice_view_invoker_undo.sql

alter view public.v_latest_invoice_sample set (security_invoker = on);
revoke all on public.v_latest_invoice_sample from anon;
revoke maintain on public.v_latest_invoice_sample from authenticated;
