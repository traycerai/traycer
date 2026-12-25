import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

type PaintedTreeKind =
  | "flat"
  | "tree"
  | "deep"
  | "drawer-flat"
  | "drawer-tree"
  | "drawer-deep";

interface PaintedLine {
  readonly label: string;
  readonly x: number;
  readonly top: number;
  readonly bottom: number;
}

interface PaintedTree {
  readonly lines: ReadonlyArray<PaintedLine>;
  readonly background: { readonly x: number; readonly y: number };
}

interface PaintedLineCheck {
  readonly label: string;
  readonly x: number;
  readonly top: number;
  readonly bottom: number;
  readonly firstGap: number | null;
}

async function paintedTree(
  page: Page,
  kind: PaintedTreeKind,
): Promise<PaintedTree> {
  return page.evaluate((treeKind) => {
    const row = (id: string): HTMLElement => {
      const element = document.querySelector<HTMLElement>(
        `[data-testid="task-panel-thread-row"][data-sidebar-node-id="${id}"]`,
      );
      if (element === null) throw new Error(`no thread row ${id}`);
      return element;
    };
    const elbow = (id: string) => {
      const button = row(id);
      let element = button.parentElement;
      while (element !== null && !element.classList.contains("before:-start-3"))
        element = element.parentElement;
      if (element === null) throw new Error(`no elbow for ${id}`);
      const rect = element.getBoundingClientRect();
      const before = getComputedStyle(element, "::before");
      return {
        x:
          rect.left +
          Number.parseFloat(before.left) +
          Number.parseFloat(before.borderLeftWidth) / 2,
        top: rect.top + Number.parseFloat(before.top),
        middle:
          button.getBoundingClientRect().top +
          button.getBoundingClientRect().height / 2,
      };
    };
    const column = document.querySelector<HTMLElement>(
      '[data-testid="panel-column"]',
    );
    if (column === null) throw new Error("no thread column");
    const columnRect = column.getBoundingClientRect();
    const beforeRoundedTurn = (middle: number) => middle - 6;
    const first = elbow("thread-signoff");
    const billing = elbow("thread-billing");
    const rollback = elbow("thread-rollback");
    const flags = elbow("thread-flags");
    const invoice = elbow("thread-invoice");
    if (treeKind === "flat" || treeKind === "drawer-flat") {
      return {
        lines: [
          {
            label: "flat level-one line, first to last thread",
            x: first.x,
            top: first.top,
            bottom: beforeRoundedTurn(billing.middle),
          },
        ],
        background: { x: columnRect.right - 3, y: first.middle },
      };
    }

    const lines: PaintedLine[] = [
      {
        label: "outside line, billing to invoice",
        x: billing.x,
        top: billing.top,
        bottom: beforeRoundedTurn(invoice.middle),
      },
      {
        label: "level-two line, rollback to flags",
        x: rollback.x,
        top: rollback.top,
        bottom: beforeRoundedTurn(flags.middle),
      },
    ];

    if (treeKind === "deep" || treeKind === "drawer-deep") {
      const signoff = elbow("thread-signoff");
      const depthFour = elbow("thread-depth-4");
      if (treeKind === "drawer-deep") {
        lines.push({
          label: "capped continuation through depth three and four",
          x: rollback.x,
          top: signoff.top,
          bottom: beforeRoundedTurn(depthFour.middle),
        });
        if (
          Math.abs(signoff.x - rollback.x) > 0.5 ||
          Math.abs(depthFour.x - rollback.x) > 0.5
        ) {
          throw new Error("the capped rows do not share the level-two line");
        }
      } else {
        lines.push({
          label: "level-three line below sign-off",
          x: signoff.x,
          top: signoff.top,
          bottom: beforeRoundedTurn(signoff.middle),
        });
      }
    } else if (treeKind === "tree") {
      const signoff = elbow("thread-signoff");
      lines.push({
        label: "level-three line below sign-off",
        x: signoff.x,
        top: signoff.top,
        bottom: beforeRoundedTurn(signoff.middle),
      });
    } else {
      const signoff = elbow("thread-signoff");
      if (Math.abs(signoff.x - rollback.x) > 0.5)
        throw new Error("the capped sign-off row left the level-two line");
    }

    return {
      lines,
      background: { x: columnRect.right - 3, y: billing.middle },
    };
  }, kind);
}

