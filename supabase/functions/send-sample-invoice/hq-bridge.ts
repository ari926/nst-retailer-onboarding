// supabase/functions/_shared/hq-bridge.ts
// Portal → HQ webhook bridge. HMAC-SHA256 over body + apikey/Bearer headers.

export interface HqResponse { ok: boolean; status: number; body: string; error?: string; }

function hexEncode(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < arr.length; i++) out += arr[i].toString(16).padStart(2, '0');
  return out;
}

async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return hexEncode(sig);
}

export async function postToHq(payload: unknown): Promise<HqResponse> {
  const url = Deno.env.get('HQ_PROGRESS_WEBHOOK_URL') ?? '';
  const secret = Deno.env.get('PORTAL_WEBHOOK_SECRET') ?? '';
  const anonKey = Deno.env.get('HQ_ANON_KEY') ?? '';
  if (!url) return { ok: false, status: 0, body: '', error: 'HQ_PROGRESS_WEBHOOK_URL not set' };
  if (!secret) return { ok: false, status: 0, body: '', error: 'PORTAL_WEBHOOK_SECRET not set' };
  const body = JSON.stringify(payload);
  const signature = await hmacSha256Hex(secret, body);
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-portal-signature': signature };
  if (anonKey) { headers['apikey'] = anonKey; headers['authorization'] = `Bearer ${anonKey}`; }
  try {
    const res = await fetch(url, { method: 'POST', headers, body });
    const respBody = await res.text();
    return { ok: res.ok, status: res.status, body: respBody };
  } catch (e) {
    return { ok: false, status: 0, body: '', error: (e as Error).message ?? 'fetch_failed' };
  }
}
