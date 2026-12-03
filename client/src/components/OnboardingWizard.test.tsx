import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, waitFor, screen, within } from '@solidjs/testing-library';
import { createSignal } from 'solid-js';
import { MemoryRouter, Route } from '@solidjs/router';
import type { Integrations } from '../lib/api.js';

/**
 * OnboardingWizard (FTUE · T11, #347 / T12, #348) — gating on the owner's
 * `onboarded_at` flag, the nine-step wiring (time+place / pattern tags /
 * workday / weekend / weekday map / connect / trust / sync / balance), and completion. T12 moved `step` from a component-
 * local signal to the store (`onboardingStep`) and added the Connect/Run-sync step
 * slots — this file was rewritten for that shape, not just extended.
 *
 * SEAMS mocked: `../lib/api.js` (auth.config / prefs.update /
 * planWeek.session.open+close / oauth.googleStart / googleConfig.get+save /
 * jobs.runNow) and `../stores/index.js` (prefs / refetchPrefs / showToast /
 * onboardingStep+setOnboardingStep / onboardingForceOpen+setOnboardingForceOpen /
 * onboardingSampleDataAllowed+setOnboardingSampleDataAllowed / integrations /
 * refetch* / hasConnectedSource) — mirrors PlanWeekFill.test.tsx.
 * `prefs`, `onboardingStep`, and `onboardingForceOpen` are backed by real Solid
 * signals so the mocked setters/refetches actually drive the component, not just
 * record that they were called.
 */

const prefsUpdateMock = vi.fn(async (_b: unknown) => ({ prefs: {} }));
const sessionOpenMock = vi.fn(async (_branch: string) => ({ session: { id: 's1' } }));
const sessionCloseMock = vi.fn(async (_id: string, _b: unknown) => ({ session: { id: 's1' } }));
const googleStartMock = vi.fn(async () => ({ url: 'https://accounts.google.com/o/oauth2/consent' }));
const googleConfigGetMock = vi.fn(async () => ({
  source: 'off' as const, mode: 'off' as const, envPinned: false, kekAvailable: true,
  clientId: null, hasClientSecret: false, enabled: false, redirectUri: 'http://x/api/oauth/google/callback',
}));
const googleConfigSaveMock = vi.fn(async (_b: unknown) => googleConfigGetMock());
type DemoSeedResult = { tasks: number; habits: number; objectives: number; blocks: number; skipped?: string };
const demoSampleDataMock = vi.fn(async (): Promise<DemoSeedResult> => ({ tasks: 6, habits: 5, objectives: 1, blocks: 4 }));
const runNowMock = vi.fn(async () => ({
  ok: true,
  ran: [{ kind: 'sync_calendar', status: 'done', itemsCreated: 3, itemsUpdated: 1, log: '' }],
}));
const directionTags = [
  { id: 'home', name: 'Home', kind: 'direction' },
  { id: 'work', name: 'Work', kind: 'direction' },
  { id: 'community', name: 'Community', kind: 'direction' },
];
const patternBlocksForDayMock = vi.fn(async (..._args: unknown[]) => ({
  windows: {
    home: [{ start_time: '08:00', end_time: '18:00' }],
    work: [{ start_time: '09:00', end_time: '17:00' }],
    community: [{ start_time: '10:00', end_time: '20:00' }],
  },
}));
const tagsUpdateMock = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
const patternPrefsSetMock = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
const patternBlocksSetMock = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
const dayTypesSetWeekMapMock = vi.fn(async (..._args: unknown[]) => ({ ok: true }));
const refetchPatternBlocksMock = vi.fn();
const refetchPatternPrefsMock = vi.fn();
const refetchTagsMock = vi.fn();

