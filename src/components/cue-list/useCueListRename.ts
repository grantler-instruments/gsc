import { useCallback, useState } from "react";
import { canInlineRenameCue } from "../../lib/cues";
import { useProjectStore } from "../../stores/project";
import type { Cue } from "../../types/cue";

export function useCueListRename(cues: Cue[]) {
  const updateCue = useProjectStore((s) => s.updateCue);
  const [renamingCueId, setRenamingCueId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const startRename = useCallback(
    (cueId: string) => {
      const cue = cues.find((c) => c.id === cueId);
      if (!cue || !canInlineRenameCue(cue)) return;
      setRenamingCueId(cueId);
      setRenameValue(cue.name);
    },
    [cues],
  );

  const commitRename = useCallback(
    (cueId: string) => {
      const trimmed = renameValue.trim();
      if (trimmed) {
        updateCue(cueId, { name: trimmed });
      }
      setRenamingCueId(null);
    },
    [renameValue, updateCue],
  );

  const cancelRename = useCallback(() => {
    setRenamingCueId(null);
  }, []);

  return {
    renamingCueId,
    renameValue,
    setRenameValue,
    startRename,
    commitRename,
    cancelRename,
  };
}
