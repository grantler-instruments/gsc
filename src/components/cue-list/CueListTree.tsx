import type { MouseEvent } from "react";
import { cueMissingAsset, cueUsesAsset } from "../../lib/cue-asset";
import { type CueListNode, getChildCues, isContainerCue, isCueActive } from "../../lib/cues";
import { useProjectLoadingStore } from "../../stores/project-loading";
import type { RunningSequence } from "../../stores/transport";
import { useUiStore } from "../../stores/ui";
import { useVfsStore } from "../../stores/vfs";
import type { Cue } from "../../types/cue";
import { CueContainerLeadingDrop } from "./CueContainerLeadingDrop";
import { CueContainerTrailingDrop } from "./CueContainerTrailingDrop";
import { CueRow } from "./CueRow";
import { useCueDragActive } from "./useCueDragActive";

export interface CueListTreeProps {
  nodes: CueListNode[];
  cues: Cue[];
  canEdit: boolean;
  collapsedGroups: Set<string>;
  activeCueIds: string[];
  runningSequences: Record<string, RunningSequence>;
  dmxFadesByFadeCueId: Readonly<Record<string, unknown>>;
  selectedCueIdSet: Set<string>;
  primarySelectedId: string | null;
  listHasEditFocus: boolean;
  hoveredTargetId: string | null;
  selectedTargetId: string | null;
  targetHighlightToken: string;
  renamingCueId: string | null;
  renameValue: string;
  onHoverChange: (cueId: string | null) => void;
  onSelect: (cueId: string, e: MouseEvent) => void;
  onContextMenu: (cueId: string, e: MouseEvent) => void;
  onRenameChange: (value: string) => void;
  onRenameCommit: (cueId: string) => void;
  onRenameCancel: () => void;
}

export function CueListTree({
  nodes,
  cues,
  canEdit,
  collapsedGroups,
  activeCueIds,
  runningSequences,
  dmxFadesByFadeCueId,
  selectedCueIdSet,
  primarySelectedId,
  listHasEditFocus,
  hoveredTargetId,
  selectedTargetId,
  targetHighlightToken,
  renamingCueId,
  renameValue,
  onHoverChange,
  onSelect,
  onContextMenu,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
}: CueListTreeProps) {
  const assetEntries = useVfsStore((s) => s.entries);
  // Re-check missing assets as a project open registers them.
  useProjectLoadingStore((s) => s.assetProgress);
  const hoveredAssetPath = useUiStore((s) => s.hoveredAssetPath);
  const cueDragging = useCueDragActive();

  return nodes.flatMap((node) => {
    const expanded = !collapsedGroups.has(node.cue.id);
    const childCount = isContainerCue(node.cue) ? getChildCues(cues, node.cue.id).length : 0;

    const highlightAsTarget =
      node.cue.id === hoveredTargetId ||
      node.cue.id === selectedTargetId ||
      cueUsesAsset(node.cue, hoveredAssetPath);

    const isPrimary = node.cue.id === primarySelectedId;
    const isRowSelected = selectedCueIdSet.has(node.cue.id);
    const row = (
      <CueRow
        key={node.cue.id}
        cue={node.cue}
        depth={node.depth}
        childCount={childCount}
        expanded={expanded}
        selected={listHasEditFocus && isRowSelected}
        primarySelected={listHasEditFocus && isPrimary}
        selectionRemembered={!listHasEditFocus && isPrimary}
        active={isCueActive(node.cue, cues, activeCueIds, runningSequences, dmxFadesByFadeCueId)}
        missingAsset={cueMissingAsset(node.cue, assetEntries)}
        highlightAsTarget={highlightAsTarget}
        // Only a highlighted row restarts its animation; passing the token to every row
        // would re-render the whole list on each hover or selection change.
        targetHighlightToken={highlightAsTarget ? targetHighlightToken : ""}
        onHoverChange={onHoverChange}
        onSelect={(e) => onSelect(node.cue.id, e)}
        onContextMenu={(e) => onContextMenu(node.cue.id, e)}
        isRenaming={renamingCueId === node.cue.id}
        renameValue={renameValue}
        onRenameChange={onRenameChange}
        onRenameCommit={() => onRenameCommit(node.cue.id)}
        onRenameCancel={onRenameCancel}
      />
    );

    if (isContainerCue(node.cue) && expanded) {
      return [
        row,
        ...(canEdit && cueDragging && node.children.length > 0
          ? [
              <CueContainerLeadingDrop
                key={`${node.cue.id}-leading`}
                canEdit={canEdit}
                containerId={node.cue.id}
                firstChildId={node.children[0].cue.id}
                depth={node.depth + 1}
              />,
            ]
          : []),
        ...(node.children.length > 0
          ? [
              <CueListTree
                key={`${node.cue.id}-children`}
                nodes={node.children}
                cues={cues}
                canEdit={canEdit}
                collapsedGroups={collapsedGroups}
                activeCueIds={activeCueIds}
                runningSequences={runningSequences}
                dmxFadesByFadeCueId={dmxFadesByFadeCueId}
                selectedCueIdSet={selectedCueIdSet}
                primarySelectedId={primarySelectedId}
                listHasEditFocus={listHasEditFocus}
                hoveredTargetId={hoveredTargetId}
                selectedTargetId={selectedTargetId}
                targetHighlightToken={targetHighlightToken}
                renamingCueId={renamingCueId}
                renameValue={renameValue}
                onHoverChange={onHoverChange}
                onSelect={onSelect}
                onContextMenu={onContextMenu}
                onRenameChange={onRenameChange}
                onRenameCommit={onRenameCommit}
                onRenameCancel={onRenameCancel}
              />,
            ]
          : []),
        ...(canEdit && cueDragging
          ? [
              <CueContainerTrailingDrop
                key={`${node.cue.id}-children-trailing`}
                canEdit={canEdit}
                containerId={node.cue.id}
                depth={node.depth + 1}
                mode="children-end"
              />,
              <CueContainerTrailingDrop
                key={`${node.cue.id}-exit-trailing`}
                canEdit={canEdit}
                containerId={node.cue.id}
                depth={node.depth}
                mode="exit"
              />,
            ]
          : []),
      ];
    }

    return [row];
  });
}
