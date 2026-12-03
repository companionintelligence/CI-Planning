import { createResource, createSignal, onCleanup, Show, For } from 'solid-js';
import { api } from '../../lib/api.js';
import { integrations, onboardingSampleDataAllowed, refetchBlocks, refetchIntegrations, refetchTasks, showToast } from '../../stores/index.js';
import { CONNECT_RESULT_KEY, FTUE_RESUME_KEY } from '../../lib/onboarding.js';
import { GOOGLE_CONNECT_ENABLED } from '../../lib/flags.js';
import { supportsRedirectFlows } from '../../lib/server-config.js';
import { isNativeShell } from '../../lib/server-config.js';
import { beginNativeConnector } from '../../lib/native-connector-auth.js';
import { MemoryAndAiPanel } from './MemoryAndAiPanel.js';

/**
 * FTUE · T12 (#348) — onboarding wizard Step 3: connect a real Google account, or
 * (admin only) load sample data instead. Embeds the already-shipped OAuth flow
 * verbatim (`GET /api/oauth/google/start` → top-level navigation to Google) — no new
 * OAuth logic here. The resume marker lets the wizard (not Settings.tsx) claim the
 * `?google=` param when the browser lands back after the consent screen.
 *
 * In a plain browser the consent screen opens in its own tab (see `supportsRedirectFlows`). The
 * Capacitor and desktop shells have no second window, so they use the in-app connector instead
 * (`beginNativeConnector`). Where neither is available the step says where to connect instead,
 * and the sample-data path and Skip / Next work as ever.
 */
