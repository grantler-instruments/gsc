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
  isEngineManagedPlaybackCue,
  isFinitePlaybackComplete,
  type PlaybackBounds,
} from "../lib/playback-slice";
import {
  notifyStepPlaybackEnded,
  tryAdvanceSequenceIfStepPlaybackInactive,
} from "../lib/sequence-runner";
import { transportNowMs } from "../lib/transport-clock";
import { isWaitCue } from "../lib/wait";
import type { CuePlaybackProgress } from "../stores/playback";
import { usePlaybackStore } from "../stores/playback";
import { useProjectStore } from "../stores/project";
import { type RunningSequence, useTransportStore } from "../stores/transport";
import type { Cue } from "../types/cue";

interface PlaybackSession {
  /** Transport clock ms when the cue entered activeCueIds — not when bounds were resolved. */
  goAtMs: number;
  bounds: PlaybackBounds;
}

/** All cues across every list — playback (incl. hot cues) can span lists. */
function allProjectCuesById(): Map<string, Cue> {
  const cues = useProjectStore.getState().cueLists.flatMap((l) => l.cues);
  return new Map(cues.map((c) => [c.id, c]));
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
  return (
    activeCueIds.length > 0 ||
    Object.keys(runningSequences).length > 0 ||
    runningSequencesHaveWaitProgress(runningSequences)
  );
}

/** Progress tick may stop/notify; video completion stays on the media element sync path. */
function cueCompletesViaProgressTick(cue: Cue): boolean {
  return !isEngineManagedPlaybackCue(cue) || cue.type === "audio";
}

export function usePlaybackProgress(): void {
  const sessionsRef = useRef(new Map<string, PlaybackSession>());
  const goAtByCueIdRef = useRef(new Map<string, number>());
  const probedPathsRef = useRef(new Set<string>());
  const ensureTickLoopRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let rafId = 0;
    let ticking = false;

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
        goAtMs: goAtByCueIdRef.current.get(cueId) ?? transportNowMs(),
        bounds: createPlaybackBounds(cue, sourceDurationSec),
      });
    };

    const refreshSessionBounds = (cueId: string, cue: Cue) => {
      const session = sessionsRef.current.get(cueId);
      if (!session) return;
      const sourceDurationSec = cue.assetPath ? getMediaDurationSec(cue.assetPath) : undefined;
      session.bounds = createPlaybackBounds(cue, sourceDurationSec);
    };

    const syncSessions = (activeCueIds: string[]) => {
      const now = transportNowMs();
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
          refreshSessionBounds(id, cue);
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
      const now = transportNowMs();
      const entries: CuePlaybackProgress[] = [];
      const completedCueIds: string[] = [];

      for (const runningSequence of Object.values(runningSequences)) {
        const stepElapsedSec = (now - runningSequence.stepStartedAtMs) / 1000;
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
          const elapsedSec = (now - session.goAtMs) / 1000;
          const snapshot = computePlaybackProgressWithBounds(session.bounds, elapsedSec);

          entries.push({
            cueId,
            elapsedSec,
            sliceSec: session.bounds.sliceSec,
            ...snapshot,
          });

          if (isFinitePlaybackComplete(session.bounds, elapsedSec)) {
            const cue = cueById.get(cueId);
            if (cue && cueCompletesViaProgressTick(cue)) {
              completedCueIds.push(cueId);
            }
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
        const goAtMs = goAtByCueIdRef.current.get(cueId) ?? now;
        const elapsedSec = (now - goAtMs) / 1000;
        const snapshot = computePlaybackProgressWithBounds(bounds, elapsedSec);

        entries.push({
          cueId,
          elapsedSec,
          sliceSec: bounds.sliceSec,
          ...snapshot,
        });

        if (isFinitePlaybackComplete(bounds, elapsedSec) && cueCompletesViaProgressTick(cue)) {
          completedCueIds.push(cueId);
        }
      }

      if (entries.length > 0) {
        usePlaybackStore.getState().setProgress(entries);
      } else if (!needsProgressUpdates(activeCueIds, runningSequences)) {
        usePlaybackStore.getState().clear();
      }

      if (completedCueIds.length > 0) {
        useTransportStore.getState().stopMany(completedCueIds);
        notifyStepPlaybackEnded(completedCueIds);
      }

      tryAdvanceSequenceIfStepPlaybackInactive();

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
      if (
        state.activeCueIds !== prev.activeCueIds ||
        state.runningSequences !== prev.runningSequences
      ) {
        tryAdvanceSequenceIfStepPlaybackInactive();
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
