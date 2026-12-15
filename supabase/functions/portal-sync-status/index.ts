// supabase/functions/portal-sync-status/index.ts
//
// Returns the Salesforce sync status (step and state only) for the retailer
// that owns the portal token. Replaces the browser's direct call to the
// sf_sync_status_summary RPC, which accepted any account id.
//
// Auth: deployed with verify_jwt=false. The token in the request body is the
// auth, with the same checks as submit-step (exists, not revoked, not
// expired). The account id always comes from the token row, never from the
// request.

// deno-lint-ignore-file no-explicit-any
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
  'access-control-max-age': '86400',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...CORS_HEADERS },
  });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return json(400, { error: 'invalid_json' });
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return json(400, { error: 'invalid_body' });
  }
  const rawToken = (parsed as { token?: unknown }).token;

  let token = typeof rawToken === 'string' ? rawToken.trim() : '';
  if (!token) return json(400, { error: 'missing_token' });
  // Strip display-only 'hq_' prefix so lookups match the raw stored token.
  if (token.startsWith('hq_')) token = token.slice(3);
  if (token.length < 20 || token.length > 200) return json(401, { error: 'invalid_token' });

  const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

  const { data: tokRow, error: tokErr } = await admin
    .from('onboarding_tokens')
    .select('sfdc_account_id, revoked_at, expires_at')
    .eq('token', token)
    .maybeSingle();

  if (tokErr) return json(500, { error: 'token_lookup_failed' });
  if (!tokRow) return json(401, { error: 'invalid_token' });
  if (tokRow.revoked_at) return json(401, { error: 'token_revoked' });
  const expiresAt = Date.parse(tokRow.expires_at ?? '');
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return json(401, { error: 'token_expired' });
  }
  if (!tokRow.sfdc_account_id) return json(200, { rows: [] });

  const { data, error } = await admin.rpc('sf_sync_status_summary', {
    p_account_id: tokRow.sfdc_account_id,
  });
  if (error) return json(500, { error: 'status_lookup_failed' });

  // Only the two fields the portal shows. Salesforce ids and error text stay
  // server-side.
  const rows = ((data ?? []) as Array<{ step_id: number; sync_status: string }>).map((r) => ({
    step_id: r.step_id,
    sync_status: r.sync_status,
  }));
  return json(200, { rows });
});
