import { expect, test, type Page } from "@playwright/test";

import {
  canvasLoad,
  configureCanvas,
  probe,
  setThemeAndWait,
  type ThemeName,
} from "../support/layout-editor/canvas.ts";
import {
  hostMenuProblems,
  openHostMenu,
} from "../support/layout-editor/foot.ts";
import { pressKey } from "../support/layout-editor/input.ts";
import { layoutEditorUse, sharedPage } from "../support/layout-editor/pages.ts";
import { SURFACE_FRAME } from "../support/layout-editor/shell.ts";
import {
  waitForFiniteAnimations,
  waitUntil,
} from "../support/layout-editor/waits.ts";

// THE APP HEADER OVER THE TASK SURFACE.
//
// The desktop window draws no header over a task: a stored top placement is
// drawn as the task list at the left (`app-shell.tsx`). A header sits over
// the task where the phone header is active, in a narrow window, and beside
// the phone shell's strip, whose forms exist only while it is. So the frame
// is measured there, on `layout-editor-canvas.html` with `header=app`, which
// draws the REAL `AppHeader`, and the fixture's own `setStripForm`, which
// draws the phone shell's column, header and strip as the shell does: in both,
// the surface sits flush against the header's bottom edge, in both themes.
//
// The desktop header's account menu is drawn where the host-loading gate puts
// that header at the window's top (`header=loading`), and it opens below its
// trigger, inside the window and no wider than 256px.
//
// What decides these is a box laid out by a real engine, which jsdom has none
// of. Which items the header draws is jsdom's (`app-header-bar-clusters.test.tsx`),
// as are the account menu's host rows and keyboard (`user-menu-host-section.test.tsx`).

test.use(layoutEditorUse());

const THEMES: readonly ThemeName[] = ["light", "dark"];

/** Under the phone header's breakpoint (`use-narrow-window.ts`), as a phone's browser is. */
const NARROW_WINDOW = { width: 700, height: 900 } as const;

const HEADER = '[data-testid="app-header"]';

interface FrameRead {
  readonly header: {
    readonly left: number;
    readonly right: number;
    readonly bottom: number;
  } | null;
  readonly frameTop: number | null;
  readonly strip: { readonly right: number } | null;
}

/** The header, the surface frame's top and the strip, each `null` when not drawn. */
function readFrame(page: Page): Promise<FrameRead> {
  return page.evaluate<FrameRead>(`(() => {
    const header = document.querySelector(${JSON.stringify(HEADER)})?.getBoundingClientRect();
    const frame = document.querySelector(${JSON.stringify(SURFACE_FRAME)})?.getBoundingClientRect();
    const strip = document.querySelector('[data-testid="side-tab-strip"]')?.getBoundingClientRect();
    return {
      header: header === undefined ? null : { left: header.left, right: header.right, bottom: header.bottom },
      frameTop: frame === undefined ? null : frame.top,
      strip: strip === undefined ? null : { right: strip.right },
    };
  })()`);
}

/** The surface frame sits flush at the header's bottom edge, in both themes. */
async function expectFlushInBothThemes(
  page: Page,
  state: string,
): Promise<FrameRead> {
  let read: FrameRead | null = null;
  for (const theme of THEMES) {
    await setThemeAndWait(page, theme);
    read = await readFrame(page);
    const { header, frameTop } = read;
    expect(header, `${state}, ${theme}: the app header`).not.toBeNull();
    expect(frameTop, `${state}, ${theme}: the surface frame`).not.toBeNull();
    if (header === null || frameTop === null) break;
    expect(
      Math.abs(frameTop - header.bottom),
      `${state}, ${theme}: the surface frame sits ${(frameTop - header.bottom).toFixed(1)}px off the header's bottom edge, not flush`,
    ).toBeLessThanOrEqual(0.5);
  }
  if (read === null) throw new Error("no theme was measured");
  return read;
}

test.describe("the phone header", () => {
  const getPage = sharedPage(
    canvasLoad(
      {
        tabs: "top",
        wco: "none",
        sidebar: "left",
        surface: "epic",
        header: "app",
      },
      `document.querySelector(${JSON.stringify(HEADER)}) !== null`,
    ),
  );

  test.beforeEach(async () => {
    const page = getPage();
    await configureCanvas(page, {
      tabs: "top",
      collapsed: false,
      dock: "right",
      session: false,
    });
    await page.setViewportSize(NARROW_WINDOW);
    // The phone header's own menu button: the narrow window has handed the
    // header to it.
    await waitUntil(
      page,
      `document.querySelector('${HEADER} [data-testid="mobile-nav-trigger"]') !== null`,
    );
    await waitForFiniteAnimations(page);
  });

  test("in a narrow window it sits over the task, with the surface frame flush at its bottom edge, in both themes", async () => {
    const page = getPage();
    const read = await expectFlushInBothThemes(page, "narrow window");
    expect(read.strip, "a narrow window draws no strip beside the task").toBe(
      null,
    );
  });

  test("beside the phone shell's strip it sits over the task, with the surface frame flush at its bottom edge, in both themes", async () => {
    const page = getPage();
    await probe(page, 'setStripForm("expanded")');
    await waitUntil(
      page,
      `document.querySelector('[data-layout-column][data-tab-strip-placement="left"] [data-testid="side-tab-strip"]') !== null
        && document.querySelector(${JSON.stringify(HEADER)}) !== null
        && document.querySelector('${HEADER} [data-testid="mobile-nav-trigger"]') === null`,
    );
    await waitForFiniteAnimations(page);
    const read = await expectFlushInBothThemes(page, "phone shell's strip");
    expect(read.header, "the phone header").not.toBeNull();
    expect(read.strip, "the phone shell's strip").not.toBeNull();
    if (read.header === null || read.strip === null) return;
    expect(
      Math.abs(read.header.left - read.strip.right),
      `the header starts at ${read.header.left.toFixed(1)}, not at the strip's edge ${read.strip.right.toFixed(1)}`,
    ).toBeLessThanOrEqual(0.5);
  });
});

test.describe("the host-loading header", () => {
  const getPage = sharedPage(
    canvasLoad(
      {
        tabs: "top",
        wco: "none",
        sidebar: "left",
        surface: "epic",
        header: "loading",
        account: 1,
        hosts: 1,
      },
      `document.querySelector('${HEADER}[data-variant="host-loading"]') !== null`,
    ),
  );

  test.beforeEach(async () => {
    await configureCanvas(getPage(), {
      tabs: "top",
      collapsed: false,
      dock: "right",
      session: false,
    });
  });

  test("its account menu opens below its trigger on one click, inside the window and no wider than 256px", async () => {
    const page = getPage();
    await openHostMenu(page);
    expect(
      await hostMenuProblems(page, "below"),
      "G4: the account menu under the header",
    ).toEqual([]);
    await pressKey(page, "Escape");
    await waitUntil(
      page,
      `document.querySelector('[data-testid="user-menu-content"]') === null`,
    );
  });
});
