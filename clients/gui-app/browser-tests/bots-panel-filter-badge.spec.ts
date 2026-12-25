import { expect, test, type Page } from "@playwright/test";
import { wcagContrast } from "culori";
import { fixture, nextFrames } from "./support/fixtures.ts";

const ATTENTION_THEMES = [
  { name: "built-in dark", appearance: "dark", imported: null },
  { name: "built-in light", appearance: "light", imported: null },
  {
    name: "dark translucent menus",
    appearance: "dark",
    imported: {
      version: 1,
      id: "attention-dark-translucent-menus",
      name: "Attention dark translucent menus",
      appearance: "dark",
      base: "traycer-green",
      colors: { popover: "#1a242180" },
      syntax: null,
    },
  },
  {
    name: "light translucent menus",
    appearance: "light",
    imported: {
      version: 1,
      id: "attention-light-translucent-menus",
      name: "Attention light translucent menus",
      appearance: "light",
      base: "traycer-green",
      colors: { popover: "#ffffff80" },
      syntax: null,
    },
  },
  {
    name: "VS Code dark with light menus",
    appearance: "dark",
    imported: {
      name: "Attention VS Code light menus",
      type: "dark",
      colors: {
        "editor.background": "#121715",
        "editor.foreground": "#ffffff",
        "menu.background": "#ffffff",
        "menu.foreground": "#111111",
      },
    },
  },
  {
    name: "dark translucent page background",
    appearance: "dark",
    imported: {
      version: 1,
      id: "attention-dark-translucent-background",
      name: "Attention dark translucent background",
      appearance: "dark",
      base: "traycer-green",
      colors: { background: "#12171580" },
      syntax: null,
    },
  },
] as const;

type Pixel = readonly [number, number, number, number];

