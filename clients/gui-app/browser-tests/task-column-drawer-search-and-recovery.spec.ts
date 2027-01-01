import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";
import { TASK_COLUMN_USE, openDrawer, shot } from "./support/task-column.ts";

test.use(TASK_COLUMN_USE);

test.describe("phone drawer while the first lists load", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  for (const panel of ["bots", "artifacts"])
    test(
      "keeps the " + panel + " header in place until an answer",
      async ({ page }) => {
        await openDrawer(page, panel);
        const filter = page
          .locator('[aria-label^="Filter ' + panel + '"]')
          .first();
        const plus = page
          .locator(
            panel === "bots"
              ? '[aria-label="Add a bot"]'
              : '[aria-label="Add artifact"]',
          )
          .first();
        const positions = async () =>
          Promise.all(
            [plus, filter].map(async (el) =>
              (await el.count()) ? el.boundingBox() : null,
            ),
          );
        const drawer = page.getByTestId("mobile-task-panel-drawer");
        await expect
          .soft(drawer.getByRole("tablist"))
          .toBeVisible({ timeout: 1200 });
        if (panel === "bots")
          await expect
            .soft(drawer.getByTestId("task-panel-bots-search-bar"))
            .toBeVisible({ timeout: 1200 });
        const start = await positions();
        await shot(page, panel + "-drawer-start");
        await expect(plus).toBeDisabled();
        await filter.tap();
        await expect(page.getByRole("menu").first()).toBeVisible();
        await page.keyboard.press("Escape");
        await page.mouse.move(0, 0);

        expect.soft(start.filter(Boolean)).toHaveLength(2);
        const skeletons = async () =>
          drawer
            .locator("[data-slot=skeleton]")
            .evaluateAll((nodes) =>
              nodes.map((node) => node.getBoundingClientRect().top),
            );
        const loading = await skeletons();
        await page.evaluate(() => window.__taskColumnProbe?.openSession());
        await nextFrames(page, 6);
        if (panel === "bots") await expect(plus).toBeEnabled();
        await shot(page, panel + "-drawer-session");
        expect.soft(await skeletons()).toEqual(loading);
        expect.soft(await positions()).toEqual(start);
        if (panel === "bots") {
          await page.evaluate(() =>
            window.__taskColumnProbe?.answerSnapshot(false),
          );
          await nextFrames(page, 4);
          await shot(page, "bots-drawer-before-answer");
          expect
            .soft(await page.getByTestId("task-panel-view-bots").textContent())
            .not.toMatch(/Bots\s*0/);
        }
        await page.evaluate(() => {
          window.__taskColumnProbe?.failSnapshot();
          window.__taskColumnProbe?.answerBots("failed");
        });
        await nextFrames(page, 5);
        await shot(page, panel + "-drawer-failed");
        await expect
          .soft(
            page.getByText(
              panel === "bots"
                ? "Couldn’t load all bots."
                : "Failed to load task",
            ),
          )
          .toBeVisible({ timeout: 1500 });
        await page.evaluate(() => {
          window.__taskColumnProbe?.answerSnapshot(false);
          window.__taskColumnProbe?.answerBots("empty");
        });
        await nextFrames(page, 6);
        await shot(page, panel + "-drawer-empty");
        expect.soft(await positions()).toEqual(start);
        if (panel === "bots")
          await expect(page.getByTestId("task-panel-view-bots")).toHaveText(
            /Bots\s*0/,
          );
        else
          await expect(
            page.getByTestId("epic-artifact-sidebar-empty"),
          ).toBeVisible();
      },
    );

  for (const panel of ["bots", "artifacts"])
    test(
      "goes from placeholders to " + panel + " rows in one frame",
      async ({ page }) => {
        await openDrawer(page, panel);
        const drawer = page.getByTestId("mobile-task-panel-drawer");
        const frames = await drawer.evaluateHandle((root, selected) => {
          const states: string[] = [];
          let done = false;
          function read() {
            const labels = root.textContent;
            const bad = /Bots\s*0|No artifacts yet/.test(labels);
            const rendered = labels.includes(
              selected === "bots" ? "Release helper" : "Release plan",
            );
            const placeholders = Array.from(
              root.querySelectorAll("[data-slot=skeleton]"),
              (el) => el.getBoundingClientRect().top,
            );
            let state = placeholders.join(",");
            if (rendered) state = "ready" + state;
            if (
              bad ||
              !root.isConnected ||
              !root.querySelector("[role=tablist]")
            )
              state = "gap";
            if (states.at(-1) !== state) states.push(state);
            if (!done) requestAnimationFrame(read);
          }
          read();
          return () => {
            done = true;
            return states;
          };
        }, panel);
        await page.evaluate(() => window.__taskColumnProbe?.openSession());
        await nextFrames(page, 4);
        await page.evaluate(() =>
          window.__taskColumnProbe?.answerSnapshot(true),
        );
        await nextFrames(page, 4);
        await page.evaluate(() => window.__taskColumnProbe?.answerBots("rows"));
        await expect(
          drawer.getByText(
            panel === "bots" ? "Release helper" : "Release plan",
          ),
        ).toBeVisible();
        await nextFrames(page, 4);
        await shot(page, panel + "-drawer-ready");
        const states = await frames.evaluate((stop) => stop());
        await frames.dispose();
        expect(states).toEqual([expect.stringMatching(/^\d/), "ready"]);
      },
    );

  test("keeps text entered while the session opens", async ({ page }) => {
    await openDrawer(page, "bots");
    const search = page
      .getByTestId("task-panel-bots-search-bar")
      .locator("input");
    await search.fill("Release");
    await page.evaluate(() => window.__taskColumnProbe?.openSession());
    await nextFrames(page, 4);
    await expect(search).toHaveValue("Release");
    await page.evaluate(() => {
      window.__taskColumnProbe?.answerSnapshot(true);
      window.__taskColumnProbe?.answerBots("rows");
    });
    await expect(page.getByText("Release helper")).toBeVisible({
      timeout: 3000,
    });
    await expect(search).toHaveValue("Release");
  });
});

