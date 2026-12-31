import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { expectAnswersHoldPlaces } from "./support/held-answers.ts";

const SHOTS_DIR = process.env.TRIGGER_LINES_SHOTS_DIR;
const WIDTHS = [390, 1152] as const;
const WATCHED = "All projects · Issue created · All levels";
const SENTRY_STANDING_LABEL =
  "Allow this bot to set up alerts for this Sentry organization";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("trigger-lines")}?${query}`);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

async function resize(page: Page, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 844 });
  await nextFrames(page, 2);
}

async function saveShot(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOTS_DIR, name), fullPage: true });
}

async function boxOf(target: Locator): Promise<Box> {
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  if (box === null) throw new Error("Missing box");
  return box;
}

/** Each of `targets` starts below the one before it. */
async function expectStacked(targets: ReadonlyArray<Locator>): Promise<void> {
  const boxes = await Promise.all(targets.map(boxOf));
  for (const [index, box] of boxes.slice(1).entries()) {
    const above = boxes[index];
    expect(box.y).toBeGreaterThanOrEqual(above.y + above.height);
  }
}

/** The target and non-action content stay inside the transcript column and list. */
async function expectInColumn(target: Locator): Promise<void> {
  const sides = await target.evaluate((element) => {
    const column = element.closest<HTMLElement>(".chat-transcript-column");
    if (column === null) throw new Error("Missing transcript column");
    const bounds = element.getBoundingClientRect();
    const around = column.getBoundingClientRect();
    const actions = Array.from(
      column.querySelectorAll<HTMLElement>(
        '[data-testid="courier-bubble-line"]',
      ),
    );
    const scroller = column.closest<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (scroller === null) throw new Error("Missing chat scroller");
    const scroll = scroller.getBoundingClientRect();
    const listRight = scroll.left + scroller.clientLeft + scroller.clientWidth;
    const scrollerOverflow = scroller.scrollWidth - scroller.clientWidth;
    const actionsInsideList = actions.every(
      (action) => action.getBoundingClientRect().right <= listRight + 0.5,
    );
    // Only Beside can reach outside the column into the list's gutter.
    const sideActions = actions.filter(
      (action) => action.querySelector("[data-courier-action-dots]") !== null,
    );
    const displays = sideActions.map((action) => action.style.display);
    let overflow: number;
    try {
      for (const action of sideActions) action.style.display = "none";
      overflow = column.scrollWidth - column.clientWidth;
    } finally {
      sideActions.forEach((action, index) => {
        action.style.display = displays[index];
      });
    }
    return {
      pastLeft: around.left - bounds.left,
      pastRight: bounds.right - around.right,
      overflow,
      scrollerOverflow,
      actionsInsideList,
    };
  });
  expect(sides.pastLeft).toBeLessThanOrEqual(0.5);
  expect(sides.pastRight).toBeLessThanOrEqual(0.5);
  expect(sides.overflow).toBeLessThanOrEqual(0);
  expect(sides.scrollerOverflow).toBe(0);
  expect(sides.actionsInsideList).toBe(true);
}

for (const position of ["above", "beside"] as const) {
  test(`a Sentry standing request uses the chat width and keeps its label inside at 800px with actions ${position}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 800, height: 860 });
    await open(
      page,
      position === "beside" ? "scene=ask&messageButtons=beside" : "scene=ask",
    );
    await page.addStyleTag({
      content: `
      html { font-size: 15px; }
      #root { width: 158px; }
      [data-testid="chat-tile"] { --chat-rail-room-right: 2.25rem; }
    `,
    });
    const card = page.locator("[data-request-card]");
    const label = card.getByRole("button", {
      name: SENTRY_STANDING_LABEL,
      exact: true,
    });
    await expect(card).toBeVisible();
    await expect(label).toBeVisible();
    await nextFrames(page, 2);

    const column = page
      .locator("[data-courier-bubble-group]")
      .filter({ has: card });
    const available = await boxOf(column);
    expect(available.width).toBeGreaterThan(90);
    if (position === "above") {
      expect((await boxOf(card)).width).toBeCloseTo(available.width, 0);
    } else {
      const inset = await column.evaluate((element) =>
        Number.parseFloat(
          getComputedStyle(element).getPropertyValue("--courier-dots-inset"),
        ),
      );
      expect(inset).toBeGreaterThan(0);
      expect((await boxOf(card)).width).toBeCloseTo(available.width - inset, 0);
      const line = column.getByTestId("courier-bubble-line");
      const scroller = page.getByTestId("chat-messages-scroll");
      const [lineBox, scrollerBox, scrollerMetrics] = await Promise.all([
        boxOf(line),
        boxOf(scroller),
        scroller.evaluate((element) => ({
          clientLeft: element.clientLeft,
          clientWidth: element.clientWidth,
        })),
      ]);
      const listRight =
        scrollerBox.x +
        scrollerMetrics.clientLeft +
        scrollerMetrics.clientWidth;
      expect(
        Math.abs(lineBox.x + lineBox.width - listRight),
      ).toBeLessThanOrEqual(1);
    }
    await expectInColumn(card);
    await expectStacked([
      card.getByRole("button", { name: "Not now", exact: true }),
      label,
      card.getByRole("button", { name: "Allow", exact: true }),
    ]);
    for (const target of [card, label]) {
      expect(
        await target.evaluate(
          (element) => element.scrollWidth - element.clientWidth,
        ),
      ).toBe(0);
    }
    // The standing permission used to take nearly the whole window height.
    expect((await boxOf(label)).height).toBeLessThan(120);
  });
}

