// supabase/functions/send-sample-invoice/index.ts
//
// v21 (2026-12-15): Removed the built-in fallback test secret. The x-test-secret
// bypass now works only when SAMPLE_INVOICE_TEST_SECRET is set.
// v18 (2026-06-15): Added portal-token auth path. Portal clients pass
// `token` in body (the magic-link token) instead of a Supabase Auth JWT.
// We look up the token in onboarding_tokens to resolve sfdc_account_id /
// sfdc_opportunity_id / sfdc_contact_id. Existing JWT/service-key paths
// preserved for HQ-admin and smoke-test invocations.

// deno-lint-ignore-file no-explicit-any
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { renderSampleInvoice } from './render.ts';
import { getSalesforceAccessToken, sfRequest, type SfToken } from './sf-auth.ts';
import { postToHq } from './hq-bridge.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';

const MOCK_ACCOUNT_ID = Deno.env.get('SF_MOCK_ACCOUNT_ID') ?? '001TN00000oHF7ZYAW';
const MOCK_OPPORTUNITY_ID = Deno.env.get('SF_MOCK_OPPORTUNITY_ID') ?? '006TN00002aaAPiYAM';

interface RequestBody {
  token?: string;
  storefrontName: string;
  contactName: string;
  contactEmail: string;
  storefrontLocation?: string;
  currency?: 'USD';
  sfdcAccountIdOverride?: string;
  sfdcOpportunityIdOverride?: string;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization, content-type, x-test-secret',
      'access-control-allow-methods': 'POST, OPTIONS',
    },
  });

// A test secret that was once published in this repo. It must never be
// accepted again, even if someone sets it as the function secret.
// This is a one-way hash, not a credential.
const RETIRED_TEST_SECRET_SHA256 = '63645233d8a316a0c3fafbc1e836f91e23a527438c6332fe4277b0ef35f5deee'; // gitleaks:allow

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function testBypassAllowed(header: string): Promise<boolean> {
  const secret = Deno.env.get('SAMPLE_INVOICE_TEST_SECRET') ?? '';
  if (secret.length < 16 || header.length === 0) return false;
  const [a, b] = await Promise.all([sha256Hex(header), sha256Hex(secret)]);
  if (b === RETIRED_TEST_SECRET_SHA256) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function isEmail(s: string): boolean { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s); }

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function fetchBankOnFile(token: SfToken, accountId: string, opportunityId: string): Promise<{ bankName?: string; bankAccountLast4?: string }> {
  try {
    const acctSoql = `SELECT Bank_Account_Last_4__c FROM Account WHERE Id = '${accountId}' LIMIT 1`;
    const oppSoql = `SELECT Bank_Name__c FROM Opportunity WHERE Id = '${opportunityId}' LIMIT 1`;
    const [acctRes, oppRes] = await Promise.all([
      sfRequest(token, 'GET', `/query?q=${encodeURIComponent(acctSoql)}`) as Promise<{ records?: Array<{ Bank_Account_Last_4__c?: string | null }> }>,
      sfRequest(token, 'GET', `/query?q=${encodeURIComponent(oppSoql)}`) as Promise<{ records?: Array<{ Bank_Name__c?: string | null }> }>,
    ]);
    const last4 = acctRes.records?.[0]?.Bank_Account_Last_4__c ?? undefined;
    const bankName = oppRes.records?.[0]?.Bank_Name__c ?? undefined;
    return { bankName: bankName ?? undefined, bankAccountLast4: last4 ?? undefined };
  } catch (e) {
    console.error('[send-sample-invoice] bank-on-file lookup failed', e);
    return {};
  }
}

