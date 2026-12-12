import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __playbackRowProbe?: {
      readonly setColumnWidth: (pixels: number) => void;
    };
  }
}

// What the task's status row does with the playback buttons is real layout. At
// a wide row they sit with their neighbours. Below 34rem of the row's content
// (the pill's longest label and every other item beside them) Previous, Next and
// Pause leave, so that nothing else is pushed out, wrapped or cut. Play stays
// while paused, being the way back to the music, and below that the pill's label
// is what gives way. The row is hidden under 768px, so the window stays wide and
// the row's parent is the thing narrowed. The row's container is its content
// box, inside 0.75rem of padding either side.
//
// The row and all of its items are the real ones, over a real epic store set to
// the state that shows each (see `src/__tests__/browser/playback-status-row.tsx`).
// Only the host behind them is a mock: it answers an empty worktree list and
// advertises `host.usage.summary`, and the epic's runtime has no stream.

test.use({ viewport: { width: 1280, height: 600 }, deviceScaleFactor: 1 });

const BUTTONS = [
  "epic-playback-previous",
  "epic-playback-toggle",
  "epic-playback-next",
];
const PILL = "epic-connection-pill";
const NEIGHBOURS = [
  PILL,
  "epic-write-commands-entry-point",
  "epic-usage-entry-point",
  "epic-durability-export",
  "epic-sweep-action",
];
const TRACK = "epic-playback-track";
const TITLE =
  "A very long track title that cannot fit the label beside the buttons";
const IDENTITY = `${TITLE} · Generative variant`;
const LONGEST_LABEL = "Offline — new edits not backed up";

async function open(page: Page): Promise<void> {
  await page.goto(fixture("playback-status-row"));
  await page.waitForFunction(() => window.__playbackRowProbe !== undefined);
  await page.getByTestId("epic-shell-status-row").waitFor();
  // The items settle on their own hooks, and an item that fails to mount is
  // swallowed by its boundary, so every one is waited for by what it shows, and
  // widths are read only once all of them are there with the pill at its
  // longest.
  await expect(page.getByTestId(PILL)).toHaveText(LONGEST_LABEL);
  for (const id of [...NEIGHBOURS, ...BUTTONS, TRACK]) {
    await expect(page.getByTestId(id)).toBeVisible();
  }
}

/** Whether the label is out of the layout but still in the accessibility tree. */
async function labelIsScreenReaderOnly(page: Page): Promise<boolean> {
  return page.getByTestId(TRACK).evaluate((label) => {
    const box = label.getBoundingClientRect();
    return box.width <= 1 && box.height <= 1;
  });
}

/** Sets the row's content box (the width its container query reads), in rem. */
async function setContentRem(
  page: Page,
  rem: number,
  extraPx: number,
): Promise<void> {
  await page.evaluate(
    ([remCount, extra]) => {
      const row = document.querySelector<HTMLElement>(
        '[data-testid="epic-shell-status-row"]',
      );
      if (row === null) throw new Error("no row");
      const style = getComputedStyle(row);
      const chrome =
        Number.parseFloat(style.paddingLeft) +
        Number.parseFloat(style.paddingRight);
      const fontSize = Number.parseFloat(
        getComputedStyle(document.documentElement).fontSize,
      );
      window.__playbackRowProbe?.setColumnWidth(
        remCount * fontSize + extra + chrome,
      );
    },
    [rem, extraPx] as const,
  );
  await nextFrames(page, 2);
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error(`no box for ${locator.toString()}`);
  return {
    left: box.x,
    right: box.x + box.width,
    width: box.width,
    height: box.height,
  };
}

/** The row's content box: where nothing may stick out past, either side. */
async function contentBox(
  page: Page,
): Promise<{ left: number; right: number }> {
  return page.getByTestId("epic-shell-status-row").evaluate((row) => {
    const style = getComputedStyle(row);
    const box = row.getBoundingClientRect();
    return {
      left: box.left + Number.parseFloat(style.paddingLeft),
      right: box.right - Number.parseFloat(style.paddingRight),
    };
  });
}

