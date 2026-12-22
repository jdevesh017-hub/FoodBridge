import { useEffect, useState } from 'react';
import { getBackendProviderAsync } from '../backend/runtimeLoader';
import type { DeliveryGps } from '../backend/supabase/deliveryGps';
import { haversineKm } from '../services/volunteerService';
import { deviceFix, gpsOptions, locationError, type DeviceFix } from '../utils/deviceLocation';
import { useRefreshRevision } from './useRealtimeRefresh';

export const EXPIRY = 60000;
export const STALE = 30000;
const INTERVAL = 12000;

export function shouldPublish(previous: DeviceFix | undefined, next: DeviceFix, elapsed: number) {
  if (!previous) return true;
  if (elapsed < INTERVAL || next.timestamp <= previous.timestamp) return false;
  const metres = 1000 * haversineKm(previous.lat, previous.lng, next.lat, next.lng);
  return elapsed >= 2 * INTERVAL || metres >= Math.max(10, Math.min(50, next.accuracy / 2));
}

type Reading = DeviceFix & { received: number };
type Update = (reading?: Reading, message?: string) => void;

async function gateway() {
  const { gps } = await getBackendProviderAsync();
  if (!gps) throw new Error('GPS unavailable');
  return gps;
}

// One watch per explicit consent. A stopped watch cannot publish even if a
// delayed permission prompt, network request or one-shot GPS call completes.
export function watchDelivery(id: string, update: Update, end: (message: string) => void) {
  let closed = false;
  let watch: number | undefined;
  let timer: number | undefined;
  let consent: string | undefined;
  let gps: DeliveryGps | undefined;
  let latest: DeviceFix | undefined;
  let sent: DeviceFix | undefined;
  let sentAt = 0;
  let sending = false;
  let retryAfter = 0;
  let sampling = false;
  let unavailableSince = 0;

  let detach: (() => void) | undefined;
  async function revoke() {
    if (!consent || !gps) return;
    const token = consent;
    consent = undefined;
    await gps.request(id, 'stop', token).catch(() => {
      // Session revocation and the server deadline still apply offline.
      if (!navigator.onLine) {
        const retry = () => { void gps?.request(id, 'stop', token).catch(() => {}); };
        window.addEventListener('online', retry, { once: true, signal: AbortSignal.timeout(EXPIRY) });
      }
    });
  }

  function stop() {
    closed = true;
    if (watch !== undefined) navigator.geolocation.clearWatch(watch);
    window.clearInterval(timer);
    window.removeEventListener('online', sample);
    window.removeEventListener('pagehide', hide);
    detach?.();
    return revoke();
  }

  function leave(message = 'Sharing stopped') {
    if (closed) return;
    void stop();
    end(message);
  }

  async function publish() {
    if (closed || sending || Date.now() < retryAfter || !navigator.onLine || !latest || Date.now() - latest.timestamp > 15000 ||
        !shouldPublish(sent, latest, Date.now() - sentAt)) return;
    const fix = latest;
    sending = true;
    try {
      gps ??= await gateway();
      if (closed) return;
      detach ??= gps.onSignOut(async () => {
        await stop();
        end('Sharing stopped');
      });
      if (!consent) {
        const start = await gps.request(id, 'start');
        if (start.state !== 'started') return leave('Sharing already active. Stop it first or wait one minute.');
        consent = start.consent;
        if (closed) return revoke();
      }
      const reply = await gps.request(id, 'publish', consent, fix);
      if (closed || reply.state !== 'position') return;
      sentAt = Date.now();
      sent = fix;
      update({ ...fix, received: sentAt - reply.ageMs });
    } catch (error) {
      if (closed) return;
      const message = (error as Error).message;
      if (message === 'Connection lost') {
        retryAfter = Date.now() + INTERVAL;
        update(undefined, 'Connection lost. Retrying…');
      } else leave(message);
    } finally {
      sending = false;
    }
  }

  function accept(position: GeolocationPosition) {
    if (closed) return;
    unavailableSince = 0;
    const next = deviceFix(position);
    if (!next) return leave('GPS reading too old or inaccurate.');
    if (!latest || next.timestamp >= latest.timestamp) latest = next;
    void publish();
  }

  function failed(error: GeolocationPositionError) {
    if (closed) return;
    if (error.code === 1) return leave(locationError(error));
    // Temporary signal loss is common when changing location providers.
    unavailableSince ||= Date.now();
    if (!latest) update(undefined, 'GPS unavailable. Retrying…');
  }

  // Browsers can suppress watch callbacks while stationary. Only a fresh
  // measurement may extend the server deadline, never a cached heartbeat.
  function sample() {
    if (closed) return;
    if (unavailableSince && Date.now() - unavailableSince >= STALE) return leave(locationError());
    if (sampling || sending || Date.now() < retryAfter || !navigator.onLine) return;
    if (sentAt && Date.now() - sentAt >= EXPIRY) return leave('Sharing expired. Start again to share.');
    const queued = latest && latest !== sent && Date.now() - sentAt >= INTERVAL;
    if (latest && queued && Date.now() - latest.timestamp < 15000 && !unavailableSince) void publish();
    else if (unavailableSince || queued || !sent || Date.now() - sentAt >= 2 * INTERVAL) {
      sampling = true;
      navigator.geolocation.getCurrentPosition(pos => { sampling = false; accept(pos); }, failed, gpsOptions);
    }
  }

  const hide = () => leave();
  if (!navigator.geolocation) leave(locationError());
  else {
    watch = navigator.geolocation.watchPosition(accept, failed, gpsOptions);
    timer = window.setInterval(sample, 2000);
    window.addEventListener('online', sample);
    window.addEventListener('pagehide', hide);
  }
  return () => { void stop(); };
}

