import { For, Show, createResource, createSignal } from 'solid-js';
import { AlertTriangle, CalendarPlus, Check, Inbox, ListTodo, Mail, Merge, X } from 'lucide-solid';
import { ModalSheet, DatePicker, TimePicker } from '../ui/index.js';
import { api, type Block, type PossibleTask, type Task } from '../lib/api.js';
import { addDays, dayRangeUTC, localISODate } from '../lib/dates.js';
import {
  suggestions, refetchSuggestions, mutateSuggestions, refetchTasks, refetchBlocks,
  refetchFlightPlan, prefs, showToast, isSuggestionBusy, setSuggestionBusy,
} from '../stores/index.js';

type PromoteMode = 'task' | 'flight_plan' | 'schedule' | 'someday';
type ConflictReview = {
  item: PossibleTask;
  day: string;
  time: string;
  conflicts: Block[];
  selectedBlock: Block | null;
  moveDate: string;
  moveTime: string;
  moveError: string;
};

export function TaskInboxButton(props: { onOpen: () => void }) {
  const count = () => suggestions()?.length ?? 0;
  return (
    <button type="button" class="btn-icon relative flex-shrink-0" onClick={props.onOpen}
      aria-label={`Task inbox${count() ? `, ${count()} potential tasks` : ''}`} title="Potential tasks inbox">
      <Inbox size={15} />
      <Show when={count() > 0}>
        <span class="absolute -right-1 -top-1 min-w-4 h-4 px-1 rounded-full bg-primary text-primary-foreground text-[9px] leading-4 text-center tabular-nums">{count()}</span>
      </Show>
    </button>
  );
}