/** The card's answers stay inside it; the long service label wraps on phones. */
async function expectAnswerLayout(
  card: Locator,
  width: number,
): Promise<ReadonlyArray<Box>> {
  const outer = await boxOf(card);
  const boxes = await Promise.all(
    ["Not now", SENTRY_STANDING_LABEL, "Allow"].map((name) =>
      boxOf(card.getByRole("button", { name, exact: true })),
    ),
  );
  for (const [index, box] of boxes.entries()) {
    expect(box.x).toBeGreaterThanOrEqual(outer.x);
    expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width);
    expect(box.y + box.height).toBeLessThanOrEqual(outer.y + outer.height);
    if (width > 390 && index > 0) {
      const before = boxes[index - 1];
      expect(box.x).toBeGreaterThanOrEqual(before.x + before.width);
      expect(
        Math.abs(box.y + box.height / 2 - (before.y + before.height / 2)),
      ).toBeLessThanOrEqual(1);
    }
  }
  if (width === 390) {
    expect(boxes[1].height).toBeGreaterThan(boxes[2].height);
    for (let left = 0; left < boxes.length; left += 1) {
      for (let right = left + 1; right < boxes.length; right += 1) {
        const a = boxes[left];
        const b = boxes[right];
        const overlaps =
          a.x < b.x + b.width &&
          a.x + a.width > b.x &&
          a.y < b.y + b.height &&
          a.y + a.height > b.y;
        expect(overlaps).toBe(false);
      }
    }
  }
  return boxes;
}

test("the line of what a bot watches stands last under its message", async ({
  page,
}) => {
  await resize(page, WIDTHS[0]);
  await open(page, "scene=watching");
  const message = page.getByText(/^I’m watching/);
  const next = page.getByRole("button", {
    name: "Look at the worst one",
    exact: true,
  });
  const line = page.getByRole("button", { name: WATCHED });

  for (const width of WIDTHS) {
    await resize(page, width);
    await expectStacked([message, next, line]);
    for (const target of [message, next, line]) await expectInColumn(target);
    await saveShot(page, `watching-${String(width)}.png`);
  }
});

for (const [scene, words] of [
  ["handed-over", "Sentry › Sentry triage"],
  ["handed-back", "Sentry › Incident triage"],
] as const) {
  test(`${scene}: who gets the events stands under the message`, async ({
    page,
  }) => {
    await resize(page, WIDTHS[0]);
    await open(page, `scene=${scene}`);
    const message = page.locator("[data-courier-bubble-box] p");
    const line = page.getByRole("button", { name: words });

    for (const width of WIDTHS) {
      await resize(page, width);
      await expectStacked([message, line]);
      await expectInColumn(line);
      await saveShot(page, `${scene}-${String(width)}.png`);
    }
  });
}

for (const [scene, words] of [
  ["handed-incidents", "Now receives every incident"],
  [
    "handed-filtered",
    "Now receives: Checkout API, Payments API · Incident triggered · High urgency",
  ],
] as const) {
  test(`${scene}: the card of the worker stands under the message, whole and as one button`, async ({
    page,
  }) => {
    await resize(page, WIDTHS[0]);
    await open(page, `scene=${scene}`);
    const message = page.locator("[data-courier-bubble-box] p");
    const card = page.getByRole("button", { name: /^PagerDuty triage/ });

    for (const width of WIDTHS) {
      await resize(page, width);
      await expectStacked([message, card]);
      await expectInColumn(card);
      const outer = await boxOf(card);
      expect(outer.height).toBeGreaterThanOrEqual(44);
      const said = await boxOf(card.getByText(words, { exact: true }));
      expect(said.x).toBeGreaterThanOrEqual(outer.x);
      expect(said.x + said.width).toBeLessThanOrEqual(outer.x + outer.width);
      expect(said.y + said.height).toBeLessThanOrEqual(outer.y + outer.height);
      await saveShot(page, `${scene}-${String(width)}.png`);
    }
  });
}

