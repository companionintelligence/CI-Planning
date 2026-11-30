# Plan & Timer Duration

## Story: Monotonic non-negative elapsed duration

> As a user tracking focus blocks and schedule plans across time zones or daylight savings boundaries, elapsed minutes never turn negative even when start and end timestamps arrive out of order.

### Elapsed minutes clamp at zero and measure UTC delta

Reversed start/end pairs yield zero rather than negative minutes, and UTC instant subtraction ignores civil clock jumps.

```quint
type TimerSample = {
  startMin: int,
  endMin: int,
  elapsed: int,
}

pure val initial: TimerSample = {
  startMin: 0,
  endMin: 0,
  elapsed: 0,
}

pure def measure(s: TimerSample, delta: int): TimerSample =
  {
    ...s,
    endMin: s.endMin + delta,
    elapsed: if (s.endMin + delta >= s.startMin) (s.endMin + delta) - s.startMin else 0,
  }

pure def alwaysNonNegativeElapsed(s: TimerSample): bool =
  s.elapsed >= 0

pure def sometimesPositiveElapsed(s: TimerSample): bool =
  s.elapsed > 0
```
