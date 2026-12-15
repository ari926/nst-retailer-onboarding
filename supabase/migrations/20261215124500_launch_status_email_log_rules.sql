-- Tighten two retailer read rules.
--
-- launch_status: the rule also accepted sfdc_account_id from user_metadata,
-- which a signed-in user can set on their own account. It now accepts only
-- the minted top-level sfdc_account_id claim.
--
-- email_log: the rule let any caller read every row with no onboarding_id.
-- It now shows only rows that belong to the caller's own onboarding.
--
-- Undo: supabase/rollback/20261215124500_launch_status_email_log_rules_undo.sql

alter policy retailers_read_own_launch_status on public.launch_status
  using (sfdc_account_id = (auth.jwt() ->> 'sfdc_account_id'));

alter policy retailers_see_own_emails on public.email_log
  using (
    exists (
      select 1
      from public.retailer_onboardings ro
      where ro.id = email_log.onboarding_id
        and (auth.jwt() ->> 'sfdc_account_id') = ro.sfdc_account_id
    )
  );
