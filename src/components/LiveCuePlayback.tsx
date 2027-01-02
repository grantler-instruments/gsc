import Box from "@mui/material/Box";
import { usePlaybackStore } from "../stores/playback";
import { AudioWaveform, type AudioWaveformProps } from "./AudioWaveform";
import { PlaybackProgress } from "./PlaybackProgress";

// Playback progress updates ~20 times a second. Only these small components
// subscribe to it, so the rows around them do not re-render on every tick.

interface LiveCuePlaybackProgressProps {
  cueId: string;
  compact?: boolean;
  tone?: "media" | "wait";
  /** Wrap in the cue-list row layout (flex row, bar fills the width). */
  rowLayout?: boolean;
}

export function LiveCuePlaybackProgress({
  cueId,
  compact,
  tone,
  rowLayout = false,
}: LiveCuePlaybackProgressProps) {
  const playback = usePlaybackStore((s) => s.byCueId[cueId]);
  if (!playback) return null;
  const bar = <PlaybackProgress progress={playback} compact={compact} tone={tone} />;
  if (!rowLayout) return bar;
  return (
    <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>{bar}</Box>
    </Box>
  );
}

type LiveCueWaveformProps = Omit<AudioWaveformProps, "positionSec" | "seekable"> & {
  cueId: string;
};

export function LiveCueWaveform({ cueId, ...props }: LiveCueWaveformProps) {
  const positionSec = usePlaybackStore((s) => s.byCueId[cueId]?.positionSec);
  const playing = usePlaybackStore((s) => cueId in s.byCueId);
  return <AudioWaveform {...props} positionSec={positionSec} seekable={playing} />;
}
