import { useEffect, useRef, useState } from 'react';
import { useLang } from '@/context/LangContext';

type KeyRecord = { id: string; label: string; expires_at_ms: number; revoked_at_ms: number | null };
type GoogleIdentity = {
  initialize(options: { client_id: string; nonce: string; auto_select: boolean;
    callback(response: { credential?: string }): void }): void;
  renderButton(element: HTMLElement, options: { theme: string; text: string }): void;
};

const copy = {
  en: {
    title: 'AI connections', explain: 'Sign in with Google to manage your GB Driver keys. This does not connect Google Drive or upload your driving history.',
    consent: 'I want to enable the AI connection and allow GB Driver to store my Google account identifier and key records on Cloudflare.',
    enable: 'Enable AI connection', disable: 'Disable AI connection and revoke all keys',
    confirm: 'Disable this connection and revoke all keys now? This does not delete cloud records.',
    keyName: 'Key name', generate: 'Generate Token', revoke: 'Revoke', expires: 'Expires',
    revoked: 'Revoked', expired: 'Expired', privacy: 'Privacy policy', signout: 'Sign out of AI settings',
    oneTime: 'Copy this token now. It is shown only once. Enter it in a trusted MCP connection form, not in chat.',
    copy: 'Copy token', copied: 'Copied', hide: 'Hide token', error: 'Unable to complete this action. Sign in again and retry.',
    phase: 'Connection test only. This version does not read or write driving records through MCP.',
  },
  th: {
    title: 'การเชื่อมต่อ AI', explain: 'ยืนยันบัญชี Google เพื่อจัดการคีย์ของ GB Driver ขั้นตอนนี้ไม่เชื่อม Google Drive และไม่อัปโหลดประวัติการขับ',
    consent: 'เปิดการเชื่อมต่อ AI และให้ GB Driver เก็บรหัสอ้างอิงบัญชี Google กับข้อมูลคีย์บน Cloudflare',
    enable: 'เปิดการเชื่อมต่อ AI', disable: 'ปิดการเชื่อมต่อ AI และเพิกถอนทุกคีย์',
    confirm: 'ปิดการเชื่อมต่อและเพิกถอนทุกคีย์ตอนนี้หรือไม่? ขั้นตอนนี้ไม่ลบข้อมูลบนคลาวด์',
    keyName: 'ชื่อคีย์', generate: 'สร้าง Token', revoke: 'เพิกถอน', expires: 'หมดอายุ',
    revoked: 'เพิกถอนแล้ว', expired: 'หมดอายุแล้ว', privacy: 'นโยบายความเป็นส่วนตัว', signout: 'ออกจากหน้าจัดการ AI',
    oneTime: 'คัดลอก Token ตอนนี้ ระบบจะแสดงเพียงครั้งเดียว ให้วางในช่องยืนยันตัวตนของ MCP ที่เชื่อถือได้ ไม่ใช่ในแชท',
    copy: 'คัดลอก Token', copied: 'คัดลอกแล้ว', hide: 'ซ่อน Token', error: 'ทำรายการไม่ได้ กรุณายืนยันตัวตนใหม่แล้วลองอีกครั้ง',
    phase: 'สำหรับทดสอบการเชื่อมต่อเท่านั้น รุ่นนี้ยังไม่อ่านหรือเขียนข้อมูลการขับผ่าน MCP',
  },
} as const;

function loadIdentity(): Promise<GoogleIdentity> {
  return new Promise((resolve, reject) => {
    const get = () => (window as unknown as {google?:{accounts?:{id?:GoogleIdentity}}}).google?.accounts?.id;
    const loaded = get();
    if (loaded) { resolve(loaded); return; }
    const existing = document.querySelector<HTMLScriptElement>('script[src="https://accounts.google.com/gsi/client"]');
    const script = existing ?? document.createElement('script');
    const timer = window.setTimeout(reject, 8_000);
    script.addEventListener('load', () => {
      window.clearTimeout(timer);
      const id = get();
      if (id) resolve(id); else reject();
    }, { once: true });
    script.addEventListener('error', () => { window.clearTimeout(timer); reject(); }, { once: true });
    if (!existing) { script.src = 'https://accounts.google.com/gsi/client'; script.async = true; document.head.appendChild(script); }
  });
}

