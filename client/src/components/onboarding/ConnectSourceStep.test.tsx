import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { ConnectSourceStep } from './ConnectSourceStep.js';
import { CONNECT_RESULT_KEY, FTUE_RESUME_KEY } from '../../lib/onboarding.js';
import { beginNativeConnector } from '../../lib/native-connector-auth.js';

const googleStart = vi.fn();
// Set per test: true runs the Capacitor / desktop shell path (the in-app connector).
let nativeShell = false;
vi.mock('../../lib/api.js', () => ({ api: {
  oauth: { googleStart: (...a: unknown[]) => googleStart(...a) },
  googleConfig: { get: async () => null },
} }));
vi.mock('../../stores/index.js', () => ({
  integrations: () => ({ google: { liveEnabled: true, mode: 'live', connections: [] } }),
  onboardingSampleDataAllowed: () => false,
  refetchBlocks: vi.fn(), refetchIntegrations: vi.fn(), refetchTasks: vi.fn(), showToast: vi.fn(),
}));
vi.mock('../../lib/flags.js', () => ({ GOOGLE_CONNECT_ENABLED: true }));
vi.mock('../../lib/server-config.js', () => ({ supportsRedirectFlows: () => true, isNativeShell: () => nativeShell }));
vi.mock('../../lib/native-connector-auth.js', () => ({ beginNativeConnector: vi.fn() }));
vi.mock('./MemoryAndAiPanel.js', () => ({ MemoryAndAiPanel: () => null }));

const CONSENT_URL = 'https://accounts.google.com/o/oauth2/v2/auth?state=abc';
let consentTab: { location: { href: string }; close: ReturnType<typeof vi.fn> };
const onNext = vi.fn();
const onSkip = vi.fn();

function renderStep() {
  return render(() => <ConnectSourceStep onNext={onNext} onBack={vi.fn()} onSkip={onSkip} />);
}
const connectButton = () => screen.getByRole('button', { name: /connect google|connecting/i }) as HTMLButtonElement;
const skipButton = () => screen.getByText('Skip') as HTMLButtonElement;

beforeEach(() => {
  vi.clearAllMocks();
  nativeShell = false;
  consentTab = { location: { href: '' }, close: vi.fn() };
  vi.spyOn(window, 'open').mockImplementation(() => consentTab as unknown as Window);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('FTUE connect step — Google connect can always be left', () => {
  it('keeps Skip usable while the Google start is still pending', async () => {
    googleStart.mockReturnValue(new Promise(() => {}));
    renderStep();
    fireEvent.click(connectButton());
    expect(screen.getByText('Connecting…')).toBeTruthy();
    expect(skipButton().disabled).toBe(false);
    fireEvent.click(skipButton());
    expect(onSkip).toHaveBeenCalledTimes(1);
  });

  it('opens the consent screen in its own tab and sends that tab to Google once the URL is ready', async () => {
    googleStart.mockResolvedValue({ url: CONSENT_URL });
    renderStep();
    fireEvent.click(connectButton());
    await waitFor(() => expect(consentTab.location.href).toBe(CONSENT_URL));
    expect(window.open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(onNext).not.toHaveBeenCalled();
  });

  it('reports a start that never answers after 15 seconds, and Connect comes back', async () => {
    vi.useFakeTimers();
    googleStart.mockReturnValue(new Promise(() => {}));
    renderStep();
    fireEvent.click(connectButton());
    await vi.advanceTimersByTimeAsync(15_000);
    expect(screen.getByRole('alert').textContent).toMatch(/did not respond/);
    expect(connectButton().disabled).toBe(false);
    expect(skipButton().disabled).toBe(false);
    expect(consentTab.close).toHaveBeenCalled();
  });

  it('says so when the browser blocks the consent window, and Skip still works', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    renderStep();
    fireEvent.click(connectButton());
    expect(screen.getByRole('alert').textContent).toMatch(/blocked/);
    expect(googleStart).not.toHaveBeenCalled();
    expect(skipButton().disabled).toBe(false);
  });

  it('shows a failed return from Google to the planner tab, which can then skip', async () => {
    googleStart.mockResolvedValue({ url: CONSENT_URL });
    renderStep();
    fireEvent.click(connectButton());
    await waitFor(() => expect(consentTab.location.href).toBe(CONSENT_URL));
    window.dispatchEvent(Object.assign(new Event('storage'), {
      key: CONNECT_RESULT_KEY,
      newValue: JSON.stringify({ status: 'error', reason: 'invalid_client' }),
    }));
    expect(screen.getByRole('alert').textContent).toMatch(/Google connect failed: invalid_client/);
    expect(connectButton().disabled).toBe(false);
    expect(onNext).not.toHaveBeenCalled();
  });

  it('moves the owner on when the consent tab reports a connection', async () => {
    googleStart.mockResolvedValue({ url: CONSENT_URL });
    renderStep();
    fireEvent.click(connectButton());
    await waitFor(() => expect(consentTab.location.href).toBe(CONSENT_URL));
    window.dispatchEvent(Object.assign(new Event('storage'), {
      key: CONNECT_RESULT_KEY,
      newValue: JSON.stringify({ status: 'connected' }),
    }));
    expect(onNext).toHaveBeenCalledTimes(1);
  });

  it('connects through the in-app connector in the Capacitor and desktop shells, with no second window', async () => {
    nativeShell = true;
    googleStart.mockResolvedValue({ url: CONSENT_URL });
    renderStep();
    fireEvent.click(connectButton());
    await waitFor(() => expect(beginNativeConnector).toHaveBeenCalledWith(CONSENT_URL, 'google'));
    expect(googleStart).toHaveBeenCalledWith(true);
    expect(window.open).not.toHaveBeenCalled();
    expect(localStorage.getItem(FTUE_RESUME_KEY)).toBe('1');
    // The shell reloads on return, so the step waits in "Connecting…" with Skip still usable.
    expect(screen.getByText('Connecting…')).toBeTruthy();
    expect(skipButton().disabled).toBe(false);
  });

  it('reports a failed in-app start and re-arms Connect', async () => {
    nativeShell = true;
    googleStart.mockResolvedValue({ url: CONSENT_URL });
    vi.mocked(beginNativeConnector).mockRejectedValueOnce(new Error('Browser unavailable'));
    renderStep();
    fireEvent.click(connectButton());
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/Browser unavailable/));
    expect(connectButton().disabled).toBe(false);
    expect(localStorage.getItem(FTUE_RESUME_KEY)).toBeNull();
  });
});
