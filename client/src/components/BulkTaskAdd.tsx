import { createSignal, For, Show, onMount } from 'solid-js';
import { MicButton } from './MicButton.js';
import { ModalSheet } from '../ui/index.js';
import { api, type ClassificationClaim, type TaskInput } from '../lib/api.js';
import { refetchTasks, showToast } from '../stores/index.js';
import { ChevronDown, ChevronRight, Sparkles, Trash2 } from 'lucide-solid';

type Draft = {
  id: number;
  selected: boolean;
  expanded: boolean;
  title: string;
  priority: number;
  estimatedMinutes?: number;
  dueAt: string;
  scheduledFor: string;
  taskTime: string;
  tagsText: string;
  categoriesText: string;
  motivation?: 'me' | 'us' | 'them';
  timeOfDay?: string;
  timeOfDayReason?: string;
  isComplex: boolean;
  suggestionSource: 'AI' | 'parsed' | 'unavailable';
  classificationClaim?: ClassificationClaim;
};

function localDateTimeInput(iso?: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function isoFromLocalDateTime(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function commaValues(value: string): string[] {
  return [...new Set(value.split(',').map((item) => item.trim().replace(/^#/, '')).filter(Boolean))];
}

function summarizeDate(date: string, time: string): string | undefined {
  if (!date) return undefined;
  const parsed = new Date(`${date}T${time || '12:00'}:00`);
  if (!Number.isFinite(parsed.getTime())) return date;
  return parsed.toLocaleString([], {
    weekday: 'short', month: 'short', day: 'numeric',
    ...(time ? { hour: 'numeric', minute: '2-digit' } : {}),
  });
}

type InitialTask = { title: string; estimated_minutes?: number; priority?: number; scheduled_for?: string; task_time?: string };

export function BulkTaskAdd(props: { onClose: () => void; initialTasks?: InitialTask[]; onCreated?: (count: number) => void }) {
  const [input, setInput] = createSignal('');
  const [drafts, setDrafts] = createSignal<Draft[]>([]);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const [parseFallbackCount, setParseFallbackCount] = createSignal(0);
  let nextId = 0;

  const splitItems = (value: string) => value
    .split(/\r?\n|;|,\s+|[.!?]\s+(?=[A-Z])/)
    .map((item) => item.trim().replace(/^(?:[-*•]|\d+[.)])\s*/, '').replace(/[.!?]$/, '').trim())
    .filter(Boolean);

  const fromText = (text: string, id: number, seed?: InitialTask): Draft => ({
    id,
    selected: true,
    expanded: false,
    title: text,
    priority: seed?.priority ?? 1,
    estimatedMinutes: seed?.estimated_minutes,
    dueAt: '',
    scheduledFor: seed?.scheduled_for ?? '',
    taskTime: seed?.task_time ?? '',
    tagsText: '',
    categoriesText: '',
    motivation: undefined,
    isComplex: false,
    suggestionSource: 'unavailable',
  });

  async function prepareItems(items: InitialTask[]) {
    if (!items.length || busy()) { if (!items.length) setError('Enter at least one task.'); return; }

    setBusy(true);
    setError('');
    setParseFallbackCount(0);
    const parsedDrafts = new Array<Draft>(items.length);
    let cursor = 0;
    let failed = 0;
    const workers = Array.from({ length: Math.min(4, items.length) }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        const id = nextId++;
        try {
          const seed = items[index];
          const { parsed, llm, classification_claim } = await api.tasks.quickParse(seed.title);
          parsedDrafts[index] = {
            id,
            selected: true,
            expanded: false,
            title: parsed.title || seed.title,
            priority: parsed.priority ?? seed.priority ?? 1,
            estimatedMinutes: parsed.estimatedMinutes ?? seed.estimated_minutes,
            dueAt: localDateTimeInput(parsed.dueAt),
            scheduledFor: parsed.scheduledFor ?? seed.scheduled_for ?? '',
            taskTime: parsed.taskTime ?? seed.task_time ?? '',
            tagsText: parsed.tags.join(', '),
            categoriesText: (parsed.categories ?? []).join(', '),
            motivation: parsed.motivation,
            timeOfDay: parsed.timeOfDay,
            timeOfDayReason: parsed.timeOfDayReason,
            isComplex: !!parsed.isComplex,
            suggestionSource: llm ? 'AI' : 'parsed',
            classificationClaim: classification_claim,
          };
        } catch {
          parsedDrafts[index] = fromText(items[index].title, id, items[index]);
          failed++;
        }
      }
    });
    await Promise.all(workers);
    setDrafts((current) => [...current, ...parsedDrafts]);
    setParseFallbackCount(failed);
    setInput('');
    setBusy(false);
  }

  async function prepare() {
    const items = splitItems(input()).map((title) => ({ title }));
    await prepareItems(items);
  }

  onMount(() => {
    if (props.initialTasks?.length) void prepareItems(props.initialTasks);
  });

  const update = (id: number, patch: Partial<Draft>) =>
    setDrafts((current) => current.map((draft) => draft.id === id ? { ...draft, ...patch } : draft));

  const save = async (ids: number[]) => {
    if (busy()) return;
    const chosen = drafts().filter((draft) => ids.includes(draft.id));
    if (chosen.some((draft) => !draft.title.trim())) { setError('Give each selected task a title or remove it.'); return; }
    if (chosen.some((draft) => draft.taskTime && !draft.scheduledFor)) { setError('Choose a day for each task with a time.'); return; }
    if (chosen.some((draft) => draft.estimatedMinutes !== undefined && (!Number.isInteger(draft.estimatedMinutes) || draft.estimatedMinutes < 5 || draft.estimatedMinutes > 480))) {
      setError('Estimates must be whole minutes between 5 and 480.'); return;
    }
    if (chosen.some((draft) => commaValues(draft.categoriesText).length > 3)) { setError('Choose at most 3 categories per task.'); return; }
    if (!chosen.length) { setError('Select at least one task to save.'); return; }

    setBusy(true);
    setError('');
    let created = 0;
    try {
      for (const draft of chosen) {
        const body: TaskInput = {
          title: draft.title.trim(),
          priority: draft.priority,
          estimated_minutes: draft.estimatedMinutes,
          due_at: isoFromLocalDateTime(draft.dueAt),
          scheduled_for: draft.scheduledFor || undefined,
          task_time: draft.taskTime || undefined,
          tags: commaValues(draft.tagsText),
          categories: commaValues(draft.categoriesText),
          motivation: draft.motivation,
          auto_place: !!draft.scheduledFor,
          ...(draft.classificationClaim ? { classification_claim: draft.classificationClaim } : {}),
        };
        await api.tasks.create(body);
        setDrafts((current) => current.filter((item) => item.id !== draft.id));
        created++;
      }
      refetchTasks();
      showToast(`${created} task${created === 1 ? '' : 's'} created`);
      props.onCreated?.(created);
      if (!drafts().length && !input().trim()) props.onClose();
    } catch (err) {
      if (created) { refetchTasks(); props.onCreated?.(created); }
      setError(`${created} created. The remaining tasks are still here; try again. ${(err as Error).message}`);
    } finally { setBusy(false); }
  };

  const selectedCount = () => drafts().filter((draft) => draft.selected).length;

  return <ModalSheet
    open={true}
    title="Add tasks in bulk"
    ariaLabel="Add tasks in bulk"
    onClose={() => { if (!busy()) props.onClose(); }}
    class="max-w-2xl"
    contentClass="!overflow-y-auto"
    header={
      <header class="flex flex-shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
        <h2 class="text-lg font-semibold text-foreground">Add tasks in bulk</h2>
        <button type="button" class="btn-ghost" onClick={props.onClose} disabled={busy()}>Close</button>
      </header>
    }
  >
    <div class="px-4 pb-2 flex flex-col gap-3">
      <p class="text-sm text-muted-foreground">Type or dictate a list. Each task gets a suggested title, priority, timing, estimate, tags, and categories. Open any task to review and edit before saving.</p>
      <Show when={props.initialTasks?.length}><p class="text-xs text-primary">The assistant prepared {props.initialTasks?.length} tasks. Suggested details are loading for review.</p></Show>
      <div class="flex items-start gap-2">
        <textarea class="input min-h-24 flex-1 min-w-0" aria-label="Task list" placeholder={'Buy groceries\nCall Alex tomorrow at 2pm #home ~30m\nPlan weekend'} value={input()} onInput={(event) => setInput(event.currentTarget.value)} />
        <MicButton title="Dictate tasks" onTranscript={(text) => setInput((current) => `${current}${current.trim() ? '\n' : ''}${text}`)} onError={setError} disabled={busy()} />
      </div>
      <button class="btn-secondary self-start" onClick={() => void prepare()} disabled={busy() || !input().trim()}>
        {busy() ? 'Preparing suggestions…' : 'Review tasks'}
      </button>

      <Show when={parseFallbackCount() > 0}>
        <p class="text-xs text-muted-foreground">Suggestions were unavailable for {parseFallbackCount()} item{parseFallbackCount() === 1 ? '' : 's'}; those drafts still can be edited.</p>
      </Show>
      <Show when={drafts().length > 0}>
        <div class="flex flex-col gap-2 max-h-[min(45vh,24rem)] overflow-y-auto pr-1" aria-label="Task drafts">
          <For each={drafts()}>{(draft) => {
            const scheduledLabel = () => summarizeDate(draft.scheduledFor, draft.taskTime);
            const dueLabel = () => draft.dueAt ? new Date(draft.dueAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : undefined;
            return <article class="rounded-lg border border-border bg-background/30">
              <div class="flex items-start gap-2 p-2.5">
                <input type="checkbox" aria-label={`Select ${draft.title}`} checked={draft.selected} onChange={(event) => update(draft.id, { selected: event.currentTarget.checked })} class="mt-2" />
                <button type="button" class="min-w-0 flex-1 text-left" aria-expanded={draft.expanded} onClick={() => update(draft.id, { expanded: !draft.expanded })}>
                  <span class="flex items-center gap-1.5 text-sm font-medium text-foreground">
                    <Show when={draft.expanded} fallback={<ChevronRight size={14} />}><ChevronDown size={14} /></Show>
                    <span class="truncate">{draft.title || 'Untitled task'}</span>
                  </span>
                  <span class="mt-1.5 flex flex-wrap items-center gap-1.5 pl-5">
                    <span class="rounded border border-border px-1.5 py-0.5 text-[10px]">P{draft.priority}</span>
                    <Show when={draft.estimatedMinutes}><span class="rounded border border-border px-1.5 py-0.5 text-[10px]">{draft.estimatedMinutes} min</span></Show>
                    <Show when={scheduledLabel()}>{(label) => <span class="rounded border border-border px-1.5 py-0.5 text-[10px]">{label()}</span>}</Show>
                    <Show when={dueLabel()}>{(label) => <span class="rounded border border-border px-1.5 py-0.5 text-[10px]">Due {label()}</span>}</Show>
                    <Show when={draft.timeOfDay}><span class="rounded border border-primary/30 px-1.5 py-0.5 text-[10px] text-primary" title={draft.timeOfDayReason}>Best {draft.timeOfDay}</span></Show>
                    <For each={commaValues(draft.tagsText)}>{(tag) => <span class="rounded bg-primary/10 px-1.5 py-0.5 text-[10px]">#{tag}</span>}</For>
                    <For each={commaValues(draft.categoriesText)}>{(category) => <span class="rounded bg-accent/10 px-1.5 py-0.5 text-[10px]">{category}</span>}</For>
                    <span class="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                      <Show when={draft.suggestionSource === 'AI'}><Sparkles size={11} /></Show>
                      {draft.suggestionSource === 'AI' ? 'AI suggestion' : draft.suggestionSource === 'parsed' ? 'Parsed' : 'Needs review'}
                    </span>
                    <Show when={draft.isComplex}><span class="text-[10px] text-muted-foreground">May need subtasks</span></Show>
                  </span>
                </button>
                <button type="button" class="btn-icon flex-none" onClick={() => setDrafts((current) => current.filter((item) => item.id !== draft.id))} disabled={busy()} aria-label={`Remove ${draft.title}`} title="Remove task"><Trash2 size={14} /></button>
              </div>
              <Show when={draft.expanded}>
                <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 border-t border-border p-3">
                  <label class="text-xs text-muted-foreground sm:col-span-2">Title
                    <input class="input mt-1 text-sm" aria-label={`Edit title for ${draft.title}`} value={draft.title} onInput={(event) => update(draft.id, { title: event.currentTarget.value })} />
                  </label>
                  <label class="text-xs text-muted-foreground">Priority
                    <select class="input mt-1 text-sm" aria-label={`Priority for ${draft.title}`} value={draft.priority} onChange={(event) => update(draft.id, { priority: Number(event.currentTarget.value) })}>
                      <For each={[1, 2, 3, 4, 5]}>{(priority) => <option value={priority}>P{priority}</option>}</For>
                    </select>
                  </label>
                  <label class="text-xs text-muted-foreground">Motivation
                    <select class="input mt-1 text-sm" aria-label={`Motivation for ${draft.title}`} value={draft.motivation ?? ''} onChange={(event) => update(draft.id, { motivation: (event.currentTarget.value || undefined) as Draft['motivation'] })}>
                      <option value="">Not set</option>
                      <option value="me">For me</option>
                      <option value="us">For us</option>
                      <option value="them">For someone else</option>
                    </select>
                  </label>
                  <label class="text-xs text-muted-foreground">Estimate (minutes)
                    <input class="input mt-1 text-sm" type="number" min="5" max="480" step="1" placeholder="Not set" aria-label={`Estimate for ${draft.title}`} value={draft.estimatedMinutes ?? ''} onInput={(event) => update(draft.id, { estimatedMinutes: event.currentTarget.value ? Number(event.currentTarget.value) : undefined })} />
                  </label>
                  <label class="text-xs text-muted-foreground">Scheduled day
                    <input class="input mt-1 text-sm" type="date" value={draft.scheduledFor} onInput={(event) => update(draft.id, { scheduledFor: event.currentTarget.value })} />
                  </label>
                  <label class="text-xs text-muted-foreground">Start time
                    <input class="input mt-1 text-sm" type="time" value={draft.taskTime} onInput={(event) => update(draft.id, { taskTime: event.currentTarget.value })} />
                  </label>
                  <label class="text-xs text-muted-foreground sm:col-span-2">Due date and time
                    <input class="input mt-1 text-sm" type="datetime-local" value={draft.dueAt} onInput={(event) => update(draft.id, { dueAt: event.currentTarget.value })} />
                  </label>
                  <label class="text-xs text-muted-foreground sm:col-span-2">Tags, separated by commas
                    <input class="input mt-1 text-sm" placeholder="home, errands" value={draft.tagsText} onInput={(event) => update(draft.id, { tagsText: event.currentTarget.value })} />
                  </label>
                  <label class="text-xs text-muted-foreground sm:col-span-2">Categories, separated by commas
                    <input class="input mt-1 text-sm" placeholder="Health, Growth" value={draft.categoriesText} onInput={(event) => update(draft.id, { categoriesText: event.currentTarget.value })} />
                  </label>
                  <Show when={draft.timeOfDayReason}>
                    <p class="text-xs text-muted-foreground sm:col-span-2">Suggested timing: {draft.timeOfDayReason}</p>
                  </Show>
                </div>
              </Show>
            </article>;
          }}</For>
        </div>
        <div class="flex items-center justify-between gap-2 border-t border-border pt-3">
          <span class="text-xs text-muted-foreground">{selectedCount()} of {drafts().length} selected</span>
          <button class="btn-primary" onClick={() => void save(drafts().filter((draft) => draft.selected).map((draft) => draft.id))} disabled={busy() || selectedCount() === 0}>
            {busy() ? 'Saving…' : `Create ${selectedCount()} task${selectedCount() === 1 ? '' : 's'}`}
          </button>
        </div>
      </Show>
      <Show when={error()}><p role="alert" class="text-sm text-destructive">{error()}</p></Show>
    </div>
  </ModalSheet>;
}
