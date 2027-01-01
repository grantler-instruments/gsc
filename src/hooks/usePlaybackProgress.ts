import { useEffect, useRef } from "react";
import {
  ensureMediaDurationSec,
  getMediaDurationSec,
  prefetchMediaDurations,
} from "../lib/media-duration";
import {
  computePlaybackProgressWithBounds,
  createPlaybackBounds,
  cueNeedsKnownDuration,
  cueShowsPlaybackProgress,
  isFinitePlaybackComplete,
  type PlaybackBounds,
} from "../lib/playback-slice";
import { notifyStepPlaybackEnded } from "../lib/sequence-runner";
import { isWaitCue } from "../lib/wait";
import type { CuePlaybackProgress } from "../stores/playback";
import { usePlaybackStore } from "../stores/playback";
import { useProjectStore } from "../stores/project";
import { type RunningSequence, useTransportStore } from "../stores/transport";
import type { Cue } from "../types/cue";

interface PlaybackSession {
  /** Wall-clock when the cue entered activeCueIds — not when bounds were resolved. */
  goAtMs: number;
  bounds: PlaybackBounds;
}

/**
 * How often progress is written to the playback store while cues run. Every
 * write re-renders the playing rows and their waveforms; the clock shows
 * tenths of a second, so 20 Hz loses nothing visible. Cue completion is still
 * checked every frame, and a change in the playing cues publishes at once.
 */
export const PROGRESS_PUBLISH_INTERVAL_MS = 50;

export interface ProgressPublishState {
  /** Comma-joined cue ids of the last published entries. */
  keys: string;
  /** performance.now() of the last publish. */
  atMs: number;
}

/** Publish when the playing cues changed, a cue completed, or the interval passed. */
export function shouldPublishProgress(
  last: ProgressPublishState,
  keys: string,
  anyCompleted: boolean,
  nowMs: number,
): boolean {
  return keys !== last.keys || anyCompleted || nowMs - last.atMs >= PROGRESS_PUBLISH_INTERVAL_MS;
}

let cueMapCache: { cueLists: unknown; byId: Map<string, Cue> } | null = null;

/** All cues across every list — playback (incl. hot cues) can span lists. */
function allProjectCuesById(): Map<string, Cue> {
  const { cueLists } = useProjectStore.getState();
  // Called every frame: rebuild only when the project changed.
  if (cueMapCache?.cueLists !== cueLists) {
    const cues = cueLists.flatMap((l) => l.cues);
    cueMapCache = { cueLists, byId: new Map(cues.map((c) => [c.id, c])) };
  }
  return cueMapCache.byId;
}

function runningSequencesHaveWaitProgress(
  runningSequences: Record<string, RunningSequence>,
): boolean {
  if (Object.keys(runningSequences).length === 0) return false;
  const cueById = allProjectCuesById();
  return Object.values(runningSequences).some((seq) =>
    seq.stepCueIds.some((id) => {
      const cue = cueById.get(id);
      return cue !== undefined && isWaitCue(cue);
    }),
  );
}

function needsProgressUpdates(
  activeCueIds: string[],
  runningSequences: Record<string, RunningSequence>,
): boolean {
  return activeCueIds.length > 0 || runningSequencesHaveWaitProgress(runningSequences);
}

