import { describe, expect, it } from "vitest";
import type { Cue } from "../../types/cue";
import { convertQlabWorkspaceToSnapshot } from "./convert-to-snapshot";
import { decodeKeyedArchiver } from "./keyed-archiver";
import { parseDecodedWorkspaceRoot } from "./parse-workspace";

/** QLab 5 archives cue notes as NSAttributedString (with font/color attributes). */
function attributed(text: string): Record<string, unknown> {
  return {
    $classname: "NSAttributedString",
    NSString: text,
    NSAttributes: {
      $classname: "NSDictionary",
      NSColor: { $classname: "NSColor", NSColorName: "mediumLightTextColor", NSColorSpace: 6 },
      NSFont: { $classname: "NSFont", NSSize: 18, NSName: "HelveticaNeue" },
    },
  };
}

function importCues(cues: unknown[]): { cues: Cue[]; warnings: string[] } {
  const workspace = parseDecodedWorkspaceRoot(
    { cueLists: { uniqueID: "list-1", name: "Main", cues } },
    "fixture.qlab5",
  );
  const { snapshot, report } = convertQlabWorkspaceToSnapshot(workspace);
  return {
    cues: snapshot.cueLists[0]?.cues ?? [],
    warnings: report.warnings.map((w) => w.message),
  };
}

function byName(cues: Cue[], name: string): Cue {
  const cue = cues.find((c) => c.name === name);
  if (!cue) throw new Error(`No cue named "${name}"`);
  return cue;
}

const audio = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
  uniqueID: id,
  number: id,
  name,
  type: "Audio",
  fileTarget: { path: `audio/${id}.wav` },
  ...extra,
});

const memo = (id: string, name: string, notes: unknown) => ({
  uniqueID: id,
  number: id,
  name,
  type: "Memo",
  notes,
});

describe("QLab notes: text shapes", () => {
  it("reads plain string notes", () => {
    const { cues } = importCues([audio("a1", "Plain", { notes: "Check levels" })]);
    expect(byName(cues, "Plain").notes).toBe("Check levels");
  });

  it("reads NSAttributedString notes and ignores formatting attributes", () => {
    const { cues } = importCues([audio("a1", "Phone", { notes: attributed("masterfader: 1/4") })]);
    expect(byName(cues, "Phone").notes).toBe("masterfader: 1/4");
  });

  it("reads NSAttributedString whose NSString is an NSMutableString", () => {
    const { cues } = importCues([
      audio("a1", "Mutable", {
        notes: {
          $classname: "NSAttributedString",
          NSString: { $classname: "NSMutableString", "NS.string": "Rena geht ran" },
        },
      }),
    ]);
    expect(byName(cues, "Mutable").notes).toBe("Rena geht ran");
  });

  it("keeps umlauts, punctuation and line breaks", () => {
    const text = "achtung: erst bei Tür zu;\nT: (was hast du denn so Schlimmes)";
    const { cues } = importCues([audio("a1", "Text", { notes: attributed(text) })]);
    expect(byName(cues, "Text").notes).toBe(text);
  });

  it("leaves notes undefined for empty attributed strings", () => {
    const { cues } = importCues([audio("a1", "Empty", { notes: attributed("") })]);
    expect(byName(cues, "Empty").notes).toBeUndefined();
  });

  it("leaves notes undefined for unrecognised objects", () => {
    const { cues } = importCues([
      audio("a1", "Odd", { notes: { $classname: "NSData", bytes: [1, 2, 3] } }),
    ]);
    expect(byName(cues, "Odd").notes).toBeUndefined();
  });

  it("falls back to memoText when notes is empty", () => {
    const { cues } = importCues([
      audio("a1", "Fallback", { notes: attributed(""), memoText: attributed("from memoText") }),
    ]);
    expect(byName(cues, "Fallback").notes).toBe("from memoText");
  });
});

