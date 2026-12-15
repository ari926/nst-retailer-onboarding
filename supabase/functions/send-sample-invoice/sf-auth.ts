// supabase/functions/send-sample-invoice/sf-auth.ts
// Salesforce JWT Bearer auth — used for read-only SOQL lookups only.

export interface SfToken { access_token: string; instance_url: string; }
let cached: { token: SfToken; expiresAt: number } | null = null;
const SF_CLIENT_ID = Deno.env.get('SF_CLIENT_ID') ?? '';
const SF_USERNAME = Deno.env.get('SF_USERNAME') ?? '';
const SF_PRIVATE_KEY = Deno.env.get('SF_PRIVATE_KEY') ?? '';
const SF_LOGIN_URL = Deno.env.get('SF_LOGIN_URL') ?? 'https://login.salesforce.com';

function b64url(input: ArrayBuffer | Uint8Array | string): string {
  let bytes: Uint8Array;
  if (typeof input === 'string') bytes = new TextEncoder().encode(input);
  else if (input instanceof Uint8Array) bytes = input;
  else bytes = new Uint8Array(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function pemToPkcs8(pem: string): Uint8Array {
  const cleaned = pem.replace(/-----BEGIN [^-]+-----/g, '').replace(/-----END [^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function signJwt(): Promise<string> {
  const header = { alg: 'RS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: SF_CLIENT_ID, sub: SF_USERNAME, aud: SF_LOGIN_URL, exp: now + 3 * 60 };
  const headerB64 = b64url(JSON.stringify(header));
  const payloadB64 = b64url(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const keyBytes = pemToPkcs8(SF_PRIVATE_KEY);
  const key = await crypto.subtle.importKey('pkcs8', keyBytes, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signingInput));
  return `${signingInput}.${b64url(sig)}`;
}

export async function getSalesforceAccessToken(): Promise<SfToken> {
  if (cached && cached.expiresAt > Date.now() + 30_000) return cached.token;
  const assertion = await signJwt();
  const form = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion });
  const res = await fetch(`${SF_LOGIN_URL}/services/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
  if (!res.ok) { const text = await res.text(); throw new Error(`SF JWT exchange failed (${res.status}): ${text}`); }
  const data = (await res.json()) as { access_token: string; instance_url: string };
  cached = { token: { access_token: data.access_token, instance_url: data.instance_url }, expiresAt: Date.now() + 25 * 60 * 1000 };
  return cached.token;
}

export async function sfRequest(token: SfToken, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<unknown> {
  const url = `${token.instance_url}/services/data/v60.0${path}`;
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token.access_token}`, 'content-type': 'application/json', accept: 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`SF ${method} ${path} → ${res.status}: ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}