export function usePlaybackProgress(): void {
  const sessionsRef = useRef(new Map<string, PlaybackSession>());
  const goAtByCueIdRef = useRef(new Map<string, number>());
  const probedPathsRef = useRef(new Set<string>());
  const ensureTickLoopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let rafId = 0;
    let ticking = false;
    const lastPublish: ProgressPublishState = { keys: "", atMs: Number.NEGATIVE_INFINITY };

    const stopTickLoop = () => {
      ticking = false;
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const clearIdleState = () => {
      sessionsRef.current.clear();
      goAtByCueIdRef.current.clear();
      usePlaybackStore.getState().clear();
      lastPublish.keys = "";
    };

    const tryStartSession = (cueId: string, cue: Cue) => {
      if (sessionsRef.current.has(cueId)) return;

      const sourceDurationSec = cue.assetPath ? getMediaDurationSec(cue.assetPath) : undefined;
      const assetPath = cue.assetPath;

      if (cueNeedsKnownDuration(cue) && sourceDurationSec === undefined) {
        if (assetPath && !probedPathsRef.current.has(assetPath)) {
          probedPathsRef.current.add(assetPath);
          prefetchMediaDurations([assetPath]);
        }
        if (!assetPath) return;
        void ensureMediaDurationSec(assetPath).then((durationSec) => {
          // Retrying without a duration would re-enter here on the same microtask queue forever.
          if (durationSec === undefined) return;
          const { activeCueIds: currentActive } = useTransportStore.getState();
          if (currentActive.includes(cueId)) {
            tryStartSession(cueId, cue);
            ensureTickLoopRef.current?.();
          }
        });
        return;
      }

      sessionsRef.current.set(cueId, {
        goAtMs: goAtByCueIdRef.current.get(cueId) ?? Date.now(),
        bounds: createPlaybackBounds(cue, sourceDurationSec),
      });
    };

    const syncSessions = (activeCueIds: string[]) => {
      const now = Date.now();
      const { cueStartedAtMs } = useTransportStore.getState();
      const cueById = allProjectCuesById();

      for (const id of activeCueIds) {
        const transportGoAt = cueStartedAtMs[id];
        if (transportGoAt !== undefined) {
          goAtByCueIdRef.current.set(id, transportGoAt);
        } else if (!goAtByCueIdRef.current.has(id)) {
          goAtByCueIdRef.current.set(id, now);
        }

        const session = sessionsRef.current.get(id);
        const resolvedGoAt = goAtByCueIdRef.current.get(id) ?? now;
        if (session && session.goAtMs !== resolvedGoAt) {
          session.goAtMs = resolvedGoAt;
        }

        const cue = cueById.get(id);
        if (cue && cueShowsPlaybackProgress(cue)) {
          tryStartSession(id, cue);
        }
      }

      for (const id of [...sessionsRef.current.keys()]) {
        if (!activeCueIds.includes(id)) {
          sessionsRef.current.delete(id);
        }
      }

      for (const id of [...goAtByCueIdRef.current.keys()]) {
        if (!activeCueIds.includes(id)) {
          goAtByCueIdRef.current.delete(id);
        }
      }
    };

    const tick = () => {
      if (!ticking) return;

      const { activeCueIds, runningSequences } = useTransportStore.getState();
      const cueById = allProjectCuesById();
      const nowWall = Date.now();
      const nowPerf = performance.now();
      const entries: CuePlaybackProgress[] = [];
      const completedCueIds: string[] = [];

      for (const runningSequence of Object.values(runningSequences)) {
        const stepElapsedSec = (nowPerf - runningSequence.stepStartedAtMs) / 1000;
        for (const cueId of runningSequence.stepCueIds) {
          const cue = cueById.get(cueId);
          if (!cue || !isWaitCue(cue)) continue;
          const bounds = createPlaybackBounds(cue);
          const snapshot = computePlaybackProgressWithBounds(bounds, stepElapsedSec);
          entries.push({
            cueId,
            elapsedSec: stepElapsedSec,
            sliceSec: bounds.sliceSec,
            ...snapshot,
          });
        }
      }

      for (const cueId of activeCueIds) {
        const session = sessionsRef.current.get(cueId);
        if (session) {
          const elapsedSec = (nowWall - session.goAtMs) / 1000;
          const snapshot = computePlaybackProgressWithBounds(session.bounds, elapsedSec);

          entries.push({
            cueId,
            elapsedSec,
            sliceSec: session.bounds.sliceSec,
            ...snapshot,
          });

          if (isFinitePlaybackComplete(session.bounds, elapsedSec)) {
            completedCueIds.push(cueId);
          }
          continue;
        }

        const cue = cueById.get(cueId);
        if (!cue || !cueShowsPlaybackProgress(cue)) continue;

        const sourceDurationSec = cue.assetPath ? getMediaDurationSec(cue.assetPath) : undefined;
        if (cueNeedsKnownDuration(cue) && sourceDurationSec === undefined) {
          continue;
        }

        const bounds = createPlaybackBounds(cue, sourceDurationSec);
        const goAtMs = goAtByCueIdRef.current.get(cueId) ?? nowWall;
        const elapsedSec = (nowWall - goAtMs) / 1000;
        const snapshot = computePlaybackProgressWithBounds(bounds, elapsedSec);

        entries.push({
          cueId,
          elapsedSec,
          sliceSec: bounds.sliceSec,
          ...snapshot,
        });

        if (isFinitePlaybackComplete(bounds, elapsedSec)) {
          completedCueIds.push(cueId);
        }
      }

      if (entries.length > 0) {
        const keys = entries.map((e) => e.cueId).join(",");
        if (shouldPublishProgress(lastPublish, keys, completedCueIds.length > 0, nowPerf)) {
          usePlaybackStore.getState().setProgress(entries);
          lastPublish.keys = keys;
          lastPublish.atMs = nowPerf;
        }
      } else if (!needsProgressUpdates(activeCueIds, runningSequences)) {
        usePlaybackStore.getState().clear();
        lastPublish.keys = "";
      }

      if (completedCueIds.length > 0) {
        useTransportStore.getState().stopMany(completedCueIds);
        notifyStepPlaybackEnded(completedCueIds);
      }

      const transport = useTransportStore.getState();
      if (needsProgressUpdates(transport.activeCueIds, transport.runningSequences)) {
        rafId = requestAnimationFrame(tick);
      } else {
        stopTickLoop();
        clearIdleState();
      }
    };

    const ensureTickLoop = () => {
      const { activeCueIds, runningSequences } = useTransportStore.getState();
      syncSessions(activeCueIds);

      if (needsProgressUpdates(activeCueIds, runningSequences)) {
        if (!ticking) {
          ticking = true;
          rafId = requestAnimationFrame(tick);
        }
      } else {
        stopTickLoop();
        clearIdleState();
      }
    };

    ensureTickLoopRef.current = ensureTickLoop;

    ensureTickLoop();

    const unsub = useTransportStore.subscribe((state, prev) => {
      if (
        state.activeCueIds === prev.activeCueIds &&
        state.runningSequences === prev.runningSequences &&
        state.cueStartedAtMs === prev.cueStartedAtMs
      ) {
        return;
      }
      ensureTickLoop();
    });

    return () => {
      ensureTickLoopRef.current = null;
      unsub();
      stopTickLoop();
      clearIdleState();
    };
  }, []);
}
