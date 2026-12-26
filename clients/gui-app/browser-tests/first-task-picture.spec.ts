import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { installFrameReader } from "./support/painted-frames.ts";

declare global {
  interface Window {
    __taskReady?: () => void;
    __mountTask?: () => void;
    __counts?: () => number[];
    __giveHandle?: () => void;
    __rejectSave?: () => () => (string | number | null)[];
    __allowSave?: () => void;
    __readSaved?: () => string;
  }
}

async function waitForTask(
  page: Page,
  width: number,
  click: boolean,
  extra: string,
) {
  await page.setViewportSize({ width, height: 740 });
  await page.goto(
    fixture("chat-unlabelled-closed") +
      "?restore&holdReads&shell&known&arm&overflow" +
      extra +
      (click ? "&firstOpen" : "&typed"),
  );
  await page.waitForFunction(() => window.__mountTask !== undefined);
  const counts = await page.evaluate(() => window.__counts?.());
  const film = await watchPane(page);
  if (click) await page.getByText("Open task", { exact: true }).click();
  else await page.evaluate(() => window.__mountTask?.());
  await expect(page.getByTestId("epic-shell")).toHaveAttribute(
    "data-session-ready",
    "false",
  );
  await expect(
    page.getByText("Loading conversation…", { exact: true }).first(),
  ).toBeVisible();
  await nextFrames(page, 3);
  expect(await page.evaluate(() => window.__counts?.())).toEqual(counts);
  return film;
}
async function releaseTask(page: Page) {
  await page.evaluate(() => window.__giveHandle?.());
  await nextFrames(page, 4);
  await page.evaluate(() => window.__taskReady?.());
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  await nextFrames(page, 5);
}
async function watchPane(page: Page) {
  await installFrameReader(page);
  return page.evaluateHandle(() => {
    const frames: {
      mounted: boolean;
      title: string;
      at: number;
      wait: string;
      message: boolean;
      editor: boolean;
      ready: boolean;
    }[] = [];
    function visible(node: Element | null) {
      return (
        node?.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        }) ?? false
      );
    }
    window.__inEveryFrame((frame) => {
      const line = Array.from(document.querySelectorAll("[role=status]")).find(
        (el) => visible(el) && el.textContent.includes("Loading conversation"),
      );
      const text = document.createRange();
      if (line) text.selectNodeContents(line);
      const rect = line ? text.getBoundingClientRect() : null;
      const editor = document.querySelector(
        "[data-chat-composer] [contenteditable=true]",
      );
      frames[frame - 1] = {
        mounted: document.querySelector("[data-testid=epic-shell]") !== null,
        title: (() => {
          const label = document.querySelector(
            "[data-testid=tab-item-inst-unlabelled-closed],[data-testid=mobile-current-tile-title]",
          );
          if (!label) return "";
          const r = label.getBoundingClientRect();
          return [r.x, r.y, r.width, r.height].join();
        })(),
        at: Math.round(performance.now()),
        wait: rect ? [rect.x, rect.y, rect.width, rect.height].join() : "",
        message: visible(document.querySelector("[data-message-id]")),
        editor: visible(editor),
        ready:
          !!editor &&
          !editor.closest("[data-testid=chat-tile][inert]") &&
          !!document.querySelector("[data-message-id]"),
      };
    });
    return frames;
  });
}
for (const width of [960, 390])
  for (const click of [false, true]) {
    test((click ? "open" : "start") + String(width), async ({ page }, info) => {
      const film = await waitForTask(page, width, click, "");
      const title = page.getByText("An older chat", { exact: true }).first();
      await expect(title).toBeInViewport({ timeout: 1000 });
      const waiting = await page.screenshot({
        path: info.outputPath("waiting.png"),
      });
      await releaseTask(page);
      const cover = page.getByTestId("first-chat-cover");
      await expect(cover).toBeVisible();
      const loading = await page.screenshot({
        path: info.outputPath("loading.png"),
      });

      if (!click) await page.keyboard.type("Hello");
      await page.evaluate(() => window.__restoreChat?.arrive());
      await page
        .locator("[contenteditable=true]")
        .waitFor({ state: "attached" });
      await nextFrames(page, 5);
      await expect(cover).toHaveCount(0);
      await page.evaluate(() => {
        window.__restoreChat?.directory();
        window.__restoreChat?.folders();
        window.__restoreChat?.models();
      });
      await expect(page.getByText("An earlier message")).toBeVisible();
      const editor = page.getByRole("textbox");
      await expect(editor).toHaveText(click ? "" : "Hello");
      await nextFrames(page, 8);
      await page.screenshot({ path: info.outputPath("arrived.png") });
      const all = await film.jsonValue();
      const frames = all.filter((f) => f.mounted);
      expect(frames[0].title).not.toBe("");
      expect([...new Set(frames.map((f) => f.title))]).toEqual([
        frames[0].title,
      ]);
      expect(loading.equals(waiting)).toBe(true);
      const first = frames.findIndex((f) => f.message);
      expect(first).toBeGreaterThan(0);
      await writeFile(
        info.outputPath("times.json"),
        JSON.stringify({
          name: info.title,
          wait: frames[0].at,
          ready: frames[first].at,
          delta: frames[first].at - frames[0].at,
          counts: await page.evaluate(() => window.__counts?.()),
        }),
      );
      expect(await page.evaluate(() => window.__counts?.()[0])).toBe(1);
      expect(frames.findIndex((f) => f.ready)).toBe(first);
      expect(frames[0].wait).not.toBe("");
      expect(
        frames
          .slice(0, first)
          .every((f) => f.wait === frames[0].wait && !f.editor),
      ).toBe(true);
      expect(
        frames.slice(first).every((f) => f.editor && f.message && !f.wait),
      ).toBe(true);
      if (!click) await expect(editor).toBeFocused({ timeout: 1000 });
    });
  }

