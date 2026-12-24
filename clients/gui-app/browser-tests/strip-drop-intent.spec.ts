import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import {
  centreOf,
  fixture,
  nextFrames,
  type Point,
} from "./support/fixtures.ts";

// Drop intent on both strips, in real Chrome with real mouse input: a task's
// middle half splits at once, its near quarter keeps the dragged tab on that
// side, its far quarter passes it. The zones against real rows are the claims
// only a real pointer on real layout answers. The zones' arithmetic is in
// `strip-drag-model.test.ts`.

test.use({ viewport: { width: 1300, height: 900 } });

const SIDEBAR = `${fixture("side-tab-strip")}?edge=left`;
const TOP_BAR = fixture("tab-recovery");

const stripSchema = z.object({
  items: z.array(z.array(z.string())),
});

/** The tabs store's items, each as its tab ids, as the page holds them. */
async function readStrip(page: Page): Promise<z.infer<typeof stripSchema>> {
  return stripSchema.parse(
    await page.evaluate(`(async () => {
      const { readTabStripLayout } = await import("/src/stores/tabs/store.ts");
      const layout = readTabStripLayout();
      const ids = (item) => item.kind === "tab"
        ? [item.ref.id]
        : [item.left, item.right].flatMap((side) => side.kind === "tab" ? [side.ref.id] : []);
      return { items: layout.items.map(ids) };
    })()`),
  );
}

const rowSchema = z.object({ centre: z.number(), height: z.number() });
const gapSchema = z.object({
  overlay: z.number(),
  before: rowSchema.nullable(),
  after: rowSchema.nullable(),
});

/**
 * The dragged Delta overlay's centre, and the rows drawn just before and just
 * after the gap its tab left, down the strip.
 */
const GAP_REST_FRAMES = 8;

async function readGap(page: Page): Promise<z.infer<typeof gapSchema>> {
  return gapSchema.parse(
    await page.evaluate(`(() => {
      const row = (node) => {
        const box = node.getBoundingClientRect();
        return { centre: box.top + box.height / 2, height: box.height };
      };
      const overlay = document.querySelector('[data-testid="header-tab-drag-overlay"]');
      const frames = [...document.querySelectorAll("[data-strip-item-id]")]
        .sort((a, b) => row(a).centre - row(b).centre);
      const gap = frames.findIndex((n) => n.getAttribute("data-strip-item-id") === "tab:epic:fixture-delta");
      return {
        overlay: row(overlay).centre,
        before: gap > 0 ? row(frames[gap - 1]) : null,
        after: gap >= 0 && gap < frames.length - 1 ? row(frames[gap + 1]) : null,
      };
    })()`),
  );
}

/** The gap once the rows drawn beside it have stopped moving. */
async function restedGap(page: Page): Promise<z.infer<typeof gapSchema>> {
  let gap = await readGap(page);
  let still = 0;
  while (still < GAP_REST_FRAMES) {
    await nextFrames(page, 1);
    const next = await readGap(page);
    still = JSON.stringify(next) === JSON.stringify(gap) ? still + 1 : 0;
    gap = next;
  }
  return gap;
}

/** A real press on `from` and a drag to `to`, which leaves the button down. */
async function dragTo(page: Page, from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
}

