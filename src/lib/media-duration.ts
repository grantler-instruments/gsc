import { getCachedAudioBuffer, getDecodeAudioContext } from "../audio/buffer-cache";
import { resolveAssetBlob } from "../platform/vfs-asset";
import { vfsHas } from "../vfs/engine";
import { assetKindFromPath } from "../vfs/import";

const cache = new Map<string, number>();
/** In-flight probes, shared so concurrent callers wait for the same result. */
const pending = new Map<string, Promise<number | undefined>>();

export function getMediaDurationSec(assetPath: string): number | undefined {
  const d = cache.get(assetPath);
  return d !== undefined && Number.isFinite(d) && d > 0 ? d : undefined;
}

export function setMediaDurationSec(assetPath: string, durationSec: number): void {
  if (Number.isFinite(durationSec) && durationSec > 0) {
    cache.set(assetPath, durationSec);
  }
}

export function clearMediaDuration(assetPath: string): void {
  cache.delete(assetPath);
  pending.delete(assetPath);
}

/**
 * Metadata probes running at once. Each opens a media pipeline (GStreamer on
 * Linux); opening a project probes every asset, so keep it to a trickle.
 */
const MAX_CONCURRENT_PROBES = 2;
/** A pipeline that never reports metadata must not hold its slot forever. */
const PROBE_TIMEOUT_MS = 15000;
let activeProbes = 0;
const probeWaiters: Array<() => void> = [];

async function withProbeSlot<T>(run: () => Promise<T>): Promise<T> {
  if (activeProbes < MAX_CONCURRENT_PROBES) {
    activeProbes++;
  } else {
    // The finishing probe hands its slot straight to us.
    await new Promise<void>((resolve) => probeWaiters.push(resolve));
  }
  try {
    return await run();
  } finally {
    const next = probeWaiters.shift();
    if (next) next();
    else activeProbes--;
  }
}

/** Duration from container metadata via a media element: no decode, no PCM in RAM. */
async function probeElementDurationSec(
  assetPath: string,
  tag: "audio" | "video",
): Promise<number | undefined> {
  const blob = await resolveAssetBlob(assetPath);
  if (!blob) return undefined;

  const url = URL.createObjectURL(blob);
  const element = document.createElement(tag);
  try {
    return await new Promise<number | undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), PROBE_TIMEOUT_MS);
      element.preload = "metadata";
      element.onloadedmetadata = () => {
        clearTimeout(timer);
        const d = element.duration;
        resolve(Number.isFinite(d) && d > 0 ? d : undefined);
      };
      element.onerror = () => {
        clearTimeout(timer);
        resolve(undefined);
      };
      element.src = url;
    });
  } finally {
    // Release the media pipeline now instead of at garbage collection.
    element.removeAttribute("src");
    element.load();
    URL.revokeObjectURL(url);
  }
}

/**
 * Audio duration without decoding the whole file. Decoding only to read the
 * length held the full PCM in RAM (about 10 MB per stereo minute): opening a
 * show decoded every file at once and could exhaust memory. The exact decoded
 * duration replaces this value once the file is decoded for playback.
 */
async function probeAudioDurationSec(assetPath: string): Promise<number | undefined> {
  if (!vfsHas(assetPath)) return undefined;
  const cached = getCachedAudioBuffer(assetPath);
  if (cached) return cached.duration;

  return withProbeSlot(async () => {
    const fromMetadata = await probeElementDurationSec(assetPath, "audio");
    if (fromMetadata !== undefined) return fromMetadata;
    // Rare: the media element cannot read it but WebAudio can decode it.
    // Decode once, without caching the PCM.
    const blob = await resolveAssetBlob(assetPath);
    if (!blob) return undefined;
    const buffer = await getDecodeAudioContext().decodeAudioData(await blob.arrayBuffer());
    return buffer.duration;
  });
}

function probeVideoDurationSec(assetPath: string): Promise<number | undefined> {
  return withProbeSlot(() => probeElementDurationSec(assetPath, "video"));
}

async function probeMediaDurationSec(assetPath: string): Promise<number | undefined> {
  try {
    const kind = assetKindFromPath(assetPath);
    const duration =
      kind === "video"
        ? await probeVideoDurationSec(assetPath)
        : kind === "audio"
          ? await probeAudioDurationSec(assetPath)
          : undefined;

    // A decode that finished while we probed set the exact duration: keep it.
    const exact = getMediaDurationSec(assetPath);
    if (exact !== undefined) return exact;
    if (duration !== undefined) {
      setMediaDurationSec(assetPath, duration);
    }
    return duration;
  } catch (err) {
    console.warn(`[media] Could not read duration for ${assetPath}`, err);
    return undefined;
  }
}

/** Decode or read metadata so duration is available for UI and sequencing. */
export function ensureMediaDurationSec(assetPath: string): Promise<number | undefined> {
  const cached = getMediaDurationSec(assetPath);
  if (cached !== undefined) return Promise.resolve(cached);
  let probe = pending.get(assetPath);
  if (!probe) {
    probe = probeMediaDurationSec(assetPath).finally(() => {
      if (pending.get(assetPath) === probe) pending.delete(assetPath);
    });
    pending.set(assetPath, probe);
  }
  return probe;
}

export function prefetchMediaDurations(assetPaths: string[]): void {
  for (const path of assetPaths) {
    if (getMediaDurationSec(path) !== undefined) continue;
    void ensureMediaDurationSec(path);
  }
}
