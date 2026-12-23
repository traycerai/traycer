import { expect, test, type Locator, type Page } from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import {
  finishAnimations,
  freezeAnimations,
  startedAnimations,
} from "./support/section-motion.ts";

// The Activity view's collapsed rail in real Chrome: the claims only real
// layout, paint and input answer. Which tile is in which run, and what the
// cards say, is in `side-tab-strip.test.tsx`; the expanded list's own moves are
// in `side-strip-section-motion.spec.ts`.

test.use({ viewport: { width: 900, height: 900 } });

const RAIL = `${fixture("side-tab-strip")}?edge=left&scene=sections&rail=1`;
const RAIL_OF_TWENTY = `${RAIL}&tasks=20`;
const marksRail = (edge: "left" | "right", theme: "light" | "dark"): string =>
  `${fixture("side-tab-strip")}?edge=${edge}&tasks=marks&rail=1&theme=${theme}`;
const PHONE_LIST = `${fixture("side-tab-strip")}?edge=left&scene=sections&form=expanded`;

interface SideTabStripProbe {
  readonly setCompletionUnread: (epicId: string, unread: boolean) => void;
}

async function openRail(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await nextFrames(page, 4);
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no layout box for ${locator.toString()}`);
  return box;
}

const tile = (page: Page, id: string): Locator =>
  page.getByTestId(`tab-epic-fixture-${id}`);

async function expectPaintedTilePing(
  page: Page,
  task: Locator,
  kind: "needs-you" | "failed",
): Promise<void> {
  const ping = task.getByTestId(`side-tab-tile-${kind}-ping`);
  await expect(ping).toBeVisible();
  const pill = ping.locator(".rounded-full");
  await expect(pill).toBeVisible();
  const painted = await pill.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const pingLayer = element.closest<HTMLElement>(
      '[class~="absolute"][class~="-top-1"][class~="-right-2"]',
    );
    return {
      width: rect.width,
      height: rect.height,
      backgroundColor: getComputedStyle(element).backgroundColor,
      pingZIndex:
        pingLayer === null
          ? Number.NaN
          : Number(getComputedStyle(pingLayer).zIndex),
    };
  });
  // The Needs you dot, or the red pill with its count.
  const size = kind === "needs-you" ? 6 : 16;
  expect(painted.width).toBeGreaterThanOrEqual(size);
  expect(painted.height).toBeGreaterThanOrEqual(size);
  const tokenClass = kind === "needs-you" ? "bg-warning" : "bg-destructive";
  const tokenColor = await page.evaluate((className) => {
    const sample = document.createElement("span");
    sample.className = className;
    document.body.append(sample);
    const color = getComputedStyle(sample).backgroundColor;
    sample.remove();
    return color;
  }, tokenClass);
  expect(painted.backgroundColor).toBe(tokenColor);
  const bridgeZIndex = await page
    .locator("[data-sheet-join-bridge][data-join-active]")
    .evaluate((bridge) => Number(getComputedStyle(bridge).zIndex));
  expect(painted.pingZIndex).toBeGreaterThan(bridgeZIndex);
  if ((await task.getAttribute("data-active")) === "true") {
    const accentRingZIndex = await task
      .getByTestId("side-tab-accent")
      .evaluate((accent) => Number(getComputedStyle(accent).zIndex));
    expect(painted.pingZIndex).toBeGreaterThan(accentRingZIndex);
  }

  const hitChecks = await pill.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    // One pixel inside the circle, whatever its size.
    const edge = rect.height / 2 - 1;
    const diagonal = (edge - 1) / Math.sqrt(2);
    const previousPointerEvents = element.style.pointerEvents;
    const bridge = document.querySelector<HTMLElement>(
      "[data-sheet-join-bridge][data-join-active]",
    );
    const previousBridgePointerEvents = bridge?.style.pointerEvents ?? "";
    element.style.pointerEvents = "auto";
    if (bridge !== null) bridge.style.pointerEvents = "auto";
    const points = [
      [0, 0],
      [-diagonal, -diagonal],
      [diagonal, -diagonal],
      [-diagonal, diagonal],
      [diagonal, diagonal],
    ];
    const edgeDiagonal = edge / Math.sqrt(2);
    points.push(
      [0, -edge],
      [edgeDiagonal, -edgeDiagonal],
      [edge, 0],
      [edgeDiagonal, edgeDiagonal],
      [0, edge],
      [-edgeDiagonal, edgeDiagonal],
      [-edge, 0],
      [-edgeDiagonal, -edgeDiagonal],
    );
    try {
      return points.map(([offsetX, offsetY]) => {
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2 + offsetX,
          rect.top + rect.height / 2 + offsetY,
        );
        return hit === element || (hit !== null && element.contains(hit));
      });
    } finally {
      element.style.pointerEvents = previousPointerEvents;
      if (bridge !== null) {
        bridge.style.pointerEvents = previousBridgePointerEvents;
      }
    }
  });
  expect(
    hitChecks,
    `${kind} ping receives hits at sampled points inside its circle`,
  ).toEqual(Array.from({ length: hitChecks.length }, () => true));

  const monogramText = task
    .getByTestId("side-tab-monogram-chip")
    .locator("span");
  const [pillBox, monogramBox] = await Promise.all([
    pill.boundingBox(),
    monogramText.boundingBox(),
  ]);
  if (pillBox === null || monogramBox === null) {
    throw new Error("the tile ping or monogram text has no layout box");
  }
  const overlapsMonogram =
    pillBox.x < monogramBox.x + monogramBox.width &&
    pillBox.x + pillBox.width > monogramBox.x &&
    pillBox.y < monogramBox.y + monogramBox.height &&
    pillBox.y + pillBox.height > monogramBox.y;
  expect(overlapsMonogram).toBe(false);
}

/** The Activity-view section a tile is drawn in. */
const laneOf = (locator: Locator): Promise<string | null> =>
  locator
    .locator("xpath=ancestor::*[@data-strip-lane]")
    .getAttribute("data-strip-lane");

const moveTask = (page: Page, id: string, section: string): Promise<void> =>
  page.evaluate(
    `window.__sideTabStripProbe.moveTask(${JSON.stringify(`fixture-${id}`)}, ${JSON.stringify(section)})`,
  );

async function seedSessionAndFailure(page: Page): Promise<void> {
  const sessionOpen = await page.evaluate(`(async () => {
    const { seedSideStripWaitingAgents } =
      await import("/src/__tests__/browser/side-tab-strip-seed.ts");
    seedSideStripWaitingAgents(false);
    const { getOpenEpicRegistry } =
      await import("/src/lib/registries/epic-session-registry.ts");
    const session = getOpenEpicRegistry().peek("fixture-staging");
    const { useCloudNotificationsStore } =
      await import("/src/stores/notifications/cloud-notifications-store.ts");
    const { feedRowInChat } =
      await import("/src/__tests__/browser/side-tab-strip-seed.ts");
    const store = useCloudNotificationsStore.getState();
    const rows = Object.values(store.rows);
    const approval = feedRowInChat(
      {
        epicId: "fixture-staging",
        minutesAgo: 0,
        kind: { prompt: "approval", agentTitle: "Late request" },
      },
      "focus-request",
    );
    const failed = feedRowInChat(
      {
        epicId: "fixture-staging",
        minutesAgo: 0,
        kind: { stopped: "failed" },
      },
      "focus-failure",
    );
    store.applySnapshot({
      rows: [...rows, approval, failed],
      summary: {
        ...store.summary,
        totalCount: store.summary.totalCount + 2,
        unreadCount: store.summary.unreadCount + 2,
        attentionCount: store.summary.attentionCount + 1,
      },
      version: (store.version ?? 0) + 1,
    });
    return session !== null;
  })()`);
  expect(sessionOpen).toBe(true);
}

async function keepsFocusedRowAfterSessionArrives(
  page: Page,
  url: string,
  phone: boolean,
): Promise<void> {
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(url);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await nextFrames(page, 4);

  const staging = tile(page, "staging");
  const originalNode = await staging.elementHandle();
  await staging.focus();
  await expect(staging).toBeFocused();

  await seedSessionAndFailure(page);
  if (phone) {
    const stagingRow = page.getByTestId("tab-epic-fixture-staging");
    await expect(
      stagingRow.getByTestId("side-tab-needs-you-ping"),
    ).toBeVisible();
    await expect(stagingRow.getByTestId("side-tab-failed-ping")).toBeVisible();
    await expect(
      page.getByTestId("strip-agent-fixture-staging-chat"),
    ).toBeVisible();
  }

  const focusState = await page.evaluate(
    (node) => ({
      sameNode: document.activeElement === node,
      connected: node.isConnected,
    }),
    originalNode,
  );
  expect(focusState).toEqual({ sameNode: true, connected: true });
}

test("keeps the focused task node on the collapsed desktop rail as its session and statuses arrive", async ({
  page,
}) => {
  await keepsFocusedRowAfterSessionArrives(page, RAIL, false);
});

test("keeps the focused task node on the phone list as its session, request and failure arrive", async ({
  page,
}) => {
  await keepsFocusedRowAfterSessionArrives(page, PHONE_LIST, true);
});

test("opens each run of tiles with a 24px hairline in the rail's 8px rhythm, and beads Needs you's with a 4px amber dot", async ({
  page,
}) => {
  await openRail(page, RAIL);
  const first = await boxOf(tile(page, "staging"));
  const axis = first.x + first.width / 2;

  // The first run's hairline divides the tiles from the rail's controls,
  // History the last of them, 8px from each.
  const history = await boxOf(page.getByTestId("history-button"));
  const hairlines = page.getByTestId("side-strip-rail-section-separator");
  await expect(hairlines).toHaveCount(4);
  const opening = await boxOf(hairlines.first());
  expect(opening.y - (history.y + history.height)).toBeCloseTo(8, 0);
  expect(first.y - (opening.y + opening.height)).toBeCloseTo(8, 0);
  await expect(page.getByTestId("side-strip-rail-divider")).toHaveCount(0);

  // The bead sits on that hairline's centre, the run's mark where every run's is.
  const dot = page.getByTestId("side-strip-rail-needs-you-dot");
  const dotBox = await boxOf(dot);
  expect(dotBox.width).toBe(4);
  expect(dotBox.height).toBe(4);
  expect(dotBox.x + 2).toBeCloseTo(axis, 0);
  expect(dotBox.y + 2).toBeCloseTo(opening.y + opening.height / 2, 0);
  // The warning token's own amber, where a missing colour would be transparent.
  const [fill, amber] = await dot.evaluate((node) => {
    const token = document.createElement("i");
    token.style.backgroundColor = "var(--color-warning)";
    document.body.append(token);
    const amber = getComputedStyle(token).backgroundColor;
    token.remove();
    return [getComputedStyle(node).backgroundColor, amber];
  });
  expect(fill).toBe(amber);
  expect(amber).not.toBe("rgba(0, 0, 0, 0)");

  // Needs you, To review, Working and Idle: the three hairlines between them,
  // the last tile of a run and the first of the next 8px from each.
  const hairlineBoxes = await hairlines.evaluateAll((nodes) =>
    nodes.slice(1).map((node) => {
      const box = node.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    }),
  );
  const above = await Promise.all(
    ["onboarding", "migration", "host"].map((id) => boxOf(tile(page, id))),
  );
  const below = await Promise.all(
    ["release", "gui", "layout"].map((id) => boxOf(tile(page, id))),
  );
  hairlineBoxes.forEach((hairline, index) => {
    expect([hairline.width, hairline.height]).toEqual([24, 1]);
    expect(hairline.x + 12).toBeCloseTo(axis, 0);
    expect(hairline.y - (above[index].y + above[index].height)).toBeCloseTo(
      8,
      0,
    );
    expect(below[index].y - (hairline.y + hairline.height)).toBeCloseTo(8, 0);
  });
});

test("signed out, keeps Sign in inside the rail, a 32px nav tile on the rail's axis", async ({
  page,
}) => {
  await openRail(page, RAIL);
  const strip = await boxOf(page.getByTestId("side-tab-strip"));
  // The rail's own toggle stands on its axis, as every control there does.
  const toggle = await boxOf(page.getByTestId("side-tab-strip-collapse"));
  const signIn = await boxOf(page.getByRole("button", { name: "Sign in" }));

  expect(signIn.width).toBe(32);
  expect(signIn.height).toBe(32);
  expect(signIn.x).toBeGreaterThanOrEqual(strip.x);
  expect(signIn.x + signIn.width).toBeLessThanOrEqual(strip.x + strip.width);
  expect(signIn.x + signIn.width / 2).toBeCloseTo(
    toggle.x + toggle.width / 2,
    0,
  );
});

test("mutes an Idle tile's letters and no other tile's, the current task's filled", async ({
  page,
}) => {
  await openRail(page, RAIL);
  const letters = (id: string): Promise<string> =>
    tile(page, id).evaluate((node) => getComputedStyle(node).color);

  const lit = await letters("cookie");
  for (const id of ["staging", "release"]) {
    expect(await letters(id)).toBe(lit);
  }
  for (const id of ["layout", "launch", "react"]) {
    expect(await letters(id)).not.toBe(lit);
    // Never faded: the focus ring and the counts on it read at full strength.
    await expect(tile(page, id)).toHaveCSS("opacity", "1");
  }
  await tile(page, "layout").hover();
  await expect.poll(() => letters("layout")).toBe(lit);
  // The current task is Working here; its fill is the active one, where a
  // tile at rest has none.
  const fill = (id: string): Promise<string> =>
    tile(page, id).evaluate((node) => getComputedStyle(node).backgroundColor);
  expect(await fill("gui")).not.toBe(await fill("cookie"));
});

test("slides a tile that changes section from where it was, by transform alone, and glows it once", async ({
  page,
}) => {
  await openRail(page, RAIL_OF_TWENTY);
  await freezeAnimations(page);
  const watcher = tile(page, "watcher");
  const before = await boxOf(watcher);

  await moveTask(page, "watcher", "to-review");
  await expect.poll(() => laneOf(watcher)).toBe("to-review");

  const started = await startedAnimations(page);
  expect(started.find((entry) => entry.on === "frame")?.properties).toEqual([
    "transform",
  ]);
  const glows = started.filter((entry) => entry.on === "row");
  expect(glows).toHaveLength(1);
  expect(glows[0]?.properties).toContain("boxShadow");
  // Laid out in To review, well above, it is painted where it was.
  expect(Math.abs((await boxOf(watcher)).y - before.y)).toBeLessThan(4);

  await finishAnimations(page);
  expect((await boxOf(watcher)).y).toBeLessThan(before.y - 50);
});

test("keeps the tile under the pointer in its section until the pointer leaves", async ({
  page,
}) => {
  await openRail(page, RAIL_OF_TWENTY);
  const watcher = tile(page, "watcher");
  await watcher.hover();

  await moveTask(page, "watcher", "to-review");

  // It has not moved, and the completed unread task stays bold while held.
  await expect(
    watcher.getByTestId("side-tab-monogram-chip").locator("span"),
  ).toHaveCSS("font-weight", "700");
  expect(await laneOf(watcher)).toBe("working");

  await page.mouse.move(700, 450);

  await expect.poll(() => laneOf(watcher)).toBe("to-review");
});

for (const edge of ["left", "right"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`stacks both painted count pings above the monogram on the ${edge} rail in ${theme} theme`, async ({
      page,
    }) => {
      await openRail(page, marksRail(edge, theme));
      const everything = tile(page, "everything");
      const needsYou = everything.getByTestId("side-tab-tile-needs-you-ping");
      const failed = everything.getByTestId("side-tab-tile-failed-ping");
      await expect(everything).toHaveAttribute("data-active", "true");
      await expect(everything).toHaveAttribute("data-sheet-joined", edge);
      await everything
        .getByTestId("side-tab-accent")
        .evaluate((accent) =>
          accent.style.setProperty("--side-tab-accent", "#2468d8"),
        );

      await expectPaintedTilePing(page, everything, "needs-you");
      await expectPaintedTilePing(page, everything, "failed");
      const [needsYouBox, failedBox] = await Promise.all([
        needsYou.boundingBox(),
        failed.boundingBox(),
      ]);
      if (needsYouBox === null || failedBox === null) {
        throw new Error("the tile's count pings have no layout boxes");
      }
      expect(failedBox.y).toBeGreaterThanOrEqual(
        needsYouBox.y + needsYouBox.height,
      );

      const needsTask = tile(page, "needs");
      await expect(needsTask).not.toHaveAttribute("data-active", "true");
      await expectPaintedTilePing(page, needsTask, "needs-you");
    });
  }
}

test("names a collapsed tile with its task, unread state and ping words", async ({
  page,
}) => {
  await openRail(
    page,
    `${fixture("side-tab-strip")}?edge=left&tasks=marks&names=1&unread=1&rail=1`,
  );
  const renamed = tile(page, "renamed");
  await expect(renamed).toHaveAccessibleName(
    /Renamed long task name here\s*,?\s*unread.*1 needs you/,
  );

  await page.evaluate(() => {
    const probe = (
      window as Window & { __sideTabStripProbe?: SideTabStripProbe }
    ).__sideTabStripProbe;
    if (probe === undefined) throw new Error("the strip probe is missing");
    probe.setCompletionUnread("fixture-renamed", false);
  });
  await expect(renamed).toHaveAccessibleName(
    /Renamed long task name here.*1 needs you/,
  );
  await expect(renamed).not.toHaveAccessibleName(/unread/);

  await expect(tile(page, "everything")).toHaveAccessibleName(
    /Everything at once.*1 needs you.*Failed/,
  );
});

test("reorders a dragged tile among its own section's tiles and lands it at that section's end when dropped far below", async ({
  page,
}) => {
  await openRail(page, RAIL);
  const from = await centreOf(tile(page, "staging"));
  const last = await centreOf(tile(page, "react"));
  const order = (): Promise<ReadonlyArray<string>> =>
    page.evaluate(
      "window.__sideTabStripProbe.items().map((item) => item.join('+'))",
    );

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // Dropped past the last Idle tile, on no task, it stays in Needs you: behind
  // the only other task there, ahead of To review, and not at the end of the
  // strip.
  await page.mouse.move(last.x, last.y + 40, { steps: 16 });
  await nextFrames(page, 3);
  await page.mouse.up();

  await expect
    .poll(order)
    .toEqual([
      "epic:fixture-onboarding",
      "epic:fixture-staging",
      "epic:fixture-release",
      "epic:fixture-migration",
      "epic:fixture-gui",
      "epic:fixture-cookie",
      "epic:fixture-host",
      "epic:fixture-layout",
      "epic:fixture-launch",
      "epic:fixture-react",
    ]);
});

test("splits a dragged tile with the tile of another section it is dropped on", async ({
  page,
}) => {
  await openRail(page, RAIL);
  const from = await centreOf(tile(page, "staging"));
  const target = await centreOf(tile(page, "react"));

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y, { steps: 16 });
  await nextFrames(page, 3);
  await page.mouse.up();

  await expect
    .poll(() =>
      page.evaluate(
        "window.__sideTabStripProbe.items().map((item) => item.join('+'))",
      ),
    )
    .toContain("epic:fixture-staging+epic:fixture-react");
});

test("the Needs you mark keeps a colour of its own in forced colours", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  await openRail(page, marksRail("left", "light"));
  const dot = page
    .getByTestId("side-tab-tile-needs-you-ping")
    .first()
    .locator(".rounded-full");
  await expect(dot).toBeVisible();
  const painted = await dot.evaluate((element) => {
    const system = document.createElement("span");
    system.style.backgroundColor = "CanvasText";
    document.body.append(system);
    const own = getComputedStyle(system).backgroundColor;
    system.remove();
    return { dot: getComputedStyle(element).backgroundColor, own };
  });
  expect(painted.dot).toBe(painted.own);
});