for (const drawer of [true, false]) {
  for (const moved of [true, false])
    test(
      "typing across session arrival " +
        (drawer ? "in the drawer" : "in the column") +
        (moved ? " after leaving search" : " in search"),
      async ({ page }) => {
        if (drawer) {
          await page.setViewportSize({ width: 390, height: 844 });
          await openDrawer(page, "bots");
        } else await page.goto(fixture("task-column") + "?hold");
        const search = page
          .getByTestId("task-panel-bots-search-bar")
          .locator("input");
        await search.fill("ReZse");
        await search.evaluate((input: HTMLInputElement) =>
          input.setSelectionRange(2, 3),
        );
        if (moved) await search.blur();
        await page.evaluate(() => window.__taskColumnProbe?.openSession());
        await nextFrames(page, 2);
        await page.keyboard.type("lea");
        await expect(search).toHaveValue(moved ? "ReZse" : "Release", {
          timeout: 1000,
        });
      },
    );
}

for (const phone of [false, true]) {
  const width = phone ? 390 : 960;
  test.describe("session recovery at " + width, () => {
    test.use({
      viewport: { width, height: phone ? 844 : 800 },
      hasTouch: phone,
    });
    for (const reason of [
      "deadline",
      "offline",
      "retry connects",
      "retry fails",
    ]) {
      test(reason, async ({ page }) => {
        await page.clock.install();
        await page.goto(
          fixture("task-column") + "?hold&recovery" + (phone ? "&drawer" : ""),
        );
        await page.waitForFunction(
          () => window.__taskColumnProbe !== undefined,
        );
        await page.evaluate(() => window.__taskColumnProbe?.startDiscovery());
        const card = page.getByTestId("epic-repoint-failure");
        const panel = page.getByTestId(
          phone ? "mobile-task-panel-drawer" : "epic-sidebar-column",
        );
        const retry = card.getByText("Retry", { exact: true });
        const select = async (id: string) => {
          if (phone)
            await page.evaluate(
              (name) => window.__taskColumnProbe?.setActivePanel(name),
              id,
            );
          await nextFrames(page, 4);
        };
        // This fixture mounts a standalone drawer beside the shell to exercise
        // its list bodies even when the real task surface is absent. The full
        // failure card cancels any queued opening, so open it explicitly.
        const openDrawer = async () => {
          if (phone)
            await page.evaluate(() =>
              window.__taskColumnProbe?.drawerOpen(true),
            );
        };
        await openDrawer();
        await select("bots");
        const rows = panel.locator("[data-slot=skeleton]");
        await expect(rows.first()).toBeVisible();
        await expect(card).toHaveCount(0, { timeout: 1200 });
        if (reason === "offline")
          await page.evaluate(() => window.__taskColumnProbe?.offline());
        else await page.clock.fastForward(15000);
        async function checkFailure(name: string) {
          await expect(retry).toHaveCount(1);
          await openDrawer();
          await select("bots");
          await shot(page, width + "-" + name + "-bots");
          await expect
            .soft(panel.getByText("Couldn’t load all bots.", { exact: true }))
            .toBeVisible({ timeout: 500 });
          await expect.soft(panel).not.toContainText(/Bots\s*0/);
          await select("artifacts");
          if (phone) await shot(page, width + "-" + name + "-artifacts");
          await expect
            .soft(panel.getByText("Couldn’t load artifacts.", { exact: true }))
            .toBeVisible({ timeout: 500 });
          await expect.soft(rows).toHaveCount(0, { timeout: 500 });
          await expect(panel.getByText("Retry", { exact: true })).toHaveCount(
            0,
          );
        }
        await checkFailure(reason);
        if (!reason.startsWith("retry")) return;
        if (phone)
          await page.evaluate(() =>
            window.__taskColumnProbe?.drawerOpen(false),
          );
        await retry.click();
        await expect(card).toHaveCount(0, { timeout: 1200 });
        await openDrawer();
        await expect(rows.first()).toBeVisible();
        if (reason === "retry fails") {
          await page.clock.fastForward(15000);
          await checkFailure("second");
          return;
        }
        await page.evaluate(() => {
          window.__taskColumnProbe?.openSession();
          window.__taskColumnProbe?.answerBots("rows");
          window.__taskColumnProbe?.answerSnapshot(true);
        });
        await select("artifacts");
        await expect(
          panel.getByText("Release plan", { exact: true }),
        ).toBeVisible();
        await select("bots");
        await expect(
          panel.getByText("Release helper", { exact: true }),
        ).toBeVisible();
        await expect(card).toHaveCount(0, { timeout: 1200 });
      });
    }
  });
}

