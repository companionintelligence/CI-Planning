import { describe, it, expect } from 'vitest';
import { clampWindowsToDay } from './day-window.js';

describe('clampWindowsToDay', () => {
  it('clips a window that starts before wake-up and one that ends after bedtime', () => {
    expect(clampWindowsToDay([{ start_time: '18:00', end_time: '23:00' }], '08:00', '22:00'))
      .toEqual([{ start_time: '18:00', end_time: '22:00' }]);
    expect(clampWindowsToDay([{ start_time: '07:00', end_time: '09:30' }], '08:00', '22:00'))
      .toEqual([{ start_time: '08:00', end_time: '09:30' }]);
  });

  it('drops a window that lies entirely outside the day', () => {
    expect(clampWindowsToDay([{ start_time: '07:00', end_time: '08:00' }, { start_time: '18:00', end_time: '21:00' }], '08:00', '22:00'))
      .toEqual([{ start_time: '18:00', end_time: '21:00' }]);
  });

  it('leaves windows that already fit unchanged', () => {
    const windows = [{ start_time: '09:00', end_time: '18:00' }];
    expect(clampWindowsToDay(windows, '08:00', '22:00')).toEqual(windows);
  });

  it('returns the windows as given when wake and bedtime do not form a day', () => {
    const windows = [{ start_time: '07:00', end_time: '23:00' }];
    expect(clampWindowsToDay(windows, '22:00', '08:00')).toEqual(windows);
    expect(clampWindowsToDay(windows, 'nonsense', '22:00')).toEqual(windows);
  });

  it('keeps a malformed window as it was rather than inventing a time', () => {
    const windows = [{ start_time: 'later', end_time: '10:00' }];
    expect(clampWindowsToDay(windows, '08:00', '22:00')).toEqual(windows);
  });
});
