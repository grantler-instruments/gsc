import { visualLayerSx } from "../components/visualStageSx";
import type { OutputLayer } from "../types/output";
import { vfsGetObjectUrl } from "../vfs/engine";
import { outputLayerOpacityAt } from "./output-opacity";
import type { OutputBusConfig, OutputStageHandle } from "./output-stage-registry";
import {
  attachTransportSyncedVideo,
  seekVideoElement,
  type TransportVideoSyncAttachment,
  transportTimingFromOutputLayer,
} from "./transport-synced-video";
import {
  type CompositorLayer,
  tryCreateVideoCompositor,
  type VideoCompositor,
} from "./video-compositor";
import { outputLayerTargetTime } from "./video-playback";

function layerObjectUrl(layer: OutputLayer): string {
  return layer.objectUrl || vfsGetObjectUrl(layer.assetPath) || "";
}

export interface OutputStageEngineOptions {
  /** Control preview — notify when a non-looping clip finishes. */
  onVideoEnded?: (cueId: string) => void;
  /** When false, stack visible DOM layers instead of the WebGL compositor. */
  useCompositor?: boolean;
}

interface LayerEntry {
  layer: OutputLayer;
  wrap: HTMLDivElement;
  media: HTMLVideoElement | HTMLImageElement;
  objectUrl: string;
  sync?: TransportVideoSyncAttachment;
}

function mediaSourceSize(media: HTMLVideoElement | HTMLImageElement): {
  width: number;
  height: number;
} {
  if (media instanceof HTMLVideoElement) {
    return {
      width: media.videoWidth || 0,
      height: media.videoHeight || 0,
    };
  }
  return {
    width: media.naturalWidth || 0,
    height: media.naturalHeight || 0,
  };
}

function mediaDurationOf(media: HTMLVideoElement | HTMLImageElement): number | undefined {
  return media instanceof HTMLVideoElement && Number.isFinite(media.duration)
    ? media.duration
    : undefined;
}

/** Layer opacity including its built-in fade envelope. */
function entryOpacity(
  entry: { layer: OutputLayer; media: HTMLVideoElement | HTMLImageElement },
  nowMs = Date.now(),
): number {
  return outputLayerOpacityAt(entry.layer, nowMs, mediaDurationOf(entry.media));
}

function isMediaReady(media: HTMLVideoElement | HTMLImageElement): boolean {
  if (media instanceof HTMLVideoElement) {
    return media.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA;
  }
  return media.complete && media.naturalWidth > 0;
}

/** Imperative compositor for the output webview — avoids React video remounts. */
export class OutputStageEngine implements OutputStageHandle {
  private readonly root: HTMLElement;
  private readonly compositor: VideoCompositor | null;
  private readonly entries = new Map<string, LayerEntry>();
  private readonly onVideoEnded?: (cueId: string) => void;
  private resizeObserver: ResizeObserver | null = null;
  private fadeRafId = 0;

  constructor(root: HTMLElement, options: OutputStageEngineOptions = {}) {
    this.root = root;
    this.onVideoEnded = options.onVideoEnded;
    this.root.style.position = "relative";
    this.root.style.width = "100%";
    this.root.style.height = "100%";
    this.root.style.background = "#000";
    this.root.style.overflow = "hidden";
    this.compositor = options.useCompositor === false ? null : tryCreateVideoCompositor(this.root);
    if (this.compositor) {
      this.compositor.start();
      this.syncCompositorSize();
      this.resizeObserver = new ResizeObserver(() => {
        this.syncCompositorSize();
      });
      this.resizeObserver.observe(this.root);
      requestAnimationFrame(() => {
        this.syncCompositorSize();
      });
    }
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
  }

  /** Re-measure host size after layout (embedded previews). */
  syncLayout(): void {
    this.syncCompositorSize();
  }

  syncLayers(layers: OutputLayer[]): void {
    const nextIds = new Set(layers.map((layer) => layer.cueId));

    for (const cueId of [...this.entries.keys()]) {
      if (!nextIds.has(cueId)) {
        this.removeEntry(cueId);
      }
    }

    layers.forEach((layer, index) => {
      this.upsertLayer(layer, index + 1);
    });

    this.syncCompositorLayers();
    this.ensureFadeTick();
  }

  setOpacities(layers: OutputLayer[]): void {
    for (const layer of layers) {
      const entry = this.entries.get(layer.cueId);
      if (!entry) continue;
      entry.layer = { ...entry.layer, opacity: layer.opacity, fade: layer.fade };
      if (!this.compositor) {
        entry.wrap.style.opacity = String(entryOpacity(entry));
      } else {
        entry.wrap.style.opacity = "0";
      }
    }
    this.syncCompositorLayers();
    this.ensureFadeTick();
  }

  syncBusConfig(config: OutputBusConfig): void {
    if (!this.compositor) return;
    this.compositor.setBusEffects(config.effects);
    this.compositor.setBusOpacity(config.opacity);
    this.compositor.setOutputFrame(config.outputFrame);
  }

  destroy(): void {
    cancelAnimationFrame(this.fadeRafId);
    this.fadeRafId = 0;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    for (const cueId of [...this.entries.keys()]) {
      this.removeEntry(cueId);
    }
    this.compositor?.destroy();
    this.root.replaceChildren();
  }

  /** Built-in layer fades are timed from GO, so drive opacity every frame while any exist. */
  private ensureFadeTick(): void {
    if (this.fadeRafId !== 0) return;
    const tick = () => {
      this.fadeRafId = 0;
      const fading = [...this.entries.values()].filter((entry) => entry.layer.fade);
      if (fading.length === 0) return;
      if (this.compositor) {
        this.syncCompositorLayers();
      } else {
        const now = Date.now();
        for (const entry of fading) entry.wrap.style.opacity = String(entryOpacity(entry, now));
      }
      this.fadeRafId = requestAnimationFrame(tick);
    };
    this.fadeRafId = requestAnimationFrame(tick);
  }