async function expectWhole(page: Page, ids: readonly string[]): Promise<void> {
  const content = await contentBox(page);
  for (const id of ids) {
    const box = await boxOf(page.getByTestId(id));
    expect(box.left, `${id} left`).toBeGreaterThanOrEqual(content.left - 0.5);
    expect(box.right, `${id} right`).toBeLessThanOrEqual(content.right + 0.5);
  }
  const noOverflow = await page
    .getByTestId("epic-shell-status-row")
    .evaluate((row) => row.scrollWidth <= row.clientWidth);
  expect(noOverflow).toBe(true);
}

/** Each item's height, to tell a wrapped label from one on a line. */
async function heights(page: Page, ids: readonly string[]): Promise<number[]> {
  const out: number[] = [];
  for (const id of ids) out.push((await boxOf(page.getByTestId(id))).height);
  return out;
}

test("a wide row shows Previous, Pause and Next in order, at their neighbours' height, inside the row", async ({
  page,
}) => {
  await open(page);

  for (const id of BUTTONS) await expect(page.getByTestId(id)).toBeVisible();
  const lefts: number[] = [];
  for (const id of BUTTONS)
    lefts.push((await boxOf(page.getByTestId(id))).left);
  expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
  expect(new Set(lefts).size).toBe(3);

  const usage = await boxOf(page.getByTestId("epic-usage-entry-point"));
  for (const id of BUTTONS) {
    const box = await boxOf(page.getByTestId(id));
    expect(box.height, id).toBeCloseTo(usage.height, 1);
    expect(box.width, id).toBeCloseTo(usage.width, 1);
  }
  await expectWhole(page, [...BUTTONS, ...NEIGHBOURS]);
});

test("below 34rem the buttons are gone and everything else is whole", async ({
  page,
}) => {
  await open(page);
  const wide = await heights(page, NEIGHBOURS);

  // The hide is a container query of `width < 34rem`: one pixel under it.
  await setContentRem(page, 34, -1);

  for (const id of BUTTONS) await expect(page.getByTestId(id)).toBeHidden();
  await expectWhole(page, NEIGHBOURS);
  expect(await heights(page, NEIGHBOURS)).toEqual(wide);
});

test("at 34rem the buttons are still shown and nothing overflows or wraps", async ({
  page,
}) => {
  await open(page);
  const wide = await heights(page, [...BUTTONS, ...NEIGHBOURS]);

  await setContentRem(page, 34, 0);

  for (const id of BUTTONS) await expect(page.getByTestId(id)).toBeVisible();
  await expectWhole(page, [...BUTTONS, ...NEIGHBOURS]);
  expect(await heights(page, [...BUTTONS, ...NEIGHBOURS])).toEqual(wide);
});

test("in a short row the sync pill and pending changes stay whole inside the row, and Usage, Export and sweep leave before them", async ({
  page,
}) => {
  await open(page);
  const optional = [
    "epic-usage-entry-point",
    "epic-durability-export",
    "epic-sweep-action",
  ];
  const kept = [PILL, "epic-write-commands-entry-point"];

  async function expectInsideRow(ids: readonly string[]): Promise<void> {
    const row = await boxOf(page.getByTestId("epic-shell-status-row"));
    for (const id of ids) {
      const box = await boxOf(page.getByTestId(id));
      expect(box.left, `${id} left`).toBeGreaterThanOrEqual(row.left);
      expect(box.right, `${id} right`).toBeLessThanOrEqual(row.right);
    }
  }

  for (const width of [120, 144, 180]) {
    await page.evaluate(
      (pixels) => window.__playbackRowProbe?.setColumnWidth(pixels),
      width,
    );
    await nextFrames(page, 2);
    await expectInsideRow(kept);
    if (width === 144) {
      for (const id of optional)
        await expect(page.getByTestId(id)).toBeHidden();
    }
  }

  await page.evaluate(() => window.__playbackRowProbe?.setColumnWidth(260));
  await nextFrames(page, 2);
  for (const id of [...kept, ...optional]) {
    await expect(page.getByTestId(id)).toBeVisible();
  }
  await expectInsideRow([...kept, ...optional]);
});

/** Pauses with the real button, at the wide width. */
async function pause(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
}

