import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The real task list shows its meter, needs-you ping and failure ping on one
// row. Chrome checks their layout and dark-theme status colors.
const SHOTS_DIR = process.env.TASK_LIST_ROW_MARKS_SHOTS_DIR;
const ROWS = [
  "turn",
  "background",
  "both",
  "many",
  "needs",
  "failed",
  "meter",
  "everything",
  "quiet",
] as const;
type RowId = (typeof ROWS)[number];

const MARKS: Readonly<Record<RowId, ReadonlyArray<string>>> = {
  turn: ["meter"],
  background: ["meter"],
  both: ["meter"],
  many: ["meter"],
  needs: ["needs-you"],
  failed: ["failed"],
  meter: ["meter", "needs-you"],
  everything: ["meter", "needs-you", "failed"],
  quiet: [],
};
const PIPS: Readonly<Record<RowId, ReadonlyArray<string>>> = {
  turn: ["turn"],
  background: ["background"],
  both: ["turn", "background", "background"],
  many: ["turn", "turn", "turn", "background"],
  needs: [],
  failed: [],
  meter: ["turn"],
  everything: ["turn", "turn", "background"],
  quiet: [],
};

interface Form {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly list: number;
}

const DESKTOP: Form = { name: "1280", width: 1280, height: 800, list: 256 };
const DEFAULT: Form = {
  name: "1280-240",
  width: 1280,
  height: 800,
  list: 240,
};
const FORMS: ReadonlyArray<Form> = [
  DESKTOP,
  { name: "192", width: 1280, height: 800, list: 192 },
];

async function openList(page: Page, form: Form, query: string): Promise<void> {
  await page.goto(`${fixture("side-tab-strip")}?edge=left&tasks=marks${query}`);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await page.evaluate(
    `window.__sideTabStripProbe.setWidth(${String(form.list)})`,
  );
  await expect(page.getByTestId("tab-epic-fixture-quiet")).toBeVisible();
  await page.mouse.move(1, form.height - 10);
  await nextFrames(page, 6);
}

function rowOf(page: Page, id: RowId): Locator {
  return page.locator("[data-task-list-row]").filter({
    has: page.getByTestId(`tab-epic-fixture-${id}`),
  });
}

interface Reading {
  readonly parts: ReadonlyArray<string>;
  readonly pips: ReadonlyArray<string>;
  readonly more: string | null;
  readonly clipped: ReadonlyArray<string>;
  readonly markBoxCut: boolean;
  readonly nameWidth: number;
  readonly nameRight: number;
  readonly marksLeft: number | null;
  readonly markRight: number | null;
}

