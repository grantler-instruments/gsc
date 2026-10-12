import { useEffect } from "react";
import { audioEngine } from "../audio/engine";
import type { MediaFadeRelease } from "../lib/media-fade";
import {
  notifyStepPlaybackEnded,
  tryAdvanceSequenceIfStepPlaybackInactive,
} from "../lib/sequence-runner";
import { useFadeStore } from "../stores/fade";
import { useProjectStore } from "../stores/project";
import { hasRunningSequences, useTransportStore } from "../stores/transport";
import type { Cue } from "../types/cue";

function allProjectCues(state: { cueLists: { cues: Cue[] }[] }): Cue[] {
  return state.cueLists.flatMap((list) => list.cues);
}

const selectAudioSyncState = (s: {
  activeCueIds: string[];
  masterVolume: number;
  cueStartedAtMs: Record<string, number>;
  releasingCues: Record<string, MediaFadeRelease>;
}) => ({
  activeCueIds: s.activeCueIds,
  masterVolume: s.masterVolume,
  cueStartedAtMs: s.cueStartedAtMs,
  releasingCues: s.releasingCues,
});

function audioSyncStateChanged(
  prev: ReturnType<typeof selectAudioSyncState>,
  next: ReturnType<typeof selectAudioSyncState>,
): boolean {
  return (
    prev.activeCueIds !== next.activeCueIds ||
    prev.masterVolume !== next.masterVolume ||
    prev.cueStartedAtMs !== next.cueStartedAtMs ||
    prev.releasingCues !== next.releasingCues
  );
}

/** Bridges transport state to the audio engine. */
export function useAudioEngine(): void {
  useEffect(() => {
    const unlock = () => {
      void audioEngine.unlock();
    };
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock, { passive: true });

    audioEngine.onVoiceEnded((cueId) => {
      useTransportStore.getState().stopCue(cueId);
      notifyStepPlaybackEnded([cueId]);
      tryAdvanceSequenceIfStepPlaybackInactive();
    });

    const runSync = () => {
      const { activeCueIds, masterVolume, cueStartedAtMs, releasingCues } =
        useTransportStore.getState();
      const { cueLists, audioBuses } = useProjectStore.getState();
      if (activeCueIds.length === 0) {
        audioEngine.syncMixer(audioBuses, masterVolume);
        const runningSequences = useTransportStore.getState().runningSequences;
        if (!hasRunningSequences(runningSequences)) {
          void audioEngine.stopAll();
          return;
        }
        // Between sequence steps: abort stale sync work only. setRunningSequence can
        // fire this path before goMany for the next step; sync([]) here races with
        // that goMany and can stop the incoming step's voices. The next goMany sync
        // stops voices not in the new target set.
        audioEngine.cancelPendingSync();
        return;
      }
      const cues = allProjectCues({ cueLists });
      void audioEngine.sync(
        activeCueIds,
        cues,
        masterVolume,
        cueStartedAtMs,
        audioBuses,
        releasingCues,
      );
    };

    const syncMixerOnly = () => {
      const { masterVolume } = useTransportStore.getState();
      const { audioBuses } = useProjectStore.getState();
      audioEngine.syncMixer(audioBuses, masterVolume);
    };

    const updateLevels = () => {
      const { activeCueIds } = useTransportStore.getState();
      if (activeCueIds.length === 0) return;
      const cues = allProjectCues(useProjectStore.getState());
      audioEngine.updateActiveVoiceLevels(cues);
    };

    runSync();
    const unsubTransport = useTransportStore.subscribe((state, prev) => {
      if (audioSyncStateChanged(selectAudioSyncState(prev), selectAudioSyncState(state))) {
        if (state.activeCueIds !== prev.activeCueIds) {
          tryAdvanceSequenceIfStepPlaybackInactive();
        }
        runSync();
      } else if (prev.masterVolume !== state.masterVolume) {
        syncMixerOnly();
      }
    });

    const unsubProject = useProjectStore.subscribe((s, prev) => {
      if (s.cueLists !== prev.cueLists || s.audioBuses !== prev.audioBuses) {
        runSync();
      }
    });

    let prevFadeFrame = 0;
    let hadActiveFades = false;
    const unsubFade = useFadeStore.subscribe((s) => {
      const hasActiveFades = Object.keys(s.fadesByTargetId).length > 0;
      if (!hasActiveFades && !hadActiveFades) return;
      if (s.frameMs === prevFadeFrame) return;
      prevFadeFrame = s.frameMs;
      hadActiveFades = hasActiveFades;

      updateLevels();
    });

    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      audioEngine.onVoiceEnded(null);
      unsubTransport();
      unsubProject();
      unsubFade();
      void audioEngine.stopAll();
    };
  }, []);
}