export function useDeliveryGps(id: string | undefined, volunteer: boolean) {
  const revision = useRefreshRevision('gps');
  const account = useRefreshRevision('account');
  const [sharing, setSharing] = useState(false);
  const [reading, setReading] = useState<Reading>();
  const [message, setMessage] = useState('');
  const [online, setOnline] = useState(navigator.onLine);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  function update(value?: Reading, note = '') {
    setReading(value);
    setMessage(note);
    setStale(!!value && Date.now() - value.received >= STALE);
  }

  useEffect(() => {
    if (!reading) return;
    const age = Date.now() - reading.received;
    const warn = setTimeout(() => setStale(true), STALE - age);
    const expire = setTimeout(() => {
      setSharing(false);
      update(undefined, 'Location expired');
    }, EXPIRY - age);
    return () => { clearTimeout(warn); clearTimeout(expire); };
  }, [reading]);

  useEffect(() => {
    if (!id || !volunteer || !sharing) return;
    return watchDelivery(id, update, note => {
      setSharing(false);
      update(undefined, note);
    });
  }, [id, volunteer, sharing]);

  useEffect(() => {
    if (!id || volunteer || !online) return;
    let closed = false;
    const started = Date.now();
    void gateway().then(gps => gps.request(id, 'read')).then(reply => {
      if (closed) return;
      if (reply.state !== 'position') return update();
      const received = started - reply.ageMs;
      if (Date.now() - received >= EXPIRY) return update(undefined, 'Location expired');
      update({ lat: reply.lat, lng: reply.lng, accuracy: reply.accuracy,
        timestamp: Date.parse(reply.measuredAt), received });
    }).catch(() => { if (!closed) update(undefined, 'Location unavailable'); });
    return () => { closed = true; };
  }, [id, volunteer, revision, account, online]);

  const status = !online ? 'Offline' : message || (reading ? stale ? 'Stale' : 'Live' : sharing ? 'Locating…' : 'Sharing stopped');
  return {
    reading, sharing, status, online,
    toggle: () => { update(); setSharing(!sharing); },
  };
}