test("paused, below 34rem Play stays with everything whole, Previous and Next leave, and Play leaves once pressed", async ({
  page,
}) => {
  await open(page);
  await pause(page);
  const wide = await heights(page, ["epic-playback-toggle", ...NEIGHBOURS]);

  await setContentRem(page, 34, -1);

  await expect(page.getByTestId("epic-playback-toggle")).toBeVisible();
  await expect(page.getByTestId("epic-playback-previous")).toBeHidden();
  await expect(page.getByTestId("epic-playback-next")).toBeHidden();
  await expectWhole(page, ["epic-playback-toggle", ...NEIGHBOURS]);
  expect(await heights(page, ["epic-playback-toggle", ...NEIGHBOURS])).toEqual(
    wide,
  );

  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.getByTestId("epic-playback-toggle")).toBeHidden();
});

test("paused in a 360px row Play and everything else are whole, and the pill's label is what is cut", async ({
  page,
}) => {
  await open(page);
  await pause(page);
  const wide = await heights(page, ["epic-playback-toggle", ...NEIGHBOURS]);

  // The desktop's 960px minimum window less the sidebar's 600px maximum.
  await page.evaluate(() => window.__playbackRowProbe?.setColumnWidth(360));
  await nextFrames(page, 2);

  await expect(page.getByTestId("epic-playback-toggle")).toBeVisible();
  await expectWhole(page, ["epic-playback-toggle", ...NEIGHBOURS]);
  expect(await heights(page, ["epic-playback-toggle", ...NEIGHBOURS])).toEqual(
    wide,
  );
  // The label is the pill's last child: the element that truncates.
  const cut = await page
    .getByTestId(PILL)
    .locator(":scope > :last-child")
    .evaluate((label) => label.scrollWidth > label.clientWidth);
  expect(cut).toBe(true);
});

test("a row just wide enough for the label cuts the title on one line with the kind under it, inside the row, and describes the buttons by the whole identity", async ({
  page,
}) => {
  await open(page);
  // The label is the widest it is given only in a wide row, where the title
  // fits; narrowing to the threshold is what makes it cut.
  await setContentRem(page, 46, 0);

  const [title, kind] = await page
    .getByTestId(TRACK)
    .locator(":scope > span:not(.sr-only)")
    .all();
  const cut = await title.evaluate((el) => el.scrollWidth > el.clientWidth);
  expect(cut).toBe(true);
  await expect(kind).toHaveText("Generative variant");
  expect((await boxOf(kind)).left).toBeCloseTo((await boxOf(title)).left, 0);
  const labelBox = await boxOf(page.getByTestId(TRACK));
  expect(
    (await boxOf(page.getByTestId(BUTTONS[0]))).left,
  ).toBeGreaterThanOrEqual(labelBox.right - 0.5);
  await expectWhole(page, [TRACK, ...BUTTONS, ...NEIGHBOURS]);

  for (const name of ["Previous track", "Pause", "Next track"]) {
    await expect(
      page.getByRole("button", { name }),
    ).toHaveAccessibleDescription(IDENTITY);
  }
});

test("below 46rem the label leaves the layout but stays the buttons' description, and at 46rem it is still there", async ({
  page,
}) => {
  await open(page);

  await setContentRem(page, 46, 0);
  await expect(page.getByTestId(TRACK)).toBeVisible();
  expect(await labelIsScreenReaderOnly(page)).toBe(false);
  await expectWhole(page, [TRACK, ...BUTTONS, ...NEIGHBOURS]);

  await setContentRem(page, 46, -1);
  expect(await labelIsScreenReaderOnly(page)).toBe(true);
  for (const id of BUTTONS) await expect(page.getByTestId(id)).toBeVisible();
  await expectWhole(page, [...BUTTONS, ...NEIGHBOURS]);
  await expect(
    page.getByRole("button", { name: "Pause" }),
  ).toHaveAccessibleDescription(IDENTITY);
});

test("below 34rem the buttons are gone, the identity stays out of the layout, and Play keeps the description", async ({
  page,
}) => {
  await open(page);
  await pause(page);

  await setContentRem(page, 34, -1);

  expect(await labelIsScreenReaderOnly(page)).toBe(true);
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Play" }),
  ).toHaveAccessibleDescription(IDENTITY);
  await expectWhole(page, ["epic-playback-toggle", ...NEIGHBOURS]);
});

test("focusing a button shows its tooltip with the whole identity", async ({
  page,
}) => {
  await open(page);

  await page.getByRole("button", { name: "Pause" }).focus();

  await expect(page.getByRole("tooltip")).toHaveText(`Pause · ${IDENTITY}`);
});
