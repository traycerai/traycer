import { expect, type Locator, type Page } from "@playwright/test";

import { boxOf, centreOf, type Box } from "./fixtures.ts";

declare global {
  interface Window {
    /** What the control asked of the call's driver. */
    __callPresses?: string[];
  }
}

export interface CallChat {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

/** A chat no page draws, so no tile shows the bar of a call placed from it. */
export const UNDRAWN_CHAT: CallChat = {
  epicId: "epic-call",
  chatId: "chat-call",
  hostId: "host-a",
};

/** A live call with a bot called `title`, placed from the chat `from`. */
export async function startCall(
  page: Page,
  title: string,
  from: CallChat,
): Promise<void> {
  await page.evaluate(`(async () => {
    const { useVoiceSessionStore } = await import("/src/stores/voice/voice-session-store.ts");
    const presses = [];
    window.__callPresses = presses;
    const at = ${JSON.stringify(from)};
    useVoiceSessionStore.setState({
      phase: "live",
      muted: false,
      callTitle: ${JSON.stringify(title)},
      focus: at,
      placedFrom: at,
      driver: {
        start: () => undefined,
        startLanding: () => undefined,
        end: () => { presses.push("end"); },
        setMuted: (muted) => { presses.push(muted ? "mute" : "unmute"); },
      },
    });
  })()`);
}

export function callControl(page: Page): Locator {
  return page.getByTestId("header-call-control");
}

export function expectInside(inner: Box, outer: Box): void {
  expect(inner.x).toBeGreaterThanOrEqual(outer.x - 0.5);
  expect(inner.x + inner.width).toBeLessThanOrEqual(
    outer.x + outer.width + 0.5,
  );
  expect(inner.y).toBeGreaterThanOrEqual(outer.y - 0.5);
  expect(inner.y + inner.height).toBeLessThanOrEqual(
    outer.y + outer.height + 0.5,
  );
}

/** The control is whole in the window and a press at its middle hits it. */
export async function expectPressable(
  page: Page,
  target: Locator,
): Promise<void> {
  await expect(target).toBeVisible();
  const viewport = page.viewportSize();
  if (viewport === null) throw new Error("no viewport");
  expectInside(await boxOf(target), { x: 0, y: 0, ...viewport });
  const { x, y } = await centreOf(target);
  expect(
    await target.evaluate(
      (node, [px, py]) => node.contains(document.elementFromPoint(px, py)),
      [x, y],
    ),
  ).toBe(true);
}

/** A real press at the middle of the call's End reaches the call's driver. */
export async function expectEndReachesDriver(page: Page): Promise<void> {
  const end = page.getByTestId("header-call-end");
  await expectPressable(page, end);
  await page.evaluate(() => window.__callPresses?.splice(0));
  const { x, y } = await centreOf(end);
  await page.mouse.click(x, y);
  expect(await page.evaluate(() => window.__callPresses)).toEqual(["end"]);
  // The pointer leaves, so no tooltip stands over the next reading.
  await page.mouse.move(0, 0);
}
