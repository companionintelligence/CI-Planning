import { Browser } from '@capacitor/browser';
import { isCapacitorShell, isNativeShell } from './server-config.js';

const PENDING_KEY = 'ci-planning.native-connector';
const CALLBACK_SCHEME = 'com.companionintelligence.planning:';
type Provider = 'google' | 'memory';

export async function openNativeAuthUrl(url: string): Promise<void> {
  if (isCapacitorShell()) {
    await Browser.open({ url, presentationStyle: 'popover' });
  } else {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  }
}

export async function beginNativeConnector(url: string, provider: Provider): Promise<void> {
  if (!isNativeShell()) { window.location.href = url; return; }
  const state = new URL(url).searchParams.get('state');
  if (!state?.startsWith('n_')) throw new Error('Native connection was not initialized');
  localStorage.setItem(PENDING_KEY, JSON.stringify({ provider, state, expiresAt: Date.now() + 10 * 60_000 }));
  try { await openNativeAuthUrl(url); }
  catch (error) { localStorage.removeItem(PENDING_KEY); throw error; }
}

export async function handleNativeConnectorCallback(rawUrl: string): Promise<boolean> {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return false; }
  if (url.protocol !== CALLBACK_SCHEME || url.hostname !== 'auth' || url.pathname !== '/connector') return false;
  let pending: { provider: Provider; state: string; expiresAt: number } | null = null;
  try { pending = JSON.parse(localStorage.getItem(PENDING_KEY) ?? 'null'); } catch { /* invalid state */ }
  if (!pending || pending.expiresAt <= Date.now() || !['google', 'memory'].includes(pending.provider)) return true;
  if (pending.state !== url.searchParams.get('flow_state')) return true;
  if (!url.searchParams.has(pending.provider)) return true;
  localStorage.removeItem(PENDING_KEY);
  if (isCapacitorShell()) { try { await Browser.close(); } catch { /* already closed */ } }
  const status = url.searchParams.get(pending.provider) === 'connected' ? 'connected' : 'error';
  const reason = url.searchParams.get('reason');
  const query = new URLSearchParams({ [pending.provider]: status });
  if (reason) query.set('reason', reason.slice(0, 100));
  window.location.assign(`/settings?${query}`);
  return true;
}
