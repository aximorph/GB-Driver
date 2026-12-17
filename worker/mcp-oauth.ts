import type { AiEnv } from './ai-auth';

export const AI_ISSUER = 'https://gb-driver.com';
export const MCP_RESOURCE = 'https://gb-driver-mcp.kotamaka.workers.dev/mcp';
const BASE = '/api/ai/oauth';
const COOKIE = '__Host-gb-mcp-csrf';
const SCOPE = 'gbd:connection';
const chars = /^[A-Za-z0-9_~-]+$/;
const safeHeaders = { 'Cache-Control': 'no-store', 'Referrer-Policy':'no-referrer' };

export async function keyHash(value: string) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),
    b=>b.toString(16).padStart(2,'0')).join('');
}
function random() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
}
const b64url = (s:string) => btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const decode = (s:string) => atob(s.replace(/-/g,'+').replace(/_/g,'/'));
const challengeFor = async (s:string) => b64url(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(s)))));
const json = (v:unknown,status=200) => Response.json(v,{status,headers:safeHeaders});
const fail = (error:string,status=400) => {
  const timestamp = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().replace('Z', '+07:00');
  return json({error,timestamp},status);
};
const escape = (s:string) => s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]!);
const isCallback = (s:unknown): s is string => typeof s==='string' &&
  /^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9_-]{1,160})$/.test(s);

function redirectsFor(clientId:string): string[] {
  if (!clientId.startsWith('gbdc_') || clientId.length>1024) return [];
  try {
    const s=decode(clientId.slice(5));
    if (clientId!=='gbdc_'+b64url(s)) return [];
    const xs=JSON.parse(s);
    return Array.isArray(xs)&&xs.length>0&&xs.length<=2&&xs.every(isCallback) ? xs : [];
  } catch { return []; }
}
const paramsOk = (p:URLSearchParams) => {
  const cid=p.get('client_id')??'', red=p.get('redirect_uri')??'', challenge=p.get('code_challenge')??'';
  return redirectsFor(cid).includes(red) && p.get('response_type')==='code' &&
    p.get('code_challenge_method')==='S256' && /^[\w-]{43}$/.test(challenge) &&
    (p.get('state')??'').length<=1024 &&
    (!p.has('scope')||p.get('scope')===SCOPE) &&
    (!p.has('resource')||p.get('resource')===MCP_RESOURCE);
};
async function smallBody(request:Request) {
  const reader=request.body?.getReader();
  if (!reader) return '';
  let size=0;
  const decoder=new TextDecoder();
  let result='';
  try {
    while(true){
      const {done,value}=await reader.read();
      if(done)return result+decoder.decode();
      size+=value.length;
      if(size>8192){void reader.cancel().catch(()=>{});throw new Error('Body too large');}
      result+=decoder.decode(value,{stream:true});
    }
  } finally { reader.releaseLock(); }
}