test("search finds a known archived bot before the bot list answers", async ({
  page,
}) => {
  await page.goto(fixture("task-column") + "?hold");
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => {
    window.__taskColumnProbe?.openSession();
    window.__taskColumnProbe?.answerBots("archived-pending");
    window.__taskColumnProbe?.answerSnapshot(false);
  });
  const bots = page.getByTestId("epic-left-panel-section-bots");
  const filter = page.getByTestId("task-panel-bots-filter").first();
  await filter.click();
  await page.getByRole("menuitemcheckbox", { name: "Show archived" }).click();
  await page.keyboard.press("Escape");
  // A closing menu hands focus back to its button once it has faded out, which
  // would take it from the search box.
  await expect(filter).toBeFocused();
  await expect(bots.getByText("Release helper", { exact: true })).toBeVisible();
  const search = bots
    .getByTestId("task-panel-bots-search-bar")
    .locator("input");
  await search.fill("Release helper");
  const result = bots.getByTestId("task-panel-bots-search-result");
  await expect(result).toContainText("Release helper");
  await expect(bots.getByText("Loading bots…")).toHaveCount(0);
  await expect(bots.getByText("Loading", { exact: true })).toHaveCount(0);
  await expect(bots.getByRole("button", { name: /^Bots/ })).not.toHaveText(
    /\d/,
  );
  await search.fill("No such title");
  await expect(result).toHaveCount(0);
  await expect(
    bots.locator('[aria-busy="true"]').getByText("Loading", { exact: true }),
  ).toBeVisible();
  await expect(bots.getByText("Loading bots…")).toHaveCount(0);
  const empty = bots.getByTestId("task-panel-bots-search-empty");
  await expect(empty).toHaveCount(0);
  await page.evaluate(() => window.__taskColumnProbe?.answerBots("empty"));
  await expect(empty).toBeVisible();
});

