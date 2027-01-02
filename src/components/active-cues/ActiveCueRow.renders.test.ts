// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type CuePlaybackProgress, usePlaybackStore } from "../../stores/playback";
import { resetTestProject, testCue } from "../../test/fixtures/cues";
import { GscThemeProvider } from "../../theme/GscThemeProvider";
import { ActiveCueRow } from "./ActiveCueRow";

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

// The badge renders once per row render: a cheap row render counter.
let rowRenders = 0;
vi.mock("../CueTypeIcon", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../CueTypeIcon")>();
  return {
    ...actual,
    CueTypeBadge: (props: Parameters<typeof actual.CueTypeBadge>[0]) => {
      rowRenders++;
      return actual.CueTypeBadge(props);
    },
  };
});

// No canvas or decoding here; the waveform itself is not under test.
vi.mock("../AudioWaveform", () => ({ AudioWaveform: () => null }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const cue = testCue("c0", "Intro", "audio", { number: "1", assetPath: "/a/intro.wav" });
let root: Root;
let container: HTMLElement;

beforeEach(async () => {
  resetTestProject([cue]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      createElement(
        GscThemeProvider,
        null,
        createElement(ActiveCueRow, {
          cue,
          isPrimary: false,
          selected: false,
          onSelect: () => {},
          onStop: () => {},
        }),
      ),
    );
  });
  rowRenders = 0;
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  usePlaybackStore.getState().clear();
});

it("playback progress updates the bar without re-rendering the active cue row", async () => {
  for (let tick = 1; tick <= 5; tick++) {
    await act(async () =>
      usePlaybackStore.getState().setProgress([
        {
          cueId: cue.id,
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
  expect(rowRenders).toBe(0);
  expect(container.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("50");
});
