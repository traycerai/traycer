import { expect, test, type Page } from "@playwright/test";
import {
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures";

/**
 * The first showing of a task mounts it beside the chat being left
 * (`src/__tests__/browser/kept-thread-switch.tsx`, `?opensShort`, whose probe
 * `kept-thread-switch.spec.ts` declares) and measures every place on the canvas
 * again. The chat being left keeps the box it was shown in: at any other width
 * its whole transcript is laid out again, once then and once on return.
 */

declare global {
  interface Window {
    __longThread: {
      readonly record: HTMLElement;
      /** The box it was shown in, as `width x height`. */
      readonly shown: string;
      /** Every box its record has had since, those between two frames too. */
      readonly boxes: string[];
      /** Every width its list was laid out at in a frame. */
      readonly listWidths: number[];
    };
  }
}

/** Loads the page with the long thread shown and at rest, and watches its box. */
async function open(page: Page, side: "left" | "right"): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    `${fixture("kept-thread-switch")}?steps=40&opensShort=${side}`,
  );
  await page.waitForFunction(() => window.__switchProbe.ready());
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.__switchProbe.hasText("long", "LONG-END-MARKER"),
      ),
    )
    .toBe(true);
  await nextFrames(page, 20);
  await page.evaluate(() => {
    const list = document.querySelector('[data-testid="chat-messages-scroll"]');
    const record = list?.closest<HTMLElement>(
      '[data-testid^="stable-tile-surface-record-"]',
    );
    if (!list || !record) throw new Error("no long thread");
    const boxes: string[] = [];
    const listWidths: number[] = [];
    window.__longThread = {
      record,
      shown: `${record.style.width} x ${record.style.height}`,
      boxes,
      listWidths,
    };
    const written = document.createElement("div");
    new MutationObserver((changes) => {
      for (const { oldValue } of changes) {
        written.style.cssText = oldValue ?? "";
        boxes.push(`${written.style.width} x ${written.style.height}`);
      }
      boxes.push(`${record.style.width} x ${record.style.height}`);
    }).observe(record, {
      attributeFilter: ["style"],
      attributeOldValue: true,
    });
    new ResizeObserver(() => listWidths.push(list.clientWidth)).observe(list);
  });
  expect(await page.evaluate(() => window.__longThread.shown)).toMatch(
    /^[1-9]\S* x [1-9]/,
  );
}

async function press(page: Page, name: "short" | "long"): Promise<void> {
  const before = await page.evaluate(() =>
    window.__switchProbe.paintedSwitches(),
  );
  const { x, y } = await centreOf(page.getByTestId(`strip-${name}`));
  await page.mouse.click(x, y);
  await page.waitForFunction(
    (count) => window.__switchProbe.paintedSwitches() > count,
    before,
  );
  await nextFrames(page, 2);
}

async function expectOneBox(page: Page): Promise<void> {
  const seen = await page.evaluate(() => {
    const { shown, boxes, listWidths } = window.__longThread;
    return {
      otherBoxes: boxes.filter((box) => box !== shown),
      listWidths: [...new Set(listWidths)],
    };
  });
  expect(seen.otherBoxes).toEqual([]);
  expect(seen.listWidths).toHaveLength(1);
}

// On the right the chat being left already knows that it is hidden when the places
// are measured. That side fails for a repair that only turns the order round.
for (const side of ["left", "right"] as const) {
  test(`opening a task on the ${side} for the first time, and going back, leaves the other chat at its size`, async ({
    page,
  }) => {
    await open(page, side);

    await press(page, "short");
    expect(await page.evaluate(() => window.__switchProbe.shown())).toBe(
      "short",
    );
    await press(page, "long");

    await expectOneBox(page);
  });
}

test("a task opened and left again before a frame is painted leaves the other chat at its size", async ({
  page,
}) => {
  await open(page, "left");
  const { x, y } = await centreOf(page.getByTestId("chat-messages-scroll"));
  await page.mouse.move(x, y);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: -1500 }], 0);
  await nextFrames(page, 20);
  const before = await page.evaluate(() => window.__switchProbe.view());
  expect(before?.mode).toBe("free-scrolling");

  const wasHidden = await page.evaluate(async () => {
    const strip = (name: string): void =>
      document
        .querySelector<HTMLElement>(`[data-testid="strip-${name}"]`)
        ?.click();
    const { record } = window.__longThread;
    const hidden = (): boolean => record.getAttribute("aria-hidden") === "true";
    strip("short");
    // Microtasks only, in which React commits a click: no frame comes between.
    for (let turn = 0; turn < 100 && !hidden(); turn += 1) {
      await Promise.resolve();
    }
    const left = hidden();
    strip("long");
    return left;
  });
  expect(wasHidden).toBe(true);
  await nextFrames(page, 3);

  expect(await page.evaluate(() => window.__switchProbe.shown())).toBe("long");
  const after = await page.evaluate(() => window.__switchProbe.view());
  expect(after?.reading).toEqual(before?.reading);
  await expectOneBox(page);
});

// The pane holds an area only between two looks of the observer, which then has
// nothing to report: the chat would stay at that size over its neighbours.
test("a chat whose pane gets a box and loses it within one frame is left without one", async ({
  page,
}) => {
  await open(page, "left");

  const boxes = await page.evaluate(async () => {
    const { record } = window.__longThread;
    const pane = document.querySelector<HTMLElement>(
      '[data-testid="tile-surface-slot"][data-tile-instance-id="tile-long"]',
    )?.parentElement;
    if (!pane) throw new Error("no pane");
    const box = (): string => `${record.style.width} x ${record.style.height}`;
    const twoFrames = (): Promise<void> =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
    pane.style.display = "none";
    await twoFrames();
    const emptied = box();
    pane.style.display = "";
    window.__switchProbe.remeasure();
    const given = box();
    pane.style.display = "none";
    window.__switchProbe.remeasure();
    await twoFrames();
    return { emptied, given, left: box(), shown: window.__longThread.shown };
  });

  expect(boxes.emptied).toBe("0px x 0px");
  expect(boxes.given).toBe(boxes.shown);
  expect(boxes.left).toBe("0px x 0px");
});
