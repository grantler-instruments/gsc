export interface BroadcastScheduler {
  /** Note a change; the broadcast runs once changes settle, or after maxWaitMs at most. */
  schedule(): void;
  /** Drop a pending broadcast. */
  cancel(): void;
}

/**
 * Debounce with a maximum wait. A plain debounce never fires while changes
 * keep arriving faster than its delay (playback progress every 50 ms starved an
 * 80 ms debounce, so remotes only caught up when playback stopped).
 */
export function createBroadcastScheduler(
  run: () => void,
  { debounceMs, maxWaitMs }: { debounceMs: number; maxWaitMs: number },
): BroadcastScheduler {
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** When the first change of the pending batch arrived. */
  let firstChangeMs = 0;

  const fire = () => {
    timer = null;
    run();
  };

  return {
    schedule() {
      const now = Date.now();
      if (timer === null) {
        firstChangeMs = now;
      } else {
        clearTimeout(timer);
      }
      const untilMaxWait = Math.max(0, firstChangeMs + maxWaitMs - now);
      timer = setTimeout(fire, Math.min(debounceMs, untilMaxWait));
    },
    cancel() {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
