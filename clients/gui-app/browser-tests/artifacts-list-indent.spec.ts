import { expect, test, type Page } from "@playwright/test";
import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __artifactsIndentProbe?: {
      readonly ready: true;
      readonly removeLastChild: () => void;
      readonly addChild: () => void;
      readonly setPendingRootCreate: (name: string | null) => void;
    };
  }
}

const PAGE = fixture("artifacts-list-indent");
const PARENT_ID = "art-release-plan";
const SIBLING_ID = "art-auth-flow";
const CHILD_ID = "art-rollback-steps";

interface RowGeometry {
  readonly id: string;
  readonly hasSpacer: boolean;
  readonly hasChevron: boolean;
  readonly markerLeft: number;
  readonly markerRight: number;
  readonly iconLeft: number;
  readonly innerGap: number;
}

interface SidebarGeometry {
  readonly botMascotLeft: number;
  readonly depthZeroRows: ReadonlyArray<RowGeometry>;
  readonly childRow: RowGeometry | null;
  readonly hasGuideLine: boolean;
}

async function openFixture(
  page: Page,
  mode: "flat" | "nested",
  theme: "dark" | "light",
): Promise<void> {
  await page.setViewportSize({ width: 960, height: 760 });
  await page.goto(`${PAGE}?mode=${mode}&theme=${theme}`);
  await page.waitForFunction("window.__artifactsIndentProbe?.ready === true");
  await expect(page.getByTestId("task-panel-bot-row").first()).toBeVisible();
  await expect(
    page.getByTestId(`epic-sidebar-item-${PARENT_ID}`),
  ).toBeVisible();
  await nextFrames(page, 4);
}

function measureSidebarGeometry(page: Page): Promise<SidebarGeometry> {
  return page.evaluate(() => {
    const isSpacer = (element: Element | null): boolean =>
      element !== null &&
      element.tagName === "SPAN" &&
      element.getAttribute("aria-hidden") === "true" &&
      element.childElementCount === 0 &&
      element.classList.contains("size-3");

    const isChevron = (element: Element | null): boolean =>
      element !== null &&
      element.tagName === "SPAN" &&
      element.getAttribute("aria-hidden") === "true" &&
      element.querySelector("svg") !== null &&
      element.classList.contains("size-3");

    const measureRow = (row: HTMLElement): RowGeometry => {
      const id = row.getAttribute("data-sidebar-node-id") ?? "";
      const first = row.firstElementChild;
      const hasSpacer = isSpacer(first);
      const hasChevron = isChevron(first);
      const contentSpan =
        hasSpacer || hasChevron ? row.children.item(1) : row.children.item(0);
      if (!(contentSpan instanceof HTMLElement)) {
        throw new Error(`missing content span for ${id}`);
      }
      const marker = contentSpan.children.item(0);
      const icon = contentSpan.querySelector("svg");
      if (!(marker instanceof Element) || !(icon instanceof Element)) {
        throw new Error(`missing marker or icon for ${id}`);
      }
      const markerRect = marker.getBoundingClientRect();
      const iconRect = icon.getBoundingClientRect();
      const innerGap = Number.parseFloat(
        window.getComputedStyle(contentSpan).columnGap || "0",
      );
      return {
        id,
        hasSpacer,
        hasChevron,
        markerLeft: markerRect.left,
        markerRight: markerRect.right,
        iconLeft: iconRect.left,
        innerGap,
      };
    };

    const botRow = document.querySelector<HTMLElement>(
      '[data-testid="task-panel-bot-row"]',
    );
    const botMascot = botRow?.firstElementChild ?? null;
    if (!(botMascot instanceof Element)) {
      throw new Error("missing bot row mascot");
    }

    const tree = document.querySelector<HTMLElement>(
      'ul[role="tree"][aria-label="Task artifacts tree"]',
    );
    if (tree === null) {
      throw new Error("missing Task artifacts tree");
    }

    const depthZeroRows: RowGeometry[] = [];
    for (const item of Array.from(tree.children)) {
      if (item.tagName !== "LI") continue;
      const row = item.querySelector<HTMLElement>(
        ':scope > div > [data-testid^="epic-sidebar-item-"]',
      );
      if (row !== null) depthZeroRows.push(measureRow(row));
    }

    const childButton = tree.querySelector<HTMLElement>(
      'ul[role="group"] [data-testid^="epic-sidebar-item-"]',
    );
    const guideLine = tree.querySelector(
      'ul[role="group"] > span.pointer-events-none.absolute.w-px',
    );

    return {
      botMascotLeft: botMascot.getBoundingClientRect().left,
      depthZeroRows,
      childRow: childButton === null ? null : measureRow(childButton),
      hasGuideLine: guideLine !== null,
    };
  });
}