function hexColor([red, green, blue]: Pixel): string {
  return `#${[red, green, blue]
    .map((channel) => channel.toString(16).padStart(2, "0"))
    .join("")}`;
}

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("bots-panel-list")}${query}`);
  await page.waitForFunction(() => window.__botsPanelProbe?.ready === true);
  await nextFrames(page, 6);
}

async function toggleStatus(
  page: Page,
  status: "Needs you" | "Unread",
): Promise<void> {
  const trigger = page.getByTestId("task-panel-bots-filter").first();
  if ((await page.getByRole("menu").count()) === 0) await trigger.click();
  await page
    .getByRole("menuitemcheckbox", { name: new RegExp(`^${status} ·`) })
    .click();
}

for (const form of [
  { name: "desktop", width: 1280, height: 800, suffix: "" },
  { name: "phone drawer", width: 390, height: 844, suffix: "&drawer=1" },
]) {
  test.describe(form.name, () => {
    test.use({
      viewport: { width: form.width, height: form.height },
      colorScheme: "dark",
    });

    test("hides archived and worker rows until Unread is selected", async ({
      page,
    }, testInfo) => {
      await open(page, `?pending=hidden${form.suffix}`);
      const archivedOrWorker = page.getByText(/Archived ·|Worker ·/);
      await expect(archivedOrWorker).toHaveCount(0);
      await expect(page.getByText(/Open \(/)).toHaveCount(0);
      await toggleStatus(page, "Unread");
      await expect(archivedOrWorker).toHaveCount(25);
      await page.screenshot({
        path: testInfo.outputPath("unread-archived-and-worker.png"),
      });
    });

    test("shows the whole badge with two filters on", async ({
      page,
    }, testInfo) => {
      await open(page, `?pending=all${form.suffix}`);
      await toggleStatus(page, "Needs you");
      await toggleStatus(page, "Unread");
      await page.keyboard.press("Escape");
      const filter = page.getByTestId("task-panel-bots-filter").first();
      const badge = filter.getByText("2", { exact: true });
      await expect(badge).toBeVisible();
      const hitTests = await badge.evaluate((element) => {
        element.style.pointerEvents = "auto";
        const rect = element.getBoundingClientRect();
        return [
          [rect.left + rect.width / 2, rect.top + rect.height / 2],
          [rect.left + rect.width / 2, rect.top + 1],
        ].map(([x, y]) => document.elementFromPoint(x, y) === element);
      });
      expect(hitTests).toEqual([true, true]);
      await page.screenshot({
        path: testInfo.outputPath("two-filter-badge.png"),
      });
    });

    test("keeps the row behind the floating attention button from showing through it", async ({
      page,
    }) => {
      await page.setViewportSize({
        width: form.name === "desktop" ? 1280 : 390,
        height: form.name === "desktop" ? 236 : 245,
      });
      await open(page, `?pending=all&unread=1${form.suffix}`);
      const button = page.getByRole("button", {
        name: /^↓ \d+ need attention$/,
      });
      const row = page.locator('[data-row-key="bot:wp-docs-bot"]');
      await expect(button).toBeVisible();
      await expect(row).toBeVisible();

      const buttonBox = await button.boundingBox();
      const rowBox = await row.boundingBox();
      if (buttonBox === null || rowBox === null) {
        throw new Error("the attention button or Docs writer row has no box");
      }
      expect(
        buttonBox.x < rowBox.x + rowBox.width &&
          rowBox.x < buttonBox.x + buttonBox.width &&
          buttonBox.y < rowBox.y + rowBox.height &&
          rowBox.y < buttonBox.y + buttonBox.height,
      ).toBe(true);

      for (const theme of ATTENTION_THEMES) {
        const appliedThemeId =
          theme.imported === null
            ? await page.evaluate(
                `import("/src/stores/settings/theme-library-store.ts").then(({ useThemeLibraryStore }) => { useThemeLibraryStore.getState().setDraft(null); return import("/src/stores/settings/settings-store.ts").then(({ useSettingsStore }) => { useSettingsStore.getState().setTheme("${theme.appearance}"); return "traycer-green"; }); })`,
              )
            : await page.evaluate(
                `import("/src/lib/themes/theme-import.ts").then(({ importThemeText }) => { const [theme] = importThemeText(JSON.stringify(${JSON.stringify(theme.imported)}), ${JSON.stringify(theme.name)}); return import("/src/stores/settings/theme-library-store.ts").then(({ useThemeLibraryStore }) => { useThemeLibraryStore.getState().setDraft(theme); return theme.id; }); })`,
              );
        await expect(page.locator("html")).toHaveAttribute(
          "data-theme-id",
          String(appliedThemeId),
        );
        await nextFrames(page, 2);

        for (const state of ["at rest", "hovered"] as const) {
          if (state === "at rest") await page.mouse.move(0, 0);
          else await button.hover();
          await nextFrames(page, 2);

          const box = await button.boundingBox();
          if (box === null) throw new Error("the attention button has no box");
          const left = Math.ceil(box.x) + 3;
          const top = Math.ceil(box.y) + 3;
          const clip = {
            x: left,
            y: top,
            width: Math.floor(box.x + box.width) - 3 - left,
            height: Math.floor(box.y + box.height) - 3 - top,
          };
          const original = await page.screenshot({
            clip,
            animations: "disabled",
          });
          const colours = await button.evaluate(async (element, encoded) => {
            const image = new Image();
            image.src = `data:image/png;base64,${encoded}`;
            await image.decode();
            const pixels = document.createElement("canvas");
            pixels.width = image.naturalWidth;
            pixels.height = image.naturalHeight;
            const pixelContext = pixels.getContext("2d", {
              willReadFrequently: true,
            });
            if (pixelContext === null) throw new Error("no pixel canvas");
            pixelContext.drawImage(image, 0, 0);
            const data = pixelContext.getImageData(
              0,
              0,
              pixels.width,
              pixels.height,
            ).data;
            const counts = new Map<string, number>();
            for (let index = 0; index < data.length; index += 4) {
              const key = `${data[index]},${data[index + 1]},${data[index + 2]},${data[index + 3]}`;
              counts.set(key, (counts.get(key) ?? 0) + 1);
            }
            const mostCommon = [...counts.entries()].sort(
              (left, right) => right[1] - left[1],
            )[0]?.[0];
            const surface = mostCommon.split(",").map(Number);
            const textCanvas = document.createElement("canvas");
            textCanvas.width = 1;
            textCanvas.height = 1;
            const textContext = textCanvas.getContext("2d", {
              willReadFrequently: true,
            });
            if (textContext === null) throw new Error("no text canvas");
            textContext.fillStyle = getComputedStyle(element).color;
            textContext.fillRect(0, 0, 1, 1);
            const text = textContext.getImageData(0, 0, 1, 1).data;
            return {
              surface: [
                surface[0] ?? 0,
                surface[1] ?? 0,
                surface[2] ?? 0,
                surface[3] ?? 0,
              ] as const,
              text: [text[0], text[1], text[2], text[3]] as const,
            };
          }, original.toString("base64"));
          const alpha = colours.text[3] / 255;
          const compositedText: Pixel = [
            Math.round(
              colours.text[0] * alpha + colours.surface[0] * (1 - alpha),
            ),
            Math.round(
              colours.text[1] * alpha + colours.surface[1] * (1 - alpha),
            ),
            Math.round(
              colours.text[2] * alpha + colours.surface[2] * (1 - alpha),
            ),
            255,
          ];
          const contrast = wcagContrast(
            hexColor(compositedText),
            hexColor(colours.surface),
          );
          expect(
            contrast,
            `${theme.name}, ${state}: label contrast against the button surface is ${contrast.toFixed(2)}:1`,
          ).toBeGreaterThanOrEqual(4.5);
          const paint = await page.addStyleTag({
            content:
              "[data-row-key], [data-row-key] * { background-color: rgb(255, 0, 255) !important; color: rgb(0, 255, 0) !important; }",
          });
          try {
            await expect
              .poll(() =>
                row.evaluate(
                  (element) => getComputedStyle(element).backgroundColor,
                ),
              )
              .toBe("rgb(255, 0, 255)");
            const painted = await page.screenshot({
              clip,
              animations: "disabled",
            });
            expect(
              painted.equals(original),
              `${theme.name}, ${state}: painting the row must not change the button interior`,
            ).toBe(true);
          } finally {
            await paint.evaluate((element) => {
              element.parentNode?.removeChild(element);
            });
          }
        }
      }
    });
  });
}

test.describe("desktop folded header", () => {
  test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });

  for (const width of [240, 345]) {
    test(`keeps the folded Bots header controls inside a ${width}px section with two filters`, async ({
      page,
    }) => {
      await open(page, "?pending=all");
      await toggleStatus(page, "Needs you");
      await toggleStatus(page, "Unread");
      await page.keyboard.press("Escape");
      await page.evaluate(
        `import("/src/stores/epics/left-panel-store.ts").then((m) => { m.useLeftPanelStore.setState({ sidebarWidthPx: ${width} }); })`,
      );
      const expandArtifacts = page.getByRole("button", {
        name: "Expand Artifacts",
      });
      if (await expandArtifacts.count()) await expandArtifacts.click();
      await page.getByRole("button", { name: "Collapse Bots" }).click();
      const section = page.getByTestId("epic-left-panel-section-bots");
      const controls = [
        page.getByRole("button", { name: "Expand Bots" }),
        page.getByRole("button", { name: /Bots \d+/ }),
        page.getByTestId("task-panel-bots-filter"),
      ];
      const boxes = await Promise.all(
        controls.map((control) => control.boundingBox()),
      );
      const sectionBox = await section.boundingBox();
      const placedBoxes = boxes.filter(
        (box): box is Exclude<typeof box, null> => box !== null,
      );
      if (sectionBox === null || placedBoxes.length !== boxes.length) {
        throw new Error("the folded Bots header is missing a laid-out control");
      }
      for (const box of placedBoxes) {
        expect(box.x).toBeGreaterThanOrEqual(sectionBox.x);
        expect(box.x + box.width).toBeLessThanOrEqual(
          sectionBox.x + sectionBox.width + 0.5,
        );
        expect(box.y).toBeGreaterThanOrEqual(sectionBox.y);
        expect(box.y + box.height).toBeLessThanOrEqual(
          sectionBox.y + sectionBox.height + 0.5,
        );
      }
      for (let left = 0; left < placedBoxes.length; left += 1) {
        for (let right = left + 1; right < placedBoxes.length; right += 1) {
          expect(
            placedBoxes[left].x + placedBoxes[left].width <=
              placedBoxes[right].x ||
              placedBoxes[right].x + placedBoxes[right].width <=
                placedBoxes[left].x,
          ).toBe(true);
        }
      }
      const title = page.getByText("Bots", { exact: true });
      const titleFits = await title.evaluate(
        (element) =>
          element.scrollWidth <= element.clientWidth && element.clientWidth > 0,
      );
      expect(titleFits).toBe(true);
    });
  }
});