describe("QLab notes: every cue type keeps its notes", () => {
  it.each([
    ["audio", audio("a1", "Cue")],
    ["video", { uniqueID: "v1", name: "Cue", type: "Video", fileTarget: { path: "v.mp4" } }],
    ["wait", { uniqueID: "w1", name: "Cue", type: "Wait", duration: 2 }],
    ["stop", { uniqueID: "s1", name: "Cue", type: "Stop" }],
    ["volumeFade", { uniqueID: "f1", name: "Cue", type: "Fade", duration: 2 }],
    ["midi", { uniqueID: "m1", name: "Cue", type: "MIDI", midiChannel: 1, note: 60 }],
    ["osc", { uniqueID: "o1", name: "Cue", type: "Network", oscAddress: "/go" }],
  ])("%s", (gscType, qlabCue) => {
    const { cues } = importCues([{ ...qlabCue, notes: attributed(`note for ${gscType}`) }]);
    const cue = byName(cues, "Cue");
    expect(cue.type).toBe(gscType);
    expect(cue.notes).toBe(`note for ${gscType}`);
  });

  it("group cue", () => {
    // Sibling cue keeps the list from being unwrapped as QLab's single root group.
    const { cues } = importCues([
      audio("a0", "Before"),
      {
        uniqueID: "g1",
        name: "Group",
        type: "Group",
        groupMode: "start_all",
        notes: attributed("group note"),
        cues: [audio("a1", "Child")],
      },
    ]);
    expect(byName(cues, "Group").notes).toBe("group note");
    expect(byName(cues, "Child").notes).toBeUndefined();
  });

  it("fade-and-stop puts notes on the wrapping sequence only", () => {
    const { cues } = importCues([
      audio("a1", "Bed"),
      {
        uniqueID: "f1",
        name: "Fade and stop",
        type: "Fade",
        duration: 2,
        cueTargetUniqueID: "a1",
        stopTargetWhenDone: true,
        notes: attributed("licht an"),
      },
    ]);
    const sequence = cues.find((c) => c.type === "sequence");
    const fade = cues.find((c) => c.type === "volumeFade");
    expect(sequence?.notes).toBe("licht an");
    expect(fade?.notes).toBeUndefined();
  });
});

describe("QLab notes: Memo cues", () => {
  it("imports a Memo as a memo cue with its name and notes", () => {
    const { cues, warnings } = importCues([
      memo("m1", "ACT 2", attributed("Wait for house lights")),
      audio("a1", "Stinger"),
    ]);
    expect(byName(cues, "ACT 2")).toMatchObject({ type: "memo", notes: "Wait for house lights" });
    expect(byName(cues, "Stinger").notes).toBeUndefined();
    expect(warnings).toEqual([]);
  });

  it("keeps list order and gives the memo a cue number", () => {
    const { cues } = importCues([
      audio("a1", "Before"),
      memo("m1", "Scene 3", ""),
      audio("a2", "After"),
    ]);
    expect(cues.map((c) => c.name)).toEqual(["Before", "Scene 3", "After"]);
    expect(byName(cues, "Scene 3").number).not.toBe("");
  });

  it("leaves notes undefined when the Memo has none", () => {
    const { cues } = importCues([memo("m1", "Applause", attributed("")), audio("a1", "Next")]);
    expect(byName(cues, "Applause").notes).toBeUndefined();
  });

  it("does not report Memos as skipped", () => {
    const workspace = parseDecodedWorkspaceRoot(
      {
        cueLists: {
          uniqueID: "l1",
          name: "Main",
          cues: [memo("m1", "Note", "x"), audio("a1", "A")],
        },
      },
      "fixture.qlab5",
    );
    const { report } = convertQlabWorkspaceToSnapshot(workspace);
    expect(report.skippedCues.some((entry) => entry.type === "Memo")).toBe(false);
  });

  it("imports consecutive and trailing Memos as separate cues", () => {
    const { cues } = importCues([
      memo("m1", "One", "1"),
      memo("m2", "Two", "2"),
      audio("a1", "Middle"),
      memo("m3", "End", "3"),
    ]);
    expect(cues.map((c) => [c.name, c.type, c.notes])).toEqual([
      ["One", "memo", "1"],
      ["Two", "memo", "2"],
      ["Middle", "audio", undefined],
      ["End", "memo", "3"],
    ]);
  });

  it("keeps a Memo inside a group as a child", () => {
    const { cues } = importCues([
      audio("a0", "Before"),
      {
        uniqueID: "g1",
        name: "Group",
        type: "Group",
        groupMode: "start_all",
        cues: [memo("m1", "Inside", "child memo"), audio("a1", "Child")],
      },
    ]);
    const group = byName(cues, "Group");
    expect(byName(cues, "Inside")).toMatchObject({
      type: "memo",
      parentId: group.id,
      notes: "child memo",
    });
    expect(group.notes).toBeUndefined();
  });
});

