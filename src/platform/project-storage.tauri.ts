import { appCacheDir, join } from "@tauri-apps/api/path";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  copyFile,
  exists,
  mkdir,
  readDir,
  readFile,
  readTextFile,
  remove,
  rename,
  writeFile,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import { t } from "../i18n/t";
import { setActiveProjectId } from "../lib/active-project-id";
import { isMacPlatform } from "../lib/keyboard";
import { prefetchMediaDurations } from "../lib/media-duration";
import { notifyErrorFromUnknown, notifyWarning, notifyWarningDeduped } from "../lib/notifications";
import {
  buildProjectBundleZip,
  parseProjectBundleZip,
  projectBundleDiskFiles,
} from "../lib/project-bundle";
import {
  diskPathForAsset,
  projectJsonDiskPath,
  registerDiskAssetPaths,
  saveAllVfsAssetsToDisk,
  virtualPathsFromRelativeFiles,
  writeAssetToDisk,
  writeBundleFilesToDisk,
} from "../lib/project-disk";
import { replaceProjectWithoutHistory } from "../lib/project-history";
import {
  type ProjectJsonFsOps,
  projectJsonOrBakExists,
  readProjectJsonWithBackup,
  writeProjectJsonSafely,
} from "../lib/project-json-persist";
import {
  BUNDLE_EXTENSION,
  isGscProjectDirPath,
  isProjectBundlePath,
  PROJECT_DIR_EXTENSION,
  projectDirNameFromShowName,
  projectOpenTargetPath,
  projectRootFromSavePath,
} from "../lib/project-paths";
import { nestedProjectSaveParentToReject, projectSaveRootStrategy } from "../lib/project-save-flow";
import { collectSessionAssetPaths } from "../lib/project-session";
import { snapshotToCueLists } from "../lib/project-snapshot";
import { isQlab5WorkspacePath } from "../lib/qlab5/import-qlab5-project";
import { confirmAndImportQlab5Path } from "../lib/qlab5-import-actions";
import { randomId } from "../lib/random-id";
import type { RecentProjectEntry } from "../lib/recent-projects";
import {
  readRecentProjects,
  recordRecentProject,
  removeRecentProject,
} from "../lib/recent-projects";
import { finishRestoreStep, startRestoreStep } from "../lib/restore-progress";
import { hasMeaningfulProjectContent, snapshotHasMeaningfulContent } from "../lib/unsaved-project";
import { useProjectStore } from "../stores/project";
import { useProjectLoadingStore } from "../stores/project-loading";
import { useProjectLocationStore } from "../stores/project-location";
import type { PendingDraftProject, StartupProjectsChoice } from "../stores/startup-projects-prompt";
import { requestStartupProjectsChoice } from "../stores/startup-projects-prompt";
import type { VfsEntry } from "../stores/vfs";
import { useVfsStore } from "../stores/vfs";
import { pauseBlobEviction, vfsClear, vfsGet, vfsHas } from "../vfs/engine";
import { assetKindFromPath } from "../vfs/import";
import { markGscProjectPackage } from "./macos-package";
import { resolveAssetBlob } from "./vfs-asset";

const LAST_ROOT_KEY = "gsc-tauri-last-project-root";
const DRAFT_ROOT_KEY = "gsc-tauri-draft-root";

const IGNORED_DIR_ENTRIES = new Set([".DS_Store", "Thumbs.db", "desktop.ini"]);

async function createDraftProjectRoot(showName: string): Promise<string> {
  const sessionDir = await join(await appCacheDir(), "drafts", randomId());
  const rootDir = await join(sessionDir, projectDirNameFromShowName(showName));
  await mkdir(rootDir, { recursive: true });
  await markGscProjectPackage(rootDir);
  return rootDir;
}

async function removeDraftProjectRoot(rootDir: string): Promise<void> {
  try {
    const normalized = rootDir.replace(/\\/g, "/");
    const draftsMarker = "/drafts/";
    const draftsIdx = normalized.indexOf(draftsMarker);
    if (draftsIdx < 0) return;

    const afterDrafts = normalized.slice(draftsIdx + draftsMarker.length);
    const sessionId = afterDrafts.split("/")[0];
    if (!sessionId) return;

    const sessionRoot = `${normalized.slice(0, draftsIdx + draftsMarker.length)}${sessionId}`;
    await remove(sessionRoot, { recursive: true });
  } catch {
    /* ignore cleanup failures */
  }
}

