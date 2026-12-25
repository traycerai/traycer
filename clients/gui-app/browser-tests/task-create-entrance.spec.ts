import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

type CapturedAnimation = {
  readonly target: HTMLElement;
  readonly animation: Animation;
};

type MessageRect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

type MessageFrame = {
  readonly frame: number;
  readonly painted: boolean;
  readonly rect: MessageRect | null;
  readonly sheetMidFlight: boolean;
};

type MessageFrameRecord = {
  readonly frames: MessageFrame[];
  started: boolean;
  stopped: boolean;
};

declare global {
  interface Window {
    __taskEntranceAnimations?: CapturedAnimation[];
    __taskEntranceMessageFrames?: MessageFrameRecord;
  }
}

async function armMessageFrameRecorder(page: Page): Promise<void> {
  await page.evaluate(() => {
    const record: MessageFrameRecord = {
      frames: [],
      started: false,
      stopped: false,
    };
    window.__taskEntranceMessageFrames = record;
    const messageIsVisible = (message: HTMLElement | null): boolean => {
      if (message === null) return false;
      for (
        let node: Element | null = message;
        node !== null;
        node = node.parentElement
      ) {
        const style = getComputedStyle(node);
        if (
          style.opacity === "0" ||
          style.visibility === "hidden" ||
          style.display === "none"
        )
          return false;
      }
      return true;
    };
    const sheetIsMidFlight = (): boolean => {
      const sheet = (window.__taskEntranceAnimations ?? []).find(
        ({ target }) =>
          target.getAttribute("data-testid") === "task-entrance-sheet",
      )?.animation;
      if (sheet === undefined) return false;
      const sheetTime = Number(sheet.currentTime);
      const sheetDuration = Number(sheet.effect?.getTiming().duration);
      return sheetTime > 0 && sheetTime < sheetDuration;
    };
    const sample = (): void => {
      const message = document.querySelector<HTMLElement>(
        "[data-user-message-display]",
      );
      const box = message?.getBoundingClientRect();
      record.frames.push({
        frame: record.frames.length + 1,
        painted:
          messageIsVisible(message) &&
          box !== undefined &&
          box.width > 0 &&
          box.height > 0,
        sheetMidFlight: sheetIsMidFlight(),
        rect:
          box === undefined
            ? null
            : { x: box.x, y: box.y, width: box.width, height: box.height },
      });
    };
    const watch = (): void => {
      if (record.stopped) return;
      const observer = new ResizeObserver(() => {
        observer.disconnect();
        sample();
        if (!record.stopped) requestAnimationFrame(watch);
      });
      observer.observe(document.documentElement);
    };
    const start = (): void => {
      if (record.started) return;
      record.started = true;
      watch();
    };
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter") start();
      },
      { capture: true },
    );
    document.addEventListener(
      "click",
      (event) => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest('button[aria-label="Send"]') !== null) start();
      },
      { capture: true },
    );
  });
}

async function stopMessageFrameRecorder(page: Page): Promise<MessageFrame[]> {
  return page.evaluate(() => {
    const record = window.__taskEntranceMessageFrames;
    if (record === undefined || !record.started)
      throw new Error("the sent-message frame recorder did not start");
    record.stopped = true;
    return record.frames;
  });
}

function expectMessagePaintedFromFirstFrame(
  frames: readonly MessageFrame[],
): void {
  expect(frames.length).toBeGreaterThan(0);
  expect(frames[0]?.frame).toBe(1);
  expect(frames[0]?.painted, "sent message is painted in frame 1").toBe(true);
  expect(
    frames.filter((frame) => !frame.painted).map((frame) => frame.frame),
    "sent message remains painted through entrance completion",
  ).toEqual([]);
  expect(
    frames.filter((frame) => frame.sheetMidFlight).length,
    "message rect is recorded during the sheet animation",
  ).toBeGreaterThan(0);
  const firstRect = frames[0]?.rect;
  expect(firstRect).not.toBeNull();
  expect(
    frames.map((frame) => frame.rect),
    "sent message rect remains stable through entrance completion",
  ).toEqual(frames.map(() => firstRect));
}

