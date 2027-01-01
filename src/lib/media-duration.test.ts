import { afterEach, beforeEach, expect, it, vi } from "vitest";

const decodeAudioData = vi.fn();
const getCachedAudioBuffer = vi.fn();
vi.mock("../audio/buffer-cache", () => ({
  getCachedAudioBuffer: (path: string) => getCachedAudioBuffer(path),
  getDecodeAudioContext: () => ({ decodeAudioData }),
}));
vi.mock("../platform/vfs-asset", () => ({
  resolveAssetBlob: vi.fn(async () => new Blob(["media"])),
}));
vi.mock("../vfs/engine", () => ({ vfsHas: () => true }));

import {
  clearMediaDuration,
  ensureMediaDurationSec,
  getMediaDurationSec,
  setMediaDurationSec,
} from "./media-duration";

/** What each fake media element reports once its src is set. */
type Outcome = { duration: number } | "error" | "never";
let outcome: Outcome = { duration: 42 };
let openElements = 0;
let maxOpenElements = 0;
const releases: Array<() => void> = [];
/** When true, elements wait for release() before reporting metadata. */
let holdMetadata = false;

class FakeMediaElement {
  preload = "";
  duration = Number.NaN;
  onloadedmetadata: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private open = false;

  set src(_url: string) {
    this.open = true;
    openElements++;
    maxOpenElements = Math.max(maxOpenElements, openElements);
    const report = () => {
      if (outcome === "never") return;
      if (outcome === "error") this.onerror?.();
      else {
        this.duration = outcome.duration;
        this.onloadedmetadata?.();
      }
    };
    if (holdMetadata) releases.push(report);
    else queueMicrotask(report);
  }

  removeAttribute(): void {
    if (this.open) openElements--;
    this.open = false;
  }

  load(): void {}
}

const paths = ["/assets/a.mp3", "/assets/b.mp3", "/assets/c.mp3", "/assets/d.mp3"];

beforeEach(() => {
  outcome = { duration: 42 };
  openElements = 0;
  maxOpenElements = 0;
  holdMetadata = false;
  releases.length = 0;
  getCachedAudioBuffer.mockReturnValue(undefined);
  vi.stubGlobal("document", { createElement: () => new FakeMediaElement() });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:fake");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  for (const path of paths) clearMediaDuration(path);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  decodeAudioData.mockReset();
});

it("reads audio duration from metadata without decoding", async () => {
  expect(await ensureMediaDurationSec("/assets/a.mp3")).toBe(42);
  expect(getMediaDurationSec("/assets/a.mp3")).toBe(42);
  expect(decodeAudioData).not.toHaveBeenCalled();
  expect(openElements).toBe(0);
});

it("uses an already decoded buffer instead of probing", async () => {
  getCachedAudioBuffer.mockReturnValue({ duration: 7.5 });
  expect(await ensureMediaDurationSec("/assets/a.mp3")).toBe(7.5);
  expect(maxOpenElements).toBe(0);
});

it("probes at most two files at once when a project opens", async () => {
  holdMetadata = true;
  const probes = paths.map((path) => ensureMediaDurationSec(path));
  await vi.waitFor(() => expect(releases.length).toBe(2));
  // Report metadata one element at a time until every probe has run.
  while (releases.length > 0) {
    releases.shift()?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  expect(await Promise.all(probes)).toEqual([42, 42, 42, 42]);
  expect(maxOpenElements).toBe(2);
  expect(openElements).toBe(0);
});

it("falls back to a one-off decode when the element cannot read the file", async () => {
  outcome = "error";
  decodeAudioData.mockResolvedValue({ duration: 3.25 });
  expect(await ensureMediaDurationSec("/assets/a.mp3")).toBe(3.25);
  expect(decodeAudioData).toHaveBeenCalledTimes(1);
});

it("gives up on an element that never reports metadata", async () => {
  vi.useFakeTimers();
  outcome = "never";
  decodeAudioData.mockResolvedValue({ duration: 9 });
  const probe = ensureMediaDurationSec("/assets/a.mp3");
  await vi.advanceTimersByTimeAsync(15000);
  expect(await probe).toBe(9);
  expect(openElements).toBe(0);
});

it("keeps the exact decoded duration over a late metadata estimate", async () => {
  holdMetadata = true;
  const probe = ensureMediaDurationSec("/assets/a.mp3");
  await vi.waitFor(() => expect(releases.length).toBe(1));
  // Playback decoded the file while the probe was still waiting.
  setMediaDurationSec("/assets/a.mp3", 41.98);
  releases.shift()?.();
  expect(await probe).toBe(41.98);
  expect(getMediaDurationSec("/assets/a.mp3")).toBe(41.98);
});