vi.mock('../lib/api.js', () => ({
  api: {
    auth: { config: async () => ({ portal: false }) },
    prefs: { update: (b: unknown) => prefsUpdateMock(b) },
    planWeek: {
      session: {
        open: (branch: string) => sessionOpenMock(branch),
        close: (id: string, b: unknown) => sessionCloseMock(id, b),
      },
    },
    oauth: { googleStart: () => googleStartMock() },
    googleConfig: { get: () => googleConfigGetMock(), save: (b: unknown) => googleConfigSaveMock(b) },
    demo: { sampleData: () => demoSampleDataMock() },
    jobs: { runNow: () => runNowMock() },
    tags: {
      list: async () => ({ tags: directionTags }),
      update: (...a: unknown[]) => tagsUpdateMock(...a),
    },
    patternPrefs: {
      list: async () => ({ prefs: Object.fromEntries(directionTags.map((tag, i) => [tag.id, { icon_shape: 'House', color_token: `tag-${i + 1}` }])) }),
      set: (...a: unknown[]) => patternPrefsSetMock(...a),
    },
    patternBlocks: {
      forDay: (...a: unknown[]) => patternBlocksForDayMock(...a),
      set: (...a: unknown[]) => patternBlocksSetMock(...a),
    },
    dayTypes: {
      list: async () => ({ day_types: [{ key: 'workday', name: 'Workday' }, { key: 'weekend', name: 'Weekend' }] }),
      weekMap: async () => ({ map: { 0: 'weekend', 1: 'workday', 2: 'workday', 3: 'workday', 4: 'workday', 5: 'workday', 6: 'weekend' } }),
      setWeekMap: (...a: unknown[]) => dayTypesSetWeekMapMock(...a),
      create: async () => ({ ok: true }),
    },
  },
}));

// The lock is covered by its own native integration tests. Loading the Capacitor secure-storage
// plugin here replaces the shell global that these component tests stub to represent a device.
vi.mock('../lib/native-app-lock.js', () => ({
  hasDeviceLock: async () => false,
  setDeviceLockPassword: async () => undefined,
  clearDeviceLock: async () => undefined,
}));

type PrefsLike =
  | { onboarded_at: string | null; trust_mode?: 'cautious' | 'balanced' | 'hands_off' }
  | null | undefined;
const [prefsValue, setPrefsValue] = createSignal<PrefsLike>(undefined);
const setPrefs = (p: PrefsLike) => setPrefsValue(p);
const refetchPrefsMock = vi.fn(async () => {
  setPrefsValue((p) => ({ ...(p ?? {}), onboarded_at: '2026-07-19T00:00:00.000Z' }) as PrefsLike);
});
const [onboardingStepValue, setOnboardingStepValue] = createSignal<2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10>(2);
const [onboardingForceOpenValue, setOnboardingForceOpenValue] = createSignal(false);
// Gates ConnectSourceStep's "Try with sample data" (store default: true). A real signal
// so the wizard's Finish/Skip reset is observable, not just recorded as a call.
const [onboardingSampleDataAllowedValue, setOnboardingSampleDataAllowedValue] = createSignal(true);
const [integrationsValue, setIntegrationsValue] = createSignal<Integrations | undefined>(undefined);
const toastMock = vi.fn();
const refetchIntegrationsMock = vi.fn();
const refetchTasksMock = vi.fn();
const refetchBlocksMock = vi.fn();
const refetchFlightPlanMock = vi.fn();

// Planner night-collapse state: a real signal so step 2's wake/bed inputs hydrate from
// it and the setter can be asserted, matching how prefs/onboardingStep are handled.
const [plannerAxisValue, setPlannerAxisValue] = createSignal<{ topEndMin?: number; bottomStartMin?: number }>({});
const setPlannerCollapseBoundsMock = vi.fn((topEndMin: number, bottomStartMin: number) =>
  setPlannerAxisValue({ topEndMin, bottomStartMin }),
);

vi.mock('../stores/index.js', () => ({
  plannerAxisState: () => plannerAxisValue(),
  setPlannerCollapseBounds: (a: number, b: number) => setPlannerCollapseBoundsMock(a, b),
  prefs: () => prefsValue(),
  refetchPrefs: () => refetchPrefsMock(),
  showToast: (...a: unknown[]) => toastMock(...a),
  onboardingStep: () => onboardingStepValue(),
  setOnboardingStep: (s: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10) => setOnboardingStepValue(s),
  onboardingForceOpen: () => onboardingForceOpenValue(),
  setOnboardingForceOpen: (v: boolean) => setOnboardingForceOpenValue(v),
  onboardingSampleDataAllowed: () => onboardingSampleDataAllowedValue(),
  setOnboardingSampleDataAllowed: (v: boolean) => setOnboardingSampleDataAllowedValue(v),
  integrations: () => integrationsValue(),
  refetchIntegrations: () => refetchIntegrationsMock(),
  refetchTasks: () => refetchTasksMock(),
  refetchBlocks: () => refetchBlocksMock(),
  refetchFlightPlan: () => refetchFlightPlanMock(),
  refetchPatternBlocks: () => refetchPatternBlocksMock(),
  refetchPatternPrefs: () => refetchPatternPrefsMock(),
  refetchTags: () => refetchTagsMock(),
  runIngestNowAndRefetch: async () => {
    const { ran } = await runNowMock();
    refetchTasksMock(); refetchBlocksMock(); refetchFlightPlanMock(); refetchIntegrationsMock();
    return ran;
  },
  hasConnectedSource: () => {
    const i = integrationsValue();
    if (!i) return false;
    if (i.google.mode === 'fixture') return true;
    return i.google.connections.some((c) => c.status === 'connected');
  },
}));

