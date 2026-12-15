import { expect, test, type Locator, type Page } from "@playwright/test";
import { parse, wcagContrast } from "culori";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A tab group's block in the expanded strip, in real Chrome: the claims only
// painted pixels and real layout answer. Which tasks a block holds, its label
// and its count are in `side-tab-strip.test.tsx`; here, that the group's name
// reads on the block's own fill in every palette colour in a dark and a light
// theme (the fill is a `color-mix` over the strip's ground, which jsdom does
// not resolve), the Activity view's label line, and a split pair's inset in the
// rail's column.

test.use({ viewport: { width: 900, height: 900 } });

const LAYERED = `${fixture("side-tab-strip")}?edge=left`;
const ACTIVITY = `${fixture("side-tab-strip")}?edge=left&scene=sections`;

type Scheme = "dark" | "light";

async function openStrip(
  page: Page,
  url: string,
  scheme: Scheme,
): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  await page.goto(url);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
  await nextFrames(page, 4);
}

/** The group's name on its block, as painted: the name's colour against the block's fill. */
async function nameContrast(block: Locator, name: Locator): Promise<number> {
  const fill = await block.evaluate(
    (node) => getComputedStyle(node).backgroundColor,
  );
  const ink = await name.evaluate((node) => getComputedStyle(node).color);
  const blockColor = parse(fill);
  const nameColor = parse(ink);
  if (blockColor === undefined || nameColor === undefined) {
    throw new Error(`cannot read the fill ${fill} or the name colour ${ink}`);
  }
  return wcagContrast(nameColor, blockColor);
}

for (const scheme of ["dark", "light"] as const) {
  test(`reads the Layered view's group name at 4.5:1 on its block in every palette colour in a ${scheme} theme`, async ({
    page,
  }) => {
    await openStrip(page, LAYERED, scheme);
    const block = page.getByTestId("side-tab-group-block-fixture-group");
    const name = block.getByTestId("side-tab-group-name");
    const palette = await page.evaluate<ReadonlyArray<string>>(`(async () => {
      const { TAB_COLORS } = await import("/src/stores/tabs/tab-groups.ts");
      return TAB_COLORS.map((color) => color.value);
    })()`);

    for (const color of palette) {
      await page.evaluate(`(async () => {
        const { recolourOrganizationGroup } = await import("/src/__tests__/browser/organization-seed.ts");
        recolourOrganizationGroup("fixture-group", ${JSON.stringify(color)});
      })()`);
      // The name is set in the same commit as the fill, before paint.
      await expect
        .poll(() =>
          block.evaluate((node) =>
            node.style.getPropertyValue("--side-tab-group-color"),
          ),
        )
        .toBe(color);
      expect(await nameContrast(block, name), color).toBeGreaterThanOrEqual(
        4.5,
      );
    }
  });

  test(`reads the Activity view's group label at 4.5:1 on its block in a ${scheme} theme`, async ({
    page,
  }) => {
    await openStrip(page, ACTIVITY, scheme);
    const block = page
      .getByTestId("side-tab-group-block-fixture-group")
      .first();

    expect(
      await nameContrast(block, block.getByTestId("side-tab-group-name")),
    ).toBeGreaterThanOrEqual(4.5);
  });
}

test("reads the group's name at 4.5:1 again after the theme changes", async ({
  page,
}) => {
  await openStrip(page, LAYERED, "dark");
  const block = page.getByTestId("side-tab-group-block-fixture-group");
  const name = block.getByTestId("side-tab-group-name");
  const dark = await name.evaluate((node) => getComputedStyle(node).color);

  await page.emulateMedia({ colorScheme: "light" });

  await expect
    .poll(async () => name.evaluate((node) => getComputedStyle(node).color))
    .not.toBe(dark);
  expect(await nameContrast(block, name)).toBeGreaterThanOrEqual(4.5);
});

