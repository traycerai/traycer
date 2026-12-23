import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

const ROWS = '[data-testid="courier-worker-row"]';
const LIST = '[data-worker-list="working"]';
const LABELS = [
  "GPT-6.3-Astra",
  "Claude Opus 5.5",
  "Kimi K3",
  "Grok 4.7",
  "DeepSeek V4.1 Flash",
];

const HOST_NAME = "Ada's MacBook Pro";

interface ViewOptions {
  readonly width: number;
  readonly height: number;
  readonly tile: number;
  readonly models: boolean;
  readonly nomodel: boolean;
  readonly otherHost: boolean;
}

async function open(page: Page, options: ViewOptions): Promise<void> {
  await page.setViewportSize({ width: options.width, height: options.height });
  const query = new URLSearchParams({
    theme: "dark",
    tile: String(options.tile),
    root: "15",
    ...(options.models ? {} : { models: "0" }),
    ...(options.nomodel ? { nomodel: "1" } : {}),
    ...(options.otherHost ? { otherhost: "1" } : {}),
  });
  await page.goto(`${fixture("worker-model-names")}?${query.toString()}`);
  await expect(page.locator(LIST)).toBeVisible();
  await nextFrames(page, 4);
}

async function save(
  page: Page,
  name: string,
  outputPath: (name: string) => string,
): Promise<void> {
  await page.screenshot({ path: outputPath(name) });
}

function stateCellX(page: Page): Promise<number[]> {
  return page.locator(ROWS).evaluateAll((rows) =>
    rows.map((row) => {
      const small = row.querySelector("small");
      if (small === null) throw new Error("row lacks state text");
      let cell: Element = small;
      while (cell.parentElement !== row && cell.parentElement !== null)
        cell = cell.parentElement;
      return cell.getBoundingClientRect().x;
    }),
  );
}