test("shots: flat and nested sidebar column (dark and light)", async ({
  page,
}, testInfo) => {
  await openFixture(page, "flat", "dark");
  await page
    .getByTestId("epic-sidebar-column")
    .screenshot({ path: testInfo.outputPath("flat-dark.png") });

  await openFixture(page, "flat", "light");
  await page
    .getByTestId("epic-sidebar-column")
    .screenshot({ path: testInfo.outputPath("flat-light.png") });

  await openFixture(page, "nested", "dark");
  await page
    .getByTestId("epic-sidebar-column")
    .screenshot({ path: testInfo.outputPath("nested-dark.png") });

  await openFixture(page, "nested", "light");
  await page
    .getByTestId("epic-sidebar-column")
    .screenshot({ path: testInfo.outputPath("nested-light.png") });
});

test("flat list omits chevron spacers and aligns unread marker with Bots rows", async ({
  page,
}) => {
  await openFixture(page, "flat", "dark");
  const flat = await measureSidebarGeometry(page);

  expect(flat.depthZeroRows.length).toBeGreaterThanOrEqual(6);
  for (const row of flat.depthZeroRows) {
    expect(row.hasSpacer).toBe(false);
    expect(row.hasChevron).toBe(false);
    expect(Math.abs(row.markerLeft - flat.botMascotLeft)).toBeLessThanOrEqual(
      3,
    );
    expect(
      Math.abs(row.iconLeft - (row.markerRight + row.innerGap)),
    ).toBeLessThanOrEqual(1);
  }

  // Compare against nested mode to confirm the icon column shifted left by the
  // chevron slot (~12-15 px).
  await openFixture(page, "nested", "dark");
  const nested = await measureSidebarGeometry(page);
  const flatIconLeft = flat.depthZeroRows[0].iconLeft;
  const nestedIconLeft = nested.depthZeroRows[0].iconLeft;
  const shiftPx = nestedIconLeft - flatIconLeft;
  expect(shiftPx).toBeGreaterThanOrEqual(11);
  expect(shiftPx).toBeLessThanOrEqual(16);
});

test("nested list keeps chevron, spacers, child indent, and aligned depth-0 icons", async ({
  page,
}) => {
  await openFixture(page, "nested", "dark");
  const nested = await measureSidebarGeometry(page);

  const parent = nested.depthZeroRows.find((row) => row.id === PARENT_ID);
  const sibling = nested.depthZeroRows.find((row) => row.id === SIBLING_ID);
  expect(parent?.hasChevron).toBe(true);
  expect(sibling?.hasSpacer).toBe(true);
  expect(nested.hasGuideLine).toBe(true);
  expect(nested.childRow?.id).toBe(CHILD_ID);

  const depthZeroIconLefts = nested.depthZeroRows.map((row) => row.iconLeft);
  expect(
    Math.max(...depthZeroIconLefts) - Math.min(...depthZeroIconLefts),
  ).toBeLessThanOrEqual(1);

  if (parent === undefined || nested.childRow === null) {
    throw new Error("expected parent and child rows in nested mode");
  }
  expect(nested.childRow.iconLeft - parent.iconLeft).toBeCloseTo(16, 0);
});

