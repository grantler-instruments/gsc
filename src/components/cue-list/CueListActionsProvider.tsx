import { type ReactNode, useMemo } from "react";
import { applyAssetPayloads } from "../../lib/asset-drop";
import { triggerGoAndAdvance, triggerHotCue } from "../../lib/transport-actions";
import { useProjectStore } from "../../stores/project";
import { useUiStore } from "../../stores/ui";
import type { Cue } from "../../types/cue";

import { CueListActionsContext, type CueListActionsContextValue } from "./cueListActionsContext";

interface CueListActionsProviderProps {
  canEdit: boolean;
  listId: string;
  allCues: Cue[];
  /** When true, GO fires cues as overlays (hot cues) without advancing the list. */
  hot?: boolean;
  children: ReactNode;
}

export function CueListActionsProvider({
  canEdit,
  listId,
  allCues,
  hot = false,
  children,
}: CueListActionsProviderProps) {
  const removeCue = useProjectStore((s) => s.removeCue);
  const addStopCueForTarget = useProjectStore((s) => s.addStopCueForTarget);
  const addFadeCueForTarget = useProjectStore((s) => s.addFadeCueForTarget);
  const moveCueToGroup = useProjectStore((s) => s.moveCueToGroup);
  const reparentCueRelative = useProjectStore((s) => s.reparentCueRelative);
  const reparentCueToListEnd = useProjectStore((s) => s.reparentCueToListEnd);
  const reorderCueRelative = useProjectStore((s) => s.reorderCueRelative);
  const toggleCueGroupCollapsed = useUiStore((s) => s.toggleCueGroupCollapsed);

  const value = useMemo<CueListActionsContextValue>(
    () => ({
      canEdit,
      listId,
      allCues,
      onGo: (cue) => (hot ? triggerHotCue(cue) : triggerGoAndAdvance(cue)),
      onRemove: removeCue,
      onCreateStop: addStopCueForTarget,
      onCreateVolumeFade: (cueId) => addFadeCueForTarget(cueId, "volumeFade"),
      onCreateOpacityFade: (cueId) => addFadeCueForTarget(cueId, "opacityFade"),
      onCreatePanFade: (cueId) => addFadeCueForTarget(cueId, "panFade"),
      onCreateLightFade: (cueId) => addFadeCueForTarget(cueId, "lightFade"),
      onAssetDrop: (cueId, payload) => {
        applyAssetPayloads([payload], { kind: "row", listId, cueId });
      },
      onCueDrop: (draggedId, groupId) => moveCueToGroup(draggedId, groupId),
      onCueReparent: reparentCueRelative,
      onCueReparentToListEnd: reparentCueToListEnd,
      onCueReorder: reorderCueRelative,
      onToggleExpand: toggleCueGroupCollapsed,
    }),
    [
      canEdit,
      listId,
      allCues,
      hot,
      removeCue,
      addStopCueForTarget,
      addFadeCueForTarget,
      moveCueToGroup,
      reparentCueRelative,
      reparentCueToListEnd,
      reorderCueRelative,
      toggleCueGroupCollapsed,
    ],
  );

  return <CueListActionsContext.Provider value={value}>{children}</CueListActionsContext.Provider>;
}
