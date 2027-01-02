import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import WarningAmberIcon from "@mui/icons-material/WarningAmber";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { type MouseEvent, memo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { getCueAssetWarning } from "../../lib/cue-asset";
import {
  getCueDisplayName,
  getFadeTarget,
  getStopTarget,
  isContainerCue,
  isFadeCue,
  isLightFadeCue,
  isParallelGroup,
  isSequenceGroup,
  isStopCue,
} from "../../lib/cues";
import { pointerLeftElement } from "../../lib/dom";
import { setActiveCueDrag, setCueDragData } from "../../lib/drag";
import { isLightFadeReady } from "../../lib/fade";
import { getParallelGroupOrderConflict } from "../../lib/parallel-group-fire";
import { useIsAssetLoading } from "../../stores/asset-loading";
import { usePlaybackStore } from "../../stores/playback";
import { useProjectStore } from "../../stores/project";
import { isCueInRunningStep, useTransportStore } from "../../stores/transport";
import { useUiStore } from "../../stores/ui";
import {
  cueAssetSx,
  cueExpandBtnSx,
  cueNameSx,
  cueNumberSx,
  cueRowSx,
  cueRowWarningIconSx,
} from "../../theme/cueStyles";
import { useGscTokens } from "../../theme/useGscTokens";
import type { Cue } from "../../types/cue";
import { CueNotesIcon } from "../CueNotesIcon";
import { CueTypeBadge } from "../CueTypeIcon";
import { CueRenameInput } from "./CueRenameInput";
import { CueRowActions } from "./CueRowActions";
import { CueRowDetails } from "./CueRowDetails";
import { useCueListActions } from "./cueListActionsContext";
import { useCueRowDrop } from "./useCueRowDrop";
import { useRestartCssAnimation } from "./useRestartCssAnimation";

export interface CueRowProps {
  cue: Cue;
  depth: number;
  childCount: number;
  expanded: boolean;
  selected: boolean;
  primarySelected: boolean;
  selectionRemembered: boolean;
  active: boolean;
  missingAsset: boolean;
  highlightAsTarget: boolean;
  targetHighlightToken: string;
  onHoverChange: (cueId: string | null) => void;
  onSelect: (e: MouseEvent) => void;
  onContextMenu: (e: MouseEvent) => void;
  isRenaming: boolean;
  renameValue: string;
  onRenameChange: (value: string) => void;
  onRenameCommit: () => void;
  onRenameCancel: () => void;
}

function cueRowPropsAreEqual(prev: CueRowProps, next: CueRowProps): boolean {
  if (prev.isRenaming || next.isRenaming) {
    if (prev.isRenaming !== next.isRenaming) return false;
    if (prev.isRenaming && prev.renameValue !== next.renameValue) return false;
  }

  return (
    prev.cue === next.cue &&
    prev.depth === next.depth &&
    prev.childCount === next.childCount &&
    prev.expanded === next.expanded &&
    prev.selected === next.selected &&
    prev.primarySelected === next.primarySelected &&
    prev.selectionRemembered === next.selectionRemembered &&
    prev.active === next.active &&
    prev.missingAsset === next.missingAsset &&
    prev.highlightAsTarget === next.highlightAsTarget &&
    prev.targetHighlightToken === next.targetHighlightToken
  );
}

export const CueRow = memo(function CueRow({
  cue,
  depth,
  childCount,
  expanded,
  selected,
  primarySelected,
  selectionRemembered,
  active,
  missingAsset,
  highlightAsTarget,
  targetHighlightToken,
  onHoverChange,
  onSelect,
  onContextMenu,
  isRenaming,
  renameValue,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
}: CueRowProps) {
  const { t } = useTranslation();
  const tokens = useGscTokens();
  const {
    canEdit,
    listId,
    allCues,
    onGo,
    onRemove,
    onCreateStop,
    onCreateVolumeFade,
    onCreateOpacityFade,
    onCreatePanFade,
    onCreateLightFade,
    onCueDrop,
    onCueReparent,
    onToggleExpand,
  } = useCueListActions();

  const rowRef = useRef<HTMLLIElement>(null);
  const cueNumberRef = useRef<HTMLSpanElement>(null);
  useRestartCssAnimation(rowRef, highlightAsTarget, targetHighlightToken);
  useRestartCssAnimation(cueNumberRef, highlightAsTarget, targetHighlightToken);

  const playback = usePlaybackStore((s) => (active ? s.byCueId[cue.id] : undefined));
  const loadingAsset = useIsAssetLoading(cue.assetPath);

  const fixtures = useProjectStore((s) => s.fixtures);
  const isPreviewing = useUiStore((s) => s.dmxPreviewCueIds.includes(cue.id));
  const isContainer = isContainerCue(cue);
  const isStop = isStopCue(cue);
  const isFade = isFadeCue(cue);
  const isLightFade = isLightFadeCue(cue);
  const isSequence = isSequenceGroup(cue);
  const isParallel = isParallelGroup(cue);
  const stopTarget = isStop ? getStopTarget(cue, allCues) : undefined;
  const fadeTarget = isFade ? getFadeTarget(cue, allCues) : undefined;
  const stopTargetMissing = isStop && !stopTarget;
  const fadeTargetMissing = isFade && !isLightFade && !fadeTarget;
  const lightFadeTargetMissing = isLightFade && Boolean(cue.fadeTargetId) && !fadeTarget;
  const lightFadeMissing =
    isLightFade && !lightFadeTargetMissing && !isLightFadeReady(cue, fixtures, allCues);
  const assetWarning = getCueAssetWarning(cue);
  const parallelConflict = isParallel ? getParallelGroupOrderConflict(cue, allCues) : null;
  // Per-row selections: a sequence step or stop must not re-render every row.
  const isCurrentSequenceStep = useTransportStore((s) =>
    isCueInRunningStep(s.runningSequences, cue.id),
  );
  const sequenceProgress = useTransportStore((s) =>
    isSequence ? (s.runningSequences[cue.id] ?? null) : null,
  );

  const hasWarning =
    missingAsset ||
    stopTargetMissing ||
    fadeTargetMissing ||
    lightFadeTargetMissing ||
    lightFadeMissing ||
    !!parallelConflict;
  const warningTitle = parallelConflict
    ? t("cueRow.orderConflictTooltip")
    : lightFadeTargetMissing
      ? t("cueRow.referenceMissing")
      : lightFadeMissing
        ? t("cueRow.addFixturesToLightFade")
        : fadeTargetMissing
          ? t("cueRow.fadeTargetMissing")
          : stopTargetMissing
            ? t("cueRow.stopTargetMissing")
            : assetWarning
              ? t("cueRow.assetWarningHint", { title: assetWarning.title })
              : t("common.state.warning");

  const { dropActive, insertPlace, onDragOver, onDragLeave, onDrop } = useCueRowDrop({
    cue,
    listId,
    allCues,
    canEdit,
    onCueDrop: (draggedId) => onCueDrop(draggedId, cue.id),
    onCueReparent,
  });

  const rowStyleState = {
    tokens,
    selected: selected && !primarySelected,
    primarySelected,
    selectionRemembered,
    active,
    isGroup: isContainer,
    isSequence,
    isVolumeFade: isFade && cue.type === "volumeFade",
    isOpacityFade: isFade && cue.type === "opacityFade",
    isLightFade: isFade && cue.type === "lightFade",
    isMemo: cue.type === "memo",
    isSequenceStep: isCurrentSequenceStep,
    hasWarning,
    highlightAsTarget,
    isPreviewing,
    dropActive: dropActive && isContainer,
    insertBefore: insertPlace === "before",
    insertAfter: insertPlace === "after",
  };

  return (
    <Box
      ref={rowRef}
      component="li"
      data-gsc-drop-zone="cue-row"
      data-cue-id={cue.id}
      data-cue-name={cue.name}
      sx={{
        ...cueRowSx(rowStyleState),
        pl: `${12 + depth * 16}px`,
      }}
      onMouseEnter={() => onHoverChange(cue.id)}
      onMouseLeave={(e) => {
        if (pointerLeftElement(e.currentTarget, e.relatedTarget)) {
          onHoverChange(null);
        }
      }}
      draggable={canEdit}
      onDragStart={
        canEdit
          ? (e) => {
              e.stopPropagation();
              setCueDragData(e.dataTransfer, { cueId: cue.id });
              setActiveCueDrag(cue.id);
            }
          : undefined
      }
      onDragEnd={() => setActiveCueDrag(null)}
      onClick={(e) => onSelect(e)}
      onContextMenu={canEdit ? onContextMenu : undefined}
      onDoubleClick={() => onGo(cue)}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {hasWarning ? (
        <Tooltip title={warningTitle} arrow placement="right">
          <WarningAmberIcon fontSize="inherit" sx={cueRowWarningIconSx} />
        </Tooltip>
      ) : null}
      {isContainer ? (
        <IconButton
          size="small"
          aria-expanded={expanded}
          sx={cueExpandBtnSx(tokens)}
          onClick={(e) => {
            e.stopPropagation();
            onToggleExpand(cue.id);
          }}
        >
          {expanded ? <ExpandMoreIcon fontSize="small" /> : <ChevronRightIcon fontSize="small" />}
        </IconButton>
      ) : (
        <Box component="span" sx={{ width: 24, flexShrink: 0 }} />
      )}
      <Box
        ref={cueNumberRef}
        component="span"
        data-cue-number=""
        sx={cueNumberSx(tokens, primarySelected, highlightAsTarget, selectionRemembered)}
      >
        {cue.number}
      </Box>
      <CueTypeBadge type={cue.type} showLabel={false} compact />
      <Box
        sx={{
          flex: 1,
          minWidth: 0,
          display: "flex",
          flexDirection: "column",
          gap: 0.25,
        }}
      >
        {isRenaming ? (
          <CueRenameInput
            value={renameValue}
            onChange={onRenameChange}
            onCommit={onRenameCommit}
            onCancel={onRenameCancel}
          />
        ) : (
          <Box component="span" sx={cueNameSx(rowStyleState)}>
            {getCueDisplayName(cue, allCues)}
          </Box>
        )}
        <CueRowDetails
          cue={cue}
          allCues={allCues}
          childCount={childCount}
          active={active}
          sequenceProgress={sequenceProgress}
          playback={playback}
        />
      </Box>
      {loadingAsset ? (
        <Tooltip title={t("cueRow.loadingAsset")} arrow>
          <CircularProgress
            size={14}
            thickness={5}
            color="inherit"
            aria-label={t("cueRow.loadingAsset")}
            data-cue-loading=""
            sx={{ flexShrink: 0, opacity: 0.8 }}
          />
        </Tooltip>
      ) : null}
      <CueNotesIcon notes={cue.notes} />
      <CueRowActions
        cue={cue}
        canEdit={canEdit}
        onCreateStop={() => onCreateStop(cue.id)}
        onCreateVolumeFade={() => onCreateVolumeFade(cue.id)}
        onCreateOpacityFade={() => onCreateOpacityFade(cue.id)}
        onCreatePanFade={() => onCreatePanFade(cue.id)}
        onCreateLightFade={() => onCreateLightFade(cue.id)}
      />
      {cue.assetPath && (
        <Typography component="span" noWrap title={cue.assetPath} sx={cueAssetSx}>
          {cue.assetPath.split("/").pop()}
        </Typography>
      )}
      {canEdit && (
        <IconButton
          size="small"
          title={t("cueList.deleteCue")}
          onClick={(e) => {
            e.stopPropagation();
            onRemove(cue.id);
          }}
        >
          ×
        </IconButton>
      )}
    </Box>
  );
}, cueRowPropsAreEqual);
