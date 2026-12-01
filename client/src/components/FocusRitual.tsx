import { createSignal, createMemo, createEffect, createResource, onCleanup, onMount, Show, For } from 'solid-js';
import { Portal } from 'solid-js/web';
import { X, FileText, ListChecks, Tag, Check, RotateCcw, ArrowRight } from 'lucide-solid';
import { api, type Block, type ExtendMove } from '../lib/api.js';
import { tasks, taskOf, refetchTasks, refetchBlocks, showToast, prefs, tags, patternPrefs, categoryPrefs, focusAppearance, openCloseRitual } from '../stores/index.js';
import { resolveFocusTint } from '../lib/focus-appearance.js';
import { focusState, focusCues, overrunNote, type Cue } from '../lib/focus.js';
import { FocusSurface } from './FocusSurface.js';
import { createModalFocus } from '../ui/index.js';

/**
 * Phase Z · Z3b (Time-Sense) — the Focus Ritual screen.
 *
 * A calm full-screen surface over an in-progress Time Block: the task name is the
 * anchor; description/subtasks/tags hide behind icon toggles (progressive
 * disclosure, §1.0). Ambient category color depletes across the block and breathes
 * in the final 3 minutes; haptic pulses mark the transitions (§1.1). At the end a
 * "what's next" modal offers Keep working / Schedule again / Objective complete,
 * wired to the Z3a engines. All timing math lives in lib/focus.ts.
 *
 * Cues are tick-driven (not setTimeout) so a backgrounded tab catches up on
 * refocus; background delivery is handled by the Z4 reminders armed on open.
 *
 * Rendered through a Portal: both hosts (Focus, Today) carry `.page-enter`, whose
 * `both` fill-mode leaves a transform on the view container — which makes it the
 * containing block for `position: fixed`, so the overlay was being clipped to the
 * scrolling content column instead of covering the screen.
 *
 * The *look* lives in FocusSurface.tsx — this file owns the clock, the cues and
 * the engine calls, and hands the surface three numbers (elapsed, depletion,
 * remaining) plus the tint. Which surface, what colour, and how long a "Start now"
 * session runs are owner prefs in `view_prefs.focus` (lib/focus-appearance.ts);
 * none of them is ever written back onto the task or the block.
 *
 * Leaving is always available: Escape exits, and the close button re-appears on any
 * pointer/key activity and fades again after a few idle seconds, so a quiet screen
 * is never a trap.
 */

/** How long the close button stays up after the last pointer/key activity. */
const CHROME_IDLE_MS = 2600;

const CUE_VIBRATE: Record<Cue['kind'], number[]> = {
  start: [200],
  mid: [120],
  warn: [100, 50, 100],
  end: [300, 120, 300],
};

