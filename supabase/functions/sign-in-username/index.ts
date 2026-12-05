/**
 * sign-in-username: signs in with a username and password, without ever showing the account's email.
 *
 * The app's sign-in field takes an email or a username. An email signs in straight with Supabase
 * Auth; a username comes here. The account is found by username (case-insensitive) with the
 * secret key, its email is read on the server, and the normal Supabase password sign-in runs with
 * the publishable key. Only the session tokens go back; the app hands them to `supabase.auth.setSession`.
 *
 * - A wrong password and an unknown username get the same 401 { error: 'invalid_credentials' }.
 * - Auth being down or unreachable is 503 { error: 'auth_unavailable' } and is not counted as a failure.
 * - Failed attempts are counted per username and per caller IP (public.ascend_sign_in_blocked /
 *   ascend_sign_in_result, migration 20261019230100). One rpc, ascend_sign_in_lookup (migration
 *   20261024130000), answers the brake and the account's email together, so the database is reached
 *   once before Auth; the result is recorded after the reply is sent. Over the limit the answer is 429
 *   { error: 'rate_limited' } before Auth is called. Supabase Auth's own per-IP limit sees the
 *   caller's address when SIGN_IN_SECRET_KEY is set (the sign-in then runs with that secret key
 *   and an Sb-Forwarded-For header, with IP Address Forwarding on under Auth > Rate Limits);
 *   without it, Auth sees this function's address (one bucket for everyone). Its 429 is passed on
 *   the same way.
 * - The app's Turnstile token (`captchaToken`) is passed to Auth, which verifies it; it is never
 *   checked here (a token works once). A refused token = 400 { error: 'captcha_failed' }, and the
 *   app retries with a fresh one.
 * - The email is never returned, logged or put in an error.
 *
 * Deploy with "Verify JWT" OFF (a sign-in endpoint: callers have no user token).
 * SUPABASE_URL, SUPABASE_PUBLISHABLE_KEYS and SUPABASE_SECRET_KEYS (their `default` keys) are provided. Optional
 * SIGN_IN_SECRET_KEY: an sb_secret_ key, for the IP forwarding above.
 * Optional ALLOWED_ORIGINS: comma-separated browser origins allowed by CORS (default: both production addresses
 * plus http://localhost / 127.0.0.1 on any port).
 */
import { createClient } from 'npm:@supabase/supabase-js@2';

// Same rule as src/lib/auth/usernameRules.ts and ascend_change_username.
const USERNAME_PATTERN = /^[A-Za-z0-9_-]{3,20}$/;
const MAX_PASSWORD_LENGTH = 256;
const MAX_CAPTCHA_TOKEN_LENGTH = 4096;
const DEFAULT_ORIGINS = ['https://ascendday.com', 'https://ascend-neon.vercel.app'];
const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

const env = (name: string): string => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};

/** The project's `default` key of one kind; Supabase provides SUPABASE_SECRET_KEYS / SUPABASE_PUBLISHABLE_KEYS as JSON by name. */
const projectKey = (name: 'SUPABASE_SECRET_KEYS' | 'SUPABASE_PUBLISHABLE_KEYS'): string => {
  const key = (JSON.parse(env(name)) as Record<string, string | undefined>).default;
  if (!key) throw new Error(`Missing default key in ${name}`);
  return key;
};

const noSession = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const admin = createClient(env('SUPABASE_URL'), projectKey('SUPABASE_SECRET_KEYS'), noSession);

const configuredOrigins = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowedOrigins = configuredOrigins.length ? configuredOrigins : DEFAULT_ORIGINS;

// Auth trusts Sb-Forwarded-For only on a request made with a secret (sb_secret_) key.
const forwardingKey = Deno.env.get('SIGN_IN_SECRET_KEY') ?? '';

/** A client for the password sign-in: with the caller's IP forwarded when it can be. */
function signInClient(ip: string) {
  if (forwardingKey && ip) {
    return createClient(env('SUPABASE_URL'), forwardingKey, {
      ...noSession,
      global: { headers: { 'sb-forwarded-for': ip } },
    });
  }
  return createClient(env('SUPABASE_URL'), projectKey('SUPABASE_PUBLISHABLE_KEYS'), noSession);
}