for (const phone of [false, true]) {
  test(`a search without hits waits only for the first list in the ${phone ? "drawer" : "column"}`, async ({
    page,
  }) => {
    if (phone) await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      fixture("task-column") + "?teamPending" + (phone ? "&drawer" : ""),
    );
    await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
    await page.evaluate(() => window.__taskColumnProbe?.setActivePanel("bots"));
    const bots = page.getByTestId(
      phone ? "task-panel-view-bots" : "epic-left-panel-section-bots",
    );
    await bots
      .getByTestId("task-panel-bots-search-input")
      .fill("No such title");
    const empty = bots.getByTestId("task-panel-bots-search-empty");
    const loading = bots.getByText("Loading", { exact: true });
    await expect(loading).toHaveCount(1);
    await expect(empty).toHaveCount(0);
    await expect(bots.getByText("Loading bots…")).toHaveCount(0);
    await page.evaluate(() => window.__taskColumnProbe?.teamDiscovery("ready"));
    await expect(empty).toBeVisible();
    await page.evaluate(() =>
      window.__taskColumnProbe?.teamDiscovery("pending"),
    );
    await nextFrames(page, 3);
    await expect(empty).toBeVisible();
    await expect(loading).toHaveCount(0);
    await expect(bots.getByText("Loading bots…")).toHaveCount(0);
  });
}

test("a message from a hidden archived bot is searchable before inventory answers", async ({
  page,
}) => {
  await page.goto(fixture("task-column") + "?hold&ownedHost");
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => {
    window.__taskColumnProbe?.openSession();
    window.__taskColumnProbe?.answerBots("archived-pending");
    window.__taskColumnProbe?.answerSnapshot(false);
  });
  const bots = page.getByTestId("epic-left-panel-section-bots");
  await expect(bots.getByText("Release helper")).toHaveCount(0);
  await bots.getByTestId("task-panel-bots-search-input").fill("shipped");
  await expect(
    bots.getByTestId("task-panel-bots-search-message"),
  ).toContainText("The release shipped");
  await expect(
    bots.getByText("Other bots and threads in this task"),
  ).toBeVisible();
  await expect(bots.getByText("Loading bots…")).toHaveCount(0);
  await expect(bots.getByText("Loading", { exact: true })).toHaveCount(0);
  await expect(bots.getByRole("button", { name: /^Bots/ })).not.toHaveText(
    /\d/,
  );
  await expect(bots.getByTestId("task-panel-bots-search-empty")).toHaveCount(0);
});

test.describe("selected phone row", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  for (const scenario of [
    "offline",
    "failed",
    "queued then failed",
    "queued then connected",
  ]) {
    test(scenario, async ({ page }) => {
      await page.clock.install();
      await page.goto(
        fixture("task-column") + "?hold&recovery&strip&title=Coastal+landmarks",
      );
      await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
      await page.evaluate(() => window.__taskColumnProbe?.startDiscovery());
      const tab = page.getByRole("tab", {
        name: /Coastal landmarks/,
        selected: true,
      });
      const toggle = page.getByTestId("task-row-panel-toggle");
      const retry = page
        .getByTestId("epic-repoint-failure")
        .getByText("Retry", { exact: true });
      const drawer = page.getByTestId("mobile-task-panel-drawer");
      await expect(tab).toBeVisible();
      await expect(toggle).toBeVisible();
      if (scenario.startsWith("queued")) await toggle.tap();
      if (scenario !== "queued then connected") {
        if (scenario === "offline")
          await page.evaluate(() => window.__taskColumnProbe?.offline());
        else await page.clock.fastForward(15_000);
        await expect(retry).toBeVisible();
        await nextFrames(page, 5);
        if (scenario === "failed" || scenario === "offline") {
          if (scenario === "offline") await shot(page, "offline-row");
          await expect.soft(toggle).toHaveCount(0, { timeout: 500 });
          await tab.tap();
          await expect(tab).toBeVisible();
          await expect(tab).toHaveAccessibleDescription(
            /Couldn.t load this task/,
            { timeout: 500 },
          );
        }
        await expect(drawer).toHaveCount(0);
        await expect(retry).toBeVisible();
        if (scenario === "offline") return;
        await retry.tap();
        await expect(retry).toHaveCount(0);
      }
      await page.evaluate(() => {
        window.__taskColumnProbe?.openSession();
        window.__taskColumnProbe?.answerBots("rows");
        window.__taskColumnProbe?.answerSnapshot(true);
      });
      await nextFrames(page, 6);
      if (scenario !== "queued then connected") {
        await expect(drawer).toHaveCount(0, { timeout: 500 });
        await toggle.tap();
      }
      await expect(
        drawer.getByText("Release helper", { exact: true }),
      ).toBeVisible();
      const search = drawer.getByTestId("task-panel-bots-search-input");
      await search.tap();
      await search.fill("Release helper");
      await expect(
        drawer.getByTestId("task-panel-bots-search-result"),
      ).toContainText("Release helper");
    });
  }
});