async function findPaintedLineGaps(
  page: Page,
  input: {
    readonly screenshot: Buffer;
    readonly lines: ReadonlyArray<PaintedLine>;
    readonly backgroundPoint: { readonly x: number; readonly y: number };
    readonly deviceScaleFactor: number;
  },
): Promise<ReadonlyArray<PaintedLineCheck>> {
  return page.evaluate(
    async (input) => {
      const image = new Image();
      await new Promise<void>((resolve, reject) => {
        image.addEventListener("load", () => resolve(), { once: true });
        image.addEventListener(
          "error",
          () => reject(new Error("PNG decode failed")),
          { once: true },
        );
        image.src = `data:image/png;base64,${input.base64}`;
      });
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("no screenshot canvas context");
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const rgbAt = (
        x: number,
        y: number,
      ): readonly [number, number, number] => {
        const offset = (y * pixels.width + x) * 4;
        return [
          pixels.data[offset] ?? 0,
          pixels.data[offset + 1] ?? 0,
          pixels.data[offset + 2] ?? 0,
        ];
      };
      const background = rgbAt(
        Math.round(input.backgroundPoint.x * input.deviceScaleFactor - 0.5),
        Math.round(input.backgroundPoint.y * input.deviceScaleFactor - 0.5),
      );
      return input.lines.map((line) => {
        const x = Math.round(line.x * input.deviceScaleFactor - 0.5);
        const top = Math.max(0, Math.ceil(line.top * input.deviceScaleFactor));
        const bottom = Math.min(
          pixels.height - 1,
          Math.floor(line.bottom * input.deviceScaleFactor),
        );
        let firstGap: number | null = null;
        for (let y = top; y <= bottom; y += 1) {
          const pixel = rgbAt(x, y);
          const difference = pixel.reduce(
            (sum, channel, index) =>
              sum + Math.abs(channel - (background[index] ?? 0)),
            0,
          );
          if (difference < 12) {
            firstGap = y / input.deviceScaleFactor;
            break;
          }
        }
        return {
          label: line.label,
          x: line.x,
          top: top / input.deviceScaleFactor,
          bottom: bottom / input.deviceScaleFactor,
          firstGap,
        };
      });
    },
    {
      base64: input.screenshot.toString("base64"),
      lines: input.lines,
      backgroundPoint: input.backgroundPoint,
      deviceScaleFactor: input.deviceScaleFactor,
    },
  );
}

const POINTER_CONFIGS = [
  { name: "fine pointer", isMobile: false, hasTouch: false },
  { name: "coarse pointer", isMobile: true, hasTouch: true },
] as const;

const COLUMN_WIDTHS = [256, 320, 390] as const;
const TREE_CASES = [
  { kind: "flat", query: "nested=flat" },
  { kind: "tree", query: "nested=tree" },
  { kind: "deep", query: "nested=deep&depth=4" },
  { kind: "drawer-flat", query: "nested=flat&drawer=1" },
  { kind: "drawer-tree", query: "nested=tree&drawer=1" },
  { kind: "drawer-deep", query: "nested=deep&depth=4&drawer=1" },
] as const;

for (const pointer of POINTER_CONFIGS) {
  test.describe(`painted thread lines with a ${pointer.name}`, () => {
    for (const columnWidth of COLUMN_WIDTHS) {
      test.describe(`${String(columnWidth)}px column`, () => {
        test.use({
          viewport: { width: columnWidth + 64, height: 900 },
          isMobile: pointer.isMobile,
          hasTouch: pointer.hasTouch,
          deviceScaleFactor: 2,
        });

        for (const treeCase of TREE_CASES) {
          test(`${treeCase.kind} keeps every vertical thread line painted`, async ({
            page,
          }) => {
            const query = `${treeCase.query}&col=${String(columnWidth)}&theme=dark`;
            await page.goto(`${fixture("task-panel-bot-row")}?${query}`);
            await page.waitForFunction("window.__botRowProbe?.ready === true");
            await expect(
              page.getByText("Invoice email wording", { exact: true }),
            ).toBeVisible();
            await nextFrames(page, 3);

            const tree = await paintedTree(page, treeCase.kind);
            const screenshot = await page.screenshot();
            const checks = await findPaintedLineGaps(page, {
              screenshot,
              lines: tree.lines,
              backgroundPoint: tree.background,
              deviceScaleFactor: 2,
            });
            for (const check of checks) {
              expect(
                check.firstGap,
                `${check.label} at x=${String(check.x)} CSS px over y=${String(check.top)}–${String(check.bottom)} CSS px: first background-colored pixel at y=${String(check.firstGap)}`,
              ).toBeNull();
            }
          });
        }
      });
    }
  });
}

