// supabase/functions/_shared/internal-auth.ts
//
// Mandatory caller check for internal drain functions (pg_cron and
// server-to-server calls only). A request is allowed when either:
//   - it carries the project service role key as a Bearer token
//     (used by submit-step when it kicks notify-hq), or
//   - its x-internal-secret header matches the named Vault secret, checked
//     by the service-role-only RPC public.internal_secret_ok.
// Anything else is refused. There is no "secret not set" bypass.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';

function safeEqual(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function internalCallerOk(req: Request, secretName: string): Promise<boolean> {
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  if (!serviceKey || !supabaseUrl) return false;

  const auth = req.headers.get('authorization') ?? '';
  if (auth.startsWith('Bearer ') && safeEqual(auth.slice('Bearer '.length).trim(), serviceKey)) {
    return true;
  }

  const provided = req.headers.get('x-internal-secret') ?? '';
  if (provided.length < 32 || provided.length > 256) return false;

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });
  const { data, error } = await admin.rpc('internal_secret_ok', { p_name: secretName, p_value: provided });
  if (error) {
    console.error('[internal-auth] check failed', error.message);
    return false;
  }
  return data === true;
}

export const forbidden = () =>
  new Response(JSON.stringify({ error: 'forbidden' }), {
    status: 403,
    headers: { 'content-type': 'application/json' },
  });