for (const width of [1200, 390])
  test("launch shows only the logo until the chat is ready " + width, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 740 });
    await page.goto(
      fixture("chat-unlabelled-closed") +
        "?restore&holdReads&shell&known&arm&overflow&typed&launch",
    );
    const mark = page.getByTestId("brand-entrance-mark-shimmer");
    await expect(mark).toBeVisible();
    const before = await mark.boundingBox();
    await installFrameReader(page);
    const film = await page.evaluateHandle(() => {
      const frames: { logoOnly: boolean; ready: boolean }[] = [];
      window.__inEveryFrame((frame) => {
        const cover = document.querySelector(
          "[data-testid=launch-cover],[data-testid=launch-boot]",
        );
        const booting = cover?.getAttribute("data-testid") === "launch-boot";
        const points = [
          [2, 2],
          [innerWidth - 2, 60],
          [2, innerHeight - 2],
          [innerWidth / 2, innerHeight / 2],
        ];
        frames[frame - 1] = {
          logoOnly:
            booting ||
            (!!cover &&
              points.every(([x, y]) =>
                cover.contains(document.elementFromPoint(x, y)),
              )),
          ready:
            !!document.querySelector("[data-message-id]") &&
            !!document.querySelector(
              "[data-chat-composer] [contenteditable=true]",
            ),
        };
      });
      return frames;
    });
    await page.evaluate(() => window.__mountTask?.());
    await expect(page.getByTestId("epic-shell")).toHaveCount(1);
    await nextFrames(page, 3);
    await page.screenshot({ path: info.outputPath("launch.png") });
    const after = await mark.boundingBox();
    expect(after).toEqual(before);
    expect(Math.abs(after!.x + after!.width / 2 - width / 2)).toBeLessThan(1);
    await releaseTask(page);
    await page.keyboard.type("Hello");
    await page.evaluate(() => window.__restoreChat?.arrive());
    await expect(page.getByText("An earlier message")).toBeVisible();
    await expect(page.getByTestId("launch-cover")).toHaveCount(0);
    await expect(page.getByRole("textbox")).toHaveText("Hello");
    await expect(page.getByRole("textbox")).toBeFocused();
    await nextFrames(page, 3);
    await page.screenshot({ path: info.outputPath("task.png") });
    const frames = await film.jsonValue();
    const open = frames.findIndex((frame) => !frame.logoOnly);
    expect(open).toBeGreaterThan(0);
    expect(frames.slice(open).every((f) => !f.logoOnly && f.ready)).toBe(true);
  });

