import { clamp01, clampPan } from "../lib/clamp";
import { getMediaDurationSec } from "../lib/media-duration";
import { createMediaFadeEnvelope, type MediaFadeRelease } from "../lib/media-fade";
import {
  attachTransportSyncedVideo,
  type TransportVideoSyncAttachment,
  transportTimingFromCue,
} from "../lib/transport-synced-video";
import { videoPlaybackWindow } from "../lib/video-playback";
import { resolveEffectivePan, resolveEffectiveVolume } from "../stores/fade";
import type { Cue } from "../types/cue";
import { vfsGetObjectUrl } from "../vfs/engine";
import { scheduleFadeEnvelope } from "./fade-envelope";

export interface VideoVoice {
  cueId: string;
  video: HTMLVideoElement;
  source: MediaElementAudioSourceNode;
  /** Built-in fade in / fade out, scheduled at audio rate. */
  envelope: GainNode;
  gain: GainNode;
  panner: StereoPannerNode;
  goAtMs: number;
  loopIteration: number;
  audioBusId?: string;
  cue: Cue;
  sync: TransportVideoSyncAttachment;
  /** Fading stop currently scheduled on the envelope. */
  release?: MediaFadeRelease;
}

/** Slice length once the element knows its duration; else only when an Out point is set. */
function videoVoiceSliceSec(cue: Cue, video: HTMLVideoElement): number | undefined {
  const duration = Number.isFinite(video.duration)
    ? video.duration
    : cue.assetPath
      ? getMediaDurationSec(cue.assetPath)
      : undefined;
  if (duration !== undefined) return videoPlaybackWindow(cue, duration).durationSec;
  if (cue.outTime !== undefined) return Math.max(0.01, cue.outTime - (cue.inTime ?? 0));
  return undefined;
}

/** (Re)schedule the fade envelope from the voice's GO time; `undefined` clears a release. */
export function scheduleVideoVoiceEnvelope(
  voice: VideoVoice,
  cue: Cue,
  release: MediaFadeRelease | undefined,
): void {
  voice.release = release;
  scheduleFadeEnvelope(
    voice.envelope.gain,
    voice.envelope.context,
    createMediaFadeEnvelope(cue, videoVoiceSliceSec(cue, voice.video)),
    voice.goAtMs,
    release,
  );
}

export type VideoVoiceEndedHandler = (cueId: string) => void;

export function startVideoVoice(
  cue: Cue,
  ctx: AudioContext,
  goAtMs: number,
  onEnded: VideoVoiceEndedHandler,
  connectPanner: (panner: StereoPannerNode) => string | undefined,
  release?: MediaFadeRelease,
): VideoVoice | null {
  const objectUrl = cue.assetPath ? vfsGetObjectUrl(cue.assetPath) : undefined;
  if (!objectUrl) return null;

  const video = document.createElement("video");
  video.src = objectUrl;
  video.playsInline = true;
  video.preload = "auto";
  video.style.display = "none";
  document.body.appendChild(video);

  const source = ctx.createMediaElementSource(video);
  const envelope = ctx.createGain();
  const gain = ctx.createGain();
  gain.gain.value = clamp01(resolveEffectiveVolume(cue.id, cue.volume ?? 1));

  const panner = ctx.createStereoPanner();
  panner.pan.value = clampPan(resolveEffectivePan(cue.id, cue.pan ?? 0));

  source.connect(envelope);
  envelope.connect(gain);
  gain.connect(panner);
  const audioBusId = connectPanner(panner);

  const voice: VideoVoice = {
    cueId: cue.id,
    video,
    source,
    envelope,
    gain,
    panner,
    goAtMs,
    loopIteration: 0,
    audioBusId,
    cue,
    sync: undefined as unknown as TransportVideoSyncAttachment,
  };
  scheduleVideoVoiceEnvelope(voice, cue, release);

  voice.sync = attachTransportSyncedVideo(
    video,
    () =>
      transportTimingFromCue(
        cue,
        Number.isFinite(video.duration) ? video.duration : 0,
        voice.goAtMs,
      ),
    {
      onEnded: () => onEnded(cue.id),
    },
  );

  const seekAndPlay = () => {
    voice.sync.seekAndPlay();
    // The end fade needs the real duration, which is known from here on.
    scheduleVideoVoiceEnvelope(voice, cue, voice.release);
  };

  video.addEventListener("loadedmetadata", seekAndPlay);

  if (video.readyState >= 1) {
    seekAndPlay();
  }

  return voice;
}

export function seekVideoVoice(voice: VideoVoice, cue: Cue, goAtMs: number): void {
  voice.goAtMs = goAtMs;
  voice.sync.resetState();
  scheduleVideoVoiceEnvelope(voice, cue, voice.release);

  if (!Number.isFinite(voice.video.duration)) return;

  voice.sync.seekToClock();
}

export function updateVideoVoiceLevels(voice: VideoVoice, cue: Cue): void {
  voice.gain.gain.value = clamp01(resolveEffectiveVolume(cue.id, cue.volume ?? 1));
  voice.panner.pan.value = clampPan(resolveEffectivePan(cue.id, cue.pan ?? 0));
}

export function stopVideoVoice(voice: VideoVoice): void {
  voice.sync.detach();
  voice.video.pause();
  voice.video.removeAttribute("src");
  voice.video.load();
  voice.video.remove();
  voice.source.disconnect();
  voice.envelope.disconnect();
  voice.gain.disconnect();
  voice.panner.disconnect();
}