function read(row: Locator): Promise<Reading> {
  return row.evaluate((rowElement) => {
    function drawn(root: Element, selector: string): HTMLElement[] {
      return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
        (part) => part.closest("[inert]") === null,
      );
    }
    function outside(box: DOMRect, bound: DOMRect): boolean {
      return box.left < bound.left - 0.5 || box.right > bound.right + 0.5;
    }
    function clippedPing(
      box: DOMRect,
      marksBox: DOMRect | null,
      rowBox: DOMRect,
    ): boolean {
      return (
        marksBox === null || outside(box, marksBox) || outside(box, rowBox)
      );
    }
    function collectMarks(
      marks: HTMLElement | null,
      meter: HTMLElement | null,
      rowBox: DOMRect,
    ): { parts: string[]; clipped: string[]; markRight: number | null } {
      const marksBox = marks?.getBoundingClientRect() ?? null;
      const descriptors = [
        ["meter", meter],
        [
          "needs-you",
          marks?.querySelector<HTMLElement>(
            '[data-testid="task-row-needs-you-ping"]',
          ) ?? null,
        ],
        [
          "failed",
          marks?.querySelector<HTMLElement>(
            '[data-testid="task-row-failed-ping"]',
          ) ?? null,
        ],
      ] as const;
      const found: Array<{ name: string; left: number; right: number }> = [];
      const clipped: string[] = [];
      for (const [label, part] of descriptors) {
        if (part === null || part.closest("[inert]") !== null) continue;
        const box = part.getBoundingClientRect();
        found.push({ name: label, left: box.left, right: box.right });
        if (label !== "meter" && clippedPing(box, marksBox, rowBox)) {
          clipped.push(label);
        }
      }
      found.sort((a, b) => a.left - b.left);
      return {
        parts: found.map((part) => part.name),
        clipped,
        markRight:
          found.length === 0
            ? null
            : Math.max(...found.map((part) => part.right)),
      };
    }
    const marks = rowElement.querySelector<HTMLElement>(
      '[data-testid="task-row-marks"]',
    );
    const meter = rowElement.querySelector<HTMLElement>(
      '[data-testid="side-tab-meter"]',
    );
    const name = rowElement.querySelector<HTMLElement>(
      '[data-testid="task-list-row-name"]',
    );
    const rowBox = rowElement.getBoundingClientRect();
    const nameBox = name?.getBoundingClientRect();
    const base = {
      nameWidth: nameBox?.width ?? 0,
      nameRight: nameBox?.right ?? 0,
      marksLeft: marks?.getBoundingClientRect().left ?? null,
    };
    const collected = collectMarks(marks, meter, rowBox);
    return {
      ...base,
      parts: collected.parts,
      markRight: collected.markRight,
      pips: drawn(rowElement, "[data-pip]").map(
        (pip) => pip.getAttribute("data-pip") ?? "",
      ),
      more:
        drawn(rowElement, '[data-testid="side-tab-meter-more"]')[0]
          ?.textContent ?? null,
      clipped: collected.clipped,
      markBoxCut: marks !== null && marks.scrollWidth > marks.clientWidth + 1,
    };
  });
}

function hasPing(id: RowId): boolean {
  return MARKS[id].some((mark) => mark !== "meter");
}

