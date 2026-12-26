import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    /** Sets the space kept for the message box, in px. */
    __setSpace?: (px: number) => void;
  }
}

// The message box covers the foot of a chat's list, and the list keeps that
// much space free. The number changes with each line the box grows by, so it
// must not be handed down to the elements inside the list: every one of them
// would be styled again. The setup card's footer, which stands just above the
// box, follows it all the same. The fixture is
// `src/__tests__/browser/chat-message-box-space.tsx`.

const VIEW = { width: 1000, height: 700 } as const;

async function openChat(page: Page, cardPx: number): Promise<void> {
  await page.setViewportSize(VIEW);
  await page.goto(
    `${fixture("chat-message-box-space")}?card=${String(cardPx)}`,
  );
  await expect(page.locator("[data-message-id]").first()).toBeVisible();
  await nextFrames(page, 20);
}

const traceEventSchema = z.object({
  name: z.string(),
  ts: z.number(),
  pid: z.number(),
  tid: z.number(),
  args: z.object({ elementCount: z.number().optional() }).optional(),
});

/** How many elements the browser styles once the box takes `px` of the list. */
async function styledBySpace(page: Page, px: number): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  const events: z.infer<typeof traceEventSchema>[] = [];
  cdp.on("Tracing.dataCollected", (message) => {
    for (const raw of message.value) {
      const parsed = traceEventSchema.safeParse(raw);
      if (parsed.success) events.push(parsed.data);
    }
  });
  const done = new Promise<void>((resolve) => {
    cdp.once("Tracing.tracingComplete", () => resolve());
  });
  await cdp.send("Tracing.start", {
    traceConfig: {
      includedCategories: ["devtools.timeline", "blink.user_timing"],
    },
    transferMode: "ReportEvents",
  });
  await page.evaluate((space) => {
    performance.mark("space-changes");
    window.__setSpace?.(space);
  }, px);
  await nextFrames(page, 10);
  await cdp.send("Tracing.end");
  await done;
  const from = events.find((event) => event.name === "space-changes");
  if (from === undefined) throw new Error("the change is not in the trace");
  const passes = events.filter(
    (event) =>
      event.name === "UpdateLayoutTree" &&
      event.pid === from.pid &&
      event.tid === from.tid &&
      event.ts >= from.ts,
  );
  expect(passes.length, "the change was styled").toBeGreaterThan(0);
  return passes.reduce(
    (sum, event) => sum + (event.args?.elementCount ?? 0),
    0,
  );
}

test("a message box that grows by a line does not style the chat again", async ({
  page,
}) => {
  await openChat(page, 0);
  const inList = await page
    .getByTestId("chat")
    .evaluate((list) => list.querySelectorAll("*").length);
  expect(inList, "a chat of some size").toBeGreaterThan(300);

  const styled = await styledBySpace(page, 124);

  expect(styled).toBeLessThan(inList / 10);
});

interface FooterFrame {
  /** The space the list keeps in this frame. */
  readonly space: number;
  /** From the footer's lower edge to the lower edge of the list. */
  readonly below: number;
}

/** Follows the footer, frame by frame, while the box takes each size in turn. */
async function followFooter(
  page: Page,
  sizes: readonly number[],
): Promise<readonly FooterFrame[]> {
  return page.evaluate(async (spaces) => {
    const list = document.querySelector<HTMLElement>("[data-testid='chat']");
    const footer = document.querySelector<HTMLElement>(
      "[data-testid='setup-card'] > .sticky",
    );
    if (list === null || footer === null)
      throw new Error("no footer kept in view");
    const frames: FooterFrame[] = [];
    const frame = (): Promise<void> =>
      new Promise((resolve) => {
        requestAnimationFrame(() => resolve());
      });
    for (const space of spaces) {
      window.__setSpace?.(space);
      for (let count = 0; count < 5; count += 1) {
        await frame();
        frames.push({
          space: Number.parseFloat(getComputedStyle(list).scrollPaddingBottom),
          below:
            list.getBoundingClientRect().bottom -
            footer.getBoundingClientRect().bottom,
        });
      }
    }
    return frames;
  }, sizes);
}

test("a setup card taller than the view keeps its buttons just above the message box in every frame", async ({
  page,
}) => {
  await openChat(page, 1_500);
  await expect(page.getByRole("button", { name: "Save" })).toBeInViewport();

  const frames = await followFooter(page, [124, 220, 60, 0]);

  expect(new Set(frames.map((frame) => frame.space))).toEqual(
    new Set([124, 220, 60, 0]),
  );
  for (const { space, below } of frames)
    expect(Math.abs(below - space), JSON.stringify(frames)).toBeLessThan(1);
});

test("a setup card the message box grows over brings its buttons above the box", async ({
  page,
}) => {
  // The card fits the 600 px the box leaves of the view, and not 400.
  await openChat(page, 500);
  const save = page.getByRole("button", { name: "Save" });
  const box = await save.boundingBox();
  if (box === null) throw new Error("no button to press");

  await page.evaluate(() => window.__setSpace?.(300));

  await expect
    .poll(async () => {
      const now = await save.boundingBox();
      return now !== null && now.y + now.height <= VIEW.height - 300;
    })
    .toBe(true);

  await page.evaluate(() => window.__setSpace?.(100));

  await expect.poll(() => save.boundingBox()).toEqual(box);
});
