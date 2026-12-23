import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __documentsLineProbe?: {
      readonly tiles: () => ReadonlyArray<{
        readonly id: string;
        readonly type: string;
      }>;
      readonly fullDiffRequests: () => ReadonlyArray<{
        readonly filePath: string;
        readonly beforeHash: string | null;
        readonly afterHash: string | null;
        readonly title: string | null;
      }>;
      readonly recordFullDiffRequest: (request: {
        readonly filePath: string;
        readonly beforeHash: string | null;
        readonly afterHash: string | null;
        readonly title: string | null;
      }) => void;
    };
  }
}

async function open(
  page: Page,
  caseName: string,
  theme: string,
): Promise<Locator> {
  await page.goto(
    `${fixture("courier-documents-line")}?case=${caseName}&theme=${theme}`,
  );
  const line = page.locator("[data-courier-documents-line]");
  await expect(line).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect
    .poll(() =>
      line.evaluate((node) => {
        const bounds = node.getBoundingClientRect();
        return bounds.width > 0 && bounds.height > 0;
      }),
    )
    .toBe(true);
  return line;
}

test.describe("Focused document line browser behavior", () => {
  test("aligns the activity row to the bot bubble and reveals its caret on hover", async ({
    page,
  }) => {
    const line = await open(page, "scene", "light");
    const bubble = page.locator("[data-courier-bubble-box]").last();
    const rowBounds = await boxOf(line);
    const bubbleBounds = await boxOf(bubble);
    expect(Math.abs(rowBounds.x - bubbleBounds.x)).toBeLessThanOrEqual(2);

    const caret = line.locator("p > svg").last();
    await expect
      .poll(() => caret.evaluate((node) => getComputedStyle(node).opacity))
      .toBe("0");
    await line.locator("p").first().hover();
    await expect
      .poll(() => caret.evaluate((node) => getComputedStyle(node).opacity))
      .toBe("1");
  });

  test("clicking a created ticket opens its live task tile", async ({
    page,
  }) => {
    const line = await open(page, "scene", "dark");
    const created = line.getByRole("button", {
      name: "Open Launch checklist · Review before Friday",
    });
    const bounds = await boxOf(created);
    await page.mouse.click(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2,
    );
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            window.__documentsLineProbe
              ?.tiles()
              .some((tile) => tile.id === "cloud" && tile.type === "ticket") ??
            false,
        ),
      )
      .toBe(true);
  });

  test.describe("390px touch layout", () => {
    test.use({
      viewport: { width: 390, height: 800 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("does not overflow and each visible name hits its own button", async ({
      page,
    }) => {
      const line = await open(page, "many-created", "light");
      const column = page.locator("[data-chat-keyboard-scroll-scope]");
      const lineBounds = await boxOf(line);
      const columnBounds = await boxOf(column);
      expect(lineBounds.x).toBeGreaterThanOrEqual(columnBounds.x);
      expect(lineBounds.x + lineBounds.width).toBeLessThanOrEqual(
        columnBounds.x + columnBounds.width,
      );
      expect(
        await line.evaluate((node) => node.scrollWidth <= node.clientWidth),
      ).toBe(true);

      const names = line.getByRole("button", { name: /^Open / });
      await expect(names).toHaveCount(2);
      for (const name of await names.all()) {
        const bounds = await boxOf(name);
        expect(bounds.width).toBeGreaterThan(0);
        expect(bounds.height).toBeGreaterThan(0);
        for (const offsetY of [0, -20, 20]) {
          const hitsOwnButton = await name.evaluate(
            (button, { x, y }) =>
              document.elementFromPoint(x, y)?.closest("button") === button,
            {
              x: bounds.x + bounds.width / 2,
              y: bounds.y + bounds.height / 2 + offsetY,
            },
          );
          expect(hitsOwnButton).toBe(true);
        }
      }
    });

    test("coarse pointer keeps row height and gives names 44px hit areas", async ({
      page,
    }) => {
      const line = await open(page, "many-created", "light");
      const names = line.getByRole("button", { name: /^Open / });
      const session = await page.context().newCDPSession(page);
      await session.send("Emulation.setEmulatedMedia", {
        features: [
          { name: "pointer", value: "fine" },
          { name: "hover", value: "hover" },
        ],
      });
      const fineHeight = (await boxOf(line)).height;
      await session.send("Emulation.setEmulatedMedia", {
        features: [
          { name: "pointer", value: "coarse" },
          { name: "hover", value: "none" },
        ],
      });
      for (const name of await names.all()) {
        await expect
          .poll(() =>
            name.evaluate((node) =>
              Number.parseFloat(getComputedStyle(node, "::after").height),
            ),
          )
          .toBeGreaterThanOrEqual(44);
      }
      expect((await boxOf(line)).height).toBe(fineHeight);
      await session.detach();
    });

    test("stacked names keep their full touch targets", async ({ page }) => {
      const line = await open(page, "created-and-one-edited", "light");
      const names = line.getByRole("button", { name: /^Open / });
      await expect(names).toHaveCount(2);
      for (const name of await names.all()) {
        const bounds = await boxOf(name);
        for (const offsetY of [0, -20, 20]) {
          const hitsOwnButton = await name.evaluate(
            (button, { x, y }) =>
              document.elementFromPoint(x, y)?.closest("button") === button,
            {
              x: bounds.x + bounds.width / 2,
              y: bounds.y + bounds.height / 2 + offsetY,
            },
          );
          expect(hitsOwnButton).toBe(true);
        }
      }
    });
  });
});