for (const form of FORMS) {
  test.describe(`task rows' marks at ${form.name}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      deviceScaleFactor: 1,
    });

    test.beforeEach(async ({ page }) => {
      await openList(page, form, "");
    });

    test("each row holds its marks in order, with its dots, and nothing is clipped", async ({
      page,
    }) => {
      for (const id of ROWS) {
        const reading = await read(rowOf(page, id));
        expect.soft(reading.parts, `${id}: its marks`).toEqual(MARKS[id]);
        expect.soft(reading.pips, `${id}: its dots`).toEqual(PIPS[id]);
        expect
          .soft(reading.clipped, `${id}: parts outside the row`)
          .toEqual([]);
        expect.soft(reading.markBoxCut, `${id}: the marks cut`).toBe(false);
        if (MARKS[id].length > 0) {
          expect
            .soft(reading.nameWidth, `${id}: name remains visible`)
            .toBeGreaterThan(0);
        }
      }
      expect((await read(rowOf(page, "many"))).more).toBe("+2");
    });

    test("a marked row keeps its name beside its pings", async ({ page }) => {
      for (const id of ROWS.filter(hasPing)) {
        const reading = await read(rowOf(page, id));
        expect.soft(reading.nameWidth, `${id}: name width`).toBeGreaterThan(0);
        expect
          .soft(reading.marksLeft ?? 0, `${id}: marks start after the name`)
          .toBeGreaterThanOrEqual(reading.nameRight - 0.5);
      }
    });

    test("the marks never overlap the name", async ({ page }) => {
      for (const id of ROWS) {
        const reading = await read(rowOf(page, id));
        if (reading.marksLeft === null) continue;
        expect
          .soft(
            reading.marksLeft,
            `${id}: marks start at ${String(reading.marksLeft)}, name ends at ${String(reading.nameRight)}`,
          )
          .toBeGreaterThanOrEqual(reading.nameRight - 0.5);
      }
    });
  });
}

interface PeopleReading {
  readonly drawn: boolean;
  readonly iconLeft: number;
  readonly iconRight: number;
  readonly textRight: number;
  readonly nameRight: number;
  readonly rowLeft: number;
  readonly rowRight: number;
  readonly marksLeft: number | null;
}

function readPeople(row: Locator): Promise<PeopleReading> {
  return row.evaluate((rowElement) => {
    const box = (selector: string): DOMRect | null =>
      rowElement.querySelector(selector)?.getBoundingClientRect() ?? null;
    const icon = box('[data-testid="task-list-row-people"]');
    const name = box('[data-testid="task-list-row-name"]');
    const text = box(
      '[data-testid="task-list-row-name"] .header-tab-title-text',
    );
    const marks = box('[data-testid="task-row-marks"]');
    const rowBox = rowElement.getBoundingClientRect();
    return {
      drawn: icon !== null,
      iconLeft: icon?.left ?? 0,
      iconRight: icon?.right ?? 0,
      textRight: text?.right ?? 0,
      nameRight: name?.right ?? 0,
      rowLeft: rowBox.left,
      rowRight: rowBox.right,
      marksLeft: marks?.left ?? null,
    };
  });
}

for (const form of FORMS) {
  test.describe(`task rows beside the people icon at ${form.name}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      deviceScaleFactor: 1,
    });

    test.beforeEach(async ({ page }) => {
      await openList(page, form, "&viewer=1");
      await expect(
        rowOf(page, "quiet").getByTestId("task-list-row-people"),
      ).toBeVisible();
    });

    test("every row keeps its marks inside it and its icon whole, after the name and clear of the marks", async ({
      page,
    }) => {
      for (const id of ROWS) {
        const row = rowOf(page, id);
        const reading = await read(row);
        expect.soft(reading.parts, `${id}: its marks`).toEqual(MARKS[id]);
        expect
          .soft(reading.clipped, `${id}: parts outside the row`)
          .toEqual([]);
        expect.soft(reading.markBoxCut, `${id}: the marks cut`).toBe(false);
        const people = await readPeople(row);
        expect.soft(people.drawn, `${id}: the people icon`).toBe(true);
        expect
          .soft(people.iconLeft, `${id}: icon's left edge in the row`)
          .toBeGreaterThanOrEqual(people.rowLeft - 0.5);
        expect
          .soft(people.iconRight, `${id}: icon's right edge in the row`)
          .toBeLessThanOrEqual(people.rowRight + 0.5);
        expect
          .soft(people.iconRight, `${id}: icon inside the name box`)
          .toBeLessThanOrEqual(people.nameRight + 0.5);
        expect
          .soft(people.textRight, `${id}: name text ends before the icon`)
          .toBeLessThanOrEqual(people.iconLeft + 0.5);
        if (people.marksLeft !== null) {
          expect
            .soft(people.iconRight, `${id}: icon ends before the marks`)
            .toBeLessThanOrEqual(people.marksLeft + 0.5);
        }
      }
    });

    test("the selected row with all three marks keeps its meter and pings beside the icon and panel toggle", async ({
      page,
    }) => {
      // The task list's drawer form (not mounted in production) offers the
      // selected task's panel toggle beside the row while preserving its people mark.
      await openList(page, form, "&viewer=1&drawer=1");
      const row = rowOf(page, "everything");
      const reading = await read(row);
      expect(reading.parts).toEqual(MARKS.everything);
      expect(reading.pips).toEqual(PIPS.everything);
      expect(reading.clipped.filter((mark) => mark !== "meter")).toEqual([]);
      if (form.list !== 192) expect(reading.markBoxCut).toBe(false);
      await expect(row.getByTestId("task-row-needs-you-ping")).toBeVisible();
      await expect(row.getByTestId("task-row-failed-ping")).toBeVisible();
      const rowBox = await row.boundingBox();
      expect(rowBox).not.toBeNull();
      for (const testId of [
        "task-row-needs-you-ping",
        "task-row-failed-ping",
      ]) {
        const pingBox = await row.getByTestId(testId).boundingBox();
        expect(pingBox).not.toBeNull();
        if (pingBox !== null && rowBox !== null) {
          expect(pingBox.x).toBeGreaterThanOrEqual(rowBox.x - 0.5);
          expect(pingBox.x + pingBox.width).toBeLessThanOrEqual(
            rowBox.x + rowBox.width + 0.5,
          );
        }
      }
      const people = await readPeople(row);
      expect(people.drawn).toBe(true);
      const toggleBox = await row
        .getByTestId("task-row-panel-toggle")
        .boundingBox();
      expect(reading.markRight).not.toBeNull();
      expect(toggleBox).not.toBeNull();
      if (reading.markRight !== null && toggleBox !== null) {
        expect(reading.markRight).toBeLessThanOrEqual(toggleBox.x + 0.5);
      }
      expect(people.iconRight).toBeLessThanOrEqual(
        reading.marksLeft ?? people.iconRight,
      );
    });
  });
}

