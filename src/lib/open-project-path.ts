import { openDroppedProjectBundle, openDroppedProjectDir } from "../platform/project-storage";
import { isGscProjectDirPath, isProjectBundlePath, projectOpenTargetPath } from "./project-paths";
import { isQlab5WorkspacePath } from "./qlab5/import-qlab5-project";
import { confirmAndImportQlab5Path, isQlab5ProjectFolderPath } from "./qlab5-import-actions";

/** True when a dropped path represents a project that can be opened or imported. */
export async function isOpenableProjectPath(rawPath: string): Promise<boolean> {
  const path = projectOpenTargetPath(rawPath);
  if (isProjectBundlePath(path) || isGscProjectDirPath(path) || isQlab5WorkspacePath(path)) {
    return true;
  }
  return isQlab5ProjectFolderPath(path);
}

/** Open a `.gsc` directory (or its `project.json`), `.gsc.zip` bundle, or import a QLab 5 project. */
export async function openProjectPath(rawPath: string): Promise<boolean> {
  const path = projectOpenTargetPath(rawPath);
  if (isProjectBundlePath(path)) {
    return openDroppedProjectBundle(path);
  }
  if (isGscProjectDirPath(path)) {
    return openDroppedProjectDir(path);
  }
  if (isQlab5WorkspacePath(path)) {
    return confirmAndImportQlab5Path(path);
  }
  if (await isQlab5ProjectFolderPath(path)) {
    return confirmAndImportQlab5Path(path);
  }
  return false;
}