const OFF_INTEGRATIONS: Integrations = {
  ollama: { available: false, models: [], fastModel: '', qualityModel: '', embedModel: '' },
  google: { mode: 'off', liveEnabled: false, source: 'off', connections: [] },
};

const { OnboardingWizard } = await import('./OnboardingWizard.js');
const mount = () => render(() => (
  <MemoryRouter>
    <Route path="/" component={OnboardingWizard} />
  </MemoryRouter>
));

async function saveAndContinue() {
  const button = await screen.findByText('Save and continue') as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
}

async function advanceToStep2() {
  await screen.findByText('Time and place');
}

function setPickerTime(label: string, hour: number, minute: number, period: 'AM' | 'PM') {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(label) }));
  fireEvent.input(screen.getByLabelText('Hour'), { target: { value: String(hour) } });
  fireEvent.input(screen.getByLabelText('Minute'), { target: { value: String(minute) } });
  fireEvent.click(screen.getByRole('button', { name: period }));
  fireEvent.click(screen.getByText('Done'));
}

async function advanceToConnectStep() {
  await advanceToStep2();
  fireEvent.click(screen.getByText('Next'));
  await screen.findByText('Pattern Tags');
  await saveAndContinue();
  await screen.findByText('Set up your first Workday');
  await saveAndContinue();
  await screen.findByText('Set up Weekend');
  fireEvent.click(screen.getByText('Skip Weekend'));
  await screen.findByText('Choose your default days');
  await saveAndContinue();
  await screen.findByText('Connect a source');
}

async function advanceToTrustStep() {
  await advanceToConnectStep();
  fireEvent.click(screen.getByText('Next'));
  await screen.findByText('Trust dial');
}

async function advanceToRunSyncStep() {
  await advanceToTrustStep();
  fireEvent.click(screen.getByText('Next'));
  await screen.findByText('Run your first sync');
}

