import { afterEach, describe, expect, it, vi } from "vitest";
import type { CueList } from "../lib/cue-lists";
import { getMemoryPressure } from "../platform/performance-stats";
import type { Cue } from "../types/cue";
import {
  computeProtectedPaths,
  memoryShortfallBytes,
  planEviction,
  preloadProtectedAudio,
  resetPreloadsForTest,
  startMemoryManager,
} from "./memory-manager";

vi.mock("../platform/performance-stats", () => ({ getMemoryPressure: vi.fn() }));
const cue = (id: string): Cue => ({ id, type: "audio", assetPath: `/assets/${id}.wav` }) as Cue;
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});
describe("media memory pressure", () => {
  it("does nothing with normal or unavailable RAM readings", () => {
    for (const availableMb of [8192, 1638.4, NaN, -1]) {
      expect(memoryShortfallBytes({ availableMb, totalMb: 16384, processMb: 0 })).toBe(0);
    }
    expect(memoryShortfallBytes({ availableMb: 0, totalMb: 0, processMb: 0 })).toBe(0);
  });
  it("targets the recovery headroom only below the low threshold", () => {
    expect(memoryShortfallBytes({ availableMb: 512, totalMb: 8192, processMb: 0 })).toBe(
      1024 * 1024 * 1024,
    );
  });
  it("protects playing, selected, upcoming and hot cues sharing asset paths", () => {
    const cues = Array.from({ length: 9 }, (_, i) => cue(String(i)));
    const lists = [
      { id: "main", cues, selectedCueIds: ["1"] },
      { id: "hot", kind: "hot", cues: [cue("hot")], selectedCueIds: [] },
    ] as CueList[];
    const protectedPaths = computeProtectedPaths({
      cueLists: lists,
      activeCueIds: ["8"],
      runningSequences: {},
    });
    expect([...protectedPaths].sort()).toEqual(
      ["1", "2", "3", "4", "5", "6", "8", "hot"].map((id) => `/assets/${id}.wav`).sort(),
    );
  });
  it("never plans protected buffers or blobs and evicts oldest first", () => {
    const candidates = [
      { path: "protected", kind: "blob" as const, bytes: 100, lastUsedMs: 0 },
      { path: "new", kind: "buffer" as const, bytes: 100, lastUsedMs: 2 },
      { path: "old", kind: "buffer" as const, bytes: 100, lastUsedMs: 1 },
    ];
    expect(planEviction(candidates, new Set(["protected"]), 100).map((c) => c.path)).toEqual([
      "old",
    ]);
  });
  it("polls only when enabled and stops on teardown", async () => {
    vi.useFakeTimers();
    vi.mocked(getMemoryPressure).mockResolvedValue(null);
    const unsubscribe = vi.fn();
    const options = {
      getProtection: () => ({ cueLists: [], activeCueIds: [], runningSequences: {} }),
      subscribe: () => unsubscribe,
      pollPressure: false,
    };
    const stopDisabled = startMemoryManager(options);
    await vi.advanceTimersByTimeAsync(10000);
    expect(getMemoryPressure).not.toHaveBeenCalled();
    stopDisabled();
    const stop = startMemoryManager({ ...options, pollPressure: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(getMemoryPressure).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(getMemoryPressure).toHaveBeenCalledTimes(2);
  });
});

it("releases only unprotected buffers under measured low RAM", async () => {
  vi.useFakeTimers();
  const cache = await import("./buffer-cache");
  const entries = vi.spyOn(cache, "listAudioCacheEntries").mockReturnValue([
    { path: "/assets/playing.wav", bytes: 1024, lastUsedMs: 0 },
    { path: "/assets/old.wav", bytes: 1024, lastUsedMs: 1 },
  ]);
  const evict = vi.spyOn(cache, "evictAudioBuffer").mockReturnValue(1024);
  vi.mocked(getMemoryPressure).mockResolvedValue({
    availableMb: 4096,
    totalMb: 8192,
    processMb: 0,
  });
  const stop = startMemoryManager({
    pollPressure: true,
    subscribe: () => () => {},
    getProtection: () => ({
      cueLists: [{ id: "main", cues: [cue("playing")], selectedCueIds: [] } as unknown as CueList],
      activeCueIds: ["playing"],
      runningSequences: {},
    }),
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(evict).not.toHaveBeenCalled();
  vi.mocked(getMemoryPressure).mockResolvedValue({ availableMb: 512, totalMb: 8192, processMb: 0 });
  await vi.advanceTimersByTimeAsync(5000);
  expect(evict).toHaveBeenCalledExactlyOnceWith("/assets/old.wav");
  stop();
  entries.mockRestore();
  evict.mockRestore();
});

describe("protected audio preload", () => {
  const deferred = () => {
    let resolve!: (value: AudioBuffer | null) => void;
    const promise = new Promise<AudioBuffer | null>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };

  async function setup(cached: string[] = []) {
    resetPreloadsForTest();
    const cache = await import("./buffer-cache");
    const vfs = await import("../vfs/engine");
    const pending = new Map<string, ReturnType<typeof deferred>>();
    const load = vi.spyOn(cache, "loadAudioBuffer").mockImplementation((path: string) => {
      const d = deferred();
      pending.set(path, d);
      return d.promise;
    });
    vi.spyOn(cache, "isAudioBufferCached").mockImplementation((p: string) => cached.includes(p));
    vi.spyOn(cache, "isAudioBufferDecoding").mockReturnValue(false);
    vi.spyOn(vfs, "vfsHas").mockImplementation((p: string) => !p.includes("missing"));
    return { load, pending };
  }

  afterEach(() => {
    vi.restoreAllMocks();
    resetPreloadsForTest();
  });

  it("decodes only protected audio, one file at a time, in protection order", async () => {
    const { load, pending } = await setup(["/assets/cached.wav"]);
    preloadProtectedAudio(
      new Set([
        "/assets/standby.wav",
        "/assets/cached.wav",
        "/assets/clip.mp4",
        "/assets/missing.wav",
        "/assets/next.wav",
      ]),
    );
    expect(load.mock.calls.map(([p]) => p)).toEqual(["/assets/standby.wav"]);
    pending.get("/assets/standby.wav")?.resolve({} as AudioBuffer);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(load.mock.calls.map(([p]) => p)).toEqual(["/assets/standby.wav", "/assets/next.wav"]);
  });

  it("drops cues that left protection and does not retry failed decodes", async () => {
    const { load, pending } = await setup();
    preloadProtectedAudio(new Set(["/assets/a.wav", "/assets/b.wav"]));
    // Standby moved on before b started: b leaves the queue, c joins.
    preloadProtectedAudio(new Set(["/assets/a.wav", "/assets/c.wav"]));
    pending.get("/assets/a.wav")?.resolve(null);
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    expect(load.mock.calls.map(([p]) => p)).toEqual(["/assets/a.wav", "/assets/c.wav"]);
    pending.get("/assets/c.wav")?.resolve({} as AudioBuffer);
    await Promise.resolve();
    preloadProtectedAudio(new Set(["/assets/a.wav"]));
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("preloads the standby cue and lookahead when the manager starts", async () => {
    const { load } = await setup();
    const cues = Array.from({ length: 9 }, (_, i) => cue(String(i)));
    const stop = startMemoryManager({
      pollPressure: false,
      subscribe: () => () => {},
      getProtection: () => ({
        cueLists: [{ id: "main", cues, selectedCueIds: ["2"] } as unknown as CueList],
        activeCueIds: [],
        runningSequences: {},
      }),
    });
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(load).toHaveBeenCalledWith("/assets/2.wav");
    stop();
  });
});
