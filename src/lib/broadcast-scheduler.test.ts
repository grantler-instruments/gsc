import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBroadcastScheduler } from "./broadcast-scheduler";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("waits for changes to settle before broadcasting", () => {
  const run = vi.fn();
  const scheduler = createBroadcastScheduler(run, { debounceMs: 80, maxWaitMs: 250 });
  scheduler.schedule();
  vi.advanceTimersByTime(50);
  scheduler.schedule();
  vi.advanceTimersByTime(79);
  expect(run).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(run).toHaveBeenCalledOnce();
});

it("still broadcasts during a steady stream of changes", () => {
  const run = vi.fn();
  const scheduler = createBroadcastScheduler(run, { debounceMs: 80, maxWaitMs: 250 });
  // Playback progress: a change every 50 ms for one second.
  for (let t = 0; t < 1000; t += 50) {
    scheduler.schedule();
    vi.advanceTimersByTime(50);
  }
  expect(run.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(run.mock.calls.length).toBeLessThanOrEqual(5);
});

it("drops a pending broadcast on cancel", () => {
  const run = vi.fn();
  const scheduler = createBroadcastScheduler(run, { debounceMs: 80, maxWaitMs: 250 });
  scheduler.schedule();
  scheduler.cancel();
  vi.advanceTimersByTime(1000);
  expect(run).not.toHaveBeenCalled();
});
