'use client';
// Alerts on this device: turn them on (the browser asks first) or off, and send a test. On an
// iPhone or iPad they only work once the site is on the Home Screen and opened from its icon
// (iOS 16.4 or later), so the steps to get there show instead of a button that can't work.
import { BellOff, BellRing, Send, Share, Smartphone, SquarePlus } from 'lucide-react';
import { useEffect, useState, useTransition, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { Notice } from '@/components/ui/Notice';
import { addDeviceAction, removeDeviceAction, testDeviceAction } from './actions';
import { iosPushState } from './ios-push';

type State = 'checking' | 'unsupported' | 'ios-home' | 'ios-update' | 'ios-in-app' | 'blocked' | 'off' | 'on';

function keyBytes(b64: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Was this subscription made with the platform's current key? (Unknown counts as yes.) */
function sameKey(sub: PushSubscription, publicKey: string): boolean {
  const k = sub.options?.applicationServerKey;
  if (!k) return true;
  const a = new Uint8Array(k);
  const b = keyBytes(publicKey);
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export function DeviceAlerts({ publicKey, endpoints }: { publicKey: string; endpoints: string[] }) {
  const [state, setState] = useState<State>('checking');
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [pending, start] = useTransition();
  const known = endpoints.join('\n');

  useEffect(() => {
    let gone = false;
    (async () => {
      const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
      const hasPush = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
      const ios = iosPushState({ ua: navigator.userAgent, touchPoints: navigator.maxTouchPoints, standalone, hasPush });
      let next: State;
      let ep: string | null = null;
      if (ios === 'home-screen') next = 'ios-home';
      else if (ios === 'update') next = 'ios-update';
      else if (ios === 'in-app') next = 'ios-in-app';
      else if (!hasPush) next = 'unsupported';
      else if (Notification.permission === 'denied') next = 'blocked';
      else {
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        const sub = await reg.pushManager.getSubscription();
        if (sub && known.split('\n').includes(sub.endpoint) && sameKey(sub, publicKey)) {
          next = 'on';
          ep = sub.endpoint;
        } else next = 'off';
      }
      if (!gone) {
        setState(next);
        setEndpoint(ep);
      }
    })().catch(() => !gone && setState('unsupported'));
    return () => {
      gone = true;
    };
  }, [known, publicKey]);

  const turnOn = () => {
    setMsg(null);
    // asked straight from the tap: browsers only show the question then
    const asking = Notification.requestPermission();
    start(async () => {
      try {
        const perm = await asking;
        if (perm !== 'granted') {
          setState(perm === 'denied' ? 'blocked' : 'off');
          return;
        }
        const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        await navigator.serviceWorker.ready;
        let sub = await reg.pushManager.getSubscription();
        if (sub && !sameKey(sub, publicKey)) {
          await sub.unsubscribe();
          sub = null;
        }
        sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
        const r = await addDeviceAction(sub.toJSON());
        if (!r.ok) {
          setMsg({ tone: 'danger', text: r.error || 'That didn’t work. Try again.' });
          return;
        }
        setEndpoint(sub.endpoint);
        setState('on');
        setMsg({ tone: 'success', text: 'Alerts are on for this device.' });
      } catch {
        setMsg({ tone: 'danger', text: 'This browser wouldn’t turn alerts on. Try again, or try another browser.' });
      }
    });
  };

  const turnOff = () => {
    setMsg(null);
    start(async () => {
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = await reg?.pushManager.getSubscription();
      const ep = sub?.endpoint ?? endpoint;
      await sub?.unsubscribe().catch(() => false);
      if (ep) await removeDeviceAction({ endpoint: ep });
      setEndpoint(null);
      setState('off');
      setMsg({ tone: 'success', text: 'Alerts are off for this device.' });
    });
  };

  const test = () => {
    setMsg(null);
    start(async () => {
      const r = await testDeviceAction({ endpoint });
      setMsg(r.ok ? { tone: 'success', text: 'Sent. It should show in a few seconds.' } : { tone: 'danger', text: r.error || 'That didn’t work.' });
    });
  };

  return (
    <div className="space-y-3">
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {state === 'checking' && <p className="text-sm text-slate-500">Checking this device…</p>}
      {state === 'unsupported' && <p className="text-sm text-slate-600">This browser can’t show alerts. Chrome, Edge, Firefox and Safari can.</p>}
      {state === 'ios-home' && <HomeScreenSteps />}
      {state === 'ios-update' && (
        <IosNote>
          Alerts from websites need iOS 16.4 or later. Update your iPhone or iPad in Settings, under General, then Software Update, and come back to this page.
        </IosNote>
      )}
      {state === 'ios-in-app' && (
        <IosNote>
          This page is open inside another app, which can’t show alerts. Open it in Safari (tap the menu, then <strong>Open in Safari</strong> or <strong>Open in browser</strong>) and follow the steps there.
        </IosNote>
      )}
      {state === 'blocked' && (
        <p className="text-sm text-slate-600">Alerts are blocked for this site in your browser’s settings. Allow notifications there, then reload this page.</p>
      )}
      {state === 'off' && (
        <Button onClick={turnOn} disabled={pending} icon={<BellRing className="size-4" aria-hidden />}>{pending ? 'Turning on…' : 'Turn on alerts for this device'}</Button>
      )}
      {state === 'on' && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-2 text-sm font-semibold text-emerald-700">Alerts are on for this device.</p>
          <Button variant="secondary" size="sm" onClick={test} disabled={pending} icon={<Send className="size-4" aria-hidden />}>Send a test</Button>
          <Button variant="ghost" size="sm" onClick={turnOff} disabled={pending} icon={<BellOff className="size-4" aria-hidden />}>Turn off</Button>
        </div>
      )}
    </div>
  );
}

function IosNote({ children }: { children: ReactNode }) {
  return (
    <div className="flex items-start gap-3 rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-700">
      <Smartphone className="mt-0.5 size-5 shrink-0 text-slate-400" aria-hidden />
      <p>{children}</p>
    </div>
  );
}

/** On an iPhone or iPad: put the site on the Home Screen, open it from there, then turn alerts on. */
function HomeScreenSteps() {
  const step = 'flex size-6 shrink-0 items-center justify-center rounded-full bg-brand text-xs font-bold text-brand-contrast';
  const icon = 'mx-0.5 inline size-4 -translate-y-px align-middle text-brand';
  return (
    <section aria-labelledby="ios-steps-title" className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">
      <h3 id="ios-steps-title" className="flex items-center gap-2 font-semibold text-slate-900">
        <Smartphone className="size-4 text-slate-500" aria-hidden /> Alerts on your iPhone or iPad
      </h3>
      <p className="mt-1">They work once this site is on your Home Screen. It takes a minute:</p>
      <ol className="mt-3 space-y-2.5">
        <li className="flex gap-3">
          <span className={step} aria-hidden>1</span>
          <span>Tap the Share button<Share className={icon} aria-hidden /> (at the bottom of the screen in Safari, at the top on an iPad).</span>
        </li>
        <li className="flex gap-3">
          <span className={step} aria-hidden>2</span>
          <span>Scroll down, tap <strong>Add to Home Screen</strong><SquarePlus className={icon} aria-hidden />, then <strong>Add</strong>.</span>
        </li>
        <li className="flex gap-3">
          <span className={step} aria-hidden>3</span>
          <span>Open the site from its new icon on your Home Screen, and sign in.</span>
        </li>
        <li className="flex gap-3">
          <span className={step} aria-hidden>4</span>
          <span>Go to <strong>Following &amp; alerts</strong> in your account and tap <strong>Turn on alerts for this device</strong>.</span>
        </li>
      </ol>
      <p className="mt-3 text-xs text-slate-500">Needs iOS 16.4 or later. Don’t see Add to Home Screen? Open this page in Safari first.</p>
    </section>
  );
}