export function FocusRitual(props: { block: Block; next?: Block | null; onClose: () => void }) {
  const startMs = Date.parse(props.block.start_at);
  // The end can grow via "Keep working"; track it as state so the ritual continues.
  const [endMs, setEndMs] = createSignal(Date.parse(props.block.end_at));

  const [now, setNow] = createSignal(Date.now());
  const clock = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(clock));

  const reducedMotion =
    typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  // Z5 per-channel prefs layer on top of the platform capability / reduced-motion
  // checks. Haptics fire only when the device supports them AND the owner's arm/pref
  // enables them; the ambient color layer renders only when enabled (§4, §5.1).
  const canVibrate = () =>
    typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function' && prefs()?.haptic_cues_enabled !== false;
  const colorEnabled = () => prefs()?.ambient_color_enabled !== false;

  const state = createMemo(() => focusState(now(), startMs, endMs()));

  // Fire each cue once, the first tick at/after its instant (so a refocused tab
  // that missed the exact second still fires it). Haptics only — the color owns
  // continuous duration; a screen flash would pull the eyes off the work (§1.2).
  const firedCues = new Set<string>();
  createEffect(() => {
    const t = now();
    for (const c of focusCues(startMs, endMs())) {
      const key = `${c.kind}@${c.at}`;
      if (c.at <= t && !firedCues.has(key)) {
        firedCues.add(key);
        if (canVibrate()) { try { navigator.vibrate(CUE_VIBRATE[c.kind]); } catch { /* capability lie — ignore */ } }
      }
    }
  });

  // Background cues (tab-closed): arm on open, clear on any exit.
  onMount(() => { void api.blocks.armFocusReminders(props.block.id).catch(() => {}); });
  function exit(after?: () => void) {
    void api.blocks.clearFocusReminders(props.block.id).catch(() => {});
    after?.();
    props.onClose();
  }

  const task = () => taskOf(props.block.task_id);
  const subtasks = () => (props.block.task_id ? (tasks() ?? []).filter((x) => x.parent_id === props.block.task_id) : []);
  const tagList = () => task()?.tags ?? [];

  const [panel, setPanel] = createSignal<null | 'desc' | 'subs' | 'tags'>(null);
  const togglePanel = (p: 'desc' | 'subs' | 'tags') => setPanel((cur) => (cur === p ? null : p));

  // ── T4 "what's next" ────────────────────────────────────────────────────────
  const ended = () => state().phase === 'ended';
  // Z7 — the "what's next" line is rendered server-side through the Voice loop (one
  // voice, no repeats). Fetched once the block ends; re-fetched if "Keep working"
  // pushes the end out and it ends again. Falls back to the local next-event line.
  // Source returns the block id only once ended (null otherwise) — a `null` source is
  // the unambiguous "don't fetch" sentinel across Solid versions (a bare boolean isn't),
  // matching the rest of the codebase, so the fetch fires exactly at block-end.
  const [whatsNext] = createResource(
    () => (ended() ? props.block.id : null),
    (id) => api.blocks.whatsNext(id).catch(() => null),
  );
  const [pendingMoves, setPendingMoves] = createSignal<ExtendMove[] | null>(null);
  const [blockedBy, setBlockedBy] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);

  const overNote = () => {
    const n = props.next;
    if (!n) return null;
    return overrunNote(endMs() + 10 * 60_000, Date.parse(n.start_at), n.title);
  };

  async function keepWorking(confirm = false) {
    setBusy(true);
    try {
      const r = await api.blocks.extend(props.block.id, { minutes: 10, confirm });
      if (!r.fits) { setBlockedBy(r.blockedBy?.title ?? 'a fixed event'); setPendingMoves(null); return; }
      if (r.movedSet.length && !r.committed) { setPendingMoves(r.movedSet); setBlockedBy(null); return; }
      setEndMs(Date.parse(r.newEndAt)); // resume the ritual against the new end
      setPendingMoves(null); setBlockedBy(null);
      void refetchBlocks();
      void api.blocks.armFocusReminders(props.block.id).catch(() => {}); // re-arm for the later end
    } catch (e) { showToast((e as Error).message, 'error'); }
    finally { setBusy(false); }
  }
  async function scheduleAgain() {
    setBusy(true);
    try { await api.blocks.reschedule(props.block.id); void refetchBlocks(); void refetchTasks(); exit(); }
    catch (e) { showToast((e as Error).message, 'error'); setBusy(false); }
  }
  async function objectiveComplete() {
    setBusy(true);
    try {
      if (props.block.task_id) {
        await api.tasks.update(props.block.task_id, { completed: true });
        // The single most informative place to ask: the user just finished a focused
        // block and the work is fresh. `preferBlockId` pins the duration to THIS block's
        // span rather than the task's earliest placement.
        openCloseRitual(taskOf(props.block.task_id), props.block.id);
      }
      void refetchTasks(); void refetchBlocks(); exit();
    } catch (e) { showToast((e as Error).message, 'error'); setBusy(false); }
  }

  // The hue the whole surface is lit with: the owner's Focus Lab override if they
  // set one, else this task's direction colour (Work / Home / Community), else the
  // block's own category colour. Always a token var, never a literal.
  const tint = () =>
    resolveFocusTint({
      override: focusAppearance().colorToken,
      task: task(),
      tagDefs: tags() ?? [],
      patternPrefs: patternPrefs()?.prefs ?? {},
      block: props.block,
      categoryPrefs: categoryPrefs()?.prefs ?? {},
    });

  // ── Getting out ────────────────────────────────────────────────────────────
  // Escape leaves the ritual (keeping the block), and the close button is only on
  // screen when the user is doing something: it shows for a beat on open, hides
  // when they settle, and comes back on any pointer/key activity.
  const [chromeShown, setChromeShown] = createSignal(true);
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  function wakeChrome() {
    setChromeShown(true);
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => setChromeShown(false), CHROME_IDLE_MS);
  }
  onMount(() => {
    wakeChrome();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); exit(); return; }
      wakeChrome();
    };
    for (const ev of ['pointermove', 'pointerdown', 'wheel', 'touchstart'] as const) {
      window.addEventListener(ev, wakeChrome, { passive: true });
    }
    window.addEventListener('keydown', onKey);
    onCleanup(() => {
      clearTimeout(idleTimer);
      for (const ev of ['pointermove', 'pointerdown', 'wheel', 'touchstart'] as const) {
        window.removeEventListener(ev, wakeChrome);
      }
      window.removeEventListener('keydown', onKey);
    });
  });

  let surface: HTMLDivElement | undefined;
  const trapTab = createModalFocus(() => surface);

  return (
    <Portal>
      {/* Full-screen modal (accessibility audit finding 3): aria-modal hides the app
          behind it from assistive tech, createModalFocus moves focus in on open, keeps
          Tab inside and returns focus on exit; Escape exits via the window handler above. */}
      <div
        ref={surface}
        class="fixed inset-0 z-[1100] focus:outline-none"
        role="dialog"
        aria-modal="true"
        aria-label={`Focus session: ${props.block.title}`}
        tabindex="-1"
        onKeyDown={trapTab}
      >
        <FocusSurface
          style={focusAppearance().style}
          class="h-full w-full focus-enter"
          title={props.block.title}
          phase={state().phase}
          elapsedFrac={state().elapsedFrac}
          depletionFrac={state().depletionFrac}
          remainingMs={state().remainingMs}
          tint={tint()}
          ambient={colorEnabled()}
          reducedMotion={reducedMotion}
          chrome={
            /* Leave the ritual (the block stays). Fades out when the screen is idle
               and returns on any activity; keyboard focus forces it visible, so it
               is never an invisible-but-focusable control. */
            <div class="focus-chrome absolute top-4 right-4 z-[4] flex items-center gap-2" data-shown={chromeShown()}>
              <span class="hidden sm:inline text-[11px] text-muted-foreground">Esc to leave</span>
              <button type="button" class="btn-icon" onClick={() => exit()} title="Leave focus (Esc)" aria-label="Leave focus session">
                <X size={18} aria-hidden="true" />
              </button>
            </div>
          }
          details={
            <>
              {/* Disclosure toggles — one detail at a time, collapsed by default (§1.0). */}
              <div class="flex items-center gap-2">
                <Show when={task()?.description}>
                  <DiscButton active={panel() === 'desc'} label="Description" onClick={() => togglePanel('desc')}><FileText size={15} /></DiscButton>
                </Show>
                <Show when={subtasks().length > 0}>
                  <DiscButton active={panel() === 'subs'} label="Subtasks" onClick={() => togglePanel('subs')}><ListChecks size={15} /></DiscButton>
                </Show>
                <Show when={tagList().length > 0}>
                  <DiscButton active={panel() === 'tags'} label="Tags" onClick={() => togglePanel('tags')}><Tag size={15} /></DiscButton>
                </Show>
              </div>

              <Show when={panel() === 'desc'}>
                <p class="text-sm text-muted-foreground whitespace-pre-line max-w-md animate-slide-down">{task()?.description}</p>
              </Show>
              <Show when={panel() === 'subs'}>
                <ul class="text-sm text-left w-full max-w-md flex flex-col gap-1.5 animate-slide-down">
                  <For each={subtasks()}>
                    {(s) => (
                      <li class="flex items-center gap-2">
                        <span
                          class="flex-shrink-0 w-4 h-4 rounded-sm border flex items-center justify-center"
                          classList={{ 'bg-primary border-primary': s.status === 'done', 'border-border': s.status !== 'done' }}
                        >
                          <Show when={s.status === 'done'}><Check size={10} class="text-primary-foreground" /></Show>
                        </span>
                        <span classList={{ 'line-through text-muted-foreground': s.status === 'done', 'text-foreground': s.status !== 'done' }}>{s.title}</span>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
              <Show when={panel() === 'tags'}>
                <div class="flex flex-wrap gap-1.5 justify-center max-w-md animate-slide-down">
                  <For each={tagList()}>{(t) => <span class="badge-neutral text-[11px]">#{t}</span>}</For>
                </div>
              </Show>
            </>
          }
          footer={
            /* T4 — the "what's next" card, in flow at the foot of the surface. Handed
               over as `undefined` until the block ends so nothing reserves space. */
            !ended() ? undefined : (
              <div class="focus-card w-full max-w-md rounded-2xl p-4">
                <div class="text-sm font-semibold text-foreground mb-1">Time's up — what's next?</div>
                <Show when={whatsNext()?.text ?? props.next}>
                  <div class="text-xs text-muted-foreground mb-3">
                    {/* Server text is rendered in the owner's zone; the local fallback formats
                        in the browser zone (never slice the UTC ISO — it'd show the wrong time). */}
                    {whatsNext()?.text ??
                      `Next: ${props.next!.title} at ${new Date(props.next!.start_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`}
                  </div>
                </Show>

                <Show when={blockedBy()}>
                  <div class="text-xs text-amber-500 mb-2">Runs into {blockedBy()} (fixed). Add less time, or schedule again.</div>
                </Show>
                <Show when={pendingMoves()}>
                  <div class="text-xs text-muted-foreground mb-2">
                    Moves {pendingMoves()!.length} later block{pendingMoves()!.length === 1 ? '' : 's'}. Confirm?
                    <div class="flex gap-2 mt-2">
                      <button class="btn-primary text-xs px-3 py-1" disabled={busy()} onClick={() => keepWorking(true)}>Move &amp; continue</button>
                      <button class="btn-ghost text-xs px-3 py-1" onClick={() => setPendingMoves(null)}>Cancel</button>
                    </div>
                  </div>
                </Show>

                <Show when={!pendingMoves()}>
                  <div class="flex flex-col gap-2">
                    <div class="flex gap-2">
                      <button class="btn-ghost flex-1 text-sm py-2" disabled={busy()} onClick={() => keepWorking(false)}>
                        <RotateCcw size={14} /> Keep working
                        <span class="text-[10px] text-muted-foreground ml-1">+10m</span>
                      </button>
                      <button class="btn-ghost flex-1 text-sm py-2" disabled={busy()} onClick={scheduleAgain}>
                        <ArrowRight size={14} /> Schedule again
                      </button>
                    </div>
                    <button class="btn-primary text-sm py-2" disabled={busy()} onClick={objectiveComplete}>
                      <Check size={14} /> Objective complete
                    </button>
                    <Show when={overNote()}>
                      <div class="text-[10px] text-muted-foreground text-center">{overNote()}</div>
                    </Show>
                  </div>
                </Show>
              </div>
            )
          }
        />
      </div>
    </Portal>
  );
}

function DiscButton(props: { active: boolean; label: string; onClick: () => void; children: any }) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      aria-pressed={props.active}
      title={props.label}
      class="btn-icon rounded-sm border transition-colors"
      classList={{ 'border-primary text-primary bg-primary/10': props.active, 'border-border text-muted-foreground hover:text-foreground': !props.active }}
    >
      {props.children}
    </button>
  );
}
