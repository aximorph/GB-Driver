import { createRemoteJWKSet, jwtVerify } from 'jose';

export interface AiEnv {
  AI_DB?: D1Database;
  GOOGLE_SIGN_IN_CLIENT_ID?: string;
  AI_AUTH_ENABLED?: string;
}

const ISSUER = 'https://accounts.google.com';
const jwks = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
const NONCE_COOKIE = '__Host-gb-ai-nonce';
const LIFE_MS = 30 * 24 * 60 * 60 * 1000;

function randomHex() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
}

async function digest(value: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
    b => b.toString(16).padStart(2, '0')).join('');
}

function out(body: unknown, status = 200, headers?: HeadersInit) {
  const h = new Headers(headers);
  h.set('Cache-Control', 'no-store');
  return Response.json(body, { status, headers: h });
}

function bearer(request: Request) {
  return request.headers.get('Authorization')?.match(/^Bearer ([A-Za-z0-9._~-]+)$/i)?.[1];
}

export async function handleAiAuth(request: Request, env: AiEnv): Promise<Response> {
  const path = new URL(request.url).pathname;
  const method = request.method;
  const db = env.AI_DB;
  const clientId = env.GOOGLE_SIGN_IN_CLIENT_ID;
  if (path === '/api/ai/config' && method === 'GET') {
    return out({ clientId: env.AI_AUTH_ENABLED === 'true' && db && clientId ? clientId : null });
  }
  if (env.AI_AUTH_ENABLED !== 'true' || !db || !clientId) return out({ error: 'AI sign-in is not enabled' }, 404);
  const mcpCheck = path === '/api/ai/mcp/verify' && method === 'GET';
  const origin = request.headers.get('Origin');
  const urlOrigin = new URL(request.url).origin;
  if (!mcpCheck && ((origin && origin !== urlOrigin) || request.headers.get('Sec-Fetch-Site') === 'cross-site' ||
    (method !== 'GET' && origin !== urlOrigin))) return out({ error: 'Origin not allowed' }, 403);

  try {
    if (mcpCheck) {
      const key = bearer(request);
      if (!key || !/^gb[do]_[a-f0-9]{64}$/.test(key)) return out({ error: 'Invalid API key' }, 401);
      const now = Date.now(), hash = await digest(key);
      const row = key.startsWith('gbo_') ? await db.prepare(
        "SELECT k.id FROM mcp_oauth_grants g JOIN api_keys k ON k.id=g.key_id JOIN users u ON u.id=k.user_id WHERE g.secret_hash=? AND g.kind='access' AND g.expires_at_ms>? AND k.expires_at_ms>? AND k.revoked_at_ms IS NULL AND u.ai_enabled_at IS NOT NULL"
      ).bind(hash,now,now).first<{id:string}>() : await db.prepare(
        'SELECT k.id FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.secret_hash=? AND k.revoked_at_ms IS NULL AND k.expires_at_ms>? AND u.ai_enabled_at IS NOT NULL'
      ).bind(hash, now).first<{ id: string }>();
      return row ? out({ connected: true, permissions: [] }) : out({ error: 'Invalid API key' }, 401);
    }

    if (path === '/api/ai/nonce' && method === 'GET') {
      const nonce = randomHex();
      return out({ nonce }, 200, { 'Set-Cookie': `${NONCE_COOKIE}=${nonce}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=3600` });
    }

    const credential = bearer(request);
    const nonce = request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-gb-ai-nonce=([a-f0-9]{64})(?:;|$)/)?.[1];
    if (!credential || !nonce) return out({ error: 'Sign in with Google first' }, 401);
    let subject: string;
    try {
      const { payload } = await jwtVerify(credential, jwks, {
        issuer: [ISSUER, 'accounts.google.com'], audience: clientId,
        algorithms: ['RS256'], requiredClaims: ['sub','exp','iat','nonce'], maxTokenAge: '1h',
      });
      if (payload.nonce !== nonce || !payload.sub) return out({ error: 'Sign-in challenge mismatch' }, 401);
      subject = payload.sub;
    } catch {
      return out({ error: 'Invalid or expired Google sign-in' }, 401);
    }

    const lookup = () => db.prepare('SELECT id,ai_enabled_at FROM users WHERE auth_issuer=? AND auth_subject=?')
      .bind(ISSUER, subject).first<{id: string; ai_enabled_at: string | null}>();
    let user = await lookup();
    if (path === '/api/ai/enable' && method === 'POST') {
      const body = await request.json().catch(() => null) as {consent?: string} | null;
      if (body?.consent !== 'ai-auth-v1') return out({ error: 'Explicit opt-in required' }, 400);
      await db.prepare(`INSERT INTO users(id,auth_issuer,auth_subject,ai_enabled_at) VALUES (?,?,?,?)
        ON CONFLICT(auth_issuer,auth_subject) DO UPDATE SET ai_enabled_at=COALESCE(users.ai_enabled_at,excluded.ai_enabled_at)`)
        .bind(crypto.randomUUID(), ISSUER, subject, new Date().toISOString()).run();
      return out({ enabled: true });
    }
    if (path === '/api/ai/keys' && method === 'GET') {
      if (!user?.ai_enabled_at) return out({ enabled: false, keys: [] });
      const keys = await db.prepare('SELECT id,label,expires_at_ms,revoked_at_ms FROM api_keys WHERE user_id=? ORDER BY created_at_ms DESC LIMIT 100').bind(user.id).all();
      return out({ enabled: true, keys: keys.results });
    }
    if (!user?.ai_enabled_at) return out({ error: 'AI mode is not enabled' }, 403);
    if (path === '/api/ai/disable' && method === 'POST') {
      await db.batch([
        db.prepare('UPDATE users SET ai_enabled_at=NULL WHERE id=?').bind(user.id),
        db.prepare('UPDATE api_keys SET revoked_at_ms=? WHERE user_id=? AND revoked_at_ms IS NULL').bind(Date.now(),user.id)
      ]);
      return out({ enabled: false });
    }
    if (path === '/api/ai/keys' && method === 'POST') {
      const body = await request.json().catch(() => null) as {label?: unknown} | null;
      const label = typeof body?.label === 'string' ? body.label.trim() : '';
      if (!label || label.length > 60) return out({ error: 'Choose a label up to 60 characters' }, 400);
      const key = `gbd_${randomHex()}`;
      const now = Date.now();
      const created = await db.prepare(`INSERT INTO api_keys(id,user_id,label,secret_hash,created_at_ms,expires_at_ms)
        SELECT ?,id,?,?,?,? FROM users WHERE id=? AND ai_enabled_at IS NOT NULL
        AND (SELECT count(*) FROM api_keys WHERE user_id=? AND revoked_at_ms IS NULL AND expires_at_ms>?) < 10`)
        .bind(crypto.randomUUID(),label,await digest(key),now,now+LIFE_MS,user.id,user.id,now).run();
      if (created.meta.changes !== 1) return out({ error: 'Revoke an existing key or re-enable AI mode' }, 409);
      return out({ key, expires_at_ms: now+LIFE_MS }, 201);
    }
    const keyMatch = path.match(/^\/api\/ai\/keys\/([a-f0-9-]{36})$/);
    if (keyMatch && method === 'DELETE') {
      const result = await db.prepare('UPDATE api_keys SET revoked_at_ms=? WHERE id=? AND user_id=? AND revoked_at_ms IS NULL')
        .bind(Date.now(),keyMatch[1],user.id).run();
      return result.meta.changes === 1 ? out({ revoked: true }) : out({ error: 'Active key not found' },404);
    }
    return out({ error: 'Not found' }, 404);
  } catch {
    // Do not emit credential text, stored verification values, or user data.
    return out({ error: 'AI authentication temporarily unavailable' }, 503);
  }
}
