import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent, screen, waitFor } from '@solidjs/testing-library';
import { DayTypeSetup } from './PlanningSetupSteps.js';

const forDay = vi.fn();
const setWindows = vi.fn();
vi.mock('../../lib/api.js', () => ({ api: {
  tags: { list: async () => ({ tags: [{ id: 'home', name: 'Home', kind: 'direction' }, { id: 'work', name: 'Work', kind: 'direction' }] }) },
  patternBlocks: { forDay: (...a: unknown[]) => forDay(...a), set: (...a: unknown[]) => setWindows(...a) },
} }));
vi.mock('../../stores/index.js', () => ({
  refetchPatternBlocks: vi.fn(), refetchPatternPrefs: vi.fn(), refetchTags: vi.fn(), showToast: vi.fn(),
}));

const noop = () => {};
const renderWorkday = (props: { wake?: string; bed?: string } = {}) =>
  render(() => <DayTypeSetup dayType="workday" busy={false} onBack={noop} onNext={noop} {...props} />);

/** Wait until the step has loaded its tags and windows, then press Save and continue. */
async function saveDefaults() {
  await waitFor(() => expect((screen.getByText('Save and continue') as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByText('Save and continue'));
  await waitFor(() => expect(setWindows).toHaveBeenCalledTimes(2));
}

beforeEach(() => {
  vi.clearAllMocks();
  forDay.mockResolvedValue({ windows: {
    home: [{ start_time: '07:00', end_time: '08:00' }, { start_time: '18:00', end_time: '23:00' }],
    work: [{ start_time: '09:00', end_time: '18:00' }],
  } });
  setWindows.mockResolvedValue({ ok: true });
});

describe('DayTypeSetup — first Workday defaults', () => {
  it('keeps the default windows between the wake-up and bedtime the owner set', async () => {
    renderWorkday({ wake: '08:00', bed: '22:00' });
    await saveDefaults();
    // Home's 07:00–08:00 lies before wake-up and is dropped; its 18:00–23:00 ends at bedtime.
    expect(setWindows).toHaveBeenCalledWith('home', 'workday', [{ start_time: '18:00', end_time: '22:00' }]);
    expect(setWindows).toHaveBeenCalledWith('work', 'workday', [{ start_time: '09:00', end_time: '18:00' }]);
  });

  it('saves the defaults unchanged when no wake-up or bedtime is given', async () => {
    renderWorkday();
    await saveDefaults();
    expect(setWindows).toHaveBeenCalledWith('home', 'workday', [
      { start_time: '07:00', end_time: '08:00' },
      { start_time: '18:00', end_time: '23:00' },
    ]);
  });
});