for (const form of [DESKTOP, DEFAULT]) {
  test.describe(`task rows in dark at ${form.name}`, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
      deviceScaleFactor: 1,
    });

    test("the list of every combination is drawn dark with status colors on its pings", async ({
      page,
    }, testInfo) => {
      await openList(page, form, "&theme=dark");
      expect(
        await page.evaluate(() =>
          document.documentElement.classList.contains("dark"),
        ),
        "the page is drawn dark",
      ).toBe(true);

      for (const id of ROWS) await expect(rowOf(page, id)).toBeVisible();
      const colors = await rowOf(page, "everything").evaluate((row) => {
        const paintFor = (
          token: string,
          property: "backgroundColor" | "color",
        ) => {
          const probe = document.createElement("span");
          probe.style[property] = `var(${token})`;
          document.body.append(probe);
          const value = getComputedStyle(probe)[property];
          probe.remove();
          return value;
        };
        const numeric = (testId: string): HTMLElement | null =>
          row.querySelector<HTMLElement>(
            `[data-testid="${testId}"] [aria-hidden]`,
          );
        const needs = numeric("task-row-needs-you-ping");
        const failed = numeric("task-row-failed-ping");
        return {
          needsBackground: needs
            ? getComputedStyle(needs).backgroundColor
            : null,
          needsColor: needs ? getComputedStyle(needs).color : null,
          failedBackground: failed
            ? getComputedStyle(failed).backgroundColor
            : null,
          failedColor: failed ? getComputedStyle(failed).color : null,
          warning: paintFor("--warning", "backgroundColor"),
          destructive: paintFor("--destructive", "backgroundColor"),
          destructiveForeground: paintFor("--destructive-foreground", "color"),
        };
      });
      expect(colors.needsBackground).toBe(colors.warning);
      expect(colors.needsColor).toBe("rgb(0, 0, 0)");
      expect(colors.failedBackground).toBe(colors.destructive);
      expect(colors.failedColor).toBe(colors.destructiveForeground);

      const shot = await page.screenshot();
      await testInfo.attach(`task-rows-dark-${form.name}`, {
        body: shot,
        contentType: "image/png",
      });
      if (SHOTS_DIR !== undefined) {
        await mkdir(SHOTS_DIR, { recursive: true });
        await writeFile(
          path.join(SHOTS_DIR, `task-rows-dark-${form.name}.png`),
          shot,
        );
      }
    });
  });
}

test("the task list's drawer form describes pings without adding meter words", async ({
  page,
}) => {
  const form: Form = { name: "192", width: 1280, height: 800, list: 192 };
  await page.setViewportSize({ width: form.width, height: form.height });
  await openList(page, form, "&viewer=1&drawer=1");
  const row = rowOf(page, "everything");
  await expect(row.getByTestId("task-row-needs-you-ping")).toBeVisible();
  await expect(row.getByTestId("task-row-failed-ping")).toBeVisible();
  await expect(row.getByTestId("task-row-panel-toggle")).toBeVisible();
  const opener = row.getByTestId("task-list-row-card-opener");
  const describedBy = await opener.getAttribute("aria-describedby");
  expect(describedBy).not.toBeNull();
  if (describedBy !== null) {
    const description = page.locator(`[id="${describedBy}"]`);
    await expect(description).toContainText("1 needs you");
    await expect(description).toContainText("Failed");
    await expect(description).not.toContainText("running");
  }
});

interface TightRowOptions {
  readonly factory: boolean;
  readonly toggle: boolean;
  readonly fontSize: 18 | 20;
  readonly many: boolean;
}