/** CORS for the app's own origins only; other sites' pages get no Allow-Origin. */
function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') ?? '';
  const allowed = allowedOrigins.includes(origin) || (!configuredOrigins.length && LOCAL_ORIGIN.test(origin));
  return {
    ...(allowed ? { 'Access-Control-Allow-Origin': origin } : {}),
    // x-region: supabase-js sends it when the app pins the function's region.
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-region',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    // Browsers reuse the preflight for this long (Chrome caps it at 2 hours).
    'Access-Control-Max-Age': '7200',
    Vary: 'Origin',
  };
}

/**
 * The caller's address, or '' when unknown. Hosted functions are reached through Cloudflare, which
 * sets cf-connecting-ip to the connecting client. x-forwarded-for keeps whatever the caller sent at
 * its front (Cloudflare appends the real address), so its first hop could be faked to dodge the
 * per-IP brake; only its last hop is used, as a fallback.
 */
function clientIp(req: Request): string {
  const direct = req.headers.get('cf-connecting-ip')?.trim();
  if (direct) return direct.slice(0, 64);
  const hops = (req.headers.get('x-forwarded-for') ?? '').split(',');
  return hops[hops.length - 1].trim().slice(0, 64);
}

/** Best effort: a failed write never changes the answer. */
async function recordResult(username: string, ip: string, failed: boolean): Promise<void> {
  try {
    await admin.rpc('ascend_sign_in_result', { p_username: username, p_ip: ip, p_failed: failed });
  } catch {
    /* ignored */
  }
}

/**
 * The brake and the account's email in one call. `email` is null for no such user, a guest, or no
 * email. A failed lookup throws (answered 500); a braked caller gets no email.
 */
async function lookup(username: string, ip: string): Promise<{ blocked: boolean; email: string | null }> {
  const { data, error } = await admin.rpc('ascend_sign_in_lookup', { p_username: username, p_ip: ip });
  if (error) throw new Error('lookup');
  const row = (Array.isArray(data) ? data[0] : data) as { blocked?: boolean; email?: string | null } | undefined;
  return { blocked: row?.blocked === true, email: row?.email ?? null };
}

/** Records the outcome after the reply is sent, so the caller does not wait for it. */
function recordLater(username: string, ip: string, failed: boolean): void {
  const pending = recordResult(username, ip, failed);
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(pending);
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req);
  const reply = (status: number, body: Record<string, unknown>) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  const invalid = () => reply(401, { error: 'invalid_credentials' });

  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return reply(405, { error: 'method' });

  let username: unknown;
  let password: unknown;
  let captchaToken: unknown;
  try {
    ({ username, password, captchaToken } = await req.json());
  } catch {
    return reply(400, { error: 'body' });
  }
  if (typeof username !== 'string' || typeof password !== 'string') return reply(400, { error: 'body' });
  if (captchaToken !== undefined && (typeof captchaToken !== 'string' || captchaToken.length > MAX_CAPTCHA_TOKEN_LENGTH)) {
    return reply(400, { error: 'body' });
  }
  const name = username.trim();
  if (!USERNAME_PATTERN.test(name) || !password || password.length > MAX_PASSWORD_LENGTH) return invalid();

  const ip = clientIp(req);
  try {
    const { blocked, email } = await lookup(name, ip);
    if (blocked) return reply(429, { error: 'rate_limited' });

    // An unknown username counts as a failure too, so its answer matches a wrong password.
    if (!email) {
      recordLater(name, ip, true);
      return invalid();
    }

    const { data, error } = await signInClient(ip).auth.signInWithPassword({
      email,
      password,
      options: { captchaToken: captchaToken as string | undefined },
    });
    if (error) {
      if (error.status === 429 || error.code === 'over_request_rate_limit') return reply(429, { error: 'rate_limited' });
      if (error.code === 'captcha_failed') return reply(400, { error: 'captcha_failed' });
      // Auth checks the password before confirmation, so this tells only someone who has it.
      if (error.code === 'email_not_confirmed') return reply(403, { error: 'email_not_confirmed' });
      // Auth itself failed (unreachable, timed out or 5xx: no status, or 500+): not a wrong
      // password, so nothing is counted against the username or IP and the app says "try again".
      if (!error.status || error.status >= 500) return reply(503, { error: 'auth_unavailable' });
      recordLater(name, ip, true);
      return invalid();
    }
    if (!data.session) return invalid();
    recordLater(name, ip, false);
    return reply(200, {
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
    });
  } catch {
    return reply(500, { error: 'server' });
  }
});