test("removing the last child moves all sibling rows to the flat indent in one commit", async ({
  page,
}) => {
  await openFixture(page, "nested", "dark");
  const before = await measureSidebarGeometry(page);
  const nestedIconLeft = before.depthZeroRows[0].iconLeft;

  const mixedObservations = await page.evaluate(async () => {
    const tree = document.querySelector<HTMLElement>(
      'ul[role="tree"][aria-label="Task artifacts tree"]',
    );
    if (tree === null) throw new Error("missing Task artifacts tree");

    const hasLeadingSlot = (row: HTMLElement): boolean => {
      const first = row.firstElementChild;
      return (
        first !== null &&
        first.tagName === "SPAN" &&
        first.getAttribute("aria-hidden") === "true" &&
        first.classList.contains("size-3")
      );
    };

    const mixed: Array<ReadonlyArray<boolean>> = [];
    const observer = new MutationObserver(() => {
      const slots: boolean[] = [];
      for (const item of Array.from(tree.children)) {
        if (item.tagName !== "LI") continue;
        const row = item.querySelector<HTMLElement>(
          ':scope > div > [data-testid^="epic-sidebar-item-"]',
        );
        if (row !== null) slots.push(hasLeadingSlot(row));
      }
      if (new Set(slots).size > 1) mixed.push(slots);
    });
    observer.observe(tree, { childList: true, subtree: true });

    try {
      window.__artifactsIndentProbe?.removeLastChild();
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      });
    } finally {
      observer.disconnect();
    }
    return mixed;
  });

  expect(mixedObservations).toEqual([]);

  const after = await measureSidebarGeometry(page);
  expect(after.childRow).toBeNull();
  for (const row of after.depthZeroRows) {
    expect(row.hasSpacer).toBe(false);
    expect(row.hasChevron).toBe(false);
    const shift = nestedIconLeft - row.iconLeft;
    expect(shift).toBeGreaterThanOrEqual(11);
    expect(shift).toBeLessThanOrEqual(16);
  }
  const iconLefts = after.depthZeroRows.map((row) => row.iconLeft);
  expect(Math.max(...iconLefts) - Math.min(...iconLefts)).toBeLessThanOrEqual(
    1,
  );
});