test.describe("the vertical strip", () => {
  async function openSidebar(page: Page): Promise<void> {
    await page.goto(SIDEBAR);
    await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
    await nextFrames(page, 4);
  }

  /**
   * Delta, which is below Alpha and the Beta | Gamma pair, dragged up until its
   * centre is `into` px into Alpha's row from its bottom edge.
   */
  async function dragDeltaIntoAlpha(page: Page, into: number): Promise<void> {
    const delta = await centreOf(page.getByTestId("tab-epic-fixture-delta"));
    const alpha = await page
      .getByTestId("tab-epic-fixture-alpha")
      .boundingBox();
    if (alpha === null) throw new Error("no layout");
    await dragTo(page, delta, {
      x: delta.x,
      y: alpha.y + alpha.height - into,
    });
  }

  test("moves a task dropped in another task's near quarter beside it, and does not pair them", async ({
    page,
  }) => {
    await openSidebar(page);

    // Alpha's lower quarter, the side Delta comes from.
    await dragDeltaIntoAlpha(page, 3);
    await expect(page.getByTestId("tab-drop-indicator")).toBeVisible();
    await page.mouse.up();

    // Delta sits after Alpha, and is not paired with it.
    const strip = await readStrip(page);
    expect(strip.items.slice(0, 3)).toEqual([
      ["fixture-alpha"],
      ["fixture-delta"],
      ["fixture-beta", "fixture-gamma"],
    ]);
  });

  test("shows the split at once over another task's middle, and splits on the drop", async ({
    page,
  }) => {
    await openSidebar(page);

    const alpha = await page
      .getByTestId("tab-epic-fixture-alpha")
      .boundingBox();
    if (alpha === null) throw new Error("no layout");
    await dragDeltaIntoAlpha(page, alpha.height / 2 - 4);
    // On the first painted frames, with no pause for it.
    await nextFrames(page, 2);
    expect(await page.getByTestId("side-tab-pair-preview").isVisible()).toBe(
      true,
    );
    await page.mouse.up();

    const strip = await readStrip(page);
    expect(strip.items[0]).toEqual(["fixture-alpha", "fixture-delta"]);
  });

  test("passes a row at its far quarter as it is drawn, for a task dragged down through the rows and back", async ({
    page,
  }) => {
    await openSidebar(page);
    await page.evaluate(`(async () => {
      const { useTabsStore } = await import("/src/stores/tabs/store.ts");
      useTabsStore.getState().moveRef({ kind: "epic", id: "fixture-delta" }, 0);
    })()`);
    await nextFrames(page, 4);
    const delta = await centreOf(page.getByTestId("tab-epic-fixture-delta"));
    const alpha = await centreOf(page.getByTestId("tab-epic-fixture-alpha"));
    const bottom = alpha.y + 130;
    // The overlay stays inside the lane it is dragged in, the task list's
    // category: its centre stops half a row above the lane's last row's
    // bottom, which this sweep passes.
    const laneEnd = await page.evaluate(() => {
      const lane = document
        .querySelector('[data-testid="tab-epic-fixture-delta"]')
        ?.closest("[data-strip-lane]")
        ?.getAttribute("data-strip-lane");
      const rows = [
        ...document.querySelectorAll(`[data-strip-lane="${lane ?? ""}"]`),
      ];
      return Math.max(...rows.map((row) => row.getBoundingClientRect().bottom));
    });
    const rowHeight = (
      await page.getByTestId("tab-epic-fixture-delta").boundingBox()
    )?.height;
    if (rowHeight === undefined) throw new Error("no layout");
    const lowest = laneEnd - rowHeight / 2;
    expect(lowest, "the sweep has to reach the lane's end").toBeLessThan(
      bottom,
    );
    const down = Array.from(
      { length: Math.floor((bottom - delta.y) / 10) },
      (_, i) => delta.y + 10 * (i + 1),
    );
    const sweep = [...down, ...down.toReversed().slice(1), delta.y];

    await page.mouse.move(delta.x, delta.y);
    await page.mouse.down();
    for (const y of sweep) {
      await page.mouse.move(delta.x, y, { steps: 2 });
      // A row is passed once the dragged centre reaches its far quarter where
      // it is drawn, and not before: at rest the overlay never reaches past
      // the near three quarters of the rows drawn either side of its gap, in
      // both directions.
      const { overlay, before, after } = await restedGap(page);
      expect(overlay).toBeCloseTo(Math.min(y, lowest), 0);
      if (before !== null) {
        expect(overlay).toBeGreaterThanOrEqual(
          before.centre - before.height / 4 - 1,
        );
      }
      if (after !== null) {
        expect(overlay).toBeLessThanOrEqual(
          after.centre + after.height / 4 + 1,
        );
      }
    }
    await page.mouse.up();
  });

  test("moves a task dropped on the upper edge of a task further down to just before it", async ({
    page,
  }) => {
    await openSidebar(page);
    const alpha = await centreOf(page.getByTestId("tab-epic-fixture-alpha"));
    const epsilon = await centreOf(
      page.getByTestId("tab-epic-fixture-epsilon"),
    );

    // Alpha, the first task, down to Epsilon's upper edge.
    await dragTo(page, alpha, { x: alpha.x, y: epsilon.y - 12 });
    await page.mouse.up();

    const strip = await readStrip(page);
    const order = strip.items.map((item) => item[0]);
    expect(order.indexOf("fixture-alpha")).toBe(
      order.indexOf("fixture-epsilon") - 1,
    );
  });
});

test.describe("the Activity view", () => {
  test("puts a task dropped between two tasks of its section between them in the strip's order", async ({
    page,
  }) => {
    await page.goto(`${fixture("side-tab-strip")}?edge=left&scene=sections`);
    await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
    await nextFrames(page, 4);
    // Idle holds the Layout and Launch tasks, then React.
    const layout = await centreOf(page.getByTestId("tab-epic-fixture-layout"));
    const launch = await centreOf(page.getByTestId("tab-epic-fixture-launch"));
    const react = await centreOf(page.getByTestId("tab-epic-fixture-react"));

    await dragTo(page, react, {
      x: react.x,
      y: Math.round((layout.y + launch.y) / 2),
    });
    await page.mouse.up();

    const strip = await readStrip(page);
    const order = strip.items.map((item) => item[0]);
    expect(order.indexOf("fixture-react")).toBe(
      order.indexOf("fixture-launch") - 1,
    );
  });
});