async function captureAnimations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const animate = Reflect.get(Element.prototype, "animate");
    const captured: CapturedAnimation[] = [];
    window.__taskEntranceAnimations = captured;
    Element.prototype.animate = function (this: Element, ...args) {
      const animation = Reflect.apply(animate, this, args);
      if (
        this.closest('[data-testid="task-entrance"]') !== null ||
        this.matches("[data-epic-sidebar-panel]")
      ) {
        animation.pause();
        animation.currentTime = 0;
        captured.push({ target: this as HTMLElement, animation });
      }
      return animation;
    };
  });
}

async function openAndSend(
  page: Page,
  options:
    | {
        phone?: boolean;
        query?: string;
        recordMessageFrames?: boolean;
      }
    | undefined,
) {
  const settings = options ?? {};
  if (!settings.phone) await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    `${fixture("new-draft-shortcut")}?${settings.query ?? "ack=held&pending=1"}`,
  );
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("Fix the login bug");
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  const before = await page.locator("[data-composer-shell]").boundingBox();
  if (before === null) throw new Error("draft composer has no box");
  if (settings.recordMessageFrames) await armMessageFrameRecorder(page);
  if (settings.phone) await page.getByRole("button", { name: "Send" }).tap();
  else await page.keyboard.press("Enter");
  await expect(page.getByTestId("task-entrance")).toBeAttached();
  return before;
}

async function captured(page: Page) {
  return page.evaluate(() =>
    (window.__taskEntranceAnimations ?? []).map(({ target, animation }) => ({
      targetId: target.getAttribute("data-testid"),
      isColumn: target.matches("[data-epic-sidebar-panel]"),
      duration: animation.effect?.getTiming().duration,
      frames: (animation.effect as KeyframeEffect)
        .getKeyframes()
        .map((frame) => ({
          opacity:
            frame.opacity === undefined ? undefined : Number(frame.opacity),
          transform: frame.transform,
        })),
      rect: (() => {
        const { x, y, width, height } = target.getBoundingClientRect();
        return { x, y, width, height };
      })(),
    })),
  );
}

async function finishAll(page: Page) {
  await page.evaluate(() => {
    for (const { animation } of window.__taskEntranceAnimations ?? [])
      animation.finish();
  });
}

async function playAll(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const animations = (window.__taskEntranceAnimations ?? []).map(
      ({ animation }) => animation,
    );
    for (const animation of animations) {
      // Slower playback keeps enough sampled frames on a busy machine.
      animation.playbackRate = 0.25;
      animation.play();
    }
    await Promise.all(animations.map((animation) => animation.finished));
  });
}

async function switchAwayAndBack(page: Page, taskTabId: string): Promise<void> {
  await page.keyboard.press("ControlOrMeta+N");
  await expect(
    page.locator('[data-surface-kind="draft"][data-focused="true"]'),
  ).toBeVisible();
  await page.keyboard.press("Alt+Digit1");
  await expect(
    page.locator(`[data-epic-surface="${taskTabId}"]`),
  ).toBeVisible();
}

async function typeLines(page: Page, editor: Locator) {
  await editor.click();
  for (let line = 0; line < 16; line += 1) {
    if (line > 0) await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(`Composer line ${String(line + 1)}`);
  }
}

async function expectOnlySheetAndColumn(page: Page): Promise<void> {
  await expect(page.getByTestId("task-entrance")).toBeAttached();
  const all = await captured(page);
  expect(all).toHaveLength(2);
  expect(all.some((item) => item.targetId === "task-entrance-sheet")).toBe(
    true,
  );
  expect(all.some((item) => item.isColumn)).toBe(true);
  expect(all.some((item) => item.targetId === "task-entrance-outline")).toBe(
    false,
  );
}