test.describe("phone drawer at the level-two indent cap", () => {
  test.use({
    viewport: { width: 320, height: 568 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("keeps the capped rows and their touch controls inside the drawer", async ({
    page,
  }) => {
    await page.clock.install();
    await page.goto(
      `${fixture("task-panel-bot-row")}?nested=deep&depth=4&drawer=1&col=261.4`,
    );
    await page.waitForFunction("window.__botRowProbe?.ready === true");
    await expect(
      page.getByText("Sign-off follow-up at depth 4", { exact: true }),
    ).toBeVisible();
    await nextFrames(page, 3);

    const column = page.getByTestId("panel-column");
    const columnBox = await column.boundingBox();
    if (columnBox === null) throw new Error("drawer thread column has no box");
    const rows = page.getByTestId("task-panel-thread-row");
    const rowIds = await rows.evaluateAll((buttons) =>
      buttons.map((button) => button.getAttribute("data-sidebar-node-id")),
    );
    expect(rowIds).toContain("thread-signoff");
    expect(rowIds).toContain("thread-depth-4");

    for (const row of await rows.all()) {
      const box = await row.boundingBox();
      if (box === null) throw new Error("drawer thread row has no box");
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(columnBox.x - 0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(
        columnBox.x + columnBox.width + 0.5,
      );
    }
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);

    const rowStart = async (id: string): Promise<number> => {
      const row = page.locator(
        `[data-testid="task-panel-thread-row"][data-sidebar-node-id="${id}"]`,
      );
      return row.evaluate((button) => {
        let elbow = button.parentElement;
        while (elbow !== null && !elbow.classList.contains("before:-start-3"))
          elbow = elbow.parentElement;
        if (elbow === null) throw new Error("thread row has no elbow");
        const before = getComputedStyle(elbow, "::before");
        return (
          elbow.getBoundingClientRect().left +
          Number.parseFloat(before.left) +
          Number.parseFloat(before.borderLeftWidth) / 2
        );
      });
    };
    const billingStart = await rowStart("thread-billing");
    const rollbackStart = await rowStart("thread-rollback");
    expect(rollbackStart - billingStart).toBeCloseTo(27, 1);
    expect(
      Math.abs(rollbackStart - (await rowStart("thread-signoff"))),
    ).toBeLessThanOrEqual(0.5);
    expect(
      Math.abs(rollbackStart - (await rowStart("thread-depth-4"))),
    ).toBeLessThanOrEqual(0.5);

    const depthFour = page.locator(
      '[data-testid="task-panel-thread-row"][data-sidebar-node-id="thread-depth-4"]',
    );
    const title = depthFour.locator("span.truncate").first();
    const titleBox = await title.boundingBox();
    if (titleBox === null) throw new Error("depth-four title has no box");
    expect(titleBox.width).toBeGreaterThanOrEqual(120);
    const more = page.getByTestId("epic-sidebar-more-thread-depth-4");
    await expect(more.locator("svg")).toHaveCount(0);
    expect(
      await more.evaluate((node) => getComputedStyle(node).pointerEvents),
    ).toBe("none");

    const box = await depthFour.boundingBox();
    if (box === null) throw new Error("depth-four row has no box");
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const touch = await page.context().newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: point.x, y: point.y, id: 1 }],
    });
    await page.clock.fastForward(700);
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();

    const billing = page.locator(
      '[data-testid="task-panel-thread-row"][data-sidebar-node-id="thread-billing"]',
    );
    const billingBox = await billing.boundingBox();
    if (billingBox === null) throw new Error("billing row has no box");
    const billingPoint = {
      x: billingBox.x + billingBox.width / 2,
      y: billingBox.y + billingBox.height / 2,
    };
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: billingPoint.x, y: billingPoint.y, id: 2 }],
    });
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchEnd",
      touchPoints: [],
    });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__botRowProbe?.openedChatIds().includes("thread-billing") ??
            false,
        ),
      )
      .toBe(true);
    await touch.detach();
  });
});
