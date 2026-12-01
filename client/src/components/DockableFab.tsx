import { createEffect, createSignal, onCleanup, onMount, For, Show, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { ChevronLeft } from 'lucide-solid';

type DockableFabProps = {
  name: string;
  storageKey: string;
  position: string;
  icon: JSX.Element;
  onOpen: () => void;
  title?: string;
  initiallyDocked?: () => boolean;
  /** Optional right-aligned action panel, opened by the FAB. */
  panel?: JSX.Element;
  /** Compact actions shown above the FAB when it expands. */
  actions?: Array<{ name: string; icon: JSX.Element; onClick: () => void }>;
};

const TAB_WIDTH = 15;

export function DockableFab(props: DockableFabProps) {
  const [docked, setDocked] = createSignal(
    typeof localStorage !== 'undefined'
      ? localStorage.getItem(props.storageKey) === 'docked'
        || (localStorage.getItem(props.storageKey) === null && (props.initiallyDocked?.() ?? false))
      : props.initiallyDocked?.() ?? false,
  );
  const [dragOffset, setDragOffset] = createSignal<number | null>(null);
  const [panelOpen, setPanelOpen] = createSignal(false);
  let panelEl: HTMLDivElement | undefined;
  let buttonEl: HTMLButtonElement | undefined;
  let start: { x: number; y: number; pointerId: number } | undefined;
  let dragged = false;
  let suppressClick = false;

  const setDockedAndSave = (value: boolean) => {
    setDocked(value);
    localStorage.setItem(props.storageKey, value ? 'docked' : 'open');
    if (value) setPanelOpen(false);
  };

  onMount(() => {
    if (!props.panel && !props.actions) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      // Nested date/focus/brief popovers and dialogs render in fixed portals outside
      // this panel. Let those surfaces own their own dismissal clicks.
      if (target instanceof Element && target.closest('.fixed')) return;
      if (!panelEl?.contains(target) && !buttonEl?.contains(target)) setPanelOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPanelOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    onCleanup(() => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    });
  });

  // Dense mobile routes can request a docked default. A saved user preference
  // always wins; once the user expands or docks the button, persist that choice.
  createEffect(() => {
    if (typeof localStorage === 'undefined' || localStorage.getItem(props.storageKey) !== null) return;
    setDocked(props.initiallyDocked?.() ?? false);
  });

  const onPointerDown: JSX.EventHandler<HTMLButtonElement, PointerEvent> = (event) => {
    if (event.button !== 0) return;
    start = { x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    dragged = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove: JSX.EventHandler<HTMLButtonElement, PointerEvent> = (event) => {
    if (!start || start.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (!dragged && (Math.abs(dx) < 8 || Math.abs(dx) < Math.abs(dy) * 1.2)) return;
    dragged = true;
    const openRight = parseFloat(getComputedStyle(event.currentTarget).right);
    const dockOffset = event.currentTarget.getBoundingClientRect().width + openRight - TAB_WIDTH;
    setDragOffset(Math.max(0, Math.min(dockOffset, (docked() ? dockOffset : 0) + dx)));
  };

  const onPointerUp: JSX.EventHandler<HTMLButtonElement, PointerEvent> = (event) => {
    if (!start || start.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.x;
    if (dragged) {
      if (dx > 40) setDockedAndSave(true);
      if (dx < -40) {
        setDockedAndSave(false);
        if (props.panel || props.actions) setPanelOpen(true);
      }
      suppressClick = true;
      window.setTimeout(() => { suppressClick = false; }, 350);
    }
    start = undefined;
    dragged = false;
    setDragOffset(null);
  };

  return (
    <Portal>
    <>
    <Show when={props.panel && panelOpen() && !docked()}>
      <div
        ref={panelEl}
        class="fixed right-5 bottom-72 md:bottom-56 z-40 w-[min(22rem,calc(100vw-2.5rem))] max-h-[calc(100dvh-19rem)] overflow-y-auto rounded-xl border border-primary/40 bg-surface-800 p-3 shadow-2xl"
        role="group"
        aria-label={`${props.name} actions`}
      >
        {props.panel}
      </div>
    </Show>
    <Show when={props.actions && panelOpen() && !docked()}>
      <div class="fixed right-5 bottom-36 md:bottom-20 z-40 flex flex-col items-end gap-2" role="group" aria-label={`${props.name} options`}>
        <For each={props.actions}>
          {(action) => (
            <button
              type="button"
              class="fab-action-option"
              aria-label={action.name}
              title={action.name}
              onClick={() => { setPanelOpen(false); action.onClick(); }}
            >
              {action.icon}
            </button>
          )}
        </For>
      </div>
    </Show>
    <button
      ref={buttonEl}
      type="button"
      class={`fab dockable-fab ${props.position}`}
      classList={{ 'dockable-fab-docked': docked(), 'dockable-fab-dragging': dragOffset() !== null }}
      style={{ transform: dragOffset() === null
        ? (docked() ? `translateX(calc(100% + 1.5rem - ${TAB_WIDTH}px))` : 'translateX(0)')
        : `translateX(${dragOffset()}px)` }}
      aria-label={docked() ? `Show ${props.name}` : props.name}
      aria-expanded={props.panel || props.actions ? panelOpen() : undefined}
      title={docked() ? `Show ${props.name}` : props.title ?? props.name}
      aria-description={docked() ? 'Swipe left to show the button' : 'Swipe right to dock the button'}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => { start = undefined; dragged = false; setDragOffset(null); }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowRight') { event.preventDefault(); setDockedAndSave(true); }
        if (event.key === 'ArrowLeft') { event.preventDefault(); setDockedAndSave(false); }
      }}
      onClick={(event) => {
        if (suppressClick) { event.preventDefault(); return; }
        if (docked()) {
          setDockedAndSave(false);
          if (props.panel || props.actions) setPanelOpen(true);
        }
        else if (props.panel || props.actions) setPanelOpen((open) => !open);
        else props.onOpen();
      }}
    >
      {docked() ? <ChevronLeft size={12} aria-hidden="true" /> : props.icon}
    </button>
    </>
    </Portal>
  );
}