export function TaskInbox(props: { open: boolean; onClose: () => void }) {
  const items = () => suggestions() ?? [];
  const [memoryStatus] = createResource(
    () => props.open ? 1 : false,
    async (open) => open ? api.memory.status().catch(() => null) : null,
  );
  const [existingTasks] = createResource(
    () => props.open ? 1 : false,
    async (open) => open ? (await api.tasks.list()).tasks : [],
  );
  const [scheduleDraft, setScheduleDraft] = createSignal<string | null>(null);
  const [conflictReview, setConflictReview] = createSignal<ConflictReview | null>(null);

  function removeFromInbox(id: string) {
    mutateSuggestions(items().filter((item) => item.id !== id));
    void refetchSuggestions();
    void refetchTasks();
    void refetchBlocks();
    void refetchFlightPlan();
    setScheduleDraft(null);
    setConflictReview(null);
  }

  async function promote(item: PossibleTask, mode: PromoteMode, extra: { day?: string; time?: string } = {}, busyHeld = false): Promise<boolean> {
    if (!busyHeld) {
      if (isSuggestionBusy(item.id)) return false;
      setSuggestionBusy(item.id, true);
    }
    try {
      const result = await api.possibles.promote(item.id, {
        mode,
        ...(mode === 'schedule' ? { scheduled_for: extra.day!, task_time: extra.time || null } : {}),
      });
      removeFromInbox(item.id);
      if (mode === 'flight_plan' && result.flight_plan_added === false) {
        showToast('The task was added, but could not be staged in the flight plan.', 'error');
      } else if (mode === 'schedule' && result.placement?.placed === false) {
        showToast(`Saved for ${extra.day}, but no free calendar slot was available.`, 'error');
      } else if (mode === 'flight_plan') {
        showToast('Added to the flight plan', 'success');
      } else if (mode === 'someday') {
        showToast('Backlogged as someday', 'success');
      } else if (mode === 'schedule') {
        const actualStart = result.placement?.startAt ? new Date(result.placement.startAt) : null;
        const requestedStart = extra.day && extra.time ? new Date(`${extra.day}T${extra.time}:00`) : null;
        if (actualStart && requestedStart && Math.abs(actualStart.getTime() - requestedStart.getTime()) >= 60_000) {
          showToast(`The requested time was occupied, so the planner placed it at ${actualStart.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}.`, 'default');
        } else {
          showToast('Scheduled on your planner', 'success');
        }
      } else {
        showToast('Added to your tasks', 'success');
      }
      return true;
    } catch (error) {
      showToast((error as Error).message, 'error');
      return false;
    } finally {
      if (!busyHeld) setSuggestionBusy(item.id, false);
    }
  }

  async function dismiss(item: PossibleTask) {
    if (isSuggestionBusy(item.id)) return;
    setSuggestionBusy(item.id, true);
    try {
      await api.possibles.dismiss(item.id);
      removeFromInbox(item.id);
      showToast('Suggestion dismissed', 'default');
    } catch (error) {
      showToast((error as Error).message, 'error');
    } finally {
      setSuggestionBusy(item.id, false);
    }
  }

  async function merge(item: PossibleTask, task: Task) {
    if (isSuggestionBusy(item.id)) return;
    setSuggestionBusy(item.id, true);
    try {
      await api.possibles.merge(item.id, task.id);
      removeFromInbox(item.id);
      showToast(`Merged into “${task.title}”`, 'success');
    } catch (error) {
      showToast((error as Error).message, 'error');
      void refetchSuggestions();
    } finally {
      setSuggestionBusy(item.id, false);
    }
  }

  async function blocksForDay(day: string): Promise<Block[]> {
    const range = dayRangeUTC(day);
    return (await api.blocks.list(range.from, range.to)).blocks;
  }

  async function findConflicts(day: string, time: string, duration: number, excludeId?: string): Promise<Block[]> {
    if (!time) return [];
    const start = new Date(`${day}T${time}:00`);
    if (!Number.isFinite(start.getTime())) throw new Error('Choose a valid date and time.');
    const end = start.getTime() + duration * 60_000;
    return (await blocksForDay(day))
      .filter((block) => block.id !== excludeId)
      .filter((block) => block.block_kind !== 'timeblock' && block.block_type !== 'someday')
      .filter((block) => !['completed', 'done', 'skipped', 'cancelled'].includes(block.status))
      .filter((block) => Date.parse(block.start_at) < end && Date.parse(block.end_at) > start.getTime())
      .sort((a, b) => a.start_at.localeCompare(b.start_at));
  }

  const taskDuration = (item: PossibleTask) => Math.max(15, item.proposed_estimated_minutes ?? prefs()?.default_time_block_minutes ?? 60);

  async function schedule(item: PossibleTask, day: string, time: string) {
    if (isSuggestionBusy(item.id)) return;
    setSuggestionBusy(item.id, true);
    try {
      const conflicts = await findConflicts(day, time, taskDuration(item));
      if (conflicts.length) {
        setConflictReview({ item, day, time, conflicts, selectedBlock: null, moveDate: '', moveTime: '', moveError: '' });
        setScheduleDraft(item.id);
        return;
      }
      await promote(item, 'schedule', { day, time }, true);
    } catch (error) {
      showToast((error as Error).message, 'error');
    } finally {
      setSuggestionBusy(item.id, false);
    }
  }

  function selectBlockToMove(review: ConflictReview, block: Block) {
    const start = new Date(block.start_at);
    const date = addDays(localISODate(start), 1);
    const time = `${String(start.getHours()).padStart(2, '0')}:${String(start.getMinutes()).padStart(2, '0')}`;
    setConflictReview({ ...review, selectedBlock: block, moveDate: date, moveTime: time, moveError: '' });
  }

  async function moveConflictAndSchedule() {
    const review = conflictReview();
    const block = review?.selectedBlock;
    if (!review || !block || isSuggestionBusy(review.item.id)) return;
    if (block.is_locked || block.all_day || block.source_provider || block.source_kind === 'google') {
      setConflictReview({ ...review, moveError: 'This calendar event is read-only here. Move it in its calendar, or choose another event.' });
      return;
    }
    const duration = Math.max(15, Math.round((Date.parse(block.end_at) - Date.parse(block.start_at)) / 60_000));
    if (!review.moveDate || !review.moveTime) {
      setConflictReview({ ...review, moveError: 'Choose a date and time for the event.' });
      return;
    }
    setSuggestionBusy(review.item.id, true);
    try {
      const moveConflicts = await findConflicts(review.moveDate, review.moveTime, duration, block.id);
      if (moveConflicts.length) {
        setConflictReview({ ...review, moveError: `That time also overlaps ${moveConflicts.map((b) => `“${b.title}”`).join(', ')}. Choose another time.` });
        return;
      }
      const start = new Date(`${review.moveDate}T${review.moveTime}:00`);
      const end = new Date(start.getTime() + duration * 60_000);
      await api.blocks.update(block.id, { start_at: start.toISOString(), end_at: end.toISOString() });

      const remaining = await findConflicts(review.day, review.time, taskDuration(review.item));
      if (remaining.length) {
        setConflictReview({ ...review, conflicts: remaining, selectedBlock: null, moveDate: '', moveTime: '', moveError: 'One or more conflicts remain. Choose which event to move next.' });
        return;
      }
      setConflictReview(null);
      if (await promote(review.item, 'schedule', { day: review.day, time: review.time }, true)) {
        showToast(`Moved “${block.title}” and scheduled “${review.item.raw_title}”.`, 'success');
      }
    } catch (error) {
      setConflictReview({ ...review, moveError: (error as Error).message });
    } finally {
      setSuggestionBusy(review.item.id, false);
    }
  }

  async function scheduleDespiteConflict() {
    const review = conflictReview();
    if (!review) return;
    setConflictReview(null);
    await promote(review.item, 'schedule', { day: review.day, time: review.time });
  }

  const memoryNotConnected = () => memoryStatus()?.connected === false;
  const currentConflict = () => conflictReview();

  return (
    <ModalSheet open={props.open} title="Potential tasks" ariaLabel="Potential tasks inbox" onClose={props.onClose} class="max-w-lg" contentClass="max-h-[82vh] overflow-y-auto">
      <div class="p-4 flex flex-col gap-3">
        <Show when={memoryNotConnected()}>
          <div class="rounded-lg border border-border bg-surface-900/50 p-3 text-sm text-muted-foreground">
            Connect your Companion Memory account for task suggestions. Find out more at{' '}
            <a class="text-primary underline underline-offset-2" href="https://ci.computer/memory" target="_blank" rel="noopener noreferrer">ci.computer/memory</a>
          </div>
        </Show>

        <Show when={currentConflict()}>
          {(review) => <ConflictFollowup review={review()} onSelect={(block) => selectBlockToMove(review(), block)} onMove={moveConflictAndSchedule} onScheduleAnyway={scheduleDespiteConflict} onCancel={() => { setConflictReview(null); setScheduleDraft(null); }} onChange={(patch) => setConflictReview({ ...review(), ...patch })} />}
        </Show>

        <Show when={items().length > 0} fallback={<p class="py-10 text-center text-sm text-muted-foreground">No potential tasks to review.</p>}>
          <div class="flex flex-col gap-2">
            <For each={items()}>{(item) => <InboxRow
              item={item}
              busy={isSuggestionBusy(item.id)}
              tasks={existingTasks() ?? []}
              scheduleOpen={scheduleDraft() === item.id}
              onScheduleOpen={() => { setScheduleDraft(item.id); setConflictReview(null); }}
              onSchedule={(day, time) => void schedule(item, day, time)}
              onDismiss={() => void dismiss(item)}
              onPromote={() => void promote(item, 'task')}
              onFlightPlan={() => void promote(item, 'flight_plan')}
              onSomeday={() => void promote(item, 'someday')}
              onMerge={(task) => void merge(item, task)}
            />}</For>
          </div>
        </Show>
      </div>
    </ModalSheet>
  );
}