for (const size of [
  {
    name: "desktop-dark",
    width: 1280,
    height: 800,
    tile: 0,
    isMobile: false,
    hasTouch: false,
    picture: "desktop-dark.png",
  },
  {
    name: "phone-390-dark",
    width: 390,
    height: 844,
    tile: 0,
    isMobile: true,
    hasTouch: true,
    picture: "phone-390-dark.png",
  },
  {
    name: "narrow-tile-dark",
    width: 1280,
    height: 800,
    tile: 320,
    isMobile: false,
    hasTouch: false,
    picture: "narrow-tile-dark.png",
  },
  {
    name: "medium-tile-dark",
    width: 1280,
    height: 800,
    tile: 480,
    isMobile: false,
    hasTouch: false,
    picture: "medium-tile-dark.png",
  },
]) {
  test.describe(size.name, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      isMobile: size.isMobile,
      hasTouch: size.hasTouch,
    });
    test(`${size.name}: worker names, quiet models, and layout`, async ({
      page,
    }, testInfo) => {
      await open(page, {
        ...size,
        models: true,
        nomodel: true,
        otherHost: false,
      });
      await expect(page.locator(ROWS)).toHaveCount(6);
      await expect(page.getByTestId("courier-worker-model")).toHaveCount(5);
      await expect(
        page.locator(ROWS).nth(5).getByTestId("courier-worker-model"),
      ).toHaveCount(0);
      if (size.isMobile) {
        const noModelHeight = await page
          .locator(ROWS)
          .nth(5)
          .evaluate((row) => row.getBoundingClientRect().height);
        expect(Math.abs(noModelHeight - 44)).toBeLessThanOrEqual(1);
      }
      await open(page, {
        ...size,
        models: true,
        nomodel: false,
        otherHost: false,
      });
      await expect(page.locator(ROWS)).toHaveCount(5);
      if (size.isMobile) {
        expect(
          await page.evaluate(
            () => window.matchMedia("(pointer: coarse)").matches,
          ),
        ).toBe(true);
      }
      for (const [index, label] of LABELS.entries()) {
        const currentRow = page.locator(ROWS).nth(index);
        const title = currentRow.locator("[data-worker-open]");
        const model = currentRow.getByTestId("courier-worker-model");
        await expect(model).toHaveText(label);
        expect(
          await title.evaluate((element, modelSelector) => {
            const modelText =
              element.parentElement?.querySelector(modelSelector);
            return (
              modelText !== null &&
              modelText !== undefined &&
              Boolean(
                element.compareDocumentPosition(modelText) &
                Node.DOCUMENT_POSITION_FOLLOWING,
              )
            );
          }, '[data-testid="courier-worker-model"]'),
        ).toBe(true);
      }
      if (size.isMobile) {
        const phoneMetrics = await page.locator(ROWS).evaluateAll((rows) =>
          rows.map((row) => {
            const title = row.querySelector("[data-worker-open]");
            const titleText = title?.querySelector("span") ?? title;
            const model = row.querySelector(
              '[data-testid="courier-worker-details"]',
            );
            const state = row.querySelector("small");
            if (titleText === null || model === null || state === null)
              throw new Error("touch row is missing title, model, or state");
            const titleStyle = getComputedStyle(titleText);
            const lineHeight = parseFloat(titleStyle.lineHeight);
            return {
              modelTop: model.getBoundingClientRect().top,
              modelLeft: model.getBoundingClientRect().left,
              titleTop: titleText.getBoundingClientRect().top,
              titleBottom: titleText.getBoundingClientRect().bottom,
              titleLeft: titleText.getBoundingClientRect().left,
              titleScrollHeight: titleText.scrollHeight,
              titleLineHeight: lineHeight,
              stateTop: state.getBoundingClientRect().top,
            };
          }),
        );
        for (const metric of phoneMetrics) {
          expect(metric.titleScrollHeight).toBeLessThanOrEqual(
            metric.titleLineHeight + 1,
          );
          expect(metric.modelTop).toBeGreaterThanOrEqual(metric.titleBottom);
          expect(
            Math.abs(metric.modelLeft - metric.titleLeft),
          ).toBeLessThanOrEqual(2);
          expect(
            Math.abs(metric.stateTop - metric.titleTop),
          ).toBeLessThanOrEqual(2);
        }
        const list = page.locator(LIST);
        await list.evaluate((element) => {
          element.scrollTop = element.scrollHeight;
        });
        await nextFrames(page, 2);
        const stopAllMetrics = await list.evaluate((element) => {
          const button = element.querySelector(
            '[data-testid="courier-workers-stop-all"]',
          );
          if (button === null) throw new Error("worker list lacks Stop all");
          const listRect = element.getBoundingClientRect();
          const buttonRect = button.getBoundingClientRect();
          return {
            listTop: listRect.top,
            listBottom: listRect.bottom,
            buttonTop: buttonRect.top,
            buttonBottom: buttonRect.bottom,
          };
        });
        expect(stopAllMetrics.buttonTop).toBeGreaterThanOrEqual(
          stopAllMetrics.listTop,
        );
        expect(stopAllMetrics.buttonBottom).toBeLessThanOrEqual(
          stopAllMetrics.listBottom,
        );
      }
      const metrics = await page.locator(ROWS).evaluateAll((rows) =>
        rows.map((row) => {
          const model = row.querySelector(
            '[data-testid="courier-worker-details"]',
          );
          const title = row.querySelector("[data-worker-open]");
          const titleText = title?.querySelector("span") ?? title;
          const state = row.querySelector("small");
          if (model === null || titleText === null || state === null)
            throw new Error("worker row is missing title, state, or model");
          const modelBox = model.parentElement;
          if (modelBox === null)
            throw new Error("worker model is missing its clip box");
          const modelRect = model.getBoundingClientRect();
          const modelBoxRect = modelBox.getBoundingClientRect();
          return {
            modelWidth: modelRect.width,
            modelShown: modelRect.top < modelBoxRect.bottom,
            minimumModelWidth:
              parseFloat(getComputedStyle(document.documentElement).fontSize) *
              2.5,

            titleScroll: titleText.scrollWidth,
            titleClient: titleText.clientWidth,
            modelScroll: model.scrollWidth,
            modelClient: model.clientWidth,
            modelFont: getComputedStyle(model).fontSize,
            stateFont: getComputedStyle(state).fontSize,
          };
        }),
      );
      for (const metric of metrics) {
        // With a mouse the name comes first; on touch the model has its own
        // line and the name is cut on its one line (asserted above).
        if (!size.isMobile) {
          expect(
            metric.titleScroll <= metric.titleClient || !metric.modelShown,
          ).toBe(true);
        }
        if (metric.modelShown)
          expect(metric.modelWidth).toBeGreaterThanOrEqual(
            metric.minimumModelWidth - 0.5,
          );
        expect(metric.modelFont).toBe(metric.stateFont);
      }
      const withModels = await stateCellX(page);
      await open(page, {
        ...size,
        models: false,
        nomodel: false,
        otherHost: false,
      });
      const withoutModels = await stateCellX(page);
      expect(withModels).toEqual(withoutModels);
      if (size.tile === 320) {
        expect(metrics.some((metric) => !metric.modelShown)).toBe(true);
      }
      if (size.tile === 480) {
        expect(metrics.some((metric) => metric.modelShown)).toBe(true);
        expect(
          metrics.some(
            (metric) =>
              !metric.modelShown || metric.modelScroll > metric.modelClient,
          ),
        ).toBe(true);
      }
      await open(page, {
        ...size,
        models: true,
        nomodel: false,
        otherHost: false,
      });
      await save(page, size.picture, testInfo.outputPath.bind(testInfo));
      await open(page, {
        ...size,
        models: true,
        nomodel: false,
        otherHost: true,
      });
      for (const [index, label] of LABELS.entries()) {
        await expect(
          page.locator(ROWS).nth(index).getByTestId("courier-worker-details"),
        ).toHaveText(`${label} · ${HOST_NAME}`);
      }
      expect(await stateCellX(page)).toEqual(withoutModels);
      await save(
        page,
        `other-host-${size.picture}`,
        testInfo.outputPath.bind(testInfo),
      );
    });
  });
}
