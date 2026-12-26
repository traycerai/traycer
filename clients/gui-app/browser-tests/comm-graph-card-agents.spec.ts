import { expect, test, type Locator, type Page } from "@playwright/test";
import { centreOf, fixture } from "./support/fixtures.ts";

const WORKER = "card-worker";

async function openPage(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("comm-graph-card-agents")}${query}`);
}

const canvas = (page: Page) => page.getByTestId("comm-graph-canvas");
const node = (page: Page, id: string) =>
  page.getByTestId(`comm-graph-node-${id}`);
const standIns = (page: Page) =>
  page.getByTestId(/^comm-graph-peer-task-node-/);
const edges = (page: Page) => canvas(page).locator(".react-flow__edge");
const agentPanel = (page: Page) => page.getByTestId("comm-graph-agent-panel");
const quietLine = (page: Page) => page.getByTestId("comm-graph-quiet-line");
const olderNote = (page: Page) =>
  page.getByText("Earlier messages are not loaded");

async function boxOf(locator: Locator) {
  await expect(locator).toBeVisible();
  const box = await locator.boundingBox();
  if (box === null) throw new Error("the element has no box");
  return box;
}

async function pressNode(page: Page, id: string): Promise<void> {
  await expect(node(page, id)).toBeVisible();
  const point = await centreOf(node(page, id));
  await page.mouse.click(point.x, point.y);
  await expect(agentPanel(page)).toBeVisible();
}

/**
 * How many drawn lines have one end on each of the two elements. A line ends on
 * the box the graph gives a node, which the card does not fill.
 */
async function linesBetween(
  page: Page,
  one: Locator,
  other: Locator,
): Promise<number> {
  const nodeBoxOf = (inside: Locator) =>
    boxOf(canvas(page).locator(".react-flow__node").filter({ has: inside }));
  const boxes = [await nodeBoxOf(one), await nodeBoxOf(other)];
  const ends = await edges(page)
    .locator("path.react-flow__edge-path")
    .evaluateAll((paths) =>
      paths.map((element) => {
        if (!(element instanceof SVGPathElement)) {
          throw new Error("an edge is not a path");
        }
        const toScreen = element.getScreenCTM();
        if (toScreen === null) throw new Error("an edge is not laid out");
        return [0, element.getTotalLength()].map((length) => {
          const point = element
            .getPointAtLength(length)
            .matrixTransform(toScreen);
          return { x: point.x, y: point.y };
        });
      }),
    );
  const onBox = (
    point: { readonly x: number; readonly y: number },
    box: (typeof boxes)[number],
  ) =>
    point.x >= box.x - 3 &&
    point.x <= box.x + box.width + 3 &&
    point.y >= box.y - 3 &&
    point.y <= box.y + box.height + 3;
  return ends.filter(
    ([start, end]) =>
      (onBox(start, boxes[0]) && onBox(end, boxes[1])) ||
      (onBox(start, boxes[1]) && onBox(end, boxes[0])),
  ).length;
}

test.describe("communication graph agents known only by their cards", () => {
  test.use({ viewport: { width: 1200, height: 800 } });

  test("a card worker stands on the graph while a held message names it", async ({
    page,
  }) => {
    await openPage(page, "?feed=worker");
    const worker = node(page, WORKER);
    await expect(worker).toBeInViewport({ ratio: 1 });
    await expectInside(worker, canvas(page));
    await expect(worker.getByText("Card worker")).toBeVisible();
    const mark = await boxOf(worker.getByTestId("worker-mark"));
    expect(mark.width).toBeGreaterThan(8);
    expect(mark.height).toBeGreaterThan(8);
    await expect(edges(page)).toHaveCount(1);
    await expect
      .poll(() => linesBetween(page, node(page, "lead"), worker))
      .toBe(1);

    await page
      .getByRole("button", { name: "Drop the worker's messages" })
      .click();

    await expect(worker).toHaveCount(0);
    await expect(edges(page)).toHaveCount(0);
    // The bots of the chat list stay though no message names them.
    await expect(node(page, "lead")).toBeVisible();
    await expect(node(page, "reviewer")).toBeVisible();
  });

  test("pressing a card worker opens its panel, which has no link to its chat", async ({
    page,
  }) => {
    await openPage(page, "?feed=worker");
    await pressNode(page, WORKER);

    const panel = agentPanel(page);
    const row = panel.getByTestId(/^comm-graph-detail-row-/).first();
    await expect(row.getByText("Card worker")).toBeVisible();
    await expect(panel.getByRole("button", { name: /worker/i })).toHaveCount(0);
    // The row's other end is a link, so a missing one is about this end.
    await expect(row.getByRole("button", { name: /Lead/ })).toBeVisible();
  });

  test("a message to another task ends at that task's stand-in", async ({
    page,
  }) => {
    await openPage(page, "?feed=peer");
    await expect(standIns(page)).toHaveCount(2);
    await expect(page.getByTestId(/^comm-graph-node-far-/)).toHaveCount(0);
    await expect(edges(page)).toHaveCount(3);
    const leads = standIns(page).and(
      page.locator('[data-peer-epic-id="aaaaaaaa-other-task"]'),
    );
    const workers = standIns(page).and(
      page.locator('[data-peer-epic-id="bbbbbbbb-other-task"]'),
    );
    await expect
      .poll(() => linesBetween(page, node(page, "lead"), leads))
      .toBe(1);
    await expect
      .poll(() => linesBetween(page, node(page, WORKER), workers))
      .toBe(1);

    await pressNode(page, "lead");

    const row = agentPanel(page).getByTestId(/^comm-graph-detail-row-.*-2$/);
    await expect(row.getByText("Task aaaaaaaa")).toBeVisible();
    // The row's other end is a link, so a missing one is about this end.
    await expect(row.getByRole("button", { name: /Lead/ })).toBeVisible();
    await expect(row.getByRole("button", { name: /Task aaaa/ })).toHaveCount(0);
    await expect(row.getByRole("link", { name: /Task aaaa/ })).toHaveCount(0);
  });

  test("the note of earlier messages stands above the oldest row of a panel", async ({
    page,
  }) => {
    await openPage(page, "?feed=long&older=more");
    await pressNode(page, "lead");
    const list = page.getByTestId("comm-graph-agent-panel-events");
    const rows = list.getByTestId(/^comm-graph-detail-row-/);
    const oldest = list.getByTestId(/^comm-graph-detail-row-.*-1$/);
    await expect(
      list.getByTestId(/^comm-graph-detail-row-.*-130$/),
    ).toBeInViewport();
    await expect(olderNote(page)).not.toBeInViewport();

    const pointer = await centreOf(list);
    await page.mouse.move(pointer.x, pointer.y);
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, -4000);
        return (
          (await rows.count()) === 130 &&
          (await list.evaluate((element) => element.scrollTop)) === 0
        );
      })
      .toBe(true);

    await expect(olderNote(page)).toBeInViewport();
    const note = await boxOf(olderNote(page));
    expect(note.y + note.height).toBeLessThanOrEqual((await boxOf(oldest)).y);
  });

  test("a panel with no message says earlier ones are not loaded", async ({
    page,
  }) => {
    await openPage(page, "?feed=none&older=more");
    await pressNode(page, "lead");

    await expect(olderNote(page)).toBeInViewport();
    await expect(page.getByText(/^No captured activity/)).toHaveCount(0);
  });

  test("a panel with no message at all says none was captured", async ({
    page,
  }) => {
    await openPage(page, "?feed=none&older=end");
    await pressNode(page, "lead");

    await expect(page.getByText(/^No captured activity/)).toBeInViewport();
    await expect(olderNote(page)).toHaveCount(0);
  });

  test("a drag that starts on the line saying nobody is there moves the graph", async ({
    page,
  }) => {
    await openPage(page, "?feed=strangers&list=none");
    const line = quietLine(page);
    await expectInside(line, canvas(page));
    expect(await isOnTop(line)).toBe(true);
    const viewport = canvas(page).locator(".react-flow__viewport");
    const before = await viewport.evaluate(
      (element) => element.style.transform,
    );

    const from = await centreOf(line);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 120, from.y + 80, { steps: 8 });
    await page.mouse.up();

    await expect
      .poll(() => viewport.evaluate((element) => element.style.transform))
      .not.toBe(before);
  });

  test("the office says over its drawing that nobody is there", async ({
    page,
  }) => {
    await openPage(page, "?feed=strangers&list=none&view=office");
    const line = quietLine(page);
    await expectInside(
      line,
      page.getByRole("img", {
        name: "Office view of the communication graph",
      }),
    );
    expect(await isOnTop(line)).toBe(true);
  });

  test("the first agent to arrive is in view", async ({ page }) => {
    await openPage(page, "?feed=strangers&list=none");
    await expect(quietLine(page)).toBeVisible();

    await page
      .getByRole("button", { name: "Bring the worker's messages" })
      .click();

    await expect(node(page, WORKER)).toBeInViewport({ ratio: 1 });
    await expect(quietLine(page)).toHaveCount(0);
    await expect
      .poll(async () => {
        const area = await boxOf(canvas(page));
        const box = await boxOf(node(page, WORKER));
        return (
          box.x >= area.x &&
          box.y >= area.y &&
          box.x + box.width <= area.x + area.width &&
          box.y + box.height <= area.y + area.height
        );
      })
      .toBe(true);
    // The only agent, so the graph frames its node in the middle of the canvas.
    await expect
      .poll(async () => {
        const area = await centreOf(canvas(page));
        const agent = await centreOf(canvas(page).locator(".react-flow__node"));
        return Math.hypot(agent.x - area.x, agent.y - area.y);
      })
      .toBeLessThan(2);
  });

  test("the office names the model of a listed agent and none of a card worker", async ({
    page,
  }) => {
    // Nobody walks about, so a character stays where it was found.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openPage(page, "?feed=worker&view=office");
    await expect(
      page.getByTestId(`comm-graph-office-agent-${WORKER}`),
    ).toBeAttached();

    await expect(await hoverCharacter(page, "lead")).toContainText(
      "small model",
    );
    await page.mouse.move(0, 0);
    await expect(
      page.getByTestId("comm-graph-office-hover-supplement"),
    ).toHaveCount(0);
    const card = await hoverCharacter(page, WORKER);
    await expect(card).not.toContainText("model");
  });
});

/**
 * Whether `locator` is what is painted at its own middle. The quiet line lets
 * the pointer through, so it takes it for the length of the look.
 */
function isOnTop(locator: Locator): Promise<boolean> {
  return locator.evaluate((element) => {
    if (!(element instanceof HTMLElement)) return false;
    const box = element.getBoundingClientRect();
    element.style.pointerEvents = "auto";
    const hit = document.elementFromPoint(
      box.left + box.width / 2,
      box.top + box.height / 2,
    );
    element.style.pointerEvents = "";
    return element.contains(hit);
  });
}

async function expectInside(inner: Locator, outer: Locator): Promise<void> {
  const area = await boxOf(outer);
  const box = await boxOf(inner);
  expect(box.x).toBeGreaterThanOrEqual(area.x);
  expect(box.y).toBeGreaterThanOrEqual(area.y);
  expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width);
  expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height);
}

/**
 * Puts the mouse on the character of agent `id` and returns what the office
 * says under its hover card. The floor is painted, so the places a character
 * answers at are found by the cursor the floor shows over them.
 */
async function hoverCharacter(page: Page, id: string): Promise<Locator> {
  const floor = page.getByRole("img", {
    name: "Office view of the communication graph",
  });
  const trigger = page.getByTestId(`comm-graph-office-hover-trigger-${id}`);
  await expect(async () => {
    const points = await floor.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const found: Array<{ x: number; y: number }> = [];
      for (let y = box.top + 6; y < box.bottom; y += 12) {
        for (let x = box.left + 6; x < box.right; x += 12) {
          element.dispatchEvent(
            new PointerEvent("pointermove", {
              bubbles: true,
              clientX: x,
              clientY: y,
            }),
          );
          const apart = found.every(
            (point) => Math.hypot(point.x - x, point.y - y) > 30,
          );
          if (element.style.cursor === "pointer" && apart) found.push({ x, y });
        }
      }
      element.dispatchEvent(
        new PointerEvent("pointerout", { bubbles: true, relatedTarget: null }),
      );
      return found;
    });
    for (const point of points) {
      await page.mouse.move(0, 0);
      await page.mouse.move(point.x, point.y);
      if ((await trigger.count()) === 1) break;
    }
    await expect(trigger).toBeAttached({ timeout: 500 });
  }).toPass();
  // A move on the character itself, which opens the card.
  const point = await centreOf(trigger);
  await page.mouse.move(point.x, point.y);
  const supplement = page.getByTestId("comm-graph-office-hover-supplement");
  await expect(supplement).toBeVisible();
  return supplement;
}
