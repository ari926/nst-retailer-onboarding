-- Undo for 20261215124500_launch_status_email_log_rules.sql. Restores the
-- earlier rule expressions exactly.

alter policy retailers_read_own_launch_status on public.launch_status
  using (sfdc_account_id = coalesce(auth.jwt() ->> 'sfdc_account_id', (auth.jwt() -> 'user_metadata') ->> 'sfdc_account_id'));

alter policy retailers_see_own_emails on public.email_log
  using (
    (onboarding_id is null)
    or exists (
      select 1
      from retailer_onboardings ro
      where ro.id = email_log.onboarding_id
        and (auth.jwt() ->> 'sfdc_account_id') = ro.sfdc_account_id
    )
  );
