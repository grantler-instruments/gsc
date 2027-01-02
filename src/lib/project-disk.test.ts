import { describe, expect, it } from "vitest";
import { diskPathForAsset, reconcileDiskAssetPaths } from "./project-disk";

// "Bärbel" with a composed ä (NFC, as in project.json) and a decomposed one
// (NFD, as macOS zips can store file names).
const nfc = "/assets/audio/Intro B\u00e4rbel.m4a";
const nfd = "/assets/audio/Intro Ba\u0308rbel.m4a";

describe("reconcileDiskAssetPaths", () => {
  it("maps a project path to its differently normalized file on disk", () => {
    const paths = reconcileDiskAssetPaths([nfc], [nfd, "/assets/audio/other.mp3"]);
    expect(paths).toEqual([nfc, "/assets/audio/other.mp3"]);
    expect(diskPathForAsset("/show.gsc", nfc)).toBe(
      `/show.gsc/assets/audio/Intro Ba\u0308rbel.m4a`,
    );
  });

  it("keeps exact matches and unreferenced disk files unchanged", () => {
    const paths = reconcileDiskAssetPaths([nfc], [nfc, nfd.replace("Intro", "Outro")]);
    expect(paths).toEqual([nfc, "/assets/audio/Outro Ba\u0308rbel.m4a"]);
    expect(diskPathForAsset("/show.gsc", nfc)).toBe(`/show.gsc/assets/audio/Intro B\u00e4rbel.m4a`);
  });

  it("drops aliases from a previously opened project", () => {
    reconcileDiskAssetPaths([nfc], [nfd]);
    reconcileDiskAssetPaths([], []);
    expect(diskPathForAsset("/show.gsc", nfc)).toBe(`/show.gsc/assets/audio/Intro B\u00e4rbel.m4a`);
  });
});
