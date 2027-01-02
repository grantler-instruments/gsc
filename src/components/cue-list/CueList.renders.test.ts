// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { triggerGoAndAdvance } from "../../lib/transport-actions";
import { type CuePlaybackProgress, usePlaybackStore } from "../../stores/playback";
import { useTransportStore } from "../../stores/transport";
import { resetTestProject, testCue } from "../../test/fixtures/cues";
import { GscThemeProvider } from "../../theme/GscThemeProvider";
import { CueList } from "./CueList";

// Node's own (file-less) localStorage shadows the DOM one; persisted stores need a working one.
vi.hoisted(() => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => data.set(k, String(v)),
      removeItem: (k: string) => data.delete(k),
      clear: () => data.clear(),
      key: (i: number) => [...data.keys()][i] ?? null,
      get length() {
        return data.size;
      },
    },
  });
});

const rowRenders = new Map<string, number>();

vi.mock("./useCueRowDrop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./useCueRowDrop")>();
  return {
    ...actual,
    useCueRowDrop: (...args: Parameters<typeof actual.useCueRowDrop>) => {
      const cueId = (args[0] as { cue: { id: string } }).cue.id;
      rowRenders.set(cueId, (rowRenders.get(cueId) ?? 0) + 1);
      return actual.useCueRowDrop(...args);
    },
  };
});

// Enough rows that a whole-list re-render is obvious.
const CUE_COUNT = 40;
const cues = Array.from({ length: CUE_COUNT }, (_, i) =>
  testCue(`c${i}`, `Cue ${i}`, "audio", { number: String(i + 1), assetPath: `/a/${i}.wav` }),
);

let root: Root;
let container: HTMLElement;

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(async () => {
  resetTestProject(cues);
  useTransportStore.getState().panic();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(createElement(GscThemeProvider, null, createElement(CueList)));
  });
  rowRenders.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  useTransportStore.getState().panic();
});

describe("CueList re-renders", () => {
  it("GO re-renders only the rows whose state changed", async () => {
    await act(async () => triggerGoAndAdvance(cues[0]));
    // The fired row (now active) and the next row (now selected).
    expect(Object.fromEntries(rowRenders)).toEqual({ c0: 1, c1: 1 });
  });

  it("stop without running sequences re-renders no unrelated rows", async () => {
    await act(async () => triggerGoAndAdvance(cues[0]));
    rowRenders.clear();
    await act(async () => useTransportStore.getState().stop());
    expect([...rowRenders.keys()]).toEqual(["c0"]);
  });

  it("a sequence step re-renders only its root and step rows", async () => {
    await act(async () =>
      useTransportStore.getState().setRunningSequence("c5", {
        rootId: "c5",
        currentStep: 0,
        stepCount: 1,
        stepCueIds: ["c6"],
        stepStartedAtMs: 0,
        scope: "main",
      }),
    );
    // The root turns active and its current step highlights; nothing else.
    expect([...rowRenders.keys()].sort()).toEqual(["c5", "c6"]);
  });

  it("playback progress updates the bar without re-rendering the playing row", async () => {
    await act(async () => triggerGoAndAdvance(cues[0]));
    rowRenders.clear();
    for (let tick = 1; tick <= 5; tick++) {
      await act(async () =>
        usePlaybackStore.getState().setProgress([
          {
            cueId: "c0",
            elapsedSec: tick,
            sliceSec: 10,
            positionSec: tick,
            endSec: 10,
            progress: tick / 10,
            looping: false,
          } satisfies CuePlaybackProgress,
        ]),
      );
    }
    expect(rowRenders.size).toBe(0);
    expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(
      "50",
    );
  });
});