test("desktop entrance uses the measured outline and restores the column's normal geometry", async ({
  page,
}) => {
  await captureAnimations(page);
  const sent = await openAndSend(page, { recordMessageFrames: true });
  const all = await captured(page);
  expect(all).toHaveLength(3);
  const sheet = all.find((item) => item.targetId === "task-entrance-sheet");
  const outline = all.find((item) => item.targetId === "task-entrance-outline");
  const column = all.find((item) => item.isColumn);
  expect(sheet).toMatchObject({
    duration: 140,
    frames: [{ opacity: 0.35 }, { opacity: 0 }],
  });
  expect(outline).toMatchObject({
    duration: 120,
    frames: [
      { opacity: 0.25, transform: "none" },
      { opacity: 0, transform: "translateY(-12px)" },
    ],
  });
  expect(column).toMatchObject({
    duration: 180,
    frames: [
      { opacity: 0, transform: "translateX(6px)" },
      { opacity: 1, transform: "none" },
    ],
  });
  expect(outline?.rect).toEqual(sent);

  await playAll(page);
  await expect(page.getByTestId("task-entrance")).toHaveCount(0);
  await nextFrames(page, 1);
  const frames = await stopMessageFrameRecorder(page);
  expectMessagePaintedFromFirstFrame(frames);
  const finalColumn = await page
    .locator("[data-epic-sidebar-panel]")
    .boundingBox();
  const initialColumn = all.find((item) => item.isColumn)?.rect;
  expect(finalColumn).not.toBeNull();
  expect(finalColumn?.x).toBe((initialColumn?.x ?? 6) - 6);
  expect(finalColumn?.width).toBe(initialColumn?.width);
  expect(
    await page.evaluate(() => window.__taskEntranceAnimations?.length),
  ).toBe(3);
});

test("reduced motion suppresses the entrance", async ({ page }) => {
  await captureAnimations(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(fixture("new-draft-shortcut") + "?ack=held&pending=1");
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("Reduced motion case");
  await page.keyboard.press("Enter");
  const reservation = await page.evaluate(() =>
    window.__instantTaskSend?.reservation(),
  );
  if (reservation === null || reservation === undefined)
    throw new Error("expected the Send's reservation");
  const task = page.locator(`[data-epic-surface="${reservation.tabId}"]`);
  await expect(task).toBeVisible();
  await expect(page.locator("[data-user-message-display]")).toBeVisible();
  await expect(page.getByTestId("task-entrance")).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__taskEntranceAnimations?.length ?? 0),
  ).toBe(0);
});

test("leaving while the entrance plays cancels it and returning does not replay", async ({
  page,
}) => {
  await captureAnimations(page);
  await openAndSend(page, undefined);
  const reservation = await page.evaluate(() =>
    window.__instantTaskSend?.reservation(),
  );
  if (reservation === null || reservation === undefined)
    throw new Error("expected the Send's reservation");

  await switchAwayAndBack(page, reservation.tabId);
  await expect(page.getByTestId("task-entrance")).toHaveCount(0);
  const animations = await page.evaluate(() =>
    (window.__taskEntranceAnimations ?? []).map(({ target, animation }) => ({
      isColumn: target.matches("[data-epic-sidebar-panel]"),
      state: animation.playState,
    })),
  );
  expect(animations).toHaveLength(3);
  expect(animations.find((item) => item.isColumn)?.state).toBe("idle");
});

test("leaving after the entrance finishes and returning does not start another", async ({
  page,
}) => {
  await captureAnimations(page);
  await openAndSend(page, undefined);
  const reservation = await page.evaluate(() =>
    window.__instantTaskSend?.reservation(),
  );
  if (reservation === null || reservation === undefined)
    throw new Error("expected the Send's reservation");

  await finishAll(page);
  await expect(page.getByTestId("task-entrance")).toHaveCount(0);
  await switchAwayAndBack(page, reservation.tabId);
  await expect(page.getByTestId("task-entrance")).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__taskEntranceAnimations?.length),
  ).toBe(3);
});

test.describe("touch phone", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  test("only the pane sheet animates", async ({ page }) => {
    await captureAnimations(page);
    await openAndSend(page, { phone: true, recordMessageFrames: true });
    const phoneAnimations = await captured(page);
    expect(phoneAnimations).toHaveLength(1);
    expect(phoneAnimations[0]).toMatchObject({
      targetId: "task-entrance-sheet",
      duration: 140,
    });
    await playAll(page);
    await expect(page.getByTestId("task-entrance")).toHaveCount(0);
    await nextFrames(page, 1);
    const frames = await stopMessageFrameRecorder(page);
    expectMessagePaintedFromFirstFrame(frames);
  });
});