async function openTightRow(
  page: Page,
  options: TightRowOptions,
): Promise<Locator> {
  await page.setViewportSize({ width: 740, height: 800 });
  const query = `&names=1&viewer=1${options.factory ? "&factory=fixture-everything" : ""}`;
  await page.goto(`${fixture("side-tab-strip")}?edge=left&tasks=marks${query}`);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await page.evaluate(`(async () => {
    const options = ${JSON.stringify(options)};
    document.documentElement.style.fontSize = options.fontSize + "px";
    window.__sideTabStripProbe.setWidth(192);
    if (options.toggle) {
      const { useEpicCanvasStore } = await import("/src/stores/epics/canvas/store.ts");
      useEpicCanvasStore.setState({ activeTabId: "fixture-everything" });
    }
    if (options.many) {
      const { __setAgentActivityStateForTests } = await import("/src/stores/agent-activity-store.ts");
      const agents = Array.from({ length: 15 }, (_, index) => "agent-" + index);
      __setAgentActivityStateForTests(
        { "fixture-everything": { working: agents, turn: agents } },
        "local",
        "connected",
      );
      const { useCloudNotificationsStore } = await import("/src/stores/notifications/cloud-notifications-store.ts");
      const store = useCloudNotificationsStore.getState();
      const target = Object.values(store.rows).find((row) =>
        row?.entry.epicId === "fixture-everything" &&
        row.entry.kind === "approval.requested",
      );
      if (target === undefined || target.entry.kind !== "approval.requested") {
        throw new Error("the mark fixture's approval row is missing");
      }
      const source = target.entry;
      const rows = Array.from({ length: 12 }, (_, index) => {
        const chatId = "fixture-everything-chat-" + index;
        const entryId = "fixture-everything-approval-" + index;
        return {
          ...target,
          entryId,
          coalesceKey: "approval.requested:" + chatId,
          entry: {
            ...source,
            id: entryId,
            sourceRef: entryId,
            chatId,
            payload: { ...source.payload, chatId, approvalId: entryId },
          },
        };
      });
      store.applySnapshot({
        rows,
        summary: { totalCount: 12, unreadCount: 12, attentionCount: 12 },
        version: 2,
      });
    }
  })()`);
  const row = rowOf(page, "everything");
  await expect(row.getByRole("tab")).toBeVisible();
  await nextFrames(page, 6);
  return row;
}

async function expectPillsInsideFrame(
  row: Locator,
  toggle: Locator | null,
  expectedNeedsCount: string,
): Promise<void> {
  const marks = row.getByTestId("task-row-marks");
  const marksBox = await marks.boundingBox();
  const frameBox = await row.getByRole("tab").boundingBox();
  expect(marksBox).not.toBeNull();
  expect(frameBox).not.toBeNull();
  if (marksBox === null || frameBox === null) return;

  const pills = [
    { id: "task-row-needs-you-ping", count: expectedNeedsCount },
    { id: "task-row-failed-ping", count: "1" },
  ];
  for (const pill of pills) {
    const node = row.getByTestId(pill.id);
    await expect(node).toBeVisible();
    const box = await node.boundingBox();
    expect(box).not.toBeNull();
    await expect(node.locator("[aria-hidden]")).toHaveText(
      pill.id === "task-row-needs-you-ping" && expectedNeedsCount === "12"
        ? "9+"
        : pill.count,
    );
    if (box !== null) {
      for (const [label, bound] of [
        ["marks", marksBox],
        ["tab frame", frameBox],
      ] as const) {
        expect(
          box.x,
          `${pill.id}: left inside ${label}`,
        ).toBeGreaterThanOrEqual(bound.x - 0.5);
        expect(
          box.x + box.width,
          `${pill.id}: right inside ${label}`,
        ).toBeLessThanOrEqual(bound.x + bound.width + 0.5);
        expect(box.y, `${pill.id}: top inside ${label}`).toBeGreaterThanOrEqual(
          bound.y - 0.5,
        );
        expect(
          box.y + box.height,
          `${pill.id}: bottom inside ${label}`,
        ).toBeLessThanOrEqual(bound.y + bound.height + 0.5);
      }
      if (toggle !== null) {
        const toggleBox = await toggle.boundingBox();
        expect(toggleBox).not.toBeNull();
        if (toggleBox !== null) {
          expect(box.x + box.width).toBeLessThanOrEqual(toggleBox.x + 0.5);
        }
      }
    }
  }
}

