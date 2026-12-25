import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures.ts";

async function openScene(page: Page): Promise<Locator> {
  await page.goto(
    `${fixture("courier-documents-line")}?case=scene&theme=light`,
  );
  const line = page.locator("[data-courier-documents-line]");
  await expect(line).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return line;
}

test.describe("Focused document list browser behavior", () => {
  test.describe("390px touch layout", () => {
    test.use({
      viewport: { width: 390, height: 800 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the open list fits its column without horizontal overflow", async ({
      page,
    }) => {
      const line = await openScene(page);
      const opener = line.getByRole("button", {
        name: "Show these 5 documents",
      });
      const openerBounds = await boxOf(opener);
      await page.touchscreen.tap(
        openerBounds.x + openerBounds.width / 2,
        openerBounds.y + openerBounds.height / 2,
      );
      const list = page.getByRole("list", { name: "Documents" });
      await expect(list).toBeVisible();
      const column = page.locator("[data-chat-keyboard-scroll-scope]");
      const listBounds = await boxOf(list);
      const columnBounds = await boxOf(column);
      expect(listBounds.x).toBeGreaterThanOrEqual(columnBounds.x);
      expect(listBounds.x + listBounds.width).toBeLessThanOrEqual(
        columnBounds.x + columnBounds.width,
      );
      expect(
        await list.evaluate(
          (element) => element.scrollWidth <= element.clientWidth,
        ),
      ).toBe(true);
    });

    test("each title and diff toggle receives its own center hit", async ({
      page,
    }) => {
      const line = await openScene(page);
      await line
        .getByRole("button", { name: "Show these 5 documents" })
        .click();
      const list = page.getByRole("list", { name: "Documents" });
      const titles = list.getByRole("button", { name: /^Open / });
      const diffs = list.getByRole("button", { name: "View diff" });
      await expect(titles).toHaveCount(5);
      await expect(diffs).toHaveCount(5);
      const buttons = [...(await titles.all()), ...(await diffs.all())];
      for (const button of buttons) {
        const bounds = await boxOf(button);
        const hitsOwnButton = await button.evaluate(
          (target, { x, y }) =>
            document.elementFromPoint(x, y)?.closest("button") === target,
          {
            x: bounds.x + bounds.width / 2,
            y: bounds.y + bounds.height / 2,
          },
        );
        expect(hitsOwnButton).toBe(true);
      }
    });

    test("diff toggles and full-diff controls keep their touch hit areas", async ({
      page,
    }) => {
      const line = await openScene(page);
      await line
        .getByRole("button", { name: "Show these 5 documents" })
        .click();
      const list = page.getByRole("list", { name: "Documents" });
      const subjects = [
        "R3 · Signup errors and retries",
        "R4 · Docs search ranking",
      ];
      const toggles = subjects.map((subject) =>
        list.getByRole("button", { name: `View diff: ${subject}` }),
      );
      for (const toggle of toggles) await toggle.click();
      const openToggles = subjects.map((subject) =>
        list.getByRole("button", { name: `Hide diff: ${subject}` }),
      );
      const controls = subjects.map((subject) =>
        list.getByRole("button", { name: `Open full diff: ${subject}` }),
      );
      await expect(controls[0]).toBeVisible();
      await expect(controls[1]).toBeVisible();

      const boxes = await Promise.all([...openToggles, ...controls].map(boxOf));
      const targets = [...openToggles, ...controls];
      for (const [index, target] of targets.entries()) {
        const bounds = boxes[index];
        for (const dx of [-19, 0, 19]) {
          for (const dy of [-19, 0, 19]) {
            const hit = await target.evaluate(
              (element, point) =>
                element.ownerDocument
                  .elementFromPoint(point.x, point.y)
                  ?.closest("button,[role=button]") === element,
              {
                x: bounds.x + bounds.width / 2 + dx,
                y: bounds.y + bounds.height / 2 + dy,
              },
            );
            expect(hit, `target ${index} at ${dx},${dy}`).toBe(true);
          }
        }
        for (const [otherIndex, otherBounds] of boxes.entries()) {
          if (otherIndex === index) continue;
          const hit = await target.evaluate(
            (element, point) =>
              element.ownerDocument
                .elementFromPoint(point.x, point.y)
                ?.closest("button,[role=button]") === element,
            {
              x: otherBounds.x + otherBounds.width / 2,
              y: otherBounds.y + otherBounds.height / 2,
            },
          );
          expect(
            hit,
            `target ${index} must not cover target ${otherIndex}`,
          ).toBe(false);
        }
      }
      await controls[0].click();
      await controls[1].click();
      const fullDiffRequests = await page.evaluate(
        () => window.__documentsLineProbe?.fullDiffRequests() ?? [],
      );
      expect(
        fullDiffRequests.map(({ title, beforeHash, afterHash }) => ({
          title,
          beforeHash,
          afterHash,
        })),
      ).toEqual([
        {
          title: subjects[0],
          beforeHash: "before-2",
          afterHash: "after-6",
        },
        {
          title: subjects[1],
          beforeHash: "before-4",
          afterHash: "after-4",
        },
      ]);
    });

    test("deleted names and the remaining count hit the line toggle", async ({
      page,
    }) => {
      for (const scenario of [
        { caseName: "deleted", text: "Document removed" },
        { caseName: "many-created", text: "and 2 others" },
      ]) {
        await page.goto(
          `${fixture("courier-documents-line")}?case=${scenario.caseName}&theme=light`,
        );
        const line = page.locator("[data-courier-documents-line]");
        const toggle = line.getByRole("button", {
          name: "Show these 4 documents",
        });
        const label = line.getByText(scenario.text, { exact: true });
        const bounds = await boxOf(label);
        const hitLabel = await label.evaluate(
          (target, { x, y }) =>
            target.ownerDocument
              .elementFromPoint(x, y)
              ?.closest("button")
              ?.getAttribute("aria-label") ?? null,
          {
            x: bounds.x + bounds.width / 2,
            y: bounds.y + bounds.height / 2,
          },
        );
        expect(hitLabel).toBe("Show these 4 documents");
        await page.mouse.click(
          bounds.x + bounds.width / 2,
          bounds.y + bounds.height / 2,
        );
        await expect(
          page.getByRole("list", { name: "Documents" }),
        ).toBeVisible();
        await expect(toggle).toHaveAttribute("aria-expanded", "true");
      }
    });
  });
});
