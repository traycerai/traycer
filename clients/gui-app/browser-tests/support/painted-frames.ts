import type { Page } from "@playwright/test";

declare global {
  interface Window {
    /** Calls back once or more in every frame; the last call reads what that frame paints. */
    __inEveryFrame: (
      read: (frame: number, finalLayout: boolean) => void,
    ) => () => void;
  }
}

/** Rounds of size observers a frame may take, and how deep in the page the last ones are. */
const ROUNDS = 6;
const DEPTH = 100;

/**
 * Installs `window.__inEveryFrame`.
 *
 * A task posted from an animation frame may run after the next frame is
 * painted, and then the first frame after a switch goes unseen. A size
 * observer runs inside the frame, after its layout and before its paint. Each
 * box here is one level deeper than the one before, which begins to watch it,
 * so it reports one round later: the last call comes after every size observer
 * of the page has run.
 */
export async function installFrameReader(page: Page): Promise<void> {
  await page.evaluate(
    ({ rounds, depth }) => {
      window.__inEveryFrame = (read) => {
        const place = document.createElement("div");
        place.style.cssText =
          "position:fixed;top:0;left:0;width:20px;height:20px;visibility:hidden";
        let deepest = document.body.appendChild(place);
        const nest = (): HTMLDivElement => {
          deepest = deepest.appendChild(document.createElement("div"));
          return deepest;
        };
        for (let level = 0; level < depth; level += 1) nest();
        const boxes = Array.from({ length: rounds }, nest);
        let frame = 0;
        const observers = boxes.map((_box, round) => {
          return new ResizeObserver(() => {
            if (round + 1 < rounds) watch(round + 1);
            read(frame, round + 1 === rounds);
          });
        });
        // A box watched anew reports in the next round whatever its size, so
        // neither its first frame nor a layout that `read` asks for ends the
        // rounds early.
        const watch = (round: number): void => {
          observers[round].unobserve(boxes[round]);
          observers[round].observe(boxes[round]);
        };
        let request = 0;
        const tick = (): void => {
          frame += 1;
          watch(0);
          request = requestAnimationFrame(tick);
        };
        request = requestAnimationFrame(tick);
        return () => {
          cancelAnimationFrame(request);
          for (const observer of observers) observer.disconnect();
          place.remove();
        };
      };
    },
    { rounds: ROUNDS, depth: DEPTH },
  );
}