test("pending create and inline rename rows follow the flat and nested chevron-slot rule", async ({
  page,
}) => {
  const verifyPendingAndRename = async (
    mode: "flat" | "nested",
  ): Promise<void> => {
    await openFixture(page, mode, "dark");
    const expectSpacer = mode === "nested";
    const baseline = await measureSidebarGeometry(page);
    const referenceRow = baseline.depthZeroRows.find(
      (row) => row.id === SIBLING_ID,
    );
    if (referenceRow === undefined) {
      throw new Error(`missing reference row ${SIBLING_ID}`);
    }

    // Pending root create row.
    await page.evaluate(() => {
      window.__artifactsIndentProbe?.setPendingRootCreate("Draft spec");
    });
    const pendingItem = page.getByTestId("epic-sidebar-pending-create");
    await expect(pendingItem).toBeVisible();
    await nextFrames(page, 2);

    const pendingMeasure = await page.evaluate(() => {
      const item = document.querySelector<HTMLElement>(
        '[data-testid="epic-sidebar-pending-create"]',
      );
      const row = item?.firstElementChild;
      if (!(row instanceof HTMLElement)) {
        throw new Error("missing pending create row");
      }
      const first = row.firstElementChild;
      const hasSpacer =
        first !== null &&
        first.tagName === "SPAN" &&
        first.getAttribute("aria-hidden") === "true" &&
        first.childElementCount === 0 &&
        first.classList.contains("size-3");
      const spinner = hasSpacer ? row.children.item(1) : row.children.item(0);
      if (!(spinner instanceof Element)) {
        throw new Error("missing pending create spinner");
      }
      return {
        hasSpacer,
        spinnerLeft: spinner.getBoundingClientRect().left,
      };
    });

    expect(pendingMeasure.hasSpacer).toBe(expectSpacer);
    expect(
      Math.abs(pendingMeasure.spinnerLeft - referenceRow.markerLeft),
    ).toBeLessThanOrEqual(2);

    await page.evaluate(() => {
      window.__artifactsIndentProbe?.setPendingRootCreate(null);
    });
    await expect(pendingItem).toHaveCount(0);

    // Inline rename row.
    await page.getByTestId(`epic-sidebar-item-${SIBLING_ID}`).hover();
    await page.getByTestId(`epic-sidebar-more-${SIBLING_ID}`).click();
    await page.getByTestId(`epic-sidebar-rename-${SIBLING_ID}`).click();
    const renameInput = page.getByTestId(
      `epic-sidebar-rename-input-${SIBLING_ID}`,
    );
    await expect(renameInput).toBeVisible();
    await nextFrames(page, 2);

    const renameMeasure = await page.evaluate((nodeId: string) => {
      const input = document.querySelector<HTMLElement>(
        `[data-testid="epic-sidebar-rename-input-${nodeId}"]`,
      );
      const row = input?.parentElement ?? null;
      if (!(row instanceof HTMLElement)) {
        throw new Error("missing rename row");
      }
      const first = row.firstElementChild;
      const hasSpacer =
        first !== null &&
        first.tagName === "SPAN" &&
        first.getAttribute("aria-hidden") === "true" &&
        first.childElementCount === 0 &&
        first.classList.contains("size-3");
      const icon = row.querySelector("svg");
      if (!(icon instanceof Element)) {
        throw new Error("missing rename row icon");
      }
      return {
        hasSpacer,
        iconLeft: icon.getBoundingClientRect().left,
      };
    }, SIBLING_ID);

    expect(renameMeasure.hasSpacer).toBe(expectSpacer);
    expect(
      Math.abs(renameMeasure.iconLeft - referenceRow.iconLeft),
    ).toBeLessThanOrEqual(2);
  };

  await verifyPendingAndRename("flat");
  await verifyPendingAndRename("nested");
});

test("dragging an artifact onto another in a flat list nests it and enables the chevron slot", async ({
  page,
}) => {
  await openFixture(page, "flat", "dark");

  const before = await measureSidebarGeometry(page);
  for (const row of before.depthZeroRows) {
    expect(row.hasSpacer).toBe(false);
    expect(row.hasChevron).toBe(false);
  }

  const source = page.getByTestId(`epic-sidebar-item-${SIBLING_ID}`);
  const target = page.getByTestId(`epic-sidebar-item-${PARENT_ID}`);
  const from = await centreOf(source);
  const to = await centreOf(target);

  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await nextFrames(page, 2);

  // Target row's reparent wrapper highlights while hovered.
  const targetHighlighted = await page.evaluate((targetId: string) => {
    const button = document.querySelector<HTMLElement>(
      `[data-testid="epic-sidebar-item-${targetId}"]`,
    );
    const wrapper = button?.parentElement;
    if (wrapper === null || wrapper === undefined) return false;
    return wrapper.className.includes("ring-primary");
  }, PARENT_ID);
  expect(targetHighlighted).toBe(true);

  await page.mouse.up();

  await expect(
    page.locator(
      `ul[role="group"] [data-testid="epic-sidebar-item-${SIBLING_ID}"]`,
    ),
  ).toBeVisible();

  await nextFrames(page, 2);
  const after = await measureSidebarGeometry(page);
  const parent = after.depthZeroRows.find((row) => row.id === PARENT_ID);
  expect(parent?.hasChevron).toBe(true);
  expect(after.childRow?.id).toBe(SIBLING_ID);
  expect(after.hasGuideLine).toBe(true);

  for (const row of after.depthZeroRows) {
    if (row.id !== PARENT_ID) {
      expect(row.hasSpacer).toBe(true);
    }
  }
});