function normalizeWords(value: string): string[] {
  const stopWords = new Set(['a', 'an', 'and', 'for', 'from', 'in', 'of', 'on', 'the', 'to', 'with', 'my', 'me']);
  return [...new Set((value.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => word.length > 1 && !stopWords.has(word)))];
}

function similarTasks(item: PossibleTask, tasks: Task[]): Task[] {
  const title = item.raw_title.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const words = normalizeWords(item.raw_title);
  if (!title || !words.length) return [];
  const byTitle = new Map<string, { task: Task; score: number }>();
  for (const task of tasks) {
    if (['done', 'cancelled', 'archived'].includes(task.status)) continue;
    const normalized = task.title.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const candidateWords = normalizeWords(task.title);
    if (!normalized || !candidateWords.length) continue;
    const shared = words.filter((word) => candidateWords.includes(word)).length;
    const score = normalized === title ? 1 : (2 * shared) / (words.length + candidateWords.length);
    if (score < 0.48) continue;
    const previous = byTitle.get(normalized);
    if (!previous || score > previous.score) byTitle.set(normalized, { task, score });
  }
  return [...byTitle.values()].sort((a, b) => b.score - a.score || a.task.title.localeCompare(b.task.title)).slice(0, 3).map((x) => x.task);
}

function InboxRow(props: {
  item: PossibleTask;
  busy: boolean;
  tasks: Task[];
  scheduleOpen: boolean;
  onScheduleOpen: () => void;
  onSchedule: (day: string, time: string) => void;
  onDismiss: () => void;
  onPromote: () => void;
  onFlightPlan: () => void;
  onSomeday: () => void;
  onMerge: (task: Task) => void;
}) {
  let startX = 0;
  let swipeReady = false;
  let suppressClick = false;
  const [day, setDay] = createSignal(props.item.proposed_scheduled_for ?? localISODate());
  const [time, setTime] = createSignal(props.item.proposed_task_time ?? '');
  const source = () => props.item.source_kind === 'memory' ? 'Companion Memory' : props.item.source_kind === 'gmail' ? 'Email' : 'Suggestion';
  const when = () => {
    if (props.item.proposed_scheduled_for) {
      const local = new Date(`${props.item.proposed_scheduled_for}T${props.item.proposed_task_time ?? '00:00'}:00`);
      return local.toLocaleString(undefined, {
        weekday: 'short', month: 'short', day: 'numeric',
        ...(props.item.proposed_task_time ? { hour: 'numeric', minute: '2-digit' } : {}),
      });
    }
    return props.item.proposed_due_at && `Due ${new Date(props.item.proposed_due_at).toLocaleDateString()}`;
  };
  const meta = () => [when(), props.item.proposed_estimated_minutes && `${props.item.proposed_estimated_minutes}m`].filter(Boolean).join(' · ');
  const matches = () => similarTasks(props.item, props.tasks);

  return (
    <article
      class="rounded-lg border border-border bg-surface-900/50 p-3 touch-pan-y select-none"
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest('button, input')) { swipeReady = false; return; }
        startX = event.clientX;
        swipeReady = true;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerUp={(event) => {
        if (!swipeReady) return;
        const delta = event.clientX - startX;
        swipeReady = false;
        if (Math.abs(delta) < 72 || props.busy) return;
        suppressClick = true;
        if (delta > 0) props.onPromote();
        else props.onDismiss();
      }}
      onPointerCancel={() => { swipeReady = false; }}
      onClick={(event) => {
        if (!suppressClick) return;
        suppressClick = false;
        if ((event.target as HTMLElement).closest('button')) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div class="text-[10px] uppercase tracking-wider text-muted-foreground flex items-center gap-1"><Show when={props.item.source_kind === 'gmail'}><Mail size={11} /></Show>{source()}</div>
      <div class="mt-1 text-sm font-medium text-foreground">{props.item.raw_title}</div>
      <Show when={props.item.raw_summary}><p class="mt-1 text-xs text-muted-foreground">{props.item.raw_summary}</p></Show>
      <Show when={meta()}><div class="mt-1 text-[11px] text-muted-foreground">{meta()}</div></Show>

      <Show when={matches().length > 0}>
        <div class="mt-3 rounded-md border border-border p-2">
          <div class="mb-1 text-[10px] uppercase tracking-wide text-muted-foreground">Similar tasks already in your list · should these be merged?</div>
          <div class="flex flex-col gap-1">
            <For each={matches()}>{(task) => <div class="flex items-center justify-between gap-2 text-xs">
              <span class="min-w-0 truncate text-foreground">{task.title}</span>
              <button type="button" class="btn-ghost shrink-0 text-xs px-2 py-1" disabled={props.busy} onClick={() => props.onMerge(task)}><Merge size={12} /> Merge</button>
            </div>}</For>
          </div>
          <p class="mt-1 text-[10px] text-muted-foreground">Choose Merge above, or Keep below to create a separate task.</p>
        </div>
      </Show>

      <Show when={props.scheduleOpen}>
        <div class="mt-3 rounded-md border border-border p-2">
          <div class="mb-2 text-xs font-medium text-foreground">Schedule this task</div>
          <div class="flex items-center gap-2">
            <DatePicker label="Day" value={day()} onChange={setDay} triggerClass="text-xs" />
            <TimePicker label="Time" value={time()} onChange={setTime} stepMinutes={15} clearable triggerClass="text-xs" />
          </div>
          <p class="mt-1 text-[10px] text-muted-foreground">Leave time blank to let the planner find an opening that day.</p>
          <button type="button" class="btn-primary mt-2 text-xs px-2 py-1" disabled={props.busy} onClick={() => props.onSchedule(day(), time())}>Review schedule</button>
        </div>
      </Show>

      <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-[10px] text-muted-foreground">
        <span>Swipe right to add as a task · left to dismiss</span>
        <span class="flex flex-wrap gap-1">
          <button type="button" class="btn-primary text-xs px-2 py-1" disabled={props.busy} onClick={props.onPromote}><Check size={12} /> Keep</button>
          <button type="button" class="btn-ghost text-xs px-2 py-1" disabled={props.busy} onClick={props.onFlightPlan}><ListTodo size={12} /> Flight plan</button>
          <button type="button" class="btn-ghost text-xs px-2 py-1" disabled={props.busy} onClick={props.onScheduleOpen}><CalendarPlus size={12} /> Schedule</button>
          <button type="button" class="btn-ghost text-xs px-2 py-1" disabled={props.busy} onClick={props.onSomeday}>Someday</button>
          <button type="button" class="btn-ghost text-xs px-2 py-1" disabled={props.busy} onClick={props.onDismiss} aria-label="Dismiss task"><X size={12} /> Dismiss</button>
        </span>
      </div>
    </article>
  );
}

function ConflictFollowup(props: {
  review: ConflictReview;
  onSelect: (block: Block) => void;
  onMove: () => void;
  onScheduleAnyway: () => void;
  onCancel: () => void;
  onChange: (patch: Partial<ConflictReview>) => void;
}) {
  const selected = () => props.review.selectedBlock;
  const canMove = (block: Block) => !block.is_locked && !block.all_day && !block.source_provider && block.source_kind !== 'google';
  return (
    <section class="rounded-lg border border-warning/40 bg-warning/5 p-3">
      <div class="flex items-start gap-2">
        <AlertTriangle size={16} class="mt-0.5 shrink-0 text-warning" />
        <div class="min-w-0 flex-1">
          <h3 class="text-sm font-medium text-foreground">This time has a calendar conflict</h3>
          <p class="mt-1 text-xs text-muted-foreground">“{props.review.item.raw_title}” at {props.review.time} overlaps an existing event. Which event should be moved?</p>
          <div class="mt-2 flex flex-col gap-1">
            <For each={props.review.conflicts}>{(block) => <button
              type="button"
              class={`rounded-md border px-2 py-1.5 text-left text-xs ${selected()?.id === block.id ? 'border-primary bg-primary/10' : 'border-border bg-surface-900/40'}`}
              disabled={!canMove(block)}
              onClick={() => props.onSelect(block)}
            >
              <span class="font-medium text-foreground">{block.title}</span>
              <span class="ml-2 text-muted-foreground">{new Date(block.start_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}–{new Date(block.end_at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</span>
              <Show when={!canMove(block)}><span class="ml-2 text-muted-foreground">{block.all_day ? 'All-day event' : 'Read-only calendar event'}</span></Show>
            </button>}</For>
          </div>
          <Show when={selected()}>
            {(block) => <div class="mt-3 rounded-md border border-border p-2">
              <div class="text-xs font-medium text-foreground">Move “{block().title}” to</div>
              <p class="mt-1 text-[10px] text-muted-foreground">Moving a task block also changes that task’s scheduled day and time.</p>
              <div class="mt-2 flex items-center gap-2">
                <DatePicker label="New day" value={props.review.moveDate} onChange={(moveDate) => props.onChange({ moveDate })} triggerClass="text-xs" />
                <TimePicker label="New time" value={props.review.moveTime} onChange={(moveTime) => props.onChange({ moveTime })} stepMinutes={15} triggerClass="text-xs" />
              </div>
              <Show when={props.review.moveError}><p class="mt-2 text-xs text-warning">{props.review.moveError}</p></Show>
              <button type="button" class="btn-primary mt-2 text-xs px-2 py-1" onClick={props.onMove}>Move event and schedule task</button>
            </div>}
          </Show>
          <Show when={!selected() && props.review.moveError}><p class="mt-2 text-xs text-warning">{props.review.moveError}</p></Show>
          <div class="mt-3 flex flex-wrap gap-2">
            <button type="button" class="btn-ghost text-xs px-2 py-1" onClick={props.onScheduleAnyway}>Schedule anyway</button>
            <button type="button" class="btn-ghost text-xs px-2 py-1" onClick={() => props.onChange({ selectedBlock: null, moveError: '' })}>Choose another event</button>
            <button type="button" class="btn-ghost text-xs px-2 py-1" onClick={props.onCancel}>Cancel scheduling</button>
          </div>
        </div>
      </div>
    </section>
  );
}