test("in the Detailed view the line stands over the message, without its call", async ({
  page,
}) => {
  await resize(page, WIDTHS[0]);
  await open(page, "scene=watching&detailed=1");
  const line = page.getByRole("button", { name: WATCHED });
  const message = page.getByText(/^I’m watching/);

  for (const width of WIDTHS) {
    await resize(page, width);
    await expectStacked([line, message]);
    await expect(page.getByText("Set a trigger")).toHaveCount(0);
    await saveShot(page, `watching-detailed-${String(width)}.png`);
  }
});

for (const [view, role, detailed] of [
  ["bot", "region", "0"],
  ["Detailed", "group", "1"],
] as const) {
  test(`${view} view: the answers fit and the standing label wraps on a phone`, async ({
    page,
  }) => {
    await resize(page, 1152);
    await open(page, `scene=ask&detailed=${detailed}`);
    const card = page.getByRole(role, { name: "Proposed trigger" });
    await expectAnswerLayout(card, 1152);
    await saveShot(page, `ask-${detailed}-1152.png`);

    await resize(page, 390);
    const boxes = await expectAnswerLayout(card, 390);
    if (detailed === "0") {
      for (const box of boxes) expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await saveShot(page, `ask-${detailed}-390.png`);

    await card.getByRole("button", { name: SENTRY_STANDING_LABEL }).click();
    await expect(page.getByText("Trigger added")).toBeVisible();
  });
}

test("the answers keep their row where Not now fails", async ({ page }) => {
  await resize(page, 390);
  await open(page, "scene=ask");
  const card = page.getByRole("region", { name: "Proposed trigger" });

  await card.getByRole("button", { name: "Not now" }).click();

  await expect(card.getByText("Couldn’t dismiss")).toBeVisible();
  await nextFrames(page, 2);
  await expectAnswerLayout(card, 390);
  await saveShot(page, "ask-dismiss-failed-390.png");
});

// A press meant for "Not now" must never find another answer under it.
for (const width of WIDTHS) {
  for (const [view, role, detailed] of [
    ["bot", "region", "0"],
    ["Detailed", "group", "1"],
  ] as const) {
    for (const { name, op, adding, right } of [
      {
        name: "once the person may add",
        op: "mentions.list",
        adding: ["Allow", SENTRY_STANDING_LABEL],
        right: "may",
      },
      {
        name: "once the person may not add",
        op: "mentions.list",
        adding: ["Allow", SENTRY_STANDING_LABEL],
        right: "may_not",
      },
      {
        name: "once standing Sentry permission may be offered",
        op: "standing.list",
        adding: [SENTRY_STANDING_LABEL, "Allow"],
        right: "may",
      },
    ] as const) {
      test(`${view} view at ${String(width)} px: the answers keep their places ${name}`, async ({
        page,
      }) => {
        await resize(page, width);
        await open(
          page,
          `scene=ask&detailed=${detailed}&held=${op}&right=${right}`,
        );
        await expectAnswersHoldPlaces({
          page,
          card: page.getByRole(role, { name: "Proposed trigger" }),
          op,
          adding,
          mayAdd: right === "may",
        });
      });
    }
  }
}

// A second press on "Retry" must never find an answer under it.
for (const width of WIDTHS) {
  for (const [view, role, detailed] of [
    ["bot", "region", "0"],
    ["Detailed", "group", "1"],
  ] as const) {
    test(`${view} view at ${String(width)} px: no answer stands where Retry stood`, async ({
      page,
    }) => {
      await resize(page, width);
      await open(page, `scene=ask&detailed=${detailed}&failing=bindings.list`);
      const card = page.getByRole(role, { name: "Proposed trigger" });
      const retry = card.getByRole("button", { name: "Retry", exact: true });
      const stood = await boxOf(retry);
      await saveShot(page, `retry-${detailed}-${String(width)}.png`);

      await page.evaluate(() => window.__answerHeld("bindings.list"));
      await retry.click();

      await expect(
        card.getByRole("button", { name: "Allow", exact: true }),
      ).toBeEnabled();
      await nextFrames(page, 2);
      for (const answer of await expectAnswerLayout(card, width)) {
        expect(answer.y).toBeGreaterThanOrEqual(stood.y + stood.height);
      }
    });
  }
}