describe('OnboardingWizard', () => {
  beforeEach(() => {
    // Module-level signal shared by every test in this file — reset it or a test that
    // seeds saved collapse bounds leaks them into the next one's hydration assertions.
    setPlannerAxisValue({});
    setPlannerCollapseBoundsMock.mockClear();
    prefsUpdateMock.mockReset().mockResolvedValue({ prefs: {} });
    sessionOpenMock.mockReset().mockResolvedValue({ session: { id: 's1' } });
    sessionCloseMock.mockReset().mockResolvedValue({ session: { id: 's1' } });
    googleStartMock.mockReset().mockResolvedValue({ url: 'https://accounts.google.com/o/oauth2/consent' });
    googleConfigGetMock.mockReset().mockResolvedValue({
      source: 'off', mode: 'off', envPinned: false, kekAvailable: true,
      clientId: null, hasClientSecret: false, enabled: false, redirectUri: 'http://x/api/oauth/google/callback',
    });
    googleConfigSaveMock.mockReset().mockImplementation(async () => googleConfigGetMock());
    demoSampleDataMock.mockReset().mockResolvedValue({ tasks: 6, habits: 5, objectives: 1, blocks: 4 });
    runNowMock.mockReset().mockResolvedValue({
      ok: true, ran: [{ kind: 'sync_calendar', status: 'done', itemsCreated: 3, itemsUpdated: 1, log: '' }],
    });
    patternBlocksForDayMock.mockClear();
    tagsUpdateMock.mockClear();
    patternPrefsSetMock.mockClear();
    patternBlocksSetMock.mockClear();
    dayTypesSetWeekMapMock.mockClear();
    refetchPatternBlocksMock.mockClear();
    refetchPatternPrefsMock.mockClear();
    refetchTagsMock.mockClear();
    refetchPrefsMock.mockClear();
    refetchIntegrationsMock.mockReset();
    refetchTasksMock.mockReset();
    refetchBlocksMock.mockReset();
    refetchFlightPlanMock.mockReset();
    toastMock.mockReset();
    setPrefsValue(undefined);
    setOnboardingStepValue(2);
    setOnboardingForceOpenValue(false);
    setOnboardingSampleDataAllowedValue(true);
    setIntegrationsValue(OFF_INTEGRATIONS);
    localStorage.clear();
  });

  describe('gating', () => {
    it('renders nothing while prefs() is loading', () => {
      mount();
      expect(screen.queryByText('Time and place')).toBeNull();
    });

    it('renders nothing once onboarded_at is set', () => {
      setPrefs({ onboarded_at: '2020-01-01T00:00:00.000Z' });
      mount();
      expect(screen.queryByText('Welcome')).toBeNull();
    });

    it('renders the step shell when onboarded_at is null', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await screen.findByText('Time and place');
    });

    it('onboardingForceOpen reopens the wizard even when already onboarded', async () => {
      setPrefs({ onboarded_at: '2020-01-01T00:00:00.000Z' });
      setOnboardingStepValue(7);
      setOnboardingForceOpenValue(true);
      mount();
      await screen.findByText('Connect a source');
    });
  });

  describe('step wiring', () => {
    it('starts on Time and place without showing account identity fields', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await screen.findByText('Time and place');
      expect(screen.queryByText('Welcome')).toBeNull();
      expect(screen.queryByPlaceholderText('Your name')).toBeNull();
      expect(screen.queryByPlaceholderText('you@example.com')).toBeNull();
    });

    /**
     * Wake / bed times are the planner's night-collapse bounds — the same setting as
     * Settings → Planner display, stored as view_prefs.planner.topEndMin/bottomStartMin
     * in minutes from midnight.
     *
     * The write is asserted on the awaited PATCH rather than on the store's own
     * view_prefs effect: that effect is debounced 400ms and fire-and-forget, so a user
     * who finishes onboarding quickly could navigate away before it flushes and silently
     * lose the setting.
     */
    it('Step 2 persists wake/bed times as the planner collapse bounds', async () => {
      setPrefs({ onboarded_at: null });
      setOnboardingStepValue(2);
      mount();
      await screen.findByText('Time and place');

      setPickerTime('Usually wake up', 6, 30, 'AM');
      setPickerTime('Usually go to bed', 10, 45, 'PM');

      fireEvent.click(screen.getByText('Next'));

      await waitFor(() =>
        expect(prefsUpdateMock).toHaveBeenCalledWith(
          expect.objectContaining({
            view_prefs: expect.objectContaining({
              planner: expect.objectContaining({ topEndMin: 390, bottomStartMin: 1365 }),
            }),
          }),
        ),
      );
      // Applied in-memory too, so the planner behind the wizard updates immediately.
      expect(setPlannerCollapseBoundsMock).toHaveBeenCalledWith(390, 1365);
    });

    it('Step 2 clamps a wake/bed pair that would invert the planner axis', async () => {
      // day-axis.ts clamps topEndMin to <=12:00 and bottomStartMin to >=12:00 on READ;
      // writing an unclamped pair would persist a nonsense axis that only looks sane
      // because the reader repairs it.
      setPrefs({ onboarded_at: null });
      setOnboardingStepValue(2);
      mount();
      await screen.findByText('Time and place');

      setPickerTime('Usually wake up', 11, 0, 'PM');
      setPickerTime('Usually go to bed', 1, 0, 'AM');

      fireEvent.click(screen.getByText('Next'));

      await waitFor(() => expect(setPlannerCollapseBoundsMock).toHaveBeenCalledWith(720, 720));
    });

    it('Step 2 hydrates wake/bed from the owner\'s saved collapse bounds', async () => {
      setPlannerAxisValue({ topEndMin: 480, bottomStartMin: 1320 }); // 08:00 / 22:00
      setPrefs({ onboarded_at: null });
      setOnboardingStepValue(2);
      mount();
      await screen.findByText('Time and place');

      expect(screen.getByRole('button', { name: 'Usually wake up: 08:00 AM' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Usually go to bed: 10:00 PM' })).toBeTruthy();
    });

    it('Step 2 Next saves timezone (without workday_start/workday_end), then lands on Pattern Tags', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToStep2();

      fireEvent.click(screen.getByText('Next'));

      await waitFor(() => expect(prefsUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({ timezone: expect.any(String) }),
      ));
      expect(prefsUpdateMock).not.toHaveBeenCalledWith(
        expect.objectContaining({ workday_start: expect.anything() }),
      );
      await screen.findByText('Pattern Tags');
    });

    it('the icon shown on a tag row changes to the icon the owner picks', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToStep2();
      fireEvent.click(screen.getByText('Next'));
      await screen.findByText('Pattern Tags');
      const row = screen.getByLabelText('Home tag name').parentElement!;
      const shownIcon = () => row.querySelector('svg')!.innerHTML;
      const houseIcon = shownIcon();
      fireEvent.click(within(row).getByText('Icon ▾'));
      const usersIcon = screen.getByRole('button', { name: 'Users' }).querySelector('svg')!.innerHTML;
      expect(usersIcon).not.toBe(houseIcon);
      fireEvent.click(screen.getByRole('button', { name: 'Users' }));
      await waitFor(() => expect(shownIcon()).toBe(usersIcon));
    });

    it('saves Pattern Tags, Workday windows, and the default weekday map before continuing', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToStep2();
      fireEvent.click(screen.getByText('Next'));
      await screen.findByText('Pattern Tags');
      fireEvent.input(screen.getByLabelText('Home tag name'), { target: { value: 'Home life' } });
      await saveAndContinue();

      await waitFor(() => expect(tagsUpdateMock).toHaveBeenCalledWith('home', { name: 'Home life' }));
      expect(patternPrefsSetMock).toHaveBeenCalledTimes(3);
      await screen.findByText('Set up your first Workday');
      await saveAndContinue();

      await waitFor(() => expect(patternBlocksSetMock).toHaveBeenCalledTimes(3));
      expect(patternBlocksSetMock).toHaveBeenCalledWith('home', 'workday', [{ start_time: '08:00', end_time: '18:00' }]);
      await screen.findByText('Set up Weekend');
      fireEvent.click(screen.getByText('Skip Weekend'));
      await screen.findByText('Choose your default days');
      await saveAndContinue();

      expect(dayTypesSetWeekMapMock).toHaveBeenCalledWith({
        0: 'weekend', 1: 'workday', 2: 'workday', 3: 'workday', 4: 'workday', 5: 'workday', 6: 'weekend',
      });
    });

    it('Step 7 (Connect): Connect Google is disabled until liveEnabled, and opens the consent screen in its own tab', async () => {
      const originalHref = window.location.href;
      const consentTab = { location: { href: '' }, close: vi.fn() };
      const openSpy = vi.spyOn(window, 'open').mockReturnValue(consentTab as unknown as Window);
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToConnectStep();

      const connectBtn = screen.getByText('Connect Google') as HTMLButtonElement;
      expect(connectBtn.disabled).toBe(true); // liveEnabled: false in OFF_INTEGRATIONS

      setIntegrationsValue({ ...OFF_INTEGRATIONS, google: { ...OFF_INTEGRATIONS.google, liveEnabled: true } });
      await waitFor(() => expect((screen.getByText('Connect Google') as HTMLButtonElement).disabled).toBe(false));

      fireEvent.click(screen.getByText('Connect Google'));
      await waitFor(() => expect(googleStartMock).toHaveBeenCalled());
      expect(openSpy).toHaveBeenCalledWith('about:blank', '_blank');
      expect(localStorage.getItem('cp-ftue-resume')).toBe('1');

      openSpy.mockRestore();
      window.history.replaceState({}, '', originalHref); // navigation is stubbed in jsdom; restore
    });

    it('Step 7 (Connect), in the app shell: no Connect Google, says where to connect it, and the rest of the step works', async () => {
      // The consent screen is a redirect the shell cannot return from (supportsRedirectFlows).
      vi.stubGlobal('Capacitor', { isNativePlatform: () => true });
      try {
        setPrefs({ onboarded_at: null });
        setIntegrationsValue({ ...OFF_INTEGRATIONS, google: { ...OFF_INTEGRATIONS.google, liveEnabled: true } });
        mount();
        await advanceToConnectStep();

        expect(screen.queryByText('Connect Google')).toBeNull();
        expect(screen.getByText(/Google is connected from a browser, not from this app/)).toBeInTheDocument();
        expect(screen.getByText(/You can also explore with sample data/)).toBeInTheDocument();
        await screen.findByText('Try with sample data');
        expect((screen.getByText('Next') as HTMLButtonElement).disabled).toBe(false);
        expect(googleStartMock).not.toHaveBeenCalled();
        expect(localStorage.getItem('cp-ftue-resume')).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('Step 7 (Connect), in the app shell, reopened from the empty-state CTA: no sample-data sentence, as there is no sample-data button', async () => {
      vi.stubGlobal('Capacitor', { isNativePlatform: () => true });
      try {
        setPrefs({ onboarded_at: null });
        setOnboardingSampleDataAllowedValue(false); // what openQuickConnect() does
        mount();
        await advanceToConnectStep();

        expect(screen.getByText(/Google is connected from a browser, not from this app/)).toBeInTheDocument();
        expect(screen.queryByText(/explore with sample data/)).toBeNull();
        expect(screen.queryByText('Try with sample data')).toBeNull();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('Step 7: Try with sample data installs the curated set and advances', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToConnectStep();

      await screen.findByText('Try with sample data');
      fireEvent.click(screen.getByText('Try with sample data'));

      await waitFor(() => expect(demoSampleDataMock).toHaveBeenCalled());
      await screen.findByText('Trust dial'); // onNext() advances past Connect

      // Asking for sample data must not configure an integration the owner never chose.
      // The old path called googleConfig.save({ mode: 'fixture' }) and ran the ingest
      // jobs as a side effect; both assertions below are the point of the change.
      expect(googleConfigSaveMock).not.toHaveBeenCalled();
      expect(runNowMock).not.toHaveBeenCalled();
    });

    it('Step 7: Skip, Back and Next stay usable while "Connect Google" is in flight', async () => {
      googleStartMock.mockImplementation(() => new Promise(() => {}));
      const openSpy = vi.spyOn(window, 'open').mockReturnValue({ location: { href: '' }, close: vi.fn() } as unknown as Window);
      setPrefs({ onboarded_at: null });
      setIntegrationsValue({ ...OFF_INTEGRATIONS, google: { ...OFF_INTEGRATIONS.google, liveEnabled: true } });
      mount();
      await advanceToConnectStep();

      fireEvent.click(screen.getByText('Connect Google'));
      await waitFor(() => expect(screen.getByText('Connecting…')).toBeTruthy());
      expect((screen.getByText('Skip') as HTMLButtonElement).disabled).toBe(false);
      expect((screen.getByText('Back') as HTMLButtonElement).disabled).toBe(false);
      expect((screen.getByText('Next') as HTMLButtonElement).disabled).toBe(false);
      openSpy.mockRestore();
    });

    it('Step 7: "Try with sample data" stays on the step when the seed fails', async () => {
      // The posture carried over from the old ingest-based version: a failure must not
      // advance the wizard over a board that is still empty.
      demoSampleDataMock.mockRejectedValue(new Error('seed exploded'));
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToConnectStep();
      await screen.findByText('Try with sample data');

      fireEvent.click(screen.getByText('Try with sample data'));

      await waitFor(() => expect(toastMock).toHaveBeenCalledWith('seed exploded', 'error'));
      await screen.findByText('Connect a source'); // did NOT advance to Trust dial
      expect(screen.queryByText('Trust dial')).toBeNull();
    });

    it('Step 7: a second press reports the skip rather than duplicating the set', async () => {
      demoSampleDataMock.mockResolvedValue({ tasks: 0, habits: 0, objectives: 0, blocks: 0, skipped: 'Sample data is already loaded' });
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToConnectStep();
      await screen.findByText('Try with sample data');

      fireEvent.click(screen.getByText('Try with sample data'));

      await waitFor(() => expect(toastMock).toHaveBeenCalledWith('Sample data is already loaded', 'success'));
      await screen.findByText('Trust dial'); // still advances — the data is there either way
    });

    it('Step 7: a non-admin (googleConfig.get 403 -> null) never sees "Try with sample data"', async () => {
      googleConfigGetMock.mockRejectedValue(new Error('forbidden'));
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToConnectStep();

      await waitFor(() => expect(screen.queryByText('Sample data is available to an operator account.')).not.toBeNull());
      expect(screen.queryByText('Try with sample data')).toBeNull();
    });

    it('Step 8 (Trust dial) Next saves trust_mode (default balanced), then lands on Run sync', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToTrustStep();

      fireEvent.click(screen.getByText('Next'));

      await waitFor(() => expect(prefsUpdateMock).toHaveBeenCalledWith({ trust_mode: 'balanced' }));
      await screen.findByText('Run your first sync');
    });

    it('picking Hands-off before advancing writes trust_mode: hands_off', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToTrustStep();

      fireEvent.click(screen.getByText('Hands-off'));
      fireEvent.click(screen.getByText('Next'));

      await waitFor(() => expect(prefsUpdateMock).toHaveBeenCalledWith({ trust_mode: 'hands_off' }));
    });

    it('Step 9 (Run sync): hints at no connected source, runs, and shows a summary', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToRunSyncStep();

      await screen.findByText(/this will be a no-op/);

      fireEvent.click(screen.getByText('Run my first sync now'));

      await waitFor(() => expect(runNowMock).toHaveBeenCalled());
      await screen.findByText('Pulled 3 new, 1 updated into your day.');
      expect(refetchTasksMock).toHaveBeenCalled();
      expect(refetchBlocksMock).toHaveBeenCalled();
      expect(refetchFlightPlanMock).toHaveBeenCalled();
    });

    it('Step 9: "Back to Connect" jumps back to step 7', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToRunSyncStep();

      fireEvent.click(screen.getByText('Back to Connect'));
      await screen.findByText('Connect a source');
    });

    it('Step 9: an all-failed sync shows an error-styled summary, does not block Finish (adversarial-review fix)', async () => {
      runNowMock.mockResolvedValue({
        ok: true, ran: [{ kind: 'sync_calendar', status: 'error', itemsCreated: 0, itemsUpdated: 0, log: 'boom' }],
      });
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToRunSyncStep();

      fireEvent.click(screen.getByText('Run my first sync now'));

      const msg = await screen.findByText('Sync failed — try again in a moment.');
      expect(msg.className).toContain('text-destructive');
      // The user can still finish after a failed run — the wizard never gets them stuck.
      fireEvent.click(screen.getByText('Finish'));
      await screen.findByText('You’re ready to plan');
      fireEvent.click(screen.getByText('Finish'));
      await waitFor(() => expect(prefsUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({ onboarded_at: expect.any(String) }),
      ));
    });

    it('Step 9: Skip/Back/Finish are disabled while a sync is in flight (adversarial-review fix)', async () => {
      let resolveRun!: (v: { ok: true; ran: { kind: string; status: string; itemsCreated: number; itemsUpdated: number; log: string }[] }) => void;
      runNowMock.mockImplementation(() => new Promise((resolve) => { resolveRun = resolve; }));
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToRunSyncStep();

      fireEvent.click(screen.getByText('Run my first sync now'));
      await waitFor(() => expect((screen.getByText('Skip') as HTMLButtonElement).disabled).toBe(true));
      expect((screen.getByText('Back') as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByText('Finish') as HTMLButtonElement).disabled).toBe(true);

      resolveRun({ ok: true, ran: [{ kind: 'sync_calendar', status: 'done', itemsCreated: 0, itemsUpdated: 0, log: '' }] });
    });
  });

  describe('completion', () => {
    it('Finish after Run sync records onboarded_at, logs one onboarding session, and closes the overlay', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await advanceToRunSyncStep();

      fireEvent.click(screen.getByText('Finish'));
      await screen.findByText('You’re ready to plan');
      fireEvent.click(screen.getByText('Finish'));

      await waitFor(() => expect(prefsUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({ onboarded_at: expect.any(String) }),
      ));
      await waitFor(() => expect(sessionOpenMock).toHaveBeenCalledWith('onboarding'));
      expect(sessionOpenMock).toHaveBeenCalledTimes(1);
      expect(sessionCloseMock).toHaveBeenCalledWith('s1', { status: 'completed' });

      await waitFor(() => expect(screen.queryByText('Run your first sync')).toBeNull());
    });

    it('Skip from the first setup step completes onboarding', async () => {
      setPrefs({ onboarded_at: null });
      mount();
      await screen.findByText('Time and place');

      fireEvent.click(screen.getByText('Skip'));

      await waitFor(() => expect(prefsUpdateMock).toHaveBeenCalledWith(
        expect.objectContaining({ onboarded_at: expect.any(String) }),
      ));
      await waitFor(() => expect(screen.queryByText('Time and place')).toBeNull());
    });

    it('a failed onboarded_at write toasts and leaves the wizard open (no session recorded)', async () => {
      prefsUpdateMock.mockRejectedValueOnce(new Error('offline'));
      setPrefs({ onboarded_at: null });
      mount();
      await screen.findByText('Time and place');

      fireEvent.click(screen.getByText('Skip'));

      await waitFor(() => expect(toastMock).toHaveBeenCalledWith('offline', 'error'));
      expect(sessionOpenMock).not.toHaveBeenCalled();
      expect(screen.queryByText('Time and place')).not.toBeNull();
    });

    it('completing a force-reopened (already-onboarded) wizard clears the force-open flag', async () => {
      setPrefs({ onboarded_at: '2020-01-01T00:00:00.000Z' });
      setOnboardingStepValue(7);
      setOnboardingForceOpenValue(true);
      mount();
      await screen.findByText('Connect a source');

      fireEvent.click(screen.getByText('Skip'));

      await waitFor(() => expect(onboardingForceOpenValue()).toBe(false));
      await waitFor(() => expect(screen.queryByText('Connect a source')).toBeNull());
    });
  });

  // Adversarial review caught both of these: reopening the wizard after onboarding
  // already completed is a T12-only path (T11 never showed the wizard post-completion
  // at all), and it exercised two real bugs.
  describe('reopen after completion (adversarial-review fixes)', () => {
    it('Trust dial hydrates from the owner\'s real saved prefs on reopen, not the pre-completion default', async () => {
      setPrefs({ onboarded_at: '2020-01-01T00:00:00.000Z', trust_mode: 'hands_off' });
      setOnboardingStepValue(8);
      setOnboardingForceOpenValue(true);
      mount();

      await screen.findByText('Trust dial');
      fireEvent.click(screen.getByText('Next'));
      await waitFor(() => expect(prefsUpdateMock).toHaveBeenCalledWith({ trust_mode: 'hands_off' }));
    });

    it('reopens at the resumed step after a full-page OAuth round trip, even though onboarding already completed', async () => {
      // Simulates the state right after a fresh SPA boot on the OAuth callback's
      // redirect: onboarded_at was already set before the round trip (module signals
      // reset to their defaults on the fresh load), and the resume marker survived
      // because localStorage — unlike in-memory signals — persists across the reload.
      localStorage.setItem('cp-ftue-resume', '1');
      window.history.replaceState({}, '', '/settings?google=connected');
      setPrefs({ onboarded_at: '2020-01-01T00:00:00.000Z' });
      setOnboardingStepValue(2); // the fresh-boot default, NOT the step the user was on
      setOnboardingForceOpenValue(false); // also reset by the fresh boot

      const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => undefined); // jsdom's close tears the page down
      mount();

      await waitFor(() => expect(toastMock).toHaveBeenCalledWith('Google account connected', 'success'));
      await screen.findByText('Trust dial'); // successful OAuth return resumes at the trust step
      expect(localStorage.getItem('cp-ftue-resume')).toBeNull();
      expect(window.location.search).toBe('');
      expect(JSON.parse(localStorage.getItem('cp-ftue-connect-result') ?? 'null')).toEqual({ status: 'connected', reason: '' });
      expect(closeSpy).toHaveBeenCalled();

      closeSpy.mockRestore();
      localStorage.removeItem('cp-ftue-connect-result');
      window.history.replaceState({}, '', '/'); // restore for other tests
    });

    it('a failed OAuth return also reopens the wizard, landing back on Connect to retry', async () => {
      localStorage.setItem('cp-ftue-resume', '1');
      window.history.replaceState({}, '', '/settings?google=error&reason=access_denied');
      setPrefs({ onboarded_at: '2020-01-01T00:00:00.000Z' });
      setOnboardingStepValue(2);
      setOnboardingForceOpenValue(false);

      const closeSpy = vi.spyOn(window, 'close').mockImplementation(() => undefined);
      mount();

      await waitFor(() => expect(toastMock).toHaveBeenCalledWith('Google connect failed: access_denied', 'error'));
      await screen.findByText('Connect a source'); // the user can retry the connection
      expect(JSON.parse(localStorage.getItem('cp-ftue-connect-result') ?? 'null')).toEqual({ status: 'error', reason: 'access_denied' });

      closeSpy.mockRestore();
      localStorage.removeItem('cp-ftue-connect-result');
      window.history.replaceState({}, '', '/');
    });
  });
});
