import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectStore } from "../stores/project";
import { useTransportStore } from "../stores/transport";
import { activeCues, resetTestProject, testCue } from "../test/fixtures/cues";
import { estimateCueDurationMs, estimateStepDurationMs } from "./cue-duration";
import { getPrimarySelectedCueId } from "./cue-selection";
import {
  canInlineRenameCue,
  canStopTarget,
  isMemoCue,
  isUtilityCue,
  resolveParallelGoIds,
} from "./cues";
import { isValidFadeTarget } from "./fade";
import { fireStepCues, playbackCueIdsInStep } from "./fire-step-cues";
import { walkParallelGroupChildren } from "./parallel-group-fire";
import { cueShowsPlaybackProgress } from "./playback-slice";
import { cancelSequence, runSequence } from "./sequence-runner";
import { triggerGoAndAdvance } from "./transport-actions";
import { triggerGo } from "./trigger";

function resetTransport() {
  useTransportStore.setState({
    isPlaying: false,
    activeCueId: null,
    activeCueIds: [],
    cueStartedAtMs: {},
    runningSequences: {},
    masterVolume: 1,
  });
}

function mockActions() {
  return {
    go: vi.fn<(id: string) => void>(),
    goMany: vi.fn<(ids: string[]) => void>(),
    stopMany: vi.fn<(ids: string[]) => void>(),
  };
}

const memo = (id: string, extra = {}) => testCue(id, `Memo ${id}`, "memo", extra);

describe("memo cue classification", () => {
  it("is a utility cue", () => {
    expect(isMemoCue(memo("m"))).toBe(true);
    expect(isMemoCue(testCue("a", "A", "audio"))).toBe(false);
    expect(isUtilityCue(memo("m"))).toBe(true);
  });

  it("stays renamable inline, unlike other utility cues", () => {
    expect(canInlineRenameCue(memo("m"))).toBe(true);
    expect(canInlineRenameCue(testCue("a", "A", "audio"))).toBe(true);
    expect(canInlineRenameCue(testCue("w", "Wait", "wait"))).toBe(false);
    expect(canInlineRenameCue(testCue("s", "Stop", "stop"))).toBe(false);
  });

  it("cannot be targeted by stop or fade cues", () => {
    const target = memo("m");
    expect(canStopTarget(target)).toBe(false);
    expect(isValidFadeTarget("volumeFade", target)).toBe(false);
    expect(isValidFadeTarget("opacityFade", target)).toBe(false);
    expect(isValidFadeTarget("panFade", target)).toBe(false);
    expect(isValidFadeTarget("lightFade", target)).toBe(false);
  });

  it("shows no playback progress", () => {
    expect(cueShowsPlaybackProgress(memo("m"))).toBe(false);
  });
});

describe("memo cue GO", () => {
  beforeEach(resetTransport);

  it("does nothing on GO", () => {
    const cue = memo("m");
    const actions = mockActions();

    expect(triggerGo(cue, [cue], actions)).toEqual({ triggered: [], emptyContainer: false });
    expect(actions.go).not.toHaveBeenCalled();
    expect(actions.goMany).not.toHaveBeenCalled();
    expect(actions.stopMany).not.toHaveBeenCalled();
  });

  it("moves the playhead to the next cue without playing anything", () => {
    resetTestProject([memo("m"), testCue("a", "A", "audio")]);
    useProjectStore.getState().selectCue("m");

    triggerGoAndAdvance(activeCues()[0]);

    const list = useProjectStore.getState().cueLists[0];
    expect(getPrimarySelectedCueId(list?.selectedCueIds ?? [])).toBe("a");
    expect(useTransportStore.getState().activeCueIds).toEqual([]);
  });
});

describe("memo cue inside containers", () => {
  beforeEach(resetTransport);

  it("is skipped in a sequence step", () => {
    const cues = [memo("m"), testCue("a", "A", "audio")];
    const actions = mockActions();

    fireStepCues(["m", "a"], cues, actions);

    expect(actions.goMany).toHaveBeenCalledWith(["a"]);
    expect(playbackCueIdsInStep(["m", "a"], cues)).toEqual(["a"]);
  });

  it("fires nothing when a step contains only a memo", () => {
    const cues = [memo("m")];
    const actions = mockActions();

    fireStepCues(["m"], cues, actions);

    expect(actions.go).not.toHaveBeenCalled();
    expect(actions.goMany).not.toHaveBeenCalled();
    expect(actions.stopMany).not.toHaveBeenCalled();
  });

  it("is skipped in a parallel group", () => {
    const cues = [
      testCue("par", "Par", "group"),
      memo("m", { parentId: "par" }),
      testCue("a", "A", "audio", { parentId: "par" }),
    ];
    const actions = { goMany: vi.fn(), stopMany: vi.fn() };

    const leafIds = walkParallelGroupChildren(cues[0], cues, new Map(), actions);

    expect(leafIds).toEqual(["a"]);
    expect(resolveParallelGoIds(cues[0], cues)).toEqual(["a"]);
  });

  it("does not stretch step duration", () => {
    const cues = [memo("m"), testCue("w", "Wait", "wait", { waitDurationSec: 2 })];

    expect(estimateCueDurationMs(cues[0], cues)).toBe(100);
    expect(estimateStepDurationMs(["m", "w"], cues)).toBe(2000);
  });
});

describe("memo cue in a running sequence", () => {
  beforeEach(() => {
    resetTransport();
    vi.useFakeTimers();
  });

  afterEach(() => {
    cancelSequence("seq");
    vi.useRealTimers();
  });

  it("passes through a memo step without stalling", () => {
    const cues = [
      testCue("seq", "Seq", "sequence"),
      memo("m", { parentId: "seq" }),
      testCue("a", "A", "audio", { parentId: "seq", assetPath: "a.wav" }),
    ];
    resetTestProject(cues);

    expect(runSequence(cues[0], cues)).toEqual({ started: true, stepCount: 2 });
    expect(useTransportStore.getState().runningSequences.seq).toMatchObject({
      currentStep: 0,
      stepCueIds: ["m"],
    });

    vi.advanceTimersByTime(100);

    expect(useTransportStore.getState().runningSequences.seq).toMatchObject({
      currentStep: 1,
      stepCueIds: ["a"],
    });
  });
});

describe("adding a memo cue", () => {
  it("creates a memo without media, timing or output fields", () => {
    resetTestProject([]);
    useProjectStore.getState().addCue({ name: "ACT 2", type: "memo" });

    const cue = activeCues()[0];
    expect(cue).toMatchObject({ name: "ACT 2", type: "memo" });
    expect(cue?.assetPath).toBeUndefined();
    expect(cue?.volume).toBeUndefined();
    expect(cue?.waitDurationSec).toBeUndefined();
    expect(cue?.midi).toBeUndefined();
    expect(cue?.osc).toBeUndefined();
    expect(cue?.dmx).toBeUndefined();
  });
});