export function ConnectSourceStep(props: { onNext: () => void; onBack: () => void; onSkip: () => void }) {
  const [connecting, setConnecting] = createSignal(false);
  const [connectError, setConnectError] = createSignal('');
  const [tryingSample, setTryingSample] = createSignal(false);
  // Admin probe — mirrors Settings.tsx's own `gcfg` pattern: a 403 collapses to null,
  // so a non-admin member simply never sees the sample-data action.
  const [gcfg] = createResource(() => api.googleConfig.get().catch(() => null));

  const liveEnabled = () => integrations()?.google.liveEnabled ?? false;
  // 'live' | 'fixture' | 'off' — see server/src/lib/config.ts:251. Needed
  // separately from liveEnabled() because 'fixture' and 'off' are both
  // not-live but mean opposite things to the person reading this step.
  const mode = () => integrations()?.google.mode ?? 'off';
  const connections = () => integrations()?.google.connections ?? [];
  // A connect attempt no longer holds Skip/Back/Next: `endAttempt` invalidates it, so a late
  // response cannot move the owner. The sample-data request still blocks a second request.
  const busy = () => connecting() || tryingSample();
  /** Google is connectable here at all: switched on, and the page can make the round trip. */
  const canConnectGoogle = () => GOOGLE_CONNECT_ENABLED && (supportsRedirectFlows() || isNativeShell());

  // How long to wait for the server to hand back Google's consent URL before the attempt is
  // reported as failed. Without this a hung request left "Connecting…" on screen indefinitely.
  const CONNECT_TIMEOUT_MS = 15_000;
  const TIMED_OUT = 'timed out';
  // Each attempt has an id. Skip, Cancel, a timeout or a newer attempt bumps it, so a late
  // response can never navigate the owner somewhere after they have moved on.
  let attempt = 0;
  let consentTab: Window | null = null;

  function withTimeout<T>(promise: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(TIMED_OUT)), CONNECT_TIMEOUT_MS);
      promise.then(
        (value) => { clearTimeout(timer); resolve(value); },
        (error) => { clearTimeout(timer); reject(error); },
      );
    });
  }

  /** Stop waiting: close the consent tab, re-arm Connect, and show why if there is a reason. */
  function endAttempt(message = '') {
    attempt++;
    consentTab?.close();
    consentTab = null;
    localStorage.removeItem(FTUE_RESUME_KEY);
    setConnecting(false);
    setConnectError(message);
  }

  function attemptFailed(err: Error) {
    endAttempt(err.message === TIMED_OUT
      ? 'Google did not respond. Try again, or skip for now.'
      : `${err.message}. Try again, or skip for now.`);
  }

  async function connectGoogle() {
    if (!liveEnabled() || connecting()) return;
    setConnectError('');
    if (isNativeShell()) return connectInApp();
    // The consent screen gets its own tab, opened synchronously inside the click so browsers
    // allow it. This tab stays on this step, where Skip works whatever happens over there.
    const tab = window.open('about:blank', '_blank');
    if (!tab) {
      setConnectError('Your browser blocked the Google window. Allow pop-ups for this site and try again, or skip for now.');
      return;
    }
    consentTab = tab;
    setConnecting(true);
    const id = ++attempt;
    try {
      localStorage.setItem(FTUE_RESUME_KEY, '1');
      localStorage.removeItem(CONNECT_RESULT_KEY);
      const { url } = await withTimeout(api.oauth.googleStart(false));
      if (id !== attempt) return;
      tab.location.href = url;
    } catch (err) {
      if (id !== attempt) return;
      attemptFailed(err as Error);
    }
  }

  /** The Capacitor and desktop shells cannot open a second window, so they keep the in-app round trip. */
  async function connectInApp() {
    setConnecting(true);
    const id = ++attempt;
    try {
      localStorage.setItem(FTUE_RESUME_KEY, '1');
      const { url } = await withTimeout(api.oauth.googleStart(true));
      if (id !== attempt) return;
      await beginNativeConnector(url, 'google');
    } catch (err) {
      if (id !== attempt) return;
      attemptFailed(err as Error);
    }
  }

  // The consent tab reports back through storage; this tab only acts on a report it is waiting for.
  const onConnectResult = (event: StorageEvent) => {
    if (event.key !== CONNECT_RESULT_KEY || !event.newValue || !connecting()) return;
    let result: { status?: string; reason?: string };
    try { result = JSON.parse(event.newValue); } catch { return; }
    if (result.status === 'connected') {
      endAttempt();
      void refetchIntegrations();
      props.onNext();
    } else {
      endAttempt(`Google connect failed${result.reason ? `: ${result.reason}` : ''}. Try again, or skip for now.`);
    }
  };
  window.addEventListener('storage', onConnectResult);
  onCleanup(() => {
    window.removeEventListener('storage', onConnectResult);
    attempt++;
    consentTab?.close();
    consentTab = null;
  });

  /**
   * Install the curated sample set (server: services/demo-data.ts).
   *
   * This used to flip Google into `fixture` mode and run the ingest jobs, which meant
   * asking for sample data silently configured a connector the owner never chose, and
   * what appeared depended on fixture files. One call, one known set, no side effects
   * on their integrations.
   *
   * The failure posture from the old version is kept deliberately: on error, stay on
   * this step so the action can be retried, rather than advancing over a board that is
   * still empty.
   */
  async function trySampleData() {
    if (busy()) return;
    setTryingSample(true);
    try {
      const res = await api.demo.sampleData();
      // Explicit rather than relying on the server's SSE broadcast: the wizard can be
      // running before the event stream is attached, and the next step reads both.
      await Promise.all([refetchTasks(), refetchBlocks()]);
      showToast(res.skipped ?? 'Sample data loaded', 'success');
      props.onNext();
    } catch (err) {
      showToast((err as Error).message, 'error');
    } finally {
      setTryingSample(false);
    }
  }

  return (
    <div class="flex flex-col gap-3">
      <div>
        <h2 class="text-base font-semibold text-foreground">Connect a source</h2>
        <Show
          when={canConnectGoogle()}
          fallback={
            <p class="text-xs text-muted-foreground mt-0.5">
              <Show
                when={GOOGLE_CONNECT_ENABLED}
                fallback={
                  <>
                    Google isn't connectable yet — for now, connect your Companion Memory from
                    Settings → Connections once you're in.
                  </>
                }
              >
                Google is connected from a browser, not from this app. It is a connection on your
                server, so once it is made it shows up here too.
                <Show when={onboardingSampleDataAllowed()}> You can also explore with sample data.</Show>
              </Show>
            </p>
          }
        >
          <p class="text-xs text-muted-foreground mt-0.5">
            Pull your email and calendar in automatically
            <Show when={onboardingSampleDataAllowed()}>, or explore with sample data first</Show>.
          </p>
        </Show>
      </div>

      <Show when={canConnectGoogle()}>
        <button
          type="button"
          class="btn-primary text-sm"
          disabled={!liveEnabled() || connecting()}
          onClick={() => void connectGoogle()}
        >
          {connecting() ? 'Connecting…' : 'Connect Google'}
        </button>
        <Show when={connecting()}>
          <div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>Finish in the Google window. If it shows an error, cancel here, or skip for now.</span>
            <button type="button" class="btn-ghost text-xs" onClick={() => endAttempt()}>Cancel</button>
          </div>
        </Show>
        <Show when={connectError()}>
          <p role="alert" class="text-xs text-destructive">{connectError()}</p>
        </Show>
        {/* `!liveEnabled()` covers two states that need different sentences, and
            collapsing them into one is how "Waiting on an operator to configure
            the Google connection." ended up as the hero line of a first-run
            step. It is wrong for `fixture` (nothing is pending — sample data IS
            the intended path, and the button for it is directly below), and it
            is unhelpful for `off` (it names an absent person instead of the
            thing to do). Settings.tsx:1836-1841 already tells these two apart;
            this mirrors it, pointed at the reader rather than at an operator. */}
        <Show when={!liveEnabled()}>
          <p class="text-[11px] text-muted-foreground">
            {mode() === 'fixture'
              ? 'Sample data only in this build — no Google account can be connected.'
              : 'Connecting Google needs an OAuth client, set up once under Settings → Integrations.'}
          </p>
        </Show>

        <Show when={connections().length > 0}>
          <div class="flex flex-col gap-1">
            <For each={connections()}>
              {(c) => (
                <div class="flex items-center justify-between text-xs rounded-md border border-border px-2 py-1.5">
                  <span class="text-foreground truncate">{c.account}</span>
                  <span class="text-muted-foreground">{c.status}</span>
                </div>
              )}
            </For>
          </div>
        </Show>
      </Show>

      {/* OUTSIDE the Google gate, deliberately. Sample data no longer touches Google —
          it inserts a curated set server-side — so a build with Google connect disabled
          must still offer the one path that fills the board. While this sat inside the
          gate, `GOOGLE_CONNECT_ENABLED=false` left this step with no action at all. */}
      <Show when={onboardingSampleDataAllowed() && gcfg()}>
        <button type="button" class="btn-secondary text-sm" disabled={tryingSample()} onClick={() => void trySampleData()}>
          {tryingSample() ? 'Loading sample data…' : 'Try with sample data'}
        </button>
      </Show>
      <Show when={onboardingSampleDataAllowed() && gcfg() === null}>
        <p class="text-[11px] text-muted-foreground">Sample data is available to an operator account.</p>
      </Show>

      {/* The memory and AI this server already has, so the owner sees what is in place before
          Settings. Read-only; connecting stays in Settings. */}
      <MemoryAndAiPanel />

      <div class="flex justify-between items-center pt-1">
        {/* Skip, Back and Next stay usable while a Google connect is pending or has failed: the
            owner must always be able to move on. Only the sample-data request holds them. */}
        <button type="button" class="btn-ghost text-xs" disabled={tryingSample()} onClick={props.onSkip}>Skip</button>
        <div class="flex gap-2">
          <button type="button" class="btn-ghost text-xs" disabled={tryingSample()} onClick={props.onBack}>Back</button>
          <button type="button" class="btn-primary text-xs" disabled={tryingSample()} onClick={props.onNext}>Next</button>
        </div>
      </div>
    </div>
  );
}
