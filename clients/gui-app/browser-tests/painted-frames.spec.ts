import { expect, test } from "@playwright/test";
import { installFrameReader } from "./support/painted-frames";

/** How many rounds of size observers the page below needs in a frame. */
const LATE_ROUNDS = 3;

test("the frame reader's last call in a frame comes after the page's size observers, from its first frame on", async ({
  page,
}) => {
  await page.setContent("<!doctype html><body></body>");
  await installFrameReader(page);
  const frames = await page.evaluate(async (rounds) => {
    // Each box is resized by the one it stands in, so the last one reports in
    // the last round, and only then is the page right.
    let deepest: HTMLElement = document.body;
    const boxes = Array.from({ length: rounds }, () => {
      deepest = deepest.appendChild(document.createElement("div"));
      deepest.style.width = "50px";
      return deepest;
    });
    let changed = false;
    let state = "right";
    const observers = boxes.map((box, round) => {
      const observer = new ResizeObserver(() => {
        if (!changed) return;
        const next = boxes.at(round + 1);
        if (next === undefined) state = "right";
        else next.style.width = "40px";
      });
      observer.observe(box);
      return observer;
    });
    const nextFrame = (): Promise<number> => new Promise(requestAnimationFrame);
    await nextFrame();
    await nextFrame();
    // In a task, as a key press is: what an animation frame changes is painted
    // in that frame, before the reader's first one.
    await new Promise((resolve) => setTimeout(resolve));
    const last = new Map<number, string>();
    const stop = window.__inEveryFrame((frame) => {
      // A reading that measures lays the page out in the middle of a round.
      const measured = document.body.scrollHeight >= 0;
      last.set(frame, measured ? state : "unmeasured");
    });
    changed = true;
    state = "wrong";
    boxes[0].style.width = "40px";
    while (last.size < 4) await nextFrame();
    stop();
    for (const observer of observers) observer.disconnect();
    return [...last.values()];
  }, LATE_ROUNDS);
  expect(frames.slice(0, 3)).toEqual(["right", "right", "right"]);
});