/** Bind a draft `.gsc` folder in app cache (autosaved until the user picks a location). */
export async function bindTemporaryProjectRoot(showName?: string): Promise<string> {
  const name = showName ?? useProjectStore.getState().name;
  startRestoreStep("create-draft", "project.restoreStep.createDraft");
  const rootDir = await createDraftProjectRoot(name);
  finishRestoreStep("create-draft", rootDir);
  useProjectLocationStore.getState().setRootDir(rootDir, { temporary: true });
  await saveProjectToFolder(rootDir);
  return rootDir;
}

export async function discardTemporaryProjectRoot(rootDir: string): Promise<void> {
  clearDraftRootKey(rootDir);
  await removeDraftProjectRoot(rootDir);
}

function clearDraftRootKey(rootDir?: string): void {
  const stored = localStorage.getItem(DRAFT_ROOT_KEY);
  if (!stored) return;
  if (!rootDir || stored === rootDir) {
    localStorage.removeItem(DRAFT_ROOT_KEY);
  }
}

function syncDraftRootKey(): void {
  const { rootDir, isTemporaryRoot } = useProjectLocationStore.getState();
  if (isTemporaryRoot && rootDir && hasMeaningfulProjectContent()) {
    localStorage.setItem(DRAFT_ROOT_KEY, rootDir);
    return;
  }
  localStorage.removeItem(DRAFT_ROOT_KEY);
}

let bindFolderPromise: Promise<string | null> | undefined;
let bundleOpenInProgress = false;

function showError(err: unknown): void {
  notifyErrorFromUnknown(err);
}

function rejectIfInsideExistingProject(targetPath: string): boolean {
  const parentProject = nestedProjectSaveParentToReject(targetPath, isMacPlatform());
  if (!parentProject) return true;
  showError(new Error(t("notification.nestedProjectError", { path: parentProject })));
  return false;
}

/**
 * Save dialog: user picks location and folder name; GSC creates a `.gsc` directory.
 */
export async function promptTauriProjectFolder(
  title: string,
  defaultName: string,
  defaultPath?: string,
): Promise<string | null> {
  const selected = await save({
    title,
    defaultPath: defaultPath ?? projectDirNameFromShowName(defaultName),
    canCreateDirectories: true,
  });
  if (!selected || typeof selected !== "string") return null;

  const rootDir = projectRootFromSavePath(selected);
  if (!rejectIfInsideExistingProject(rootDir)) return null;

  if (!(await exists(rootDir))) {
    await mkdir(rootDir, { recursive: true });
    await markGscProjectPackage(rootDir);
  }

  return rootDir;
}

async function writeBundleFilesToFolder(rootDir: string, zipData: Uint8Array): Promise<void> {
  const { files } = projectBundleDiskFiles(zipData);
  await writeBundleFilesToDisk(rootDir, files, writeDiskFile, ensureDiskDir);
}

async function writeDiskFile(diskPath: string, data: Uint8Array): Promise<void> {
  await writeFile(diskPath, data);
}

async function ensureDiskDir(dir: string): Promise<void> {
  if (!(await exists(dir))) {
    await mkdir(dir, { recursive: true });
  }
}

const projectJsonFs: ProjectJsonFsOps = {
  exists,
  copyFile,
  rename,
  writeTextFile,
  readTextFile,
  remove,
};

async function collectRelativeFiles(dir: string, prefix = ""): Promise<string[]> {
  const entries = await readDir(dir);
  const files: string[] = [];
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory) {
      const nested = await collectRelativeFiles(await join(dir, entry.name), rel);
      files.push(...nested);
    } else {
      files.push(rel);
    }
  }
  return files;
}

