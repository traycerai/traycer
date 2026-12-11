import { expect, test, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A tall draft must scroll inside the composer. From md up the editor's
// ceiling is the shared 15rem (`max-h-[min(50vh,15rem)]`); below md the phone
// cap is 15rem as well. The composer, toolbar and send included, stays on the
// page. jsdom has no boxes, so this spec is the one that measures them.
//
// The fixture is the row-scroll page plus `ThemeProvider`. Without that
// provider the phone toolbar's options sheet throws and the draft never
// paints.

const DESKTOP = { width: 1280, height: 800 } as const;
const PHONE = { width: 390, height: 844 } as const;
const DESKTOP_EDITOR_CAP_PX = 240;
const PHONE_EDITOR_CAP_PX = 240;
const LINE_COUNT = 80;

const VISIBLE =
  '[data-surface-kind="draft"][data-visible="true"] [data-testid="landing-draft-surface"]';
const EDITOR = `${VISIBLE} [data-testid="composer-editor"]`;
const COMPOSER = `${VISIBLE} [data-composer-placement]`;

const BoxSchema = z.object({
  top: z.number(),
  bottom: z.number(),
  height: z.number(),
});
type Box = z.infer<typeof BoxSchema>;

const EditorMetricsSchema = z.object({
  clientHeight: z.number(),
  scrollHeight: z.number(),
  innerHeight: z.number(),
});
type EditorMetrics = z.infer<typeof EditorMetricsSchema>;

async function openEditor(page: Page): Promise<Locator> {
  await page.goto(fixture("landing-draft-surface-cap"));
  const editor = page.locator(EDITOR);
  await expect(editor).toBeVisible();
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(page.locator(`${EDITOR} p.is-editor-empty`)).toBeVisible();
  await nextFrames(page, 2);
  return editor;
}

/**
 * Enter submits the composer, so a newline in `pressSequentially` would send
 * the draft. `fill` inserts the text, newlines included, without that key.
 */
async function typeTallDraft(editor: Locator): Promise<void> {
  const draft = Array.from({ length: LINE_COUNT }, () => "line").join("\n");
  await editor.click();
  await editor.fill(draft);
}

async function editorMetrics(page: Page): Promise<EditorMetrics> {
  return EditorMetricsSchema.parse(
    await page.evaluate((selector: string) => {
      const editor = document.querySelector(selector);
      if (!(editor instanceof HTMLElement)) {
        throw new Error("the composer editor is missing");
      }
      return {
        clientHeight: editor.clientHeight,
        scrollHeight: editor.scrollHeight,
        innerHeight: window.innerHeight,
      };
    }, EDITOR),
  );
}

/** The composer's own box: the wrapper of the editor, the toolbar and send. */
async function readComposerBox(page: Page): Promise<Box> {
  return BoxSchema.parse(
    await page.evaluate((selector: string) => {
      const composer = document.querySelector(selector);
      if (!(composer instanceof HTMLElement)) {
        throw new Error("the composer is missing");
      }
      const editor = composer.querySelector("[data-testid='composer-editor']");
      if (!(editor instanceof HTMLElement)) {
        throw new Error("the composer editor is missing");
      }
      let wrapper = editor;
      while (wrapper.parentElement !== composer) {
        const parent = wrapper.parentElement;
        if (!(parent instanceof HTMLElement)) {
          throw new Error("the composer wrapper is missing");
        }
        wrapper = parent;
      }
      const box = wrapper.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, height: box.height };
    }, COMPOSER),
  );
}

async function expectEditorScrollsWithin(
  page: Page,
  cap: number,
): Promise<void> {
  await expect
    .poll(async () => {
      const metrics = await editorMetrics(page);
      return (
        metrics.innerHeight > 0 &&
        metrics.clientHeight <= cap &&
        metrics.scrollHeight > metrics.clientHeight
      );
    })
    .toBe(true);
  const metrics = await editorMetrics(page);
  expect(metrics.clientHeight).toBeLessThanOrEqual(cap);
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
}