test("reads the group's name at 4.5:1 once a drag that outlasted a theme change ends", async ({
  page,
}) => {
  await openStrip(page, LAYERED, "dark");
  const block = page.getByTestId("side-tab-group-block-fixture-group");
  const name = block.getByTestId("side-tab-group-name");
  const setPlacements = (placements: string) =>
    page.evaluate(`(async () => {
      const { useEpicDndStore } = await import("/src/components/epic-canvas/dnd/dnd-store.ts");
      useEpicDndStore.getState().headerStripGroupPlacementsChanged(${placements});
    })()`);

  // The block paints no fill of its own while a drag has placed it, only the
  // layer beside it does, so the theme change has no fill to read the name on.
  // Placed in the lane its rows drag in: the task list's category.
  const lane = await block
    .locator("[data-strip-lane]")
    .first()
    .getAttribute("data-strip-lane");
  await setPlacements(
    `[{ groupId: "fixture-group", lane: ${JSON.stringify(lane)}, offset: 0, grow: 0, visible: true }]`,
  );
  await expect(block).toHaveAttribute("data-placed", "true");
  await page.emulateMedia({ colorScheme: "light" });
  await nextFrames(page, 4);
  await setPlacements("[]");
  await expect(block).toHaveAttribute("data-placed", "false");

  await expect
    .poll(async () => nameContrast(block, name))
    .toBeGreaterThanOrEqual(4.5);
});

test("draws the Activity view's group label as a 20px line in 11px medium text", async ({
  page,
}) => {
  await openStrip(page, ACTIVITY, "dark");
  const label = page.getByTestId("side-tab-group-label-fixture-group").first();

  const box = await label.boundingBox();
  const type = await label.evaluate((node) => {
    const style = getComputedStyle(node);
    return { size: style.fontSize, weight: style.fontWeight };
  });

  expect(box?.height).toBe(20);
  expect(type).toEqual({ size: "11px", weight: "500" });
});

// The open tabs' rows still fold a group under its header: the phone shell's
// strip draws them (the desktop task list labels a group instead).
test("seats a collapsed group's status inside its header row, at the trailing edge and on its centre line", async ({
  page,
}) => {
  await openStrip(page, `${LAYERED}&form=expanded`, "dark");
  // Delta carries an unread failure; folding a group of it puts that status
  // on the header.
  await page.evaluate(`(async () => {
    const { seedOrganizationGroup } = await import("/src/__tests__/browser/organization-seed.ts");
    seedOrganizationGroup({
      groupId: "fixture-reading-group",
      name: "Reading",
      color: "#8ab4f8",
      collapsed: true,
      refs: [{ kind: "epic", id: "fixture-delta" }],
    });
  })()`);
  const header = page.locator(
    '[data-testid^="side-tab-group-header-"][data-collapsed="true"]',
  );
  const badge = header.getByTestId("side-tab-group-badge");

  const headerBox = await header.boundingBox();
  const badgeBox = await badge.boundingBox();

  if (headerBox === null || badgeBox === null) throw new Error("no layout");
  // Inside the row's own 8px padding, and level with its centre.
  expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(
    headerBox.x + headerBox.width - 8 + 0.5,
  );
  expect(badgeBox.y + badgeBox.height / 2).toBeCloseTo(
    headerBox.y + headerBox.height / 2,
    0,
  );
  expect(badgeBox.y).toBeGreaterThanOrEqual(headerBox.y);
});

test("opens the group's editor from a grouped task's menu and keeps it open once the menu has closed", async ({
  page,
}) => {
  await openStrip(page, LAYERED, "dark");
  await page.getByTestId("tab-epic-fixture-alpha").click({ button: "right" });
  await page.getByText("Task appearance").click();

  await page.getByRole("menuitem", { name: "Edit group…" }).click();

  // The menu keeps its exit animation and takes focus back while it plays; an
  // editor opened over that is dismissed, so it opens after the menu is gone.
  await expect
    .poll(() => page.locator('[data-slot="context-menu-content"]').count())
    .toBe(0);
  await expect(page.getByRole("textbox", { name: "Group name" })).toBeVisible();
});

test("keeps a split pair in a rail column 4px inside it, as its tiles are", async ({
  page,
}) => {
  await openStrip(page, `${LAYERED}&rail=1`, "dark");
  const column = page.getByTestId("side-tab-group-column-fixture-group");
  const columnBox = await column.boundingBox();
  const pairBox = await column
    .getByTestId("split-tab-group-fixture-split")
    .boundingBox();
  const tileBox = await column
    .getByTestId("tab-epic-fixture-alpha")
    .boundingBox();

  if (columnBox === null || pairBox === null || tileBox === null) {
    throw new Error("no layout");
  }
  for (const box of [pairBox, tileBox]) {
    expect(box.x - columnBox.x).toBe(4);
    expect(columnBox.x + columnBox.width - (box.x + box.width)).toBe(4);
  }
});

