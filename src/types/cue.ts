export type CueType =
  | "audio"
  | "liveAudio"
  | "video"
  | "image"
  | "tts"
  | "midi"
  | "osc"
  | "dmx"
  | "group"
  | "sequence"
  | "stop"
  | "wait"
  | "volumeFade"
  | "opacityFade"
  | "panFade"
  | "lightFade";

export type FadeCueType = "volumeFade" | "opacityFade" | "panFade" | "lightFade";

/** Shape of a media cue's built-in fade in / fade out. */
export type MediaFadeCurve = "linear" | "equalPower" | "sCurve" | "exponential";

/** Media file cues (not MIDI/OSC/TTS). */
export type AssetKind = Exclude<
  CueType,
  | "liveAudio"
  | "tts"
  | "midi"
  | "osc"
  | "dmx"
  | "group"
  | "sequence"
  | "stop"
  | "wait"
  | "volumeFade"
  | "opacityFade"
  | "panFade"
  | "lightFade"
>;

export type MidiMessageKind =
  | "note-on"
  | "note-off"
  | "control-change"
  | "program-change"
  | "pitch-bend"
  | "start"
  | "stop"
  | "continue";

export interface MidiCueData {
  channel: number;
  kind: MidiMessageKind;
  note?: number;
  velocity?: number;
  controller?: number;
  value?: number;
  program?: number;
  /** 14-bit pitch bend (0–16383; center = 8192). */
  pitchBend?: number;
}

export type OscArg =
  | { type: "int"; value: number }
  | { type: "float"; value: number }
  | { type: "string"; value: string }
  | { type: "bool"; value: boolean };

export interface OscCueData {
  host: string;
  port: number;
  address: string;
  args: OscArg[];
}

export interface DmxFixtureValues {
  fixtureId: string;
  /** 0–255 levels, one per fixture channel. */
  values: number[];
}

/** Partial = merge listed fixtures only. Snapshot = full rig state (unlisted at 0). */
export type DmxCueMode = "partial" | "snapshot";

export interface DmxCueData {
  mode: DmxCueMode;
  fixtures: DmxFixtureValues[];
}

import type { AudioBus } from "./audio-bus";
import type { Fixture } from "./fixture";
import type { FixturePlot } from "./fixture-plot";
import type { MidiMapping } from "./midi-mapping";
import type { VideoBus } from "./video-bus";
import type { VideoEffect } from "./video-effect";
import type { VideoOutput } from "./video-output";
import type { VideoOutputFrame } from "./video-output-frame";

export interface Cue {
  id: string;
  number: string;
  name: string;
  type: CueType;
  /** When set, cue is a child of a group/sequence container. */
  parentId?: string;
  assetPath?: string;
  /** 1-based input channel for live audio cues. */
  liveAudioChannel?: number;
  midi?: MidiCueData;
  osc?: OscCueData;
  dmx?: DmxCueData;
  /** Seconds into the source media where playback begins (In point). */
  inTime?: number;
  /** Seconds into the source media where playback stops (Out point). Omit to play to end. */
  outTime?: number;
  /** Seconds the cue fades up from silence/transparent after GO (audio/video/speech/image). */
  fadeIn?: number;
  /** Seconds the cue fades down before its natural end, and when stopped. */
  fadeOut?: number;
  /** Shape of the built-in fade in / fade out; defaults to linear. */
  fadeCurve?: MediaFadeCurve;
  /** Repeat the in/out region (audio/video). */
  loop?: boolean;
  /** When loop is true and set: how many times to play (minimum 2). Omit for infinite. */
  loopCount?: number;
  volume?: number;
  /** -1 (full left) to 1 (full right) for audio/video/speech cues. */
  pan?: number;
  /** Internal mix bus for audio/video/speech cues; unset routes direct to master. */
  audioBusId?: string;
  /** Visual program bus; unset routes to the master program. */
  videoBusId?: string;
  /** 1-based device output channels for audio routing; defaults to [1, 2]. */
  outputChannels?: number[];
  /** 0–1 for image/video cues. */
  opacity?: number;
  /** For volume/opacity fade cues: cue to fade when triggered. */
  fadeTargetId?: string;
  /** Fade length in seconds. */
  fadeDuration?: number;
  /** Start level for fade cues (0–1). */
  fadeFrom?: number;
  /** End level for fade cues (0–1). */
  fadeTo?: number;
  /** Production / operator notes for this cue. */
  notes?: string;
  /** Shown in the top-right when this cue is selected. */
  triggerNote?: string;
  /** For stop cues: id of the cue to stop when this cue is triggered. */
  stopTargetId?: string;
  /** For wait cues: how long to hold before the next sequence step (seconds). */
  waitDurationSec?: number;
  /** Source text for speech cues. */
  ttsText?: string;
  /** Engine voice id (Kokoro e.g. af_heart, or Supertonic e.g. M1). */
  ttsVoice?: string;
  /** BCP-like language code for Supertonic (`en`, `de`, `na`, …). Ignored by Kokoro. */
  ttsLang?: string;
  /** Speaking rate multiplier for speech synthesis. */
  ttsSpeed?: number;
  /** Fingerprint of engine+lang+text+voice+speed when speech was last rendered to assetPath. */
  ttsGeneratedKey?: string;
}

/**
 * "sequence" = ordered, linear cue list (the default).
 * "hot" = non-linear bank of hot cues fired on demand as an overlay.
 */
export type CueListKind = "sequence" | "hot";

export interface CueListSnapshot {
  id: string;
  name: string;
  /** Defaults to "sequence" when absent (older projects). */
  kind?: CueListKind;
  cues: Cue[];
}

export interface ProjectSnapshot {
  version: 2;
  /** Stable project identity; assigned on creation, preserved across save/load. */
  id: string;
  name: string;
  /** Optional show start date (ISO 8601 calendar date, YYYY-MM-DD). */
  startDate?: string;
  /** Optional show end date (ISO 8601 calendar date, YYYY-MM-DD). */
  endDate?: string;
  /** @deprecated Legacy single date field; read for backward compatibility only. */
  date?: string;
  /** Optional show description or notes. */
  description?: string;
  cueLists: CueListSnapshot[];
  activeCueListId: string;
  /** MIDI input → action bindings for this show. */
  midiMappings?: MidiMapping[];
  /** Patched DMX fixtures for this show. */
  fixtures?: Fixture[];
  /** Spatial layout for the fixture plot visualizer. */
  fixturePlot?: FixturePlot;
  /** Internal audio mix buses; empty means flat routing to master. */
  audioBuses?: AudioBus[];
  /** Visual program buses; empty means all visuals go to the master program. */
  videoBuses?: VideoBus[];
  /** Physical/logical destinations that display a program bus. */
  videoOutputs?: VideoOutput[];
  /** Display name for the master program; defaults to "Main". */
  masterVideoOutputName?: string;
  /** 0–1 master dimmer on the master program. */
  masterVideoOutputOpacity?: number;
  /** Insert effects on the master program. */
  masterVideoOutputEffects?: VideoEffect[];
  /**
   * @deprecated Legacy master destination frame; migrated onto the default master VideoOutput.
   * Read on load only.
   */
  masterVideoOutputFrame?: VideoOutputFrame;
}