describe("QLab notes: keyed archive decoding", () => {
  it("decodes NSAttributedString notes from an NSKeyedArchiver graph", () => {
    // Mirrors the $objects layout QLab 5 writes: notes -> NSAttributedString -> NSString.
    const archive = {
      $archiver: "NSKeyedArchiver",
      $version: 100000,
      $top: { root: { UID: 1 } },
      $objects: [
        "$null",
        { $class: { UID: 2 }, name: { UID: 3 }, cueLists: { UID: 4 } }, // 1 workspace
        { $classname: "F53Workspace", $classes: ["F53Workspace", "NSObject"] }, // 2
        "Show", // 3
        { $class: { UID: 5 }, "NS.objects": [{ UID: 6 }] }, // 4 lists array
        { $classname: "NSArray", $classes: ["NSArray", "NSObject"] }, // 5
        { $class: { UID: 7 }, uniqueID: { UID: 8 }, name: { UID: 9 }, cues: { UID: 10 } }, // 6 list
        { $classname: "F53CueList", $classes: ["F53CueList", "NSObject"] }, // 7
        "list-1", // 8
        "Main", // 9
        { $class: { UID: 5 }, "NS.objects": [{ UID: 11 }, { UID: 18 }] }, // 10 cues array
        {
          $class: { UID: 12 },
          uniqueID: { UID: 13 },
          name: { UID: 14 },
          type: { UID: 15 },
          notes: { UID: 16 },
        }, // 11 audio cue
        { $classname: "F53AudioCue", $classes: ["F53AudioCue", "NSObject"] }, // 12
        "audio-1", // 13
        "Telefon", // 14
        "Audio", // 15
        { $class: { UID: 17 }, NSString: { UID: 21 } }, // 16 attributed notes
        { $classname: "NSAttributedString", $classes: ["NSAttributedString", "NSObject"] }, // 17
        {
          $class: { UID: 19 },
          uniqueID: { UID: 20 },
          name: { UID: 22 },
          type: { UID: 23 },
          notes: { UID: 24 },
        }, // 18 stop cue
        { $classname: "F53StopCue", $classes: ["F53StopCue", "NSObject"] }, // 19
        "stop-1", // 20
        "erst beim zweiten mal", // 21
        "Stop", // 22
        "Stop", // 23
        { $class: { UID: 17 }, NSString: { UID: 25 } }, // 24 attributed notes (mutable)
        { $class: { UID: 26 }, "NS.string": "Rena geht ran" }, // 25
        { $classname: "NSMutableString", $classes: ["NSMutableString", "NSString", "NSObject"] }, // 26
      ],
    } as Record<string, unknown>;

    const workspace = parseDecodedWorkspaceRoot(decodeKeyedArchiver(archive), "show.qlab5");
    const { snapshot } = convertQlabWorkspaceToSnapshot(workspace);
    const cues = snapshot.cueLists[0]?.cues ?? [];

    expect(byName(cues, "Telefon").notes).toBe("erst beim zweiten mal");
    expect(byName(cues, "Stop").notes).toBe("Rena geht ran");
  });
});