test.describe("the top bar", () => {
  async function bridge(
    page: Page,
    method: string,
    args: ReadonlyArray<unknown>,
  ): Promise<unknown> {
    return page.evaluate(
      async (call: {
        readonly method: string;
        readonly args: ReadonlyArray<unknown>;
      }): Promise<unknown> => {
        const target: unknown = Reflect.get(window, "__traycerTabRecovery");
        const operation: unknown =
          typeof target === "object" && target !== null
            ? Reflect.get(target, call.method)
            : undefined;
        if (typeof operation !== "function")
          throw new Error(`the tab recovery bridge has no ${call.method}`);
        const result: unknown = await Reflect.apply(operation, target, [
          ...call.args,
        ]);
        return result;
      },
      { method, args },
    );
  }

  /** Four tasks; returns their tab ids. */
  async function openTopBar(page: Page): Promise<string[]> {
    await page.goto(TOP_BAR);
    await page.waitForFunction(
      () => Reflect.get(window, "__traycerTabRecovery") !== undefined,
    );
    await bridge(page, "reset", []);
    const tabIds: string[] = [];
    for (let number = 1; number <= 4; number += 1) {
      tabIds.push(
        z.string().parse(await bridge(page, "createTask", [`Task ${number}`])),
      );
    }
    await nextFrames(page, 4);
    return tabIds;
  }

  /**
   * The third task, dragged left until its centre is `into` px into the
   * second from the second's right edge.
   */
  async function dragThirdOverSecond(
    page: Page,
    tabIds: ReadonlyArray<string>,
    into: number,
  ): Promise<void> {
    const third = await centreOf(page.getByTestId(`tab-epic-${tabIds[2]}`));
    const second = await page
      .getByTestId(`tab-epic-${tabIds[1]}`)
      .boundingBox();
    if (second === null) throw new Error("no layout");
    await dragTo(page, third, {
      x: second.x + second.width - into,
      y: third.y,
    });
  }

  test("keeps a task in its place when it is dropped in the near quarter of the task before it, drawing no line and not pairing them", async ({
    page,
  }) => {
    const tabIds = await openTopBar(page);

    await dragThirdOverSecond(page, tabIds, 6);
    await nextFrames(page, 10);
    await expect(page.getByTestId("tab-drop-indicator")).toHaveCount(0);
    await page.mouse.up();

    const strip = await readStrip(page);
    expect(strip.items).toEqual(tabIds.map((id) => [id]));
  });

  test("shows the split at once over another task's middle, and splits on the drop", async ({
    page,
  }) => {
    const tabIds = await openTopBar(page);
    const second = await page
      .getByTestId(`tab-epic-${tabIds[1]}`)
      .boundingBox();
    if (second === null) throw new Error("no layout");

    await dragThirdOverSecond(page, tabIds, second.width / 2 - 20);
    // On the first painted frames, with no pause for it, naming the dragged
    // task in the half it will take.
    await nextFrames(page, 2);
    const preview = page.locator('[data-testid^="tab-strip-pair-preview-"]');
    expect(await preview.isVisible()).toBe(true);
    expect(await preview.textContent()).toBe("Task 3");
    await page.mouse.up();

    const strip = await readStrip(page);
    expect(strip.items[1]).toEqual([tabIds[1], tabIds[2]]);
  });

  test("moves a task dropped over another's leading part to just before it", async ({
    page,
  }) => {
    const tabIds = await openTopBar(page);
    await nextFrames(page, 4);
    const third = await centreOf(page.getByTestId(`tab-epic-${tabIds[2]}`));
    const second = await page
      .getByTestId(`tab-epic-${tabIds[1]}`)
      .boundingBox();
    if (second === null) throw new Error("no layout");

    // Left until the third's centre is over the second's leading part.
    await dragTo(page, third, {
      x: second.x + second.width * 0.15,
      y: third.y,
    });
    await expect(
      page
        .getByTestId(`tab-epic-${tabIds[1]}`)
        .getByTestId("tab-drop-indicator"),
    ).toHaveAttribute("data-side", "left");
    await page.mouse.up();

    const strip = await readStrip(page);
    expect(strip.items.map((item) => item[0])).toEqual([
      tabIds[0],
      tabIds[2],
      tabIds[1],
      tabIds[3],
    ]);
  });
});