const KEYBOARD_PX = 310;
const PHONE_STRIP_VIEWPORT = { width: 750, height: 780 } as const;

/**
 * A browser's keyboard, as the page sees it: a visual viewport 310px shorter
 * than the window. The page's `visualViewport` is replaced before it loads by
 * an object with the fields the placement reads (width, height, offsets, scale)
 * and the resize event, since Chromium on a desktop cannot shrink it for real.
 */
const FAKE_VISUAL_VIEWPORT = `
  const fake = new EventTarget();
  Object.assign(fake, {
    width: window.innerWidth,
    height: window.innerHeight,
    offsetLeft: 0,
    offsetTop: 0,
    pageLeft: 0,
    pageTop: 0,
    scale: 1,
  });
  Object.defineProperty(window, "visualViewport", {
    value: fake,
    configurable: true,
  });
  window.__setVisualViewportHeight = (height) => {
    fake.height = height;
    fake.dispatchEvent(new Event("resize"));
  };
`;

test.describe("group editor above the soft keyboard", () => {
  test.use({ viewport: PHONE_STRIP_VIEWPORT, deviceScaleFactor: 1 });

  test("a group's editor in a browser is not squeezed by a keyboard that shrinks the visual viewport", async ({
    page,
  }) => {
    await page.addInitScript(FAKE_VISUAL_VIEWPORT);
    await openStrip(page, LAYERED, "dark");
    await page
      .getByTestId("side-tab-group-label-fixture-group")
      .click({ button: "right" });
    const editor = page.locator('[data-slot="popover-content"]');
    await expect(editor).toBeVisible();
    await nextFrames(page, 6);
    const natural = (await editor.boundingBox())?.height ?? 0;

    const reduced = PHONE_STRIP_VIEWPORT.height - KEYBOARD_PX;
    await page.evaluate(`window.__setVisualViewportHeight(${String(reduced)})`);
    await nextFrames(page, 10);

    // Room below the label for the whole editor: it keeps its height, and
    // nothing in it scrolls.
    const box = await editor.boundingBox();
    expect(box).not.toBeNull();
    if (box === null) return;
    expect(box.height).toBeGreaterThanOrEqual(natural - 1);
    expect(
      await editor.evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
    ).toBe(true);
    const buttons = editor.getByRole("button");
    for (let index = 0; index < (await buttons.count()); index += 1) {
      const buttonBox = await buttons.nth(index).boundingBox();
      expect(buttonBox).not.toBeNull();
      if (buttonBox === null) continue;
      expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(reduced);
    }
  });

  test("a group's editor keeps its buttons above the overlaid soft keyboard", async ({
    page,
  }) => {
    await openStrip(page, LAYERED, "dark");
    // Put a group on the last row so the editor opens low in the list and must
    // shift upward when the installed app's keyboard overlays the window.
    await page.evaluate(`(async () => {
      const { seedOrganizationGroup } = await import("/src/__tests__/browser/organization-seed.ts");
      seedOrganizationGroup({
        groupId: "fixture-low-group",
        name: "Low",
        color: "#8ab4f8",
        collapsed: false,
        refs: [{ kind: "epic", id: "fixture-zeta" }],
      });
    })()`);
    await page
      .getByTestId("side-tab-group-label-fixture-low-group")
      .click({ button: "right" });
    const editor = page.locator('[data-slot="popover-content"]');
    await expect(editor).toBeVisible();

    // The installed app writes the keyboard's height first, then its state.
    await page.evaluate(
      'document.documentElement.style.setProperty("--keyboard-inset", "310px")',
    );
    await page.evaluate(
      'import("/src/lib/native-keyboard.ts").then((m) => m.setNativeKeyboardState({ open: true, transitioning: false }))',
    );
    await nextFrames(page, 10);

    const buttons = editor.getByRole("button");
    const count = await buttons.count();
    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const box = await buttons.nth(index).boundingBox();
      expect(box).not.toBeNull();
      if (box === null) continue;
      expect(box.y + box.height).toBeLessThanOrEqual(
        PHONE_STRIP_VIEWPORT.height - KEYBOARD_PX,
      );
    }
  });
});