  private layerHost(): HTMLElement {
    return this.compositor?.mediaRoot ?? this.root;
  }

  private syncCompositorSize(): void {
    if (!this.compositor) return;
    const rect = this.root.getBoundingClientRect();
    this.compositor.resize(rect.width, rect.height);
  }

  private syncCompositorLayers(): void {
    if (!this.compositor) return;

    const compositorLayers: CompositorLayer[] = [];
    for (const entry of this.entries.values()) {
      const { width, height } = mediaSourceSize(entry.media);
      const opacity = entryOpacity(entry);
      // Media nodes stay hidden under the compositor; expose the drawn opacity for inspection.
      entry.wrap.dataset.gscLayerOpacity = String(opacity);
      compositorLayers.push({
        id: entry.layer.cueId,
        source: entry.media,
        sourceWidth: width,
        sourceHeight: height,
        opacity,
        zIndex: Number.parseInt(entry.wrap.style.zIndex, 10) || 0,
        ready: isMediaReady(entry.media),
      });
    }

    this.compositor.setLayers(compositorLayers);
  }
  private handleVisibilityChange = (): void => {
    if (document.visibilityState !== "visible") return;

    for (const entry of this.entries.values()) {
      const video = entry.media;
      if (video instanceof HTMLVideoElement && video.paused) entry.sync?.seekAndPlay();
    }
  };

  private removeEntry(cueId: string): void {
    const entry = this.entries.get(cueId);
    if (!entry) return;
    entry.sync?.detach();
    entry.wrap.remove();
    this.entries.delete(cueId);
    this.syncCompositorLayers();
  }

  private upsertLayer(layer: OutputLayer, zIndex: number): void {
    const existing = this.entries.get(layer.cueId);

    if (!existing) {
      const entry = this.createEntry(layer, zIndex);
      this.entries.set(layer.cueId, entry);
      this.syncCompositorLayers();
      return;
    }

    existing.wrap.style.zIndex = String(zIndex);
    existing.layer = { ...existing.layer, opacity: layer.opacity, fade: layer.fade };
    if (!this.compositor) {
      existing.wrap.style.opacity = String(entryOpacity(existing));
    }

    if (existing.layer.inTime !== layer.inTime || existing.layer.sliceSec !== layer.sliceSec) {
      existing.layer = { ...existing.layer, ...layer };
      existing.sync?.resetState();
    } else {
      existing.layer = { ...existing.layer, ...layer };
    }

    const nextObjectUrl = layerObjectUrl(layer);
    if (existing.objectUrl !== nextObjectUrl) {
      existing.objectUrl = nextObjectUrl;
      existing.media.src = existing.objectUrl;
    }

    if (existing.media instanceof HTMLVideoElement && existing.layer.goAtMs !== layer.goAtMs) {
      existing.layer = { ...existing.layer, goAtMs: layer.goAtMs };
      existing.sync?.resetState();
      seekVideoElement(existing.media, outputLayerTargetTime(layer));
      void existing.media.play().catch(() => {});
    }

    this.syncCompositorLayers();
  }

  private createEntry(layer: OutputLayer, zIndex: number): LayerEntry {
    const wrap = document.createElement("div");
    wrap.dataset.gscOutputLayer = layer.cueId;
    Object.assign(wrap.style, {
      position: "absolute",
      inset: "0",
      zIndex: String(zIndex),
      opacity: this.compositor ? "0" : String(outputLayerOpacityAt(layer)),
      pointerEvents: "none",
    });

    let media: HTMLVideoElement | HTMLImageElement;
    let sync: TransportVideoSyncAttachment | undefined;

    const entry: LayerEntry = {
      layer,
      wrap,
      media: null as unknown as HTMLVideoElement,
      objectUrl: layerObjectUrl(layer),
    };

    if (layer.type === "video") {
      const video = document.createElement("video");
      video.muted = true;
      video.playsInline = true;
      video.preload = "auto";
      Object.assign(video.style, {
        ...(visualLayerSx as Record<string, string>),
        backgroundColor: "#000",
      });
      if (this.compositor) {
        video.style.opacity = "0";
      }

      sync = attachTransportSyncedVideo(video, () => transportTimingFromOutputLayer(entry.layer), {
        onEnded: this.onVideoEnded ? () => this.onVideoEnded?.(entry.layer.cueId) : undefined,
      });

      const startPlayback = () => {
        sync?.seekAndPlay();
        this.syncCompositorLayers();
      };

      video.addEventListener("loadedmetadata", startPlayback, { once: true });
      video.addEventListener("loadeddata", () => this.syncCompositorLayers());
      video.addEventListener("error", () => {
        console.warn("[output] Could not load", layer.objectUrl);
      });
      video.src = entry.objectUrl;
      if (video.readyState >= 1) startPlayback();
      media = video;
    } else {
      const img = document.createElement("img");
      img.alt = "";
      Object.assign(img.style, visualLayerSx as Record<string, string>);
      if (this.compositor) {
        img.style.opacity = "0";
      }
      img.addEventListener("load", () => this.syncCompositorLayers());
      img.addEventListener("error", () => {
        console.warn("[output] Could not load", layer.objectUrl);
      });
      img.src = entry.objectUrl;
      media = img;
    }

    entry.media = media;
    entry.sync = sync;

    wrap.appendChild(media);
    this.layerHost().appendChild(wrap);

    return entry;
  }
}
