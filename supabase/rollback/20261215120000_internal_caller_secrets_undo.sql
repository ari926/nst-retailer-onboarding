-- Undo for 20261215120000_internal_caller_secrets.sql.
-- Apply only after the earlier function code (no mandatory check) is
-- redeployed, otherwise the drain jobs will be refused.

do $$
declare
  j record;
begin
  for j in
    select c.jobid, c.command, m.secret_name
    from cron.job c
    join (values
      ('sf-sync-drain', 'onb_internal_sf_sync'),
      ('send-ops-handoff-drain', 'onb_internal_send_ops_handoff'),
      ('notify-hq-drain', 'onb_internal_notify_hq')
    ) as m(jobname, secret_name) on m.jobname = c.jobname
  loop
    perform cron.alter_job(
      job_id := j.jobid,
      command := replace(
        j.command,
        format(
          $f$headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-secret', (select decrypted_secret from vault.decrypted_secrets where name = %L))$f$,
          j.secret_name
        ),
        $h$headers := '{"Content-Type":"application/json"}'::jsonb$h$
      )
    );
  end loop;
end $$;

drop function if exists public.internal_secret_ok(text, text);

delete from vault.secrets
where name in (
  'onb_internal_send_ops_handoff',
  'onb_internal_send_kickoff_email',
  'onb_internal_sf_sync',
  'onb_internal_notify_hq'
);
