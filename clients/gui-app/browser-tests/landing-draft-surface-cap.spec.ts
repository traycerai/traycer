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

// A new factory's greeting card on the first screen: its choices end with
// "Something else". On a phone the greeting takes every row above the
// composer, as it does from md up, and the composer keeps its own height at
// the bottom. Before, a phone gave the composer's row 1.4fr of the free
// height: the card was cut after its first choice in a short inner scroll box
// while the space under the composer stayed empty. A new task opens on the start
// page instead (see "a new task" below), so the fixture marks its first page as a factory.
const LAST_CHOICE = "Something else";
const GREETING = "Hey Row, a factory keeps doing";
const QUESTION = "What should this factory keep doing?";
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
  await page.goto(`${fixture("landing-draft-surface-cap")}?intro=factory`);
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

    test("a new factory's greeting card's last choice is reachable above the composer", async ({
      page,
    }) => {
      await openGreeting(page);
      await shot(page, `fix1-${SIDE}-${String(width)}`);
      const choice = page.locator(VISIBLE).getByText(LAST_CHOICE);
      // The card's question is in view at the start, on the short phone too:
      // the old grid left it a sliver above the composer.
      await expect(page.locator(VISIBLE).getByText(QUESTION)).toBeInViewport({
        ratio: 1,
      });
      // 390x844 shows the whole card; 360x640 is short, and reaches the last
      // choice by scrolling the card.
      if (width === 360) await choice.scrollIntoViewIfNeeded();

      await expect(choice).toBeInViewport({ ratio: 1 });
      const composer = await rectOfLocator(page.locator(COMPOSER));
      expect((await rectOfLocator(choice)).bottom).toBeLessThanOrEqual(
        composer.top,
      );
    });

    test("a new factory's composer sits at the bottom with no empty band under it", async ({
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

  test("a new factory's greeting and the composer keep their places", async ({
    page,
  }) => {
    await openGreeting(page);
    const greeting = await rectOfLocator(
      page.locator(VISIBLE).getByText(GREETING),
    );
    const choice = await rectOfLocator(
      page.locator(VISIBLE).getByText(LAST_CHOICE),
    );
    const composer = await rectOfLocator(page.locator(COMPOSER));
    expectNear(greeting.top, 133);
    expectNear(greeting.height, 48);
    expectNear(choice.top, 439);
    expectNear(choice.bottom, 463);
    expectNear(composer.top, 632);
    expectNear(composer.bottom, 800);
  });
});

// A new task (any draft not marked as a factory) opens on the start page: the
// time-of-day hero above the box. From md up the grid gives the hero row and
// the composer row one equal share (`1fr` each) of the page below the top
// notices, so the composer's row starts at the middle of that area. The
// tolerance is 2px because layout rounds to whole pixels.
const TOLERANCE_PX = 2;
const HERO = "[data-landing-hero]";

const AreaSchema = z.object({
  areaTop: z.number(),
  areaBottom: z.number(),
  composerTop: z.number(),
  heroBottom: z.number(),
});

/** The page below the top notices: the hero row's top to the surface's bottom. */
async function measureArea(page: Page): Promise<z.infer<typeof AreaSchema>> {
  return AreaSchema.parse(
    await page.evaluate(
      ([composerSelector, heroSelector]: readonly [string, string]) => {
        const composer = document.querySelector(composerSelector);
        const hero = document.querySelector(heroSelector);
        const heroRow = composer?.previousElementSibling;
        const surface = composer?.parentElement;
        if (
          !(composer instanceof HTMLElement) ||
          !(hero instanceof HTMLElement) ||
          !(heroRow instanceof HTMLElement) ||
          !(surface instanceof HTMLElement)
        ) {
          throw new Error("the start page's rows are missing");
        }
        return {
          areaTop: heroRow.getBoundingClientRect().top,
          areaBottom: surface.getBoundingClientRect().bottom,
          composerTop: composer.getBoundingClientRect().top,
          heroBottom: hero.getBoundingClientRect().bottom,
        };
      },
      [COMPOSER, `${VISIBLE} ${HERO}`] as const,
    ),
  );
}

async function openStartPage(page: Page): Promise<void> {
  await page.goto(fixture("landing-draft-surface-cap"));
  await expect(page.locator(EDITOR)).toBeVisible();
  await expect(page.locator(`${VISIBLE} ${HERO}`)).toBeVisible();
  await nextFrames(page, 4);
  await expect(
    page.locator(VISIBLE).getByTestId("intro-draft-hero"),
  ).toHaveCount(0);
  await expect(page.locator(COMPOSER)).toHaveAttribute(
    "data-composer-placement",
    "top",
  );
}

test.describe("a new task on desktop", () => {
  test.use({ viewport: DESKTOP });

  test("opens on the start page, the hero above a box that starts at the middle of the page", async ({
    page,
  }) => {
    await openStartPage(page);

    const area = await measureArea(page);
    expect(area.heroBottom).toBeLessThanOrEqual(area.composerTop);
    expect(
      Math.abs(area.composerTop - (area.areaTop + area.areaBottom) / 2),
    ).toBeLessThanOrEqual(TOLERANCE_PX);
  });
});

test.describe("a new task on a phone", () => {
  test.use({
    viewport: PHONE,
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 1,
  });

  test("opens on the start page, the hero above the box", async ({ page }) => {
    await openStartPage(page);

    const area = await measureArea(page);
    expect(area.heroBottom).toBeLessThanOrEqual(area.composerTop);
  });
});

// A composer taller than its row (a long draft in a short window) runs past
// the page, so the start page scrolls and Send and the folder row can be
// reached. At a normal height nothing overflows, so nothing scrolls.
const SURFACE = `${VISIBLE} .landing-appearance-surface`;
const SHORT_DESKTOP = { width: 1280, height: 500 } as const;

const ScrollSchema = z.object({
  clientHeight: z.number(),
  scrollHeight: z.number(),
});

async function expectFullyInViewport(
  target: Locator,
  viewportHeight: number,
): Promise<void> {
  await expect(target).toBeVisible();
  await expect
    .poll(async () => {
      const box = await target.boundingBox();
      if (box === null) return false;
      return box.y >= 0 && box.y + box.height <= viewportHeight;
    })
    .toBe(true);
}

test.describe("a new task on a short desktop window", () => {
  test.use({ viewport: SHORT_DESKTOP });

  test("scrolls so Send and Add folder can be reached under a long draft", async ({
    page,
  }) => {
    await openStartPage(page);
    await typeTallDraft(page.locator(EDITOR));
    const send = page.locator(VISIBLE).getByRole("button", { name: "Send" });
    const addFolder = page
      .locator(VISIBLE)
      .getByRole("button", { name: "Add folder" });

    // Wheel over the page's left margin, outside the editor that scrolls on
    // its own.
    await page.mouse.move(20, SHORT_DESKTOP.height / 2);
    await page.mouse.wheel(0, 2000);

    await expectFullyInViewport(send, SHORT_DESKTOP.height);
    await expectFullyInViewport(addFolder, SHORT_DESKTOP.height);
  });
});

test.describe("a new task at a normal desktop height", () => {
  test.use({ viewport: DESKTOP });

  test("has nothing to scroll with an empty box", async ({ page }) => {
    await openStartPage(page);

    const surface = ScrollSchema.parse(
      await page.locator(SURFACE).evaluate((node) => ({
        clientHeight: node.clientHeight,
        scrollHeight: node.scrollHeight,
      })),
    );
    expect(surface.scrollHeight).toBe(surface.clientHeight);
  });
});

// A new task's "Start a factory" idea sits between the hero and the box, and
// a press fills the empty box with the set-up words and leaves the caret
// after them, so the next typed word finishes the sentence.
const IDEAS = `${VISIBLE} [data-testid="new-task-ideas"]`;
const SHELL = `${VISIBLE} [data-composer-shell]`;
const FACTORY_IDEA_TEXT = "/factory-onboarding lets build a factory for ";

for (const [label, size, mobile] of [
  ["desktop", DESKTOP, false],
  ["phone", PHONE, true],
] as const) {
  test.describe(`the Start a factory idea on ${label}`, () => {
    test.use({
      viewport: size,
      isMobile: mobile,
      hasTouch: mobile,
      deviceScaleFactor: 1,
    });

    test("sits between the hero and the box, fills the empty box on a press, leaves the caret at the end, and goes", async ({
      page,
    }) => {
      await openStartPage(page);
      const idea = page.locator(IDEAS);
      await expect(idea).toBeVisible();
      const hero = await rectOfLocator(page.locator(`${VISIBLE} ${HERO}`));
      const row = await rectOfLocator(idea);
      const shell = await rectOfLocator(page.locator(SHELL));
      expect(hero.bottom).toBeLessThanOrEqual(row.top);
      expect(row.bottom).toBeLessThanOrEqual(shell.top);
      await expect(idea).toHaveAttribute("data-offered", "true");

      await idea.getByRole("button", { name: "Start a factory" }).click();

      const editor = page.locator(EDITOR);
      await expect(editor).toHaveText(FACTORY_IDEA_TEXT);
      await expect(editor).toBeFocused();
      // The row keeps its place, so the box does not move under the pointer.
      await expect(idea).toHaveAttribute("data-offered", "false");
      await nextFrames(page, 2);
      const after = await rectOfLocator(page.locator(SHELL));
      expect(Math.abs(after.top - shell.top)).toBeLessThanOrEqual(1);
      // Typing continues from the end of the words.
      await page.keyboard.type("X");
      await expect(editor).toHaveText(`${FACTORY_IDEA_TEXT}X`);
    });

    test("is not offered on a new factory", async ({ page }) => {
      await page.goto(`${fixture("landing-draft-surface-cap")}?intro=factory`);
      await expect(page.locator(EDITOR)).toBeVisible();
      await expect(
        page.locator(VISIBLE).getByTestId("intro-draft-hero"),
      ).toBeVisible();
      await nextFrames(page, 4);

      await expect(page.locator(IDEAS)).toHaveCount(0);
    });
  });
}

test.describe("the Start a factory idea on a double click", () => {
  test.use({ viewport: DESKTOP });

  test("fills once, and the second click lands on the box, so typing goes on", async ({
    page,
  }) => {
    await openStartPage(page);
    const idea = page.locator(IDEAS);
    const editor = page.locator(EDITOR);

    await idea.getByRole("button", { name: "Start a factory" }).dblclick();
    await expect(editor).toBeFocused();
    await page.keyboard.type("AB");

    await expect(editor).toHaveText(`${FACTORY_IDEA_TEXT}AB`);
    await expect(editor).toBeFocused();
  });
});