test("resize cancels the stale outline while sheet and column keep running", async ({
  page,
}) => {
  await captureAnimations(page);
  await openAndSend(page, undefined);
  await page.setViewportSize({ width: 1100, height: 700 });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window.__taskEntranceAnimations ?? []).find(
            ({ target }) =>
              target.getAttribute("data-testid") === "task-entrance-outline",
          )?.animation.playState,
      ),
    )
    .toBe("idle");
  const statuses = await page.evaluate(() =>
    (window.__taskEntranceAnimations ?? []).map(({ target, animation }) => ({
      id: target.getAttribute("data-testid"),
      column: target.matches("[data-epic-sidebar-panel]"),
      state: animation.playState,
    })),
  );
  expect(
    statuses.find((item) => item.id === "task-entrance-outline")?.state,
  ).toBe("idle");
  expect(
    statuses
      .filter((item) => item.id === "task-entrance-sheet" || item.column)
      .every((item) => item.state === "paused"),
  ).toBe(true);
});

test("a clipped start-page box has no outline", async ({ page }) => {
  await captureAnimations(page);
  await page.setViewportSize({ width: 1280, height: 320 });
  await page.goto(`${fixture("new-draft-shortcut")}?ack=held&pending=1`);
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await typeLines(page, editor);
  const clipping = await page.evaluate(() => {
    const ref = window.__newDraftShortcut?.activeSurface();
    if (ref === null || ref === undefined) return null;
    const surface = document.querySelector<HTMLElement>(
      `[data-surface-ref="${CSS.escape(ref)}"]`,
    );
    if (surface === null) return null;
    const shell = surface.querySelector<HTMLElement>("[data-composer-shell]");
    if (shell === null) return null;
    const pageBox = surface.getBoundingClientRect();
    const box = shell.getBoundingClientRect();
    return {
      clipped:
        box.top < pageBox.top ||
        box.bottom > pageBox.bottom ||
        box.left < pageBox.left ||
        box.right > pageBox.right,
      boxHeight: box.height,
    };
  });
  expect(clipping).not.toBeNull();
  expect(clipping?.clipped).toBe(true);
  expect(clipping?.boxHeight).toBeGreaterThan(0);
  await page.keyboard.press("Enter");
  await expectOnlySheetAndColumn(page);
});

test("an expanded start-page box has no outline", async ({ page }) => {
  await captureAnimations(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixture("new-draft-shortcut")}?ack=held&pending=1`);
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await typeLines(page, editor);
  await page.keyboard.press("ControlOrMeta+Shift+E");
  const shell = page.locator("[data-composer-shell]");
  await expect(shell).toHaveAttribute("data-composer-expanded", "");
  await page.keyboard.press("Enter");
  await expectOnlySheetAndColumn(page);
});

test("refused create restores its exact draft text without starting a return entrance", async ({
  page,
}) => {
  await captureAnimations(page);
  await openAndSend(page, { query: "pending=1" });
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.createRequests() ?? 0),
    )
    .toBeGreaterThan(0);
  const reservation = await page.evaluate(() =>
    window.__instantTaskSend?.reservation(),
  );
  expect(reservation).not.toBeNull();
  if (reservation === null || reservation === undefined)
    throw new Error("expected the Send's reservation");
  await page.evaluate(() => window.__instantTaskSend?.failCreate());
  const draftSurface = `draft:${reservation.draftId}`;
  await expect(
    page.locator(`[data-surface-ref="${draftSurface}"]`),
  ).toHaveAttribute("data-visible", "true");
  const editor = page.locator(
    `[data-surface-ref="${draftSurface}"][data-visible="true"] [data-testid="composer-editor"]`,
  );
  await expect(editor).toBeVisible();
  await expect(editor).toHaveText("Fix the login bug");
  await expect(page.getByTestId("task-entrance")).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__taskEntranceAnimations?.length),
  ).toBe(3);
});
