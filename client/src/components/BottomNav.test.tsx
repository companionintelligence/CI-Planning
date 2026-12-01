import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, screen, waitFor } from '@solidjs/testing-library';

// Accessibility audit finding 3: the mobile More sheet used to dim the app with no
// dialog semantics, no Escape, no focus entry/return and an unannounced trigger.

vi.mock('@solidjs/router', () => ({
  A: (p: { href: string; children: unknown; onClick?: () => void; class?: string }) => (
    <a href={p.href} class={p.class} onClick={(e) => { e.preventDefault(); p.onClick?.(); }}>{p.children as never}</a>
  ),
  useNavigate: () => () => {},
}));
vi.mock('../stores/index.js', () => ({ showToast: vi.fn() }));
vi.mock('./ThemeToggle.js', () => ({ ThemeToggle: () => <button type="button">Theme</button> }));
vi.mock('../lib/api.js', () => ({
  api: { auth: { config: () => Promise.resolve(null), me: () => Promise.resolve(null), logout: vi.fn() } },
  authGateActive: () => false,
}));

const { BottomNav } = await import('./BottomNav.js');

describe('BottomNav — More sheet is a modal dialog', () => {
  it('announces its state, opens a labelled modal with focus inside, and closes on Escape with focus returned', async () => {
    render(() => <BottomNav />);
    const trigger = screen.getByRole('button', { name: 'More' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    trigger.focus();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'More' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-controls')).toBe(dialog.id);
    expect(screen.getByRole('navigation', { name: 'More destinations' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close More menu' })).toBeTruthy();
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps Tab inside the sheet', async () => {
    render(() => <BottomNav />);
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    const dialog = screen.getByRole('dialog', { name: 'More' });
    const focusable = dialog.querySelectorAll<HTMLElement>('button, [href], [tabindex]:not([tabindex="-1"])');
    const last = focusable[focusable.length - 1];
    last.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(focusable[0]);
  });
});