test.describe("desktop", () => {
  test.use({ viewport: DESKTOP });

  test("a tall draft scrolls inside the editor and keeps the composer on the page", async ({
    page,
  }) => {
    const editor = await openEditor(page);
    await typeTallDraft(editor);
    await expectEditorScrollsWithin(page, DESKTOP_EDITOR_CAP_PX);

    const after = await readComposerBox(page);
    expect(after.bottom).toBeLessThanOrEqual(DESKTOP.height);
  });
});

test.describe("phone", () => {
  test.use({ viewport: PHONE });

  test("a tall draft stays within the phone editor cap", async ({ page }) => {
    const editor = await openEditor(page);
    await typeTallDraft(editor);
    await expectEditorScrollsWithin(page, PHONE_EDITOR_CAP_PX);
  });
});

// The bot's greeting card on the first screen: its choices end with "Something
// else". On a phone the greeting takes every row above the composer, as it
// does from md up, and the composer keeps its own height at the bottom.
// Before, a phone gave the composer's row 1.4fr of the free height: the card
// was cut after its first choice in a short inner scroll box while the space
// under the composer stayed empty.
const LAST_CHOICE = "Something else";
const GREETING = "Hey Row, I'm new here";
const SHOTS_DIR = process.env.MOBILE_S1_SHOTS_DIR;
const SIDE = process.env.MOBILE_S1_SIDE ?? "after";

interface Rect {
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
}

async function rectOfLocator(target: Locator): Promise<Rect> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("the element has no box");
  return { top: box.y, bottom: box.y + box.height, height: box.height };
}

function expectNear(actual: number, expected: number): void {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(2);
}

async function openGreeting(page: Page): Promise<void> {
  await page.goto(fixture("landing-draft-surface-cap"));
  await expect(page.locator(VISIBLE).getByText(LAST_CHOICE)).toBeAttached();
  await expect(page.locator(EDITOR)).toBeVisible();
  await nextFrames(page, 4);
}

async function shot(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  await page.screenshot({ path: `${SHOTS_DIR}/${name}.png` });
}

for (const width of [360, 390] as const) {
  const height = width === 360 ? 640 : 844;
  test.describe(`phone ${String(width)} wide`, () => {
    test.use({
      viewport: { width, height },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 1,
    });

    test("the greeting card's last choice is reachable above the composer", async ({
      page,
    }) => {
      await openGreeting(page);
      await shot(page, `fix1-${SIDE}-${String(width)}`);
      const choice = page.locator(VISIBLE).getByText(LAST_CHOICE);
      // The card's question is in view at the start, on the short phone too:
      // the old grid left it a sliver above the composer.
      await expect(
        page.locator(VISIBLE).getByText("What do you want done?"),
      ).toBeInViewport({ ratio: 1 });
      // 390x844 shows the whole card; 360x640 is short, and reaches the last
      // choice by scrolling the card.
      if (width === 360) await choice.scrollIntoViewIfNeeded();

      await expect(choice).toBeInViewport({ ratio: 1 });
      const composer = await rectOfLocator(page.locator(COMPOSER));
      expect((await rectOfLocator(choice)).bottom).toBeLessThanOrEqual(
        composer.top,
      );
    });

    test("the composer sits at the bottom with no empty band under it", async ({
      page,
    }) => {
      await openGreeting(page);

      const composer = await readComposerBox(page);
      // What is under the composer is its own picker row: well short of the
      // 200-330px band the old grid left empty.
      expect(height - composer.bottom).toBeLessThanOrEqual(100);
    });
  });
}

test.describe("desktop", () => {
  test.use({ viewport: DESKTOP });

  test("the greeting and the composer keep their places", async ({ page }) => {
    await openGreeting(page);
    const greeting = await rectOfLocator(
      page.locator(VISIBLE).getByText(GREETING),
    );
    const choice = await rectOfLocator(
      page.locator(VISIBLE).getByText(LAST_CHOICE),
    );
    const composer = await rectOfLocator(page.locator(COMPOSER));
    // Measured at 1280x800 before the phone grid changed; the desktop rows
    // did not.
    expectNear(greeting.top, 133);
    expectNear(greeting.height, 48);
    expectNear(choice.top, 439);
    expectNear(choice.bottom, 463);
    expectNear(composer.top, 632);
    expectNear(composer.bottom, 800);
  });
});