for (const factory of [false, true]) {
  for (const toggle of [false, true]) {
    test(`keeps the ${factory ? "factory" : "ordinary"} row's pills inside both frames at 20px${toggle ? " beside the panel toggle" : " without a panel toggle"}`, async ({
      page,
    }) => {
      const row = await openTightRow(page, {
        factory,
        toggle,
        fontSize: 20,
        many: false,
      });
      const panelToggle = toggle
        ? row.getByTestId("task-row-panel-toggle")
        : null;
      if (panelToggle !== null) await expect(panelToggle).toBeVisible();
      await expectPillsInsideFrame(row, panelToggle, "1");
      const name = await row.evaluate((rowElement) => {
        const box = rowElement.querySelector<HTMLElement>(
          '[data-testid="task-list-row-name"]',
        );
        const text = rowElement.querySelector<HTMLElement>(
          "[data-task-row-name-text]",
        );
        const frame = rowElement.querySelector<HTMLElement>('[role="tab"]');
        if (box === null || text === null || frame === null) {
          return { visible: 0, floor: Number.POSITIVE_INFINITY };
        }
        const range = document.createRange();
        range.selectNodeContents(text);
        const textBox = range.getBoundingClientRect();
        const nameBox = box.getBoundingClientRect();
        const frameStyle = getComputedStyle(frame);
        const frameContent =
          frame.clientWidth -
          Number.parseFloat(frameStyle.paddingLeft) -
          Number.parseFloat(frameStyle.paddingRight);
        const rem = Number.parseFloat(
          getComputedStyle(document.documentElement).fontSize,
        );
        return {
          visible: Math.max(
            0,
            Math.min(textBox.right, nameBox.right) -
              Math.max(textBox.left, nameBox.left),
          ),
          // The name's floor: 4rem, or 30% of a narrow row.
          floor: Math.min(4 * rem, 0.3 * frameContent),
        };
      });
      // An ordinary row's pills fit beside the floor, so its text keeps all
      // of it; a factory badge's row narrows the name below it instead.
      if (!factory) {
        expect(name.visible).toBeGreaterThanOrEqual(name.floor - 0.5);
      }
    });
  }
}

test("keeps a 9+ needs-you pill whole with 15 agents at 18px", async ({
  page,
}) => {
  const row = await openTightRow(page, {
    factory: false,
    toggle: true,
    fontSize: 18,
    many: true,
  });
  const toggle = row.getByTestId("task-row-panel-toggle");
  await expect(toggle).toBeVisible();
  await expectPillsInsideFrame(row, toggle, "12");
});

test("keeps the factory row's close inside the tab frame and before the panel toggle on hover", async ({
  page,
}) => {
  const row = await openTightRow(page, {
    factory: true,
    toggle: true,
    fontSize: 20,
    many: false,
  });
  const frameBox = await row.getByRole("tab").boundingBox();
  const toggleBox = await row
    .getByTestId("task-row-panel-toggle")
    .boundingBox();
  expect(frameBox).not.toBeNull();
  expect(toggleBox).not.toBeNull();
  await row.hover();
  const close = row.getByTestId("tab-close-epic-fixture-everything");
  await expect(close).toBeVisible();
  const closeBox = await close.boundingBox();
  expect(closeBox).not.toBeNull();
  if (closeBox !== null && frameBox !== null && toggleBox !== null) {
    expect(closeBox.x).toBeGreaterThanOrEqual(frameBox.x - 0.5);
    expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(
      frameBox.x + frameBox.width + 0.5,
    );
    expect(closeBox.x + closeBox.width).toBeLessThanOrEqual(toggleBox.x + 0.5);
  }
});
