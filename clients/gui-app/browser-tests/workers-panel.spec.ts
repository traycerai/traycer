import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The desktop column's Workers panel over a task of two bots. Picking one bot
// leaves its workers as the tree's top rows and draws no row for the bot
// itself: where rows sit and which level a row is are layout, so a real
// browser. Which rows the filter keeps, and its follow rule, are pinned in
// `chat-tree-workers-filter.test.tsx`.

declare global {
  interface Window {
    __workersPanelProbe?: {
      readonly ready: true;
      readonly reveal: (chatId: string) => void;
      readonly hideBots: () => void;
      readonly suspend: () => void;
      readonly resume: () => void;
      readonly activePanel: () => string | null;
    };
  }
}

test.use({ viewport: { width: 1280, height: 800 } });

async function openPanel(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("workers-panel")}${query}`);
  await page.waitForFunction(() => window.__workersPanelProbe?.ready === true);
  await expect(page.getByTestId("epic-chat-tree-region")).toBeVisible();
  await nextFrames(page, 4);
}

test("with one bot picked, no row is drawn for it and its worker is a level-1 row", async ({
  page,
}) => {
  await openPanel(page, "");
  const bot = page.getByRole("treeitem", { level: 1 }).filter({
    hasText: "Docs writer",
  });
  await expect(bot).toBeVisible();
  await expect(
    page.getByRole("treeitem", { level: 2 }).filter({
      hasText: "API reference pass",
    }),
  ).toBeVisible();

  await page.getByTestId("chat-tree-bot-picker").click();
  await page.getByRole("option", { name: /Docs writer/ }).click();
  await nextFrames(page, 4);

  await expect(
    page.getByRole("treeitem").filter({ hasText: "Release helper" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("treeitem", { level: 1 }).filter({
      hasText: "API reference pass",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("treeitem", { level: 1 }).filter({
      hasText: /^Docs writer/,
    }),
  ).toHaveCount(0);
});

test("All bots brings the bot rows back", async ({ page }) => {
  await openPanel(page, "");
  await page.getByTestId("chat-tree-bot-picker").click();
  await page.getByRole("option", { name: /Docs writer/ }).click();
  await page.getByTestId("chat-tree-bot-picker").click();
  await page.getByRole("option", { name: /All bots/ }).click();
  await nextFrames(page, 4);

  await expect(
    page.getByRole("treeitem", { level: 1 }).filter({
      hasText: "Docs writer",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("treeitem", { level: 1 }).filter({
      hasText: "Release helper",
    }),
  ).toBeVisible();
});

test("a reveal in a long list scrolls to the row, which is drawn inside the panel", async ({
  page,
}) => {
  await openPanel(page, "?long=1");
  await page.getByTestId("chat-tree-bot-picker").click();
  await page.getByRole("option", { name: /Docs writer/ }).click();
  await nextFrames(page, 4);
  await expect(
    page.getByRole("treeitem").filter({ hasText: "Late worker" }),
  ).toBeVisible();

  await page.evaluate(() => {
    window.__workersPanelProbe?.reveal("wp-late");
  });
  await nextFrames(page, 10);

  const row = page.getByRole("treeitem").filter({ hasText: "Late worker" });
  await expect(row).toBeVisible();
  const region = await page.getByTestId("epic-chat-tree-region").boundingBox();
  const box = await row.boundingBox();
  if (region === null || box === null) throw new Error("no layout");
  expect(box.y).toBeGreaterThanOrEqual(region.y - 1);
  expect(box.y + box.height).toBeLessThanOrEqual(region.y + region.height + 1);
  await expect(
    page.getByRole("treeitem", { level: 1 }).filter({ hasText: "Docs writer" }),
  ).toBeVisible();
});

interface PanelRowGeometry {
  readonly scrollTop: number;
  readonly rowIntersects: boolean | null;
}

type PanelScrollOperation =
  | { readonly kind: "set"; readonly scrollTop: number }
  | { readonly kind: "read"; readonly rowSelector: string | null };

async function panelScrollState(
  region: Locator,
  operation: PanelScrollOperation,
): Promise<PanelRowGeometry> {
  return region.evaluate((element, action) => {
    let scroller = element.parentElement;
    while (scroller !== null) {
      const overflowY = getComputedStyle(scroller).overflowY;
      if (
        (overflowY === "auto" || overflowY === "scroll") &&
        scroller.scrollHeight > scroller.clientHeight
      ) {
        if (action.kind === "set") {
          scroller.scrollTop = action.scrollTop;
          scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
        }
        const row =
          action.kind === "read" && action.rowSelector !== null
            ? element.querySelector<HTMLElement>(action.rowSelector)
            : null;
        if (row === null)
          return { scrollTop: scroller.scrollTop, rowIntersects: null };
        const viewport = scroller.getBoundingClientRect();
        const bounds = row.getBoundingClientRect();
        return {
          scrollTop: scroller.scrollTop,
          rowIntersects:
            bounds.bottom > viewport.top && bounds.top < viewport.bottom,
        };
      }
      scroller = scroller.parentElement;
    }
    throw new Error("panel has no independently scrollable ancestor");
  }, operation);
}

async function setPanelScrollTop(
  region: Locator,
  next: number,
): Promise<number> {
  return (await panelScrollState(region, { kind: "set", scrollTop: next }))
    .scrollTop;
}

async function panelRowGeometry(
  region: Locator,
  rowSelector: string,
): Promise<PanelRowGeometry> {
  return panelScrollState(region, { kind: "read", rowSelector });
}

async function scrollToPanelRow(
  page: Page,
  region: Locator,
  rowSelector: string,
): Promise<PanelRowGeometry> {
  for (let offset = 0; offset <= 8_000; offset += 400) {
    await setPanelScrollTop(region, offset);
    await nextFrames(page, 2);
    const geometry = await panelRowGeometry(region, rowSelector);
    if (geometry.rowIntersects === true) return geometry;
  }
  throw new Error("worker target never entered its panel scrollport");
}

async function panelScrollTop(region: Locator): Promise<number> {
  return (await panelScrollState(region, { kind: "read", rowSelector: null }))
    .scrollTop;
}

for (const mode of ["flat", "tree", "tree-same-size"] as const) {
  const title =
    mode === "tree-same-size"
      ? "a queued off-window Bots reveal wakes after same-size tree reattachment"
      : `a queued Bots reveal stays visible after a hidden font change in the ${mode} list`;
  test(title, async ({ page }) => {
    await openPanel(
      page,
      mode === "flat" ? "?stacked=1&no-failures=1" : "?stacked=1",
    );
    const botsSection = page.getByTestId("epic-left-panel-section-bots");
    const botsRegion = botsSection.getByTestId("task-panel-bots");
    await expect(botsRegion).toBeVisible();
    await expect(botsRegion.getByRole("tree")).toHaveCount(
      mode === "flat" ? 0 : 1,
    );
    await expect(botsRegion.locator("[data-panel-font-probe]")).toHaveCount(
      mode === "flat" ? 1 : 0,
    );
    await expect(
      botsRegion.getByTestId("task-panel-bot-row").first(),
    ).toBeVisible();
    const targetId = "wp-stack-bot-060";
    const selector = `[data-testid="task-panel-bot-row"][data-chat-id="${targetId}"]`;
    const target = botsSection.locator(selector);
    if (mode === "flat") {
      const timerControl = await page.evaluateHandle(() => {
        const browser: Window = window;
        const setDescriptor = Object.getOwnPropertyDescriptor(
          browser,
          "setTimeout",
        );
        const clearDescriptor = Object.getOwnPropertyDescriptor(
          browser,
          "clearTimeout",
        );
        const nativeSetTimeout = browser.setTimeout.bind(browser);
        const nativeClearTimeout = browser.clearTimeout.bind(browser);
        const timers = new Map<
          number,
          { readonly due: number; readonly run: () => void }
        >();
        let now = 0;
        let nextId = -1;
        browser.setTimeout = (callback: TimerHandler, ...args: unknown[]) => {
          const delay = args[0];
          if (
            delay === 3_000 &&
            typeof callback === "function" &&
            args.length === 1
          ) {
            const id = nextId--;
            timers.set(id, {
              due: now + delay,
              run: () => {
                Reflect.apply(callback, browser, []);
              },
            });
            return id;
          }
          const result: unknown = Reflect.apply(nativeSetTimeout, browser, [
            callback,
            ...args,
          ]);
          if (typeof result !== "number") throw new Error("invalid timer id");
          return result;
        };
        browser.clearTimeout = (id) => {
          if (typeof id === "number" && timers.delete(id)) return;
          nativeClearTimeout.call(browser, id);
        };
        return {
          advance: (ms: number) => {
            now += ms;
            for (const [id, timer] of timers) {
              if (timer.due > now) continue;
              timers.delete(id);
              timer.run();
            }
          },
          restore: () => {
            if (setDescriptor === undefined)
              Reflect.deleteProperty(browser, "setTimeout");
            else Object.defineProperty(browser, "setTimeout", setDescriptor);
            if (clearDescriptor === undefined)
              Reflect.deleteProperty(browser, "clearTimeout");
            else
              Object.defineProperty(browser, "clearTimeout", clearDescriptor);
          },
        };
      });
      await page.evaluate(
        (chatId) => window.__workersPanelProbe?.reveal(chatId),
        targetId,
      );
      await expect(target).toBeVisible();
      await expect(target).toHaveAttribute(
        "data-sidebar-reveal-highlighted",
        "true",
      );
      await timerControl.evaluate((clock) => clock.advance(2_999));
      await expect(target).toHaveAttribute(
        "data-sidebar-reveal-highlighted",
        "true",
      );
      await timerControl.evaluate((clock) => clock.advance(2));
      expect(
        await target.getAttribute("data-sidebar-reveal-highlighted"),
      ).toBeNull();
      await timerControl.evaluate((clock) => clock.restore());
      await timerControl.dispose();
    } else {
      await scrollToPanelRow(page, botsRegion, selector);
    }
    if (mode === "tree-same-size") {
      expect(await setPanelScrollTop(botsRegion, 0)).toBe(0);
      await nextFrames(page, 2);
      await expect(target).toHaveCount(0);
    } else {
      await target.evaluate((element) => {
        let scroller = element.parentElement;
        while (
          scroller !== null &&
          !["auto", "scroll"].includes(getComputedStyle(scroller).overflowY)
        )
          scroller = scroller.parentElement;
        if (scroller === null) throw new Error("Bots scrollport missing");
        scroller.scrollTop +=
          element.getBoundingClientRect().bottom -
          scroller.getBoundingClientRect().bottom -
          8;
      });
      await nextFrames(page, 2);
      await expect(target).toHaveCount(1);
      const bottomOverlap = await target.evaluate((element) => {
        let scroller = element.parentElement;
        while (
          scroller !== null &&
          !["auto", "scroll"].includes(getComputedStyle(scroller).overflowY)
        )
          scroller = scroller.parentElement;
        if (scroller === null) throw new Error("Bots scrollport missing");
        return (
          element.getBoundingClientRect().bottom -
          scroller.getBoundingClientRect().bottom
        );
      });
      expect(bottomOverlap).toBeCloseTo(8, 0);
    }
    await page.evaluate(() => window.__workersPanelProbe?.suspend());
    await expect(page.getByTestId("suspended-column")).toBeVisible();
    await expect(botsSection).toBeHidden();
    await page.evaluate(
      ({ chatId, changeFont }) => {
        if (changeFont) document.documentElement.style.fontSize = "24px";
        window.__workersPanelProbe?.reveal(chatId);
        window.__workersPanelProbe?.resume();
      },
      { chatId: targetId, changeFont: mode !== "tree-same-size" },
    );
    await expect(page.getByTestId("suspended-column")).toHaveCount(0);
    await expect
      .poll(() => target.getAttribute("data-sidebar-reveal-highlighted"))
      .toBe("true");
    await nextFrames(page, 4);
    expect((await panelRowGeometry(botsRegion, selector)).rowIntersects).toBe(
      true,
    );
  });
}

test("a stacked reveal scrolls and flashes the routed panel, with Workers as the Bots-off fallback", async ({
  page,
}) => {
  await openPanel(page, "?stacked=1");
  const botsSection = page.getByTestId("epic-left-panel-section-bots");
  const workersSection = page.getByTestId("epic-left-panel-section-chats");
  const botsRegion = botsSection.getByTestId("task-panel-bots");
  const workersRegion = workersSection.getByTestId("epic-chat-tree-region");
  await expect(botsSection).toBeVisible();
  await expect(workersSection).toBeVisible();

  const targetId = "wp-stack-bot-060";
  const botRow = botsSection.locator(
    `[data-testid="task-panel-bot-row"][data-chat-id="${targetId}"]`,
  );
  const workerRow = workersSection.locator(
    `[data-sidebar-node-id="${targetId}"]`,
  );
  await setPanelScrollTop(botsRegion, 0);
  await expect(botRow).toHaveCount(0);
  const workerGeometryBefore = await scrollToPanelRow(
    page,
    workersRegion,
    `[data-sidebar-node-id="${targetId}"]`,
  );
  await expect(workerRow).toBeVisible();
  const botsTopBefore = await panelScrollTop(botsRegion);
  const workersTopBefore = workerGeometryBefore.scrollTop;
  expect(botsTopBefore).toBe(0);
  expect(workersTopBefore).toBeGreaterThan(0);

  await page.evaluate((chatId) => {
    window.__workersPanelProbe?.reveal(chatId);
  }, targetId);
  await expect
    .poll(() =>
      page.evaluate(() => window.__workersPanelProbe?.activePanel() ?? null),
    )
    .toBe("bots");
  await expect(botRow).toBeVisible();
  await expect
    .poll(
      async () =>
        (
          await panelRowGeometry(
            botsRegion,
            `[data-testid="task-panel-bot-row"][data-chat-id="${targetId}"]`,
          )
        ).rowIntersects === true,
    )
    .toBe(true);
  await expect
    .poll(() => botRow.getAttribute("data-sidebar-reveal-highlighted"))
    .toBe("true");
  expect(await panelScrollTop(botsRegion)).toBeGreaterThan(botsTopBefore);
  expect(await panelScrollTop(workersRegion)).toBe(workersTopBefore);
  await expect(workerRow).not.toHaveAttribute(
    "data-sidebar-reveal-highlighted",
    "true",
  );

  await page.evaluate(() => window.__workersPanelProbe?.hideBots());
  await expect(botsSection).toHaveCount(0);
  expect(await setPanelScrollTop(workersRegion, 0)).toBe(0);
  await nextFrames(page, 2);
  expect(
    (await panelRowGeometry(workersRegion, "[data-sidebar-node-id]"))
      .rowIntersects,
  ).toBe(true);
  const fallbackBefore = await panelRowGeometry(
    workersRegion,
    "[data-sidebar-node-id='" + targetId + "']",
  );
  expect(
    fallbackBefore.rowIntersects === false ||
      fallbackBefore.rowIntersects === null,
  ).toBe(true);
  await page.evaluate((chatId) => {
    window.__workersPanelProbe?.reveal(chatId);
  }, targetId);
  await expect
    .poll(() =>
      page.evaluate(() => window.__workersPanelProbe?.activePanel() ?? null),
    )
    .toBe("chats");
  await expect(workerRow).toBeVisible();
  await expect
    .poll(
      async () =>
        (
          await panelRowGeometry(
            workersRegion,
            `[data-sidebar-node-id="${targetId}"]`,
          )
        ).rowIntersects === true,
    )
    .toBe(true);
  expect(await panelScrollTop(workersRegion)).toBeGreaterThan(0);
  await expect
    .poll(() => workerRow.getAttribute("data-sidebar-reveal-highlighted"))
    .toBe("true");
});