export default function AiConnections() {
  const { lang } = useLang();
  const t = copy[lang];
  const signIn = useRef<HTMLDivElement>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [idToken, setIdToken] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [keys, setKeys] = useState<KeyRecord[]>([]);
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [label, setLabel] = useState('');
  const [newToken, setNewToken] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch('/api/ai/config').then(r => r.ok && r.json()).then(data => { if (alive && data?.clientId) setClientId(data.clientId); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (!clientId || idToken) return;
    let alive = true;
    Promise.all([loadIdentity(), fetch('/api/ai/nonce').then(r => r.json())]).then(([identity, challenge]) => {
      if (!alive || !signIn.current || !challenge?.nonce) return;
      identity.initialize({ client_id: clientId, nonce: challenge.nonce, auto_select: false, callback: response => {
        if (alive && response.credential) { setError(false); setIdToken(response.credential); }
      } });
      signIn.current.replaceChildren();
      identity.renderButton(signIn.current, { theme: 'outline', text: 'signin_with' });
    }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [clientId, idToken]);

  useEffect(() => {
    if (!idToken) return;
    let alive = true;
    fetch('/api/ai/keys', { headers: { Authorization: `Bearer ${idToken}` } }).then(async r => {
      if (!r.ok) throw new Error();
      const state = await r.json();
      if (alive) { setEnabled(state.enabled); setKeys(state.keys); }
    }).catch(() => { if (alive) setError(true); });
    return () => { alive = false; };
  }, [idToken]);

  async function action(path: string, method = 'POST', payload?: unknown) {
    setBusy(true); setError(false); setCopied(false);
    try {
      const headers = { Authorization: `Bearer ${idToken}`, 'Content-Type':'application/json' };
      const r = await fetch(path, { method, headers, ...(payload ? {body: JSON.stringify(payload)} : {}) });
      if (!r.ok) throw new Error();
      const result = await r.json();
      if (result.key) { setNewToken(result.key); setLabel(''); }
      if (result.enabled === false) { setNewToken(''); setAccepted(false); }
      const state = await fetch('/api/ai/keys', { headers });
      if (!state.ok) throw new Error();
      const records = await state.json();
      setEnabled(records.enabled); setKeys(records.keys);
    } catch { setError(true); }
    finally { setBusy(false); }
  }

  if (!clientId) return null;
  const btn = 'border border-primary/40 bg-primary/10 rounded-xl px-3 py-2 font-semibold text-sm disabled:opacity-50';

  return <section className="bg-card/70 border border-white/5 rounded-3xl p-5 space-y-3">
    <h3 className="font-bold">{t.title}</h3>
    <p className="text-xs text-muted-foreground">{t.phase}</p>
    <a className="text-sm underline" href="/privacy" target="_blank" rel="noreferrer">{t.privacy}</a>
    {!idToken ? <>
      <p className="text-sm">{t.explain}</p><div ref={signIn} />
    </> : <>
      <button type="button" className={btn} disabled={busy} onClick={() => {
        setNewToken(''); setKeys([]); setEnabled(false); setAccepted(false); setError(false); setIdToken('');
      }}>{t.signout}</button>
      {!enabled ? <>
        <label className="flex gap-2 text-sm"><input type="checkbox" checked={accepted} onChange={e => setAccepted(e.target.checked)} />{t.consent}</label>
        <button type="button" className={btn} disabled={!accepted || busy}
          onClick={() => void action('/api/ai/enable','POST',{consent:'ai-auth-v1'})}>{t.enable}</button>
      </> : <>
        <button type="button" className={btn} disabled={busy}
          onClick={() => { if (window.confirm(t.confirm)) void action('/api/ai/disable'); }}>{t.disable}</button>
        <label className="block text-sm">{t.keyName}
          <input className="block w-full p-2 bg-secondary rounded-xl" value={label} maxLength={60} onChange={e => setLabel(e.target.value)} />
        </label>
        <button type="button" className={btn} disabled={busy || !label.trim()}
          onClick={() => void action('/api/ai/keys','POST',{label})}>{t.generate}</button>
        {newToken && <div className="space-y-2">
          <p className="text-sm">{t.oneTime}</p>
          <input type="password" aria-label="Token" readOnly value={newToken} className="w-full p-2 bg-secondary rounded-xl" />
          <button type="button" className={btn} onClick={() => { navigator.clipboard.writeText(newToken)
            .then(() => setCopied(true)).catch(() => setError(true)); }}>{copied ? t.copied : t.copy}</button>{' '}
          <button type="button" className={btn} onClick={() => setNewToken('')}>{t.hide}</button>
        </div>}
        <ul className="space-y-2">{keys.map(key => <li key={key.id} className="flex items-center justify-between gap-2 text-sm">
          <span className="break-all">{key.label} · {key.revoked_at_ms ? t.revoked : key.expires_at_ms <= Date.now() ? t.expired :
            `${t.expires} ${new Date(key.expires_at_ms).toLocaleDateString(lang === 'th' ? 'th-TH' : 'en')}`}</span>
          {!key.revoked_at_ms && key.expires_at_ms > Date.now() &&
            <button type="button" className={btn} disabled={busy} onClick={() => void action(`/api/ai/keys/${key.id}`,'DELETE')}>{t.revoke}</button>}
        </li>)}</ul>
      </>}
    </>}
    {error && <p role="alert" className="text-sm text-destructive">{t.error}</p>}
  </section>;
}