export async function handleMcpOauth(request:Request, env:AiEnv):Promise<Response> {
  const db=env.AI_DB;
  const url=new URL(request.url), path=url.pathname, method=request.method;
  if (env.AI_AUTH_ENABLED!=='true' || !db || url.origin!==AI_ISSUER) return fail('not_found',404);
  if (path==='/.well-known/oauth-authorization-server' && method==='GET') return json({
    issuer:AI_ISSUER, authorization_endpoint:AI_ISSUER+BASE+'/authorize', token_endpoint:AI_ISSUER+BASE+'/token',
    registration_endpoint:AI_ISSUER+BASE+'/register', response_types_supported:['code'],
    grant_types_supported:['authorization_code'], code_challenge_methods_supported:['S256'],
    token_endpoint_auth_methods_supported:['none'], scopes_supported:[SCOPE],
  });
  try{
    if(path===BASE+'/register'&&method==='POST'){
      const input=JSON.parse(await smallBody(request));
      const redirects=input?.redirect_uris;
      if(!Array.isArray(redirects)||redirects.length<1||redirects.length>2||!redirects.every(isCallback))return fail('invalid_redirect_uri');
      if(input.token_endpoint_auth_method&&input.token_endpoint_auth_method!=='none')return fail('invalid_client_metadata');
      return json({client_id:'gbdc_'+b64url(JSON.stringify(redirects)),redirect_uris:redirects,client_name:'ChatGPT',
        token_endpoint_auth_method:'none',grant_types:['authorization_code'],response_types:['code']},201);
    }
    if (path===BASE+'/authorize'&&(method==='GET'||method==='POST')){
      if(method==='POST'&&request.headers.get('Origin')!==AI_ISSUER)return fail('invalid_request',403);
      const p=method==='GET'?url.searchParams:new URLSearchParams(await smallBody(request));
      if(!paramsOk(p))return fail('invalid_request');
      const redirect=p.get('redirect_uri')!, client=p.get('client_id')!, proof=p.get('code_challenge')!;
      if(method==='GET'){
        const csrf=random();
        const fields=['client_id','redirect_uri','response_type','code_challenge','code_challenge_method','state','scope','resource']
          .filter(k=>p.has(k)).map(k=>`<input type="hidden" name="${k}" value="${escape(p.get(k)!)}">`).join('');
        return new Response(`<!doctype html><html lang="th"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>เชื่อมต่อ GB Driver</title><body style="font:16px system-ui;max-width:500px;margin:3rem auto;padding:20px"><h1>เชื่อมต่อ GB Driver กับ ChatGPT</h1><p>อนุญาตให้ ChatGPT ทดสอบการเชื่อมต่อเท่านั้น ยังอ่านหรือบันทึกข้อมูลการขับไม่ได้</p><p>สร้าง Token ใน <a href="/profile" target="_blank" rel="noopener noreferrer">หน้าตั้งค่า GB Driver</a> แล้วนำมาวางที่นี่ ไม่ส่งในแชท</p><form method="post" action="${BASE}/authorize">${fields}<input type="hidden" name="csrf" value="${csrf}"><label>GB Driver Token <input name="profile_token" type="password" maxlength="68" autocomplete="off" required></label><p><button type="submit">อนุญาตการเชื่อมต่อ</button></p></form><p><a href="/privacy">นโยบายความเป็นส่วนตัว</a></p></body></html>`,{headers:{
          // Preserve Origin on the same-origin form POST, without leaking a referrer to ChatGPT.
          ...safeHeaders,'Referrer-Policy':'same-origin','Content-Type':'text/html; charset=utf-8',
          // Chromium can apply form-action to the redirect as well as the POST.
          // The callback was validated against the ChatGPT allowlist by paramsOk above.
          'Content-Security-Policy':`default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${redirect}; base-uri 'none'; frame-ancestors 'none'`,
          'Set-Cookie':`${COOKIE}=${csrf}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=600`,
        }});
      }
      const cookie=request.headers.get('Cookie')?.match(/(?:^|;\s*)__Host-gb-mcp-csrf=([a-f0-9]{64})(?:;|$)/)?.[1];
      if(!cookie||cookie!==p.get('csrf'))return fail('invalid_request',403);
      const key=p.get('profile_token')??'';
      if(!/^gbd_[a-f0-9]{64}$/.test(key))return fail('invalid_credentials',401);
      const now=Date.now(), code='gbc_'+random();
      const source=await db.prepare('SELECT k.id FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.secret_hash=? AND k.revoked_at_ms IS NULL AND k.expires_at_ms>? AND u.ai_enabled_at IS NOT NULL')
        .bind(await keyHash(key),now).first<{id:string}>();
      if(!source)return fail('invalid_credentials',401);
      await db.prepare("INSERT INTO mcp_oauth_grants(secret_hash,kind,key_id,client_id,callback_url,pkce_challenge,expires_at_ms) VALUES (?,'code',?,?,?,?,?)")
        .bind(await keyHash(code),source.id,client,redirect,proof,now+120_000).run();
      const target=new URL(redirect);
      target.searchParams.set('code',code);
      if(p.has('state'))target.searchParams.set('state',p.get('state')!);
      return new Response(null,{status:303,headers:{...safeHeaders,Location:target.href,
        'Set-Cookie':`${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`}});
    }
    if(path===BASE+'/token'&&method==='POST'){
      const p=new URLSearchParams(await smallBody(request));
      const redirect=p.get('redirect_uri')??'',client=p.get('client_id')??'',code=p.get('code')??'',verifier=p.get('code_verifier')??'';
      if(p.get('grant_type')!=='authorization_code'||!redirectsFor(client).includes(redirect)||
        !/^gbc_[a-f0-9]{64}$/.test(code)||verifier.length<43||verifier.length>128||!chars.test(verifier.replace(/\./g,'_'))||
        (p.has('resource')&&p.get('resource')!==MCP_RESOURCE))return fail('invalid_grant');
      const now=Date.now(), codeHash=await keyHash(code), proof=await challengeFor(verifier);
      const rec=await db.prepare(`SELECT g.key_id,k.expires_at_ms AS key_exp FROM mcp_oauth_grants g
        JOIN api_keys k ON k.id=g.key_id JOIN users u ON u.id=k.user_id
        WHERE g.secret_hash=? AND g.kind='code' AND g.client_id=? AND g.callback_url=? AND g.pkce_challenge=?
        AND g.used_at_ms IS NULL AND g.expires_at_ms>? AND k.revoked_at_ms IS NULL AND k.expires_at_ms>? AND u.ai_enabled_at IS NOT NULL`)
        .bind(codeHash,client,redirect,proof,now,now).first<{key_id:string;key_exp:number}>();
      if(!rec)return fail('invalid_grant');
      const used=await db.prepare("UPDATE mcp_oauth_grants SET used_at_ms=? WHERE secret_hash=? AND used_at_ms IS NULL AND expires_at_ms>?")
        .bind(now,codeHash,now).run();
      if(used.meta.changes!==1)return fail('invalid_grant');
      const access='gbo_'+random(), expiry=Math.min(rec.key_exp,now+3_600_000);
      await db.prepare("INSERT INTO mcp_oauth_grants(secret_hash,kind,key_id,client_id,callback_url,pkce_challenge,expires_at_ms) VALUES (?,'access',?,?,?,?,?)")
        .bind(await keyHash(access),rec.key_id,client,redirect,proof,expiry).run();
      return json({access_token:access,token_type:'Bearer',expires_in:Math.floor((expiry-now)/1000),scope:SCOPE});
    }
    return fail('not_found',404);
  }catch{return fail('temporarily_unavailable',503);}
}