function vfsEntriesFromPaths(paths: string[]): VfsEntry[] {
  return paths
    .map((path) => {
      const name = path.split("/").pop() ?? path;
      const blob = vfsGet(path);
      return {
        path,
        name,
        size: blob?.size ?? 0,
        mimeType: blob?.type ?? "",
        kind: assetKindFromPath(path),
        loaded: vfsHas(path),
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

export async function loadProjectFromFolder(
  rootDir: string,
  options?: { temporary?: boolean },
): Promise<void> {
  startRestoreStep("load-project", "project.restoreStep.loadProject", rootDir);

  if (!isGscProjectDirPath(rootDir)) {
    throw new Error(t("notification.selectGscFolder"));
  }

  const { rootDir: previousRoot, isTemporaryRoot } = useProjectLocationStore.getState();
  const temporary = options?.temporary ?? false;

  const jsonPath = projectJsonDiskPath(rootDir);
  startRestoreStep("read-project-json", "project.restoreStep.readProjectJson", jsonPath);
  const loadedJson = await readProjectJsonWithBackup(rootDir, projectJsonFs);
  if (!loadedJson) {
    if (!(await projectJsonOrBakExists(rootDir, exists))) {
      throw new Error(t("notification.noProjectJson"));
    }
    throw new Error(t("notification.unsupportedVersion"));
  }
  finishRestoreStep("read-project-json");

  startRestoreStep("parse-snapshot", "project.restoreStep.parseSnapshot");
  const snap = loadedJson.snap;
  if (loadedJson.source === "backup") {
    notifyWarning(t("notification.restoredFromProjectJsonBackup"));
    // Drop a corrupt primary so the rewrite does not promote it into .bak.
    if (await exists(jsonPath)) {
      await remove(jsonPath);
    }
    await writeProjectJsonSafely(rootDir, loadedJson.text, projectJsonFs);
  }

  vfsClear();
  const loaded = snapshotToCueLists(snap, { initialOpen: true });
  replaceProjectWithoutHistory(() => {
    setActiveProjectId(loaded.id);
    useProjectStore.setState(loaded);
  });
  useProjectLocationStore.getState().setRootDir(rootDir, { temporary });
  if (temporary) {
    syncDraftRootKey();
  } else {
    localStorage.setItem(LAST_ROOT_KEY, rootDir);
    localStorage.removeItem(DRAFT_ROOT_KEY);
    recordRecentProject(rootDir, loaded.name);
  }
  await markGscProjectPackage(rootDir);
  finishRestoreStep("parse-snapshot");

  startRestoreStep("collect-assets", "project.restoreStep.collectAssets");
  const assetsDir = await join(rootDir, "assets");
  let diskPaths: string[] = [];
  if (await exists(assetsDir)) {
    const relFiles = await collectRelativeFiles(assetsDir, "assets");
    diskPaths = virtualPathsFromRelativeFiles(relFiles);
  }

  const paths = collectSessionAssetPaths(
    snap,
    diskPaths.map((p) => ({ path: p })),
  );
  const uniquePaths = [...new Set(paths)];
  finishRestoreStep("collect-assets", `${uniquePaths.length} assets`);

  const { initAssetProgress, setAssetStatus } = useProjectLoadingStore.getState();
  initAssetProgress(uniquePaths.map((path) => ({ path })));
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });

  startRestoreStep("load-disk-assets", "project.restoreStep.loadDiskAssets");
  await registerDiskAssetPaths(rootDir, uniquePaths, async (diskPath) => exists(diskPath), {
    onPathStart: (path) => setAssetStatus(path, "loading"),
    onPathComplete: (path, loaded) => setAssetStatus(path, loaded ? "loaded" : "missing"),
  });
  finishRestoreStep("load-disk-assets");

  useVfsStore.setState({ entries: vfsEntriesFromPaths(uniquePaths) });
  prefetchMediaDurations(
    uniquePaths.filter((p) => {
      const kind = assetKindFromPath(p);
      return kind === "audio" || kind === "video";
    }),
  );

  if (previousRoot && isTemporaryRoot && previousRoot !== rootDir) {
    await removeDraftProjectRoot(previousRoot);
  }

  finishRestoreStep("load-project");
}

export async function saveProjectToFolder(rootDir: string): Promise<void> {
  const snapshot = useProjectStore.getState().getSnapshot();
  if (snapshot.version !== 2) return;

  const paths = collectSessionAssetPaths(snapshot, useVfsStore.getState().entries);

  await saveAllVfsAssetsToDisk(rootDir, paths, writeDiskFile, ensureDiskDir);

  await writeProjectJsonSafely(rootDir, JSON.stringify(snapshot, null, 2), projectJsonFs);
  await markGscProjectPackage(rootDir);
}

async function openProjectBundleFromZipData(zipData: Uint8Array): Promise<boolean> {
  const { snapshot } = parseProjectBundleZip(zipData);
  const destDir = await promptTauriProjectFolder(
    t("notification.dialogSaveProjectAs"),
    snapshot.name,
  );
  if (!destDir) return false;

  await writeBundleFilesToFolder(destDir, zipData);
  await loadProjectFromFolder(destDir);
  return true;
}

/** Open a `.gsc` project directory from an OS file path (e.g. drag-and-drop). */
export async function openProjectDirFromPath(dirPath: string): Promise<boolean> {
  try {
    await loadProjectFromFolder(dirPath);
    return true;
  } catch (err) {
    showError(err);
    return false;
  }
}

/** Extract a dropped or chosen bundle into a new `.gsc` folder and load it. */
export async function openProjectBundleFromPath(bundlePath: string): Promise<boolean> {
  if (bundleOpenInProgress) return false;
  bundleOpenInProgress = true;
  try {
    const zipData = await readFile(bundlePath);
    return await openProjectBundleFromZipData(zipData);
  } catch (err) {
    showError(err);
    return false;
  } finally {
    bundleOpenInProgress = false;
  }
}

/** HTML5 file drop (no OS path) — read bundle bytes from the File object. */
export async function openProjectBundleFromFile(file: File): Promise<boolean> {
  if (bundleOpenInProgress) return false;
  bundleOpenInProgress = true;
  try {
    const zipData = new Uint8Array(await file.arrayBuffer());
    return await openProjectBundleFromZipData(zipData);
  } catch (err) {
    showError(err);
    return false;
  } finally {
    bundleOpenInProgress = false;
  }
}

async function openProjectFromBundleFile(bundlePath: string): Promise<boolean> {
  return openProjectBundleFromPath(bundlePath);
}

async function openPickedProjectPath(rawPath: string): Promise<boolean> {
  const path = projectOpenTargetPath(rawPath);
  if (isProjectBundlePath(path)) {
    return openProjectFromBundleFile(path);
  }
  if (isGscProjectDirPath(path)) {
    return openProjectDirFromPath(path);
  }
  if (isQlab5WorkspacePath(path)) {
    return confirmAndImportQlab5Path(path);
  }
  notifyWarning(
    t("notification.chooseProjectType", {
      projectExt: PROJECT_DIR_EXTENSION,
      bundleExt: BUNDLE_EXTENSION,
    }),
  );
  return false;
}

async function openPickedFolderPath(folderPath: string): Promise<boolean> {
  if (isGscProjectDirPath(folderPath)) {
    return openProjectDirFromPath(folderPath);
  }
  const { findQlab5WorkspaceInDirectory } = await import("./qlab5-import.tauri");
  const workspacePath = await findQlab5WorkspaceInDirectory(folderPath);
  if (workspacePath) {
    return confirmAndImportQlab5Path(folderPath);
  }
  notifyWarning(
    t("notification.chooseProjectType", {
      projectExt: PROJECT_DIR_EXTENSION,
      bundleExt: BUNDLE_EXTENSION,
    }),
  );
  return false;
}

/** Open a `.gsc` project directory or import a `.gsc.zip` bundle. */
export async function pickAndOpenProject(): Promise<boolean> {
  // macOS `.gsc` folders are packages (LSTypeIsPackage) and cannot be chosen in a
  // directory-only picker — use a file picker so packages appear as selectable `.gsc` items.
  if (isMacPlatform()) {
    const selected = await open({
      multiple: false,
      title: t("notification.dialogOpenProject"),
      filters: [
        { name: "GSC project", extensions: ["gsc"] },
        { name: "GSC project bundle", extensions: ["gsc.zip", "zip"] },
        { name: "QLab 5 workspace", extensions: ["qlab5"] },
      ],
    });
    if (typeof selected !== "string") return false;
    try {
      return await openPickedProjectPath(selected);
    } catch (err) {
      showError(err);
      return false;
    }
  }

  const folderPath = await open({
    directory: true,
    multiple: false,
    title: t("notification.dialogOpenProjectFolder"),
  });
  if (typeof folderPath === "string") {
    return openPickedFolderPath(folderPath);
  }

  const bundlePath = await open({
    multiple: false,
    title: t("notification.dialogImportBundle"),
    filters: [{ name: "GSC project bundle", extensions: ["gsc.zip", "zip"] }],
  });
  if (typeof bundlePath !== "string") return false;

  try {
    return await openProjectFromBundleFile(bundlePath);
  } catch (err) {
    showError(err);
    return false;
  }
}

async function promptAndCommitProjectLocation(): Promise<string | null> {
  if (!bindFolderPromise) {
    bindFolderPromise = (async () => {
      const { rootDir: previousRoot, isTemporaryRoot } = useProjectLocationStore.getState();
      const showName = useProjectStore.getState().name;
      const defaultPath =
        previousRoot && !isTemporaryRoot ? previousRoot : projectDirNameFromShowName(showName);
      const folder = await promptTauriProjectFolder(
        t("notification.dialogSaveProjectAs"),
        showName,
        defaultPath,
      );
      if (!folder) return null;
      // Materialize media before changing the root used to reload evicted files.
      const snapshot = useProjectStore.getState().getSnapshot();
      if (snapshot.version === 2) {
        for (const path of collectSessionAssetPaths(snapshot, useVfsStore.getState().entries)) {
          if (!(await resolveAssetBlob(path))) throw new Error(`Missing asset: ${path}`);
        }
      }
      useProjectLocationStore.getState().setRootDir(folder, { temporary: false });
      localStorage.setItem(LAST_ROOT_KEY, folder);
      localStorage.removeItem(DRAFT_ROOT_KEY);
      recordRecentProject(folder, showName);
      if (previousRoot && isTemporaryRoot) {
        await removeDraftProjectRoot(previousRoot);
      }
      return folder;
    })().finally(() => {
      bindFolderPromise = undefined;
    });
  }
  return bindFolderPromise;
}

async function resolveProjectRootDir(options?: {
  promptForLocation?: boolean;
  saveAs?: boolean;
}): Promise<string | null> {
  const { rootDir, isTemporaryRoot } = useProjectLocationStore.getState();
  const strategy = projectSaveRootStrategy({
    saveAs: options?.saveAs,
    promptForLocation: options?.promptForLocation,
    rootDir,
    isTemporaryRoot,
  });

  if (strategy.type === "prompt-and-commit") {
    return promptAndCommitProjectLocation();
  }
  if (strategy.type === "use-existing") {
    return strategy.rootDir;
  }

  if (rootDir) return rootDir;
  return bindTemporaryProjectRoot();
}

async function draftHasRestorableContent(rootDir: string): Promise<boolean> {
  const loadedJson = await readProjectJsonWithBackup(rootDir, projectJsonFs);
  if (!loadedJson) return false;

  try {
    if (snapshotHasMeaningfulContent(loadedJson.snap)) return true;

    const assetsDir = await join(rootDir, "assets");
    if (!(await exists(assetsDir))) return false;
    const entries = await readDir(assetsDir);
    return entries.some((entry) => !IGNORED_DIR_ENTRIES.has(entry.name));
  } catch {
    return false;
  }
}

async function getPendingDraftInfo(): Promise<PendingDraftProject | null> {
  const draftRoot = localStorage.getItem(DRAFT_ROOT_KEY);
  if (!draftRoot) return null;

  if (!(await projectJsonOrBakExists(draftRoot, exists))) {
    localStorage.removeItem(DRAFT_ROOT_KEY);
    await removeDraftProjectRoot(draftRoot);
    return null;
  }

  if (!(await draftHasRestorableContent(draftRoot))) {
    localStorage.removeItem(DRAFT_ROOT_KEY);
    await removeDraftProjectRoot(draftRoot);
    return null;
  }

  let projectName = t("project.defaultName");
  try {
    const loadedJson = await readProjectJsonWithBackup(draftRoot, projectJsonFs);
    const name = loadedJson?.snap.name;
    if (typeof name === "string" && name.trim()) {
      projectName = name;
    }
  } catch {
    /* use default name */
  }

  return { path: draftRoot, name: projectName };
}

async function discardPendingDraft(draftPath: string): Promise<void> {
  localStorage.removeItem(DRAFT_ROOT_KEY);
  await removeDraftProjectRoot(draftPath);
}

async function ensureRecentsMigratedFromLastRoot(): Promise<void> {
  if (readRecentProjects().length > 0) return;

  const lastRoot = localStorage.getItem(LAST_ROOT_KEY);
  if (!lastRoot || !(await projectJsonOrBakExists(lastRoot, exists))) return;

  try {
    const loadedJson = await readProjectJsonWithBackup(lastRoot, projectJsonFs);
    const snapName = loadedJson?.snap.name;
    const name =
      typeof snapName === "string" && snapName.trim() ? snapName : t("project.defaultName");
    recordRecentProject(lastRoot, name);
  } catch {
    recordRecentProject(lastRoot, t("project.defaultName"));
  }
}

export async function listValidRecentProjects(): Promise<RecentProjectEntry[]> {
  await ensureRecentsMigratedFromLastRoot();

  const valid: RecentProjectEntry[] = [];
  for (const entry of readRecentProjects()) {
    if (await projectJsonOrBakExists(entry.path, exists)) {
      valid.push(entry);
    } else {
      removeRecentProject(entry.path);
    }
  }
  return valid;
}

async function doPrepareTauriStartupRestore(): Promise<StartupProjectsChoice | null> {
  startRestoreStep("check-draft", "project.restoreStep.checkDraft");
  const draft = await getPendingDraftInfo();
  finishRestoreStep("check-draft", draft?.path ?? "none");

  if (!draft) {
    setActiveProjectId(useProjectStore.getState().id);
    await bindTemporaryProjectRoot();
    return null;
  }

  startRestoreStep("scan-recents", "project.restoreStep.scanRecents");
  const recents = await listValidRecentProjects();
  finishRestoreStep("scan-recents", `${recents.length} found`);

  startRestoreStep("wait-startup-choice", "project.restoreStep.waitStartupChoice");
  const choice = await requestStartupProjectsChoice({ draft, recents });
  finishRestoreStep("wait-startup-choice", choice.type);
  return choice;
}

let prepareStartupRestorePromise: Promise<StartupProjectsChoice | null> | undefined;

/** Prompt for draft/recents on launch; returns a choice only when the user must pick. */
export function prepareTauriStartupRestore(): Promise<StartupProjectsChoice | null> {
  if (!prepareStartupRestorePromise) {
    prepareStartupRestorePromise = doPrepareTauriStartupRestore().finally(() => {
      prepareStartupRestorePromise = undefined;
    });
  }
  return prepareStartupRestorePromise;
}

export async function applyTauriStartupChoice(choice: StartupProjectsChoice): Promise<boolean> {
  const draft = await getPendingDraftInfo();

  if (draft && choice.type !== "restore-draft") {
    await discardPendingDraft(draft.path);
  }

  useProjectLoadingStore.getState().setActive(true);
  try {
    switch (choice.type) {
      case "restore-draft":
        if (!draft) {
          await bindTemporaryProjectRoot();
          return false;
        }
        await loadProjectFromFolder(draft.path, { temporary: true });
        return true;
      case "open-recent":
        try {
          await loadProjectFromFolder(choice.path);
          return true;
        } catch (err) {
          showError(err);
          removeRecentProject(choice.path);
          setActiveProjectId(useProjectStore.getState().id);
          await bindTemporaryProjectRoot();
          return false;
        }
      case "browse": {
        const opened = await pickAndOpenProject();
        if (!opened) {
          setActiveProjectId(useProjectStore.getState().id);
          await bindTemporaryProjectRoot();
        }
        return opened;
      }
      case "new-show":
        setActiveProjectId(useProjectStore.getState().id);
        await bindTemporaryProjectRoot();
        return false;
    }
  } finally {
    useProjectLoadingStore.getState().setActive(false);
    useProjectLoadingStore.getState().clearAssetProgress();
  }
}

async function doRestoreLastTauriProject(): Promise<boolean> {
  const choice = await prepareTauriStartupRestore();
  if (!choice) return false;
  return applyTauriStartupChoice(choice);
}

export async function restoreLastTauriProject(): Promise<boolean> {
  if (!restorePromise) {
    restorePromise = doRestoreLastTauriProject().finally(() => {
      restorePromise = undefined;
    });
  }
  return restorePromise;
}

let restorePromise: Promise<boolean> | undefined;

export async function persistTauriProject(options?: {
  promptForLocation?: boolean;
  saveAs?: boolean;
}): Promise<void> {
  const resumeEviction = pauseBlobEviction();
  try {
    const rootDir = await resolveProjectRootDir(options);
    if (!rootDir) return;
    const { isTemporaryRoot } = useProjectLocationStore.getState();
    if (!isTemporaryRoot && !rejectIfInsideExistingProject(rootDir)) return;
    await saveProjectToFolder(rootDir);
    syncDraftRootKey();
  } catch {
    notifyWarningDeduped(t("notification.autosaveFailed"));
  } finally {
    resumeEviction();
  }
}

export async function exportProjectBundleTauri(): Promise<boolean> {
  const snapshot = useProjectStore.getState().getSnapshot();
  if (snapshot.version !== 2) return false;

  const paths = collectSessionAssetPaths(snapshot, useVfsStore.getState().entries);

  const { zip, missing } = await buildProjectBundleZip(snapshot, paths, resolveAssetBlob);
  if (missing.length > 0) {
    notifyWarning(t("notification.exportMissingAssets", { count: missing.length }));
  }

  const base = snapshot.name.replace(/[^\w.-]+/g, "_") || "show";
  const path = await save({
    title: t("notification.dialogExportProject"),
    defaultPath: `${base}${BUNDLE_EXTENSION}`,
    filters: [{ name: "GSC project bundle", extensions: ["gsc.zip", "zip"] }],
  });
  if (!path) return false;

  if (!rejectIfInsideExistingProject(path)) return false;

  await writeFile(path, zip);
  return true;
}

/** Write imported blob to disk when a project folder is bound. */
export async function syncImportedAssetToDisk(virtualPath: string, blob: Blob): Promise<void> {
  const rootDir = useProjectLocationStore.getState().rootDir;
  if (!rootDir) return;
  await writeAssetToDisk(rootDir, virtualPath, blob, writeDiskFile, ensureDiskDir);
}

/**
 * Copy a file from anywhere on disk into the project's assets folder natively, so its
 * bytes never pass through the webview. Returns false when no project folder is bound.
 */
export async function copyDiskFileIntoProject(
  sourceDiskPath: string,
  virtualPath: string,
): Promise<boolean> {
  const rootDir = useProjectLocationStore.getState().rootDir;
  if (!rootDir) return false;
  const diskPath = diskPathForAsset(rootDir, virtualPath);
  if (diskPath !== sourceDiskPath) {
    await ensureDiskDir(diskPath.replace(/[/\\][^/\\]+$/, ""));
    await copyFile(sourceDiskPath, diskPath);
  }
  return true;
}

export async function removeAssetFromDisk(virtualPath: string): Promise<void> {
  const rootDir = useProjectLocationStore.getState().rootDir;
  if (!rootDir) return;
  const diskPath = diskPathForAsset(rootDir, virtualPath);
  try {
    if (await exists(diskPath)) {
      await remove(diskPath);
    }
  } catch {
    /* ignore */
  }
}
