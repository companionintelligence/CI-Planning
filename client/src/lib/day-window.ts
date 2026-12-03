/** An availability window as `HH:MM` local times. */
export interface DayWindow {
  start_time: string;
  end_time: string;
}

/** `"08:30"` → `510`, or `NaN` for anything that is not a time of day. */
function toMinutes(hhmm: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}

function toHHMM(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/**
 * Keep each window inside the owner's day: nothing before wake-up, nothing after bedtime.
 * A window that starts or ends outside is clipped to the day, and one that falls entirely
 * outside is dropped. If wake and bedtime do not form a day (bedtime is not after wake-up),
 * or a window is malformed, the window is returned as it was.
 */
export function clampWindowsToDay(windows: DayWindow[], wake: string, bed: string): DayWindow[] {
  const dayStart = toMinutes(wake);
  const dayEnd = toMinutes(bed);
  if (!(dayStart < dayEnd)) return windows;
  return windows.flatMap((window) => {
    const start = toMinutes(window.start_time);
    const end = toMinutes(window.end_time);
    if (Number.isNaN(start) || Number.isNaN(end)) return [window];
    const clippedStart = Math.max(start, dayStart);
    const clippedEnd = Math.min(end, dayEnd);
    return clippedEnd > clippedStart ? [{ start_time: toHHMM(clippedStart), end_time: toHHMM(clippedEnd) }] : [];
  });
}