test("launch gives way to the recovery card of a chat that cannot open", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1200, height: 740 });
  await page.goto(
    fixture("chat-unlabelled-closed") +
      "?restore&holdReads&shell&known&arm&overflow&typed&launch",
  );
  await page.waitForFunction(() => window.__mountTask !== undefined);
  await page.evaluate(() => window.__mountTask?.());
  await releaseTask(page);
  await expect(page.getByTestId("launch-cover")).toBeVisible();
  await page.evaluate(() => window.__restoreChat?.fatal());
  await expect(page.getByTestId("launch-cover")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("failed.png") });
  await page.getByTestId("tab-item-i-13").click();
  await expect(page.getByTestId("tab-item-i-13")).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("a fatal stream answer uncovers the recovery card", async ({ page }) => {
  await waitForTask(page, 960, false, "");
  await releaseTask(page);
  await page.evaluate(() => window.__restoreChat?.fatal());
  await expect(page.getByTestId("first-chat-cover")).toHaveCount(0);
  await expect(
    page.getByText(/couldn't be updated to the new version/).first(),
  ).toBeVisible();
});

test("selects another saved tab directly before the task handle", async ({
  page,
}) => {
  await waitForTask(page, 960, false, "");
  await page.getByTestId("tab-item-i-13").click({ timeout: 1500 });
  await expect(page.getByTestId("tab-item-i-13")).toHaveAttribute(
    "aria-selected",
    "true",
  );
});
for (const action of ["switch", "close"])
  test(
    "protects typing through a delayed claim before " + action,
    async ({ page }) => {
      await page.setViewportSize({ width: 960, height: 740 });
      await page.goto(
        fixture("chat-unlabelled-closed") +
          "?restore&shell&typed&arm&overflow&holdClaim",
      );
      await page.waitForFunction(() => window.__mountTask !== undefined);
      await page.evaluate(() => window.__mountTask?.());
      const first = page.getByTestId("tab-item-inst-unlabelled-closed");
      await expect(first).toBeInViewport({ timeout: 1000 });
      await page.keyboard.type("Save A");
      const target =
        action === "switch"
          ? page.getByTestId("tab-item-i-13")
          : page.getByTestId("tab-close-inst-unlabelled-closed");
      await target.click();
      await expect(first).toHaveAttribute("aria-selected", "true");
      await page.evaluate(() => window.__giveHandle?.());
      await nextFrames(page, 4);
      await page.evaluate(() => window.__allowSave?.());
      await target.click();
      if (action === "close") await expect(first).toHaveCount(0);
      else await expect(first).toHaveAttribute("aria-selected", "false");
      expect(await page.evaluate(() => window.__readSaved?.())).toContain(
        "Save A",
      );
    },
  );

test("retains the saved strip scroll and focused tab across both handoffs", async ({
  page,
}) => {
  await waitForTask(page, 960, false, "");
  const tab = page.getByTestId("tab-item-i-13");
  await tab.focus();
  const strip = page.getByTestId("tab-strip-end");
  const offset = await strip.evaluate((el) => {
    el.scrollLeft -= 28;
    return el.scrollLeft;
  });
  await releaseTask(page);
  await expect(tab).toBeFocused({ timeout: 1000 });
  expect(await strip.evaluate((el) => el.scrollLeft)).toBe(offset);
});
test("a tab press spanning both handoffs selects that same tab once", async ({
  page,
}) => {
  await waitForTask(page, 960, false, "");
  const tab = page.getByTestId("tab-item-i-13");
  await tab.hover();
  await page.mouse.down();
  await releaseTask(page);
  await page.mouse.up();
  await expect(tab).toHaveAttribute("aria-selected", "true", { timeout: 1000 });
});

for (const variant of ["split", "fixed", "fixed&single"]) {
  test("saved layout " + variant, async ({ page }, info) => {
    await waitForTask(page, 1200, false, "&" + variant);
    const positions = () =>
      page.getByTestId("tab-group").evaluateAll((groups) =>
        groups.map((g) => {
          const r = g.getBoundingClientRect();
          return [r.x, r.width, r.height];
        }),
      );
    const before = await positions();
    if (variant.startsWith("fixed")) {
      await expect(page.getByTestId("fixed-pane-bar")).toBeVisible();
      const panel = page.getByTestId("tab-strip-task-panel");
      await expect(panel).toHaveCount(1);
      await panel.click({ force: true });
      await expect(panel).toBeDisabled({ timeout: 500 });
      await expect(page.getByTestId("bot-avatar-menu")).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: /Bot actions/ }),
      ).toHaveCount(0);
    }
    expect(before.length).toBe(variant.includes("single") ? 1 : 2);
    await page.screenshot({ path: info.outputPath("saved.png") });
    await releaseTask(page);
    await page.screenshot({ path: info.outputPath("live.png") });
    if (variant.startsWith("fixed")) {
      await expect(page.getByTestId("tab-strip-task-panel")).toBeEnabled();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
    expect(await positions()).toEqual(before);
    if (!variant.includes("single"))
      await expect(
        page.getByTestId("tab-item-inst-unlabelled-closed"),
      ).toBeInViewport();
    await page.evaluate(() => window.__restoreChat?.arrive());
    await expect(page.getByText("An earlier message")).toBeVisible({
      timeout: 1500,
    });
  });
}

