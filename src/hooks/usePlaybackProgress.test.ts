import { expect, it } from "vitest";
import { PROGRESS_PUBLISH_INTERVAL_MS, shouldPublishProgress } from "./usePlaybackProgress";

const last = { keys: "a", atMs: 1000 };

it("publishes progress at most every interval while the same cues play", () => {
  expect(shouldPublishProgress(last, "a", false, 1016)).toBe(false);
  expect(shouldPublishProgress(last, "a", false, 1000 + PROGRESS_PUBLISH_INTERVAL_MS - 1)).toBe(
    false,
  );
  expect(shouldPublishProgress(last, "a", false, 1000 + PROGRESS_PUBLISH_INTERVAL_MS)).toBe(true);
});

it("publishes at once when the playing cues change or one completes", () => {
  expect(shouldPublishProgress(last, "a,b", false, 1001)).toBe(true);
  expect(shouldPublishProgress(last, "a", true, 1001)).toBe(true);
  expect(shouldPublishProgress({ keys: "", atMs: Number.NEGATIVE_INFINITY }, "a", false, 0)).toBe(
    true,
  );
});
