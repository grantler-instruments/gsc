import { useProjectLocationStore } from "../stores/project-location";
import { normalizePath, vfsGet, vfsPut, vfsRegisterDiskPaths } from "../vfs/engine";
import type { ProjectBundleDiskFile } from "./project-bundle";
import { projectJsonPaths } from "./project-json-persist";
import {
  assetRelativePath,
  isAssetsRelativePath,
  virtualPathFromRelativeAssetFile,
} from "./project-paths";

export function getProjectRootDir(): string | null {
  return useProjectLocationStore.getState().rootDir;
}

/**
 * Project asset path -> the differently normalized name it has on disk.
 * A project made on macOS (and zipped there) can store "ä" decomposed (NFD) in
 * file names while project.json uses the composed form (NFC). macOS treats
 * both as one file; Linux and Windows do not.
 */
const diskPathAliases = new Map<string, string>();

/**
 * Match project asset paths to files on disk regardless of Unicode
 * normalization. Returns the project's asset list: project paths first,
 * plus disk files no project path refers to. Disk access for an aliased
 * path then uses the on-disk name.
 */
export function reconcileDiskAssetPaths(projectPaths: string[], diskPaths: string[]): string[] {
  diskPathAliases.clear();
  const diskByNfc = new Map<string, string>();
  for (const diskPath of diskPaths) {
    const normalized = normalizePath(diskPath);
    diskByNfc.set(normalized.normalize("NFC"), normalized);
  }
  const paths = new Set<string>();
  const claimedDisk = new Set<string>();
  for (const projectPath of projectPaths) {
    const normalized = normalizePath(projectPath);
    paths.add(normalized);
    const onDisk = diskByNfc.get(normalized.normalize("NFC"));
    if (!onDisk) continue;
    claimedDisk.add(onDisk);
    if (onDisk !== normalized) diskPathAliases.set(normalized, onDisk);
  }
  for (const onDisk of diskByNfc.values()) {
    if (!claimedDisk.has(onDisk)) paths.add(onDisk);
  }
  return [...paths];
}

export function diskPathForAsset(rootDir: string, virtualPath: string): string {
  const normalized = normalizePath(virtualPath);
  const rel = assetRelativePath(diskPathAliases.get(normalized) ?? normalized);
  const sep = rootDir.includes("\\") ? "\\" : "/";
  return `${rootDir.replace(/[/\\]+$/, "")}${sep}${rel.replace(/\//g, sep)}`;
}

export async function hydrateVfsFromDisk(
  rootDir: string,
  paths: string[],
  readFile: (diskPath: string) => Promise<Uint8Array | null>,
): Promise<void> {
  await Promise.all(
    paths.map(async (virtualPath) => {
      const normalized = normalizePath(virtualPath);
      const diskPath = diskPathForAsset(rootDir, normalized);
      const data = await readFile(diskPath);
      if (!data) return;
      vfsPut(normalized, new Blob([data]));
    }),
  );
}

/** Register on-disk assets without loading bytes (lazy load on playback). */
export async function registerDiskAssetPaths(
  rootDir: string,
  paths: string[],
  pathExists: (diskPath: string) => Promise<boolean>,
  options?: {
    onPathStart?: (path: string) => void;
    onPathComplete?: (path: string, loaded: boolean) => void;
  },
): Promise<void> {
  const available: string[] = [];
  await Promise.all(
    paths.map(async (virtualPath) => {
      const normalized = normalizePath(virtualPath);
      const diskPath = diskPathForAsset(rootDir, normalized);
      options?.onPathStart?.(normalized);
      const existsOnDisk = await pathExists(diskPath);
      if (existsOnDisk) {
        available.push(normalized);
      }
      options?.onPathComplete?.(normalized, existsOnDisk);
    }),
  );
  vfsRegisterDiskPaths(available);
}

export async function writeAssetToDisk(
  rootDir: string,
  virtualPath: string,
  blob: Blob,
  writeFile: (diskPath: string, data: Uint8Array) => Promise<void>,
  mkdir: (dir: string) => Promise<void>,
): Promise<void> {
  const diskPath = diskPathForAsset(rootDir, virtualPath);
  const dir = diskPath.replace(/[/\\][^/\\]+$/, "");
  await mkdir(dir);
  await writeFile(diskPath, new Uint8Array(await blob.arrayBuffer()));
}

export async function saveAllVfsAssetsToDisk(
  rootDir: string,
  paths: string[],
  writeFile: (diskPath: string, data: Uint8Array) => Promise<void>,
  mkdir: (dir: string) => Promise<void>,
): Promise<void> {
  for (const virtualPath of paths) {
    const blob = vfsGet(virtualPath);
    if (!blob) continue;
    await writeAssetToDisk(rootDir, virtualPath, blob, writeFile, mkdir);
  }
}

/** Write flattened bundle files (project.json + assets/*) under a project root. */
export async function writeBundleFilesToDisk(
  rootDir: string,
  files: ProjectBundleDiskFile[],
  writeFile: (diskPath: string, data: Uint8Array) => Promise<void>,
  mkdir: (dir: string) => Promise<void>,
): Promise<void> {
  const sep = rootDir.includes("\\") ? "\\" : "/";
  const base = rootDir.replace(/[/\\]+$/, "");

  for (const { relativePath, data } of files) {
    const diskPath = `${base}${sep}${relativePath.replace(/\//g, sep)}`;
    const dir = diskPath.replace(/[/\\][^/\\]+$/, "");
    await mkdir(dir);
    await writeFile(diskPath, data);
  }
}

export function projectJsonDiskPath(rootDir: string): string {
  return projectJsonPaths(rootDir).primary;
}

export function projectJsonBakDiskPath(rootDir: string): string {
  return projectJsonPaths(rootDir).bak;
}

/** List asset files under assets/ on disk (returns virtual paths). */
export function virtualPathsFromRelativeFiles(relativeFiles: string[]): string[] {
  return relativeFiles
    .filter((f) => isAssetsRelativePath(f) && !f.endsWith("/"))
    .map((f) => virtualPathFromRelativeAssetFile(f));
}
