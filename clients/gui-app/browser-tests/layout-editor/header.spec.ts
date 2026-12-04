import { expect, test, type Page } from "@playwright/test";

import {
  canvasLoad,
  configureCanvas,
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
import { waitUntil } from "../support/layout-editor/waits.ts";

// THE APP HEADER OVER THE TASK SURFACE.
//
// `layout-editor-canvas.html` with `header=app` mounts the REAL `AppHeader`
// above the task surface, on `tabs=top` with the sidebar panel on the left and
// no window controls. That is ONE load: the theme is switched live through the probe,
// and what the other window chromes (a macOS or Windows title band, the panel
// on the right) change is the header's clearance, which `sides.spec.ts`
// measures on its own loads.
//
// The header no longer carries the tabs: the task list down the side does, so
// the cases about a tab's box in the header went with the strip. What stays is
// the frame: the surface sits flush against the header's bottom edge in both
// themes, and the account menu in the header opens below its trigger.
//
// What decides these is a box laid out by a real engine, which jsdom has none
// of. Which items the header draws is jsdom's (`app-header-bar-clusters.test.tsx`),
// as are the account menu's host rows and keyboard (`user-menu-host-section.test.tsx`).

test.use(layoutEditorUse());

const getPage = sharedPage(
  canvasLoad(
    {
      tabs: "top",
      wco: "none",
      sidebar: "left",
      surface: "epic",
      header: "app",
      account: 1,
      hosts: 1,
    },
    "document.querySelector('[data-testid=\"app-header\"]') !== null",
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

const THEMES: readonly ThemeName[] = ["light", "dark"];

/** The header's bottom edge and the surface frame's top, or `null` for either not drawn. */
function readFrame(page: Page): Promise<{
  readonly headerBottom: number | null;
  readonly frameTop: number | null;
}> {
  return page.evaluate<{
    readonly headerBottom: number | null;
    readonly frameTop: number | null;
  }>(`(() => {
    const header = document.querySelector('[data-testid="app-header"]');
    const frame = document.querySelector(${JSON.stringify(SURFACE_FRAME)});
    return {
      headerBottom: header === null ? null : header.getBoundingClientRect().bottom,
      frameTop: frame === null ? null : frame.getBoundingClientRect().top,
    };
  })()`);
}

test("the surface frame sits flush at the header's bottom edge, in both themes", async () => {
  const page = getPage();
  for (const theme of THEMES) {
    await setThemeAndWait(page, theme);
    const { headerBottom, frameTop } = await readFrame(page);
    expect(headerBottom, `${theme}: the app header`).not.toBeNull();
    expect(frameTop, `${theme}: the surface frame`).not.toBeNull();
    if (headerBottom === null || frameTop === null) return;
    expect(
      Math.abs(frameTop - headerBottom),
      `${theme}: the surface frame sits ${(frameTop - headerBottom).toFixed(1)}px off the header's bottom edge, not flush`,
    ).toBeLessThanOrEqual(0.5);
  }
});

test("the account menu in the header opens below its trigger on one click, inside the window and no wider than 256px", async () => {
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
