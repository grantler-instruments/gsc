import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { expect, it } from "vitest";
import { PlaybackProgress } from "./PlaybackProgress";

const render = (progress: number) =>
  renderToString(
    createElement(PlaybackProgress, {
      progress: { progress, positionSec: progress * 30, endSec: 30 } as never,
    }),
  );

const classNames = (html: string) => [...html.matchAll(/class="([^"]*)"/g)].map((m) => m[1]);

it("moves the fill without generating a CSS class per progress value", () => {
  // Emotion turns each distinct sx value into a new, never-removed CSS rule;
  // at one value per frame that bloats the stylesheet during playback.
  const a = render(0.25);
  const b = render(0.7311);
  expect(classNames(a)).toEqual(classNames(b));
  expect(a).toContain("scaleX(0.25)");
  expect(b).toContain("scaleX(0.7311)");
});
