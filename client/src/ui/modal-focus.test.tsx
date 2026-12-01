import { describe, it, expect } from 'vitest';
import { render, fireEvent, waitFor } from '@solidjs/testing-library';
import { createSignal, Show } from 'solid-js';
import { createModalFocus } from './index.js';

// The shared modal focus contract used by ModalSheet and by full-screen surfaces that
// draw their own chrome, such as FocusRitual (accessibility audit finding 3).
function Surface() {
  let el: HTMLDivElement | undefined;
  const trap = createModalFocus(() => el);
  return (
    <div ref={el} role="dialog" aria-modal="true" aria-label="Focus session: Write" tabindex="-1" onKeyDown={trap}>
      <button type="button">First</button>
      <button type="button">Last</button>
    </div>
  );
}

describe('createModalFocus', () => {
  it('moves focus in on mount, wraps Tab both ways, and returns focus on unmount', async () => {
    const [open, setOpen] = createSignal(false);
    const r = render(() => (
      <>
        <button type="button" onClick={() => setOpen(true)}>Open</button>
        <Show when={open()}><Surface /></Show>
      </>
    ));
    const opener = r.getByRole('button', { name: 'Open' });
    opener.focus();
    setOpen(true);
    const dialog = r.getByRole('dialog', { name: 'Focus session: Write' });
    const first = r.getByRole('button', { name: 'First' });
    const last = r.getByRole('button', { name: 'Last' });
    await waitFor(() => expect(document.activeElement).toBe(first));

    last.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    setOpen(false);
    expect(document.activeElement).toBe(opener);
  });
});