async function resolveContactId(token: SfToken, accountId: string, email: string): Promise<string | null> {
  const escaped = email.replace(/'/g, "\\'");
  const byEmail = `SELECT Id FROM Contact WHERE AccountId = '${accountId}' AND Email = '${escaped}' ORDER BY CreatedDate DESC LIMIT 1`;
  try {
    const r1 = await sfRequest(token, 'GET', `/query?q=${encodeURIComponent(byEmail)}`) as { records?: Array<{ Id: string }> };
    if (r1.records?.[0]?.Id) return r1.records[0].Id;
    const anyContact = `SELECT Id FROM Contact WHERE AccountId = '${accountId}' ORDER BY CreatedDate DESC LIMIT 1`;
    const r2 = await sfRequest(token, 'GET', `/query?q=${encodeURIComponent(anyContact)}`) as { records?: Array<{ Id: string }> };
    return r2.records?.[0]?.Id ?? null;
  } catch (e) {
    console.error('[send-sample-invoice] contact lookup failed', e);
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return json(204, {});
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });

  let body: RequestBody;
  try { body = (await req.json()) as RequestBody; } catch { return json(400, { error: 'invalid_json' }); }

  const adminClient = createClient(SUPABASE_URL, SERVICE_KEY);

  let sfdcAccountId: string | null = null;
  let sfOpportunityId: string = MOCK_OPPORTUNITY_ID;
  let sfContactIdFromToken: string | null = null;
  let authMode: 'portal_token' | 'test_bypass' | 'service_key' | 'user_jwt' | 'mock' = 'mock';

  const portalToken = (body.token ?? '').trim();

  if (portalToken) {
    const { data: tokRow, error: tokErr } = await adminClient
      .from('onboarding_tokens')
      .select('token, sfdc_account_id, sfdc_opportunity_id, sfdc_contact_id, revoked_at, expires_at')
      .eq('token', portalToken)
      .maybeSingle();
    if (tokErr) return json(500, { error: 'token_lookup_failed', detail: tokErr.message });
    if (!tokRow) return json(401, { error: 'invalid_token' });
    if (tokRow.revoked_at) return json(401, { error: 'token_revoked' });
    if (tokRow.expires_at && new Date(tokRow.expires_at) < new Date()) return json(401, { error: 'token_expired' });
    sfdcAccountId = tokRow.sfdc_account_id;
    if (tokRow.sfdc_opportunity_id) sfOpportunityId = tokRow.sfdc_opportunity_id;
    sfContactIdFromToken = tokRow.sfdc_contact_id ?? null;
    authMode = 'portal_token';
  } else {
    const authHeader = req.headers.get('authorization') ?? '';
    if (!authHeader.startsWith('Bearer ')) return json(401, { error: 'missing_credentials' });
    const bearer = authHeader.slice('Bearer '.length).trim();
    // Smoke-test bypass works only when SAMPLE_INVOICE_TEST_SECRET is set as a
    // function secret. There is no built-in fallback value.
    const isTestBypass = await testBypassAllowed(req.headers.get('x-test-secret') ?? '');
    if (isTestBypass) { authMode = 'test_bypass'; sfdcAccountId = null; }
    else if (bearer === SERVICE_KEY) { authMode = 'service_key'; sfdcAccountId = null; }
    else {
      const userClient = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { authorization: authHeader } } });
      const { data: userData, error: userErr } = await userClient.auth.getUser();
      if (userErr || !userData.user) return json(401, { error: 'invalid_jwt' });
      authMode = 'user_jwt';
      sfdcAccountId = (userData.user.user_metadata as any)?.sfdc_account_id ?? (userData.user.app_metadata as any)?.sfdc_account_id ?? null;
    }
  }

  let mockMode = false;
  if (!sfdcAccountId || sfdcAccountId.startsWith('mock-')) { mockMode = true; sfdcAccountId = MOCK_ACCOUNT_ID; sfOpportunityId = MOCK_OPPORTUNITY_ID; }

  if (mockMode) {
    const isSfId = (s: string | undefined): s is string => typeof s === 'string' && /^[a-zA-Z0-9]{15,18}$/.test(s);
    if (isSfId(body.sfdcAccountIdOverride) && body.sfdcAccountIdOverride.startsWith('001')) sfdcAccountId = body.sfdcAccountIdOverride;
    if (isSfId(body.sfdcOpportunityIdOverride) && body.sfdcOpportunityIdOverride.startsWith('006')) sfOpportunityId = body.sfdcOpportunityIdOverride;
  }

  const { storefrontName, contactName, contactEmail, storefrontLocation } = body;
  if (!storefrontName || !contactName || !contactEmail) return json(400, { error: 'missing_required_fields' });
  if (!isEmail(contactEmail)) return json(400, { error: 'invalid_email' });

  const sentAt = new Date().toISOString();
  const invoiceSuffix = sfdcAccountId.slice(-6).toUpperCase();
  const sampleInvoiceNumber = `NST-SAMPLE-${invoiceSuffix}`;

  let sfToken: SfToken;
  try { sfToken = await getSalesforceAccessToken(); }
  catch (err) { console.error('[send-sample-invoice] sf auth failed', err); return json(502, { error: 'sf_auth_failed', detail: (err as Error).message }); }

  if (!mockMode && authMode === 'user_jwt') {
    try {
      const oppSoql = `SELECT Id FROM Opportunity WHERE AccountId = '${sfdcAccountId}' ORDER BY CreatedDate DESC LIMIT 1`;
      const r = await sfRequest(sfToken, 'GET', `/query?q=${encodeURIComponent(oppSoql)}`) as { records?: Array<{ Id: string }> };
      if (r.records?.[0]?.Id) sfOpportunityId = r.records[0].Id;
    } catch (e) { console.error('[send-sample-invoice] opp lookup failed', e); }
  }

  const bankOnFile = await fetchBankOnFile(sfToken, sfdcAccountId, sfOpportunityId);
  const html = renderSampleInvoice({ storefrontName, storefrontLocation, contactName, contactEmail, sampleInvoiceNumber, sentAt, bankName: bankOnFile.bankName, bankAccountLast4: bankOnFile.bankAccountLast4 });
  const subject = `Sample invoice — ${storefrontName} (${sampleInvoiceNumber})`;
  const sfContactId = sfContactIdFromToken ?? (await resolveContactId(sfToken, sfdcAccountId, contactEmail));

  let hqLogId: string | null = null;
  let accepted = false;
  let errorReason: string | null = null;

  try {
    const hqResp = await postToHq({
      event: 'sample_invoice_requested',
      salesforce_account_id: sfdcAccountId,
      salesforce_opportunity_id: sfOpportunityId,
      salesforce_contact_id: sfContactId,
      submitted_at: sentAt,
      sample_invoice: {
        invoice_number: sampleInvoiceNumber, storefront_name: storefrontName, storefront_location: storefrontLocation ?? null,
        contact_name: contactName, contact_email: contactEmail, subject, body_html: html,
        bank_name: bankOnFile.bankName ?? null, bank_account_last_4: bankOnFile.bankAccountLast4 ?? null,
      },
    });
    if (hqResp.ok) {
      try {
        const parsed = JSON.parse(hqResp.body) as { log_id?: string; outcome?: string };
        hqLogId = parsed.log_id ?? null;
        accepted = parsed.outcome === 'sent';
        if (!accepted) errorReason = `hq_outcome:${parsed.outcome ?? 'unknown'}`;
      } catch { accepted = true; }
    } else {
      errorReason = `hq_post_failed:${hqResp.status}:${hqResp.error ?? hqResp.body.slice(0, 200)}`;
      console.error('[send-sample-invoice] HQ POST failed', hqResp);
    }
  } catch (e) {
    errorReason = `hq_post_threw: ${(e as Error).message?.slice(0, 200) ?? 'unknown'}`;
    console.error('[send-sample-invoice] HQ POST threw', e);
  }

  const renderedHash = await sha256(html);
  const { error: insertErr } = await adminClient.from('invoice_samples').insert({
    sfdc_account_id: sfdcAccountId, storefront_name: storefrontName, contact_name: contactName, contact_email: contactEmail,
    resend_id: hqLogId, accepted, error_reason: errorReason, sent_at: sentAt, rendered_html_sha256: renderedHash,
  });
  if (insertErr) console.error('[send-sample-invoice] audit write failed', insertErr);

  return json(accepted ? 200 : 502, {
    messageId: hqLogId ?? `error-${Date.now()}`,
    accepted,
    errorReason: errorReason ?? undefined,
    sentAt,
    authMode,
  });
});
