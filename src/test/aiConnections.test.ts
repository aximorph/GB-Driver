// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const verifyGoogle = vi.hoisted(() => vi.fn());
vi.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: verifyGoogle }));
import { handleAiAuth } from '../../worker/ai-auth';
import mcpWorker from '../../mcp-worker/index';
import { handleMcpOauth, MCP_RESOURCE } from '../../worker/mcp-oauth';
import { createHash } from 'node:crypto';

let db: DatabaseSync, env: Parameters<typeof handleAiAuth>[1], nonce: string;
const origin = 'https://gb-driver.com';
beforeEach(async () => {
  db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for (const path of ['0001_ai_schema.sql','0002_api_keys.sql','0003_mcp_oauth.sql']) {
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

it('exchanges a Profile key through OAuth with PKCE and revokes derived access', async () => {
  const post = (path: string, body: string, headers: Record<string,string> = {}) =>
    handleMcpOauth(new Request(origin+path,{method:'POST',body,headers}),env);
  const base='/api/ai/oauth';
  const redirect='https://chatgpt.com/connector/oauth/test-callback';
  const register=await post(base+'/register',JSON.stringify({redirect_uris:[redirect]}));
  expect(register.status).toBe(201);
  expect((await post(base+'/register',JSON.stringify({redirect_uris:['https://example.com/oauth']}))).status).toBe(400);
  const {client_id}=await register.json();
  await call('/enable',{method:'POST',token:'owner',body:{consent:'ai-auth-v1'}});
  const {key}=await (await call('/keys',{method:'POST',token:'owner',body:{label:'Test'}})).json();
  const keyId=(await (await call('/keys',{token:'owner'})).json()).keys[0].id;
  const verifier='v'.repeat(56);
  const p=new URLSearchParams({client_id,redirect_uri:redirect,response_type:'code',code_challenge_method:'S256',
    code_challenge:createHash('sha256').update(verifier).digest('base64url'),state:'test',
    scope:'gbd:connection',resource:MCP_RESOURCE});
  const prompt=await handleMcpOauth(new Request(origin+base+'/authorize?'+p),env);
  expect(await prompt.text()).toContain('GB Driver Token');
  const cookie=prompt.headers.get('Set-Cookie')!.split(';')[0];
  p.set('csrf',cookie.split('=')[1]);
  p.set('profile_token',key);
  expect((await post(base+'/authorize',p.toString(),{Origin:'https://untrusted.example',Cookie:cookie})).status).toBe(403);
  const ok=await post(base+'/authorize',p.toString(),{Origin:origin,Cookie:cookie});
  expect(ok.status).toBe(303);
  const callback=new URL(ok.headers.get('Location')!);
  expect(callback.searchParams.get('state')).toBe('test');
  const data=new URLSearchParams({grant_type:'authorization_code',client_id,redirect_uri:redirect,
    code:callback.searchParams.get('code')!,code_verifier:'w'.repeat(56),resource:MCP_RESOURCE});
  expect((await post(base+'/token',data.toString())).status).toBe(400);
  data.set('code_verifier',verifier);
  const exchanged=await post(base+'/token',data.toString());
  expect(exchanged.status).toBe(200);
  const {access_token}=await exchanged.json();
  expect((await post(base+'/token',data.toString())).status).toBe(400);
  expect((await call('/mcp/verify',{token:access_token})).status).toBe(200);
  expect((await call('/keys/'+keyId,{method:'DELETE',token:'owner'})).status).toBe(200);
  expect((await call('/mcp/verify',{token:access_token})).status).toBe(401);
});