test("the phone keeps the saved assistant avatar in place", async ({
  page,
}, info) => {
  const film = await waitForTask(page, 390, false, "&fixed&single");
  await page.screenshot({ path: info.outputPath("saved.png") });
  await releaseTask(page);
  await page.screenshot({ path: info.outputPath("live.png") });
  const titles = (await film.jsonValue())
    .filter((f) => f.mounted)
    .map((f) => f.title);
  expect(titles[0]).not.toBe("");
  expect([...new Set(titles)]).toEqual([titles[0]]);
});

test("Close retains keyboard focus through both handoffs", async ({ page }) => {
  await waitForTask(page, 960, false, "");
  const close = page.getByTestId("tab-close-i-13");
  await close.focus();
  await page.evaluate(() => window.__giveHandle?.());
  await nextFrames(page, 3);
  await expect(close).toBeFocused({ timeout: 1000 });
  await page.evaluate(() => window.__taskReady?.());
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  await expect(close).toBeFocused({ timeout: 1000 });
  await page.keyboard.press("Enter");
  await expect(close).toHaveCount(0);
  await expect(
    page.getByTestId("tab-item-inst-unlabelled-closed"),
  ).toHaveAttribute("aria-selected", "true");
});

for (const state of ["one", "pair"]) {
  test(
    "wide phone " + state + " keeps title and actions aligned",
    async ({ page }, info) => {
      await waitForTask(page, 1100, false, "&widePhone&" + state);
      const actions = page.getByTestId("mobile-tile-switch-button");
      const bounds = () =>
        page
          .locator(
            '[data-testid=mobile-current-tile-title],[data-testid=mobile-tile-switch-button],[data-testid=mobile-tile-split],[aria-label="Close this side"]',
          )
          .evaluateAll((nodes) =>
            nodes.map((n) => {
              const r = n.getBoundingClientRect();
              return [r.x, r.y, r.width, r.height];
            }),
          );
      const expected = state === "pair" ? 2 : 1;
      await expect(actions).toHaveCount(expected, { timeout: 1500 });
      const before = await bounds();
      expect(before).toHaveLength(3 * expected);
      await page.screenshot({ path: info.outputPath("saved.png") });
      await actions.last().click({ force: true });
      await page.evaluate(() => window.__giveHandle?.());
      await nextFrames(page, 3);
      expect(await bounds()).toEqual(before);
      await page.evaluate(() => window.__taskReady?.());
      await page.waitForFunction(() => window.__restoreChat !== undefined);
      await nextFrames(page, 6);
      await page.screenshot({ path: info.outputPath("live.png") });
      await expect(page.getByTestId("mobile-task-panel-drawer")).toHaveCount(0);
      expect(await bounds()).toEqual(before);
    },
  );
}

for (const phase of ["saved", "handoff", "live"]) {
  test(
    "a refused save needs a second split pane press during " + phase,
    async ({ page }) => {
      await waitForTask(page, 1200, false, "&split");
      if (phase === "live") await releaseTask(page);
      const tab = page.getByTestId("tab-item-i-0");
      await page.keyboard.type("Save A");
      const state = await page.evaluateHandle(() => window.__rejectSave?.());
      const url = page.url();
      if (phase === "handoff") {
        await tab.hover();
        await page.mouse.down();
        await releaseTask(page);
        await page.mouse.up();
      } else await tab.click();
      await nextFrames(page, 2);
      expect(await state.evaluate((read) => read?.())).toEqual([
        "pane",
        0,
        "Save A",
      ]);
      expect(page.url()).toBe(url);
      await tab.click();
      expect(await state.evaluate((read) => read?.())).toEqual([
        "other",
        1,
        "Save A",
      ]);
    },
  );
}
