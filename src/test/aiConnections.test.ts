// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const verifyGoogle = vi.hoisted(() => vi.fn());
vi.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: verifyGoogle }));
import { handleAiAuth } from '../../worker/ai-auth';
import mcpWorker from '../../mcp-worker/index';

let db: DatabaseSync, env: Parameters<typeof handleAiAuth>[1], nonce: string;
const origin = 'https://gb-driver.com';
beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const path of ['0001_ai_schema.sql','0002_api_keys.sql']) {
    db.exec(readFileSync(new URL(`../../worker/migrations/ai/${path}`, import.meta.url),'utf8'));
  }
  const adapt = (sql: string, values: string[] = []) => ({
    bind: (...args: string[]) => adapt(sql,args),
    first: async () => db.prepare(sql).get(...values) ?? null,
    all: async () => ({results: db.prepare(sql).all(...values)}),
    run: async () => ({meta:db.prepare(sql).run(...values)}),
  });
  env = { AI_AUTH_ENABLED:'true', GOOGLE_SIGN_IN_CLIENT_ID:'test-client', AI_DB:{
    prepare:adapt, batch:async (statements:{run:()=>Promise<unknown>}[])=>Promise.all(statements.map(s=>s.run())),
  } as unknown as NonNullable<Parameters<typeof handleAiAuth>[1]['AI_DB']> };
  nonce = (await (await call('/nonce')).json()).nonce;
  verifyGoogle.mockImplementation(async (token: string) => {
    if (!['owner','other'].includes(token)) throw new Error('bad credential');
    return { payload: {sub:token,nonce} };
  });
});
afterEach(() => { db.close(); verifyGoogle.mockReset(); });
function call(path:string, opt: { token?:string; method?:string; body?:unknown; requestOrigin?:string } = {}) {
  return handleAiAuth(new Request(`${origin}/api/ai${path}`,{
    method:opt.method,
    headers:{ Origin:opt.requestOrigin??origin, ...(nonce ? {Cookie:`__Host-gb-ai-nonce=${nonce}`} : {}),
      ...(opt.token ? {Authorization:`Bearer ${opt.token}`} : {}), 'Content-Type':'application/json' },
    ...(opt.body ? {body:JSON.stringify(opt.body)} : {}),
  }),env);
}

it('won’t let a Guest or an account without opt-in create a key', async () => {
  expect((await call('/keys',{method:'POST',body:{label:'test'}})).status).toBe(401);
  expect((await call('/keys',{method:'POST',token:'owner',body:{label:'test'}})).status).toBe(403);
  expect((await call('/enable',{method:'POST',token:'owner',body:{consent:'ai-auth-v1'},requestOrigin:'https://untrusted.example'})).status).toBe(403);
  expect((await call('/enable',{method:'POST',token:'owner'})).status).toBe(400);
});
it('scopes keys to their owner, stores no plaintext, and immediately rejects revoked keys', async () => {
  for(const token of ['owner','other']) expect((await call('/enable',{method:'POST',token,body:{consent:'ai-auth-v1'}})).ok).toBe(true);
  const r=await call('/keys',{method:'POST',token:'owner',body:{label:'Test'}});
  expect(r.status).toBe(201);
  expect(r.headers.get('Cache-Control')).toBe('no-store');
  const {key}=await r.json();
  expect(key).toMatch(/^gbd_[a-f0-9]{64}$/);
  const ownerKeys=(await (await call('/keys',{token:'owner'})).json()).keys;
  const otherKeys=(await (await call('/keys',{token:'other'})).json()).keys;
  expect(otherKeys).toEqual([]);
  expect(JSON.stringify(ownerKeys)).not.toContain(key);
  expect(db.prepare('SELECT secret_hash FROM api_keys').get()?.secret_hash).not.toBe(key);
  expect((await call('/keys/'+ownerKeys[0].id,{method:'DELETE',token:'other'})).status).toBe(404);
  expect((await call('/mcp/verify',{token:key})).status).toBe(200);
  expect((await call('/keys/'+ownerKeys[0].id,{method:'DELETE',token:'owner'})).status).toBe(200);
  expect((await call('/mcp/verify',{token:key})).status).toBe(401);
});
it('does not expose driving actions on the MCP server', async () => {
  const binding={fetch:vi.fn(async () => Response.json({connected:true}))};
  const env={GB_DRIVER:binding as unknown as Fetcher};
  const invoke=(token?:string)=>mcpWorker.fetch(new Request('https://mcp.example/mcp',{
    method:'POST',headers:{Accept:'application/json, text/event-stream','Content-Type':'application/json',
      ...(token?{Authorization:`Bearer ${token}`}:{})},
    body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'}),
  }),env);
  expect((await invoke()).status).toBe(401);
  expect(binding.fetch).not.toHaveBeenCalled();
  const r=await invoke('gbd_'+'a'.repeat(64));
  expect(r.status).toBe(200);
  expect((await r.json()).result.tools.map((t:{name:string})=>t.name)).toEqual(['connection_status']);
});
