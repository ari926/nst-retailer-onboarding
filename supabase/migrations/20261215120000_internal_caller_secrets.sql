-- Internal caller check for the Onboarding drain functions.
--
-- 1) Creates one random secret per function in Vault. The values are made
--    inside the database and are never written to this repo or to logs.
-- 2) Adds public.internal_secret_ok(name, value), callable only by
--    service_role, so the functions can check the x-internal-secret header
--    against Vault without holding the value themselves.
-- 3) Adds the x-internal-secret header to the three pg_cron drain jobs.
--    The current function code ignores this header, so this step is safe to
--    apply before the strict function code is deployed.
--
-- Undo: supabase/rollback/20261215120000_internal_caller_secrets_undo.sql

do $$
declare
  n text;
begin
  foreach n in array array[
    'onb_internal_send_ops_handoff',
    'onb_internal_send_kickoff_email',
    'onb_internal_sf_sync',
    'onb_internal_notify_hq'
  ] loop
    if not exists (select 1 from vault.secrets where name = n) then
      perform vault.create_secret(
        encode(extensions.gen_random_bytes(32), 'hex'),
        n,
        'x-internal-secret for an Onboarding drain function'
      );
    end if;
  end loop;
end $$;

create or replace function public.internal_secret_ok(p_name text, p_value text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    p_name like 'onb\_internal\_%'
    and length(p_value) >= 32
    and exists (
      select 1
      from vault.decrypted_secrets s
      where s.name = p_name
        and s.decrypted_secret = p_value
    ),
    false
  );
$$;

revoke all on function public.internal_secret_ok(text, text) from public, anon, authenticated;
grant execute on function public.internal_secret_ok(text, text) to service_role;

-- Add the header to each cron job by replacing only the static header
-- literal. URL, body and timeout stay exactly as they are.
do $$
declare
  j record;
  old_hdr constant text := $h$headers := '{"Content-Type":"application/json"}'::jsonb$h$;
  new_cmd text;
begin
  for j in
    select c.jobid, c.jobname, c.command, m.secret_name
    from cron.job c
    join (values
      ('sf-sync-drain', 'onb_internal_sf_sync'),
      ('send-ops-handoff-drain', 'onb_internal_send_ops_handoff'),
      ('notify-hq-drain', 'onb_internal_notify_hq')
    ) as m(jobname, secret_name) on m.jobname = c.jobname
  loop
    if position('x-internal-secret' in j.command) > 0 then
      continue;
    end if;
    if (length(j.command) - length(replace(j.command, old_hdr, ''))) / length(old_hdr) <> 1 then
      raise exception 'cron job % does not have exactly one expected header literal', j.jobname;
    end if;
    new_cmd := replace(
      j.command,
      old_hdr,
      format(
        $f$headers := jsonb_build_object('Content-Type', 'application/json', 'x-internal-secret', (select decrypted_secret from vault.decrypted_secrets where name = %L))$f$,
        j.secret_name
      )
    );
    perform cron.alter_job(job_id := j.jobid, command := new_cmd);
  end loop;

  if (select count(*) from cron.job
      where jobname in ('sf-sync-drain', 'send-ops-handoff-drain', 'notify-hq-drain')
        and position('x-internal-secret' in command) > 0) <> 3 then
    raise exception 'expected 3 cron jobs with the internal secret header';
  end if;
end $$;
