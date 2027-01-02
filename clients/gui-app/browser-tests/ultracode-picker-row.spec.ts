import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

/**
 * The picker's Ultracode row, measured in a real browser: one line of hint
 * text whatever the model's name, the switch inside the row, the row directly
 * above the effort footer, nothing wider than the panel or the phone, the
 * picker frame, search, provider rail and effort band unmoved while the row's
 * state or the harness changes, and "Ultracode" written inside the model chip
 * after the effort, the model name truncating before it at every width.
 */

declare global {
  interface Window {
    __ultracodeRowProbe:
      | {
          readonly setOffered: (offered: "true" | "false" | "unknown") => void;
          readonly setCarried: (carried: boolean) => void;
        }
      | undefined;
  }
}

async function setOffered(
  page: Page,
  offered: "true" | "false" | "unknown",
): Promise<void> {
  await page.evaluate((value) => {
    const probe = window.__ultracodeRowProbe;
    if (probe === undefined) throw new Error("the fixture probe is missing");
    probe.setOffered(value);
  }, offered);
  const toggle = page.getByRole("switch", { name: "Ultracode" });
  if (offered === "true") {
    await expect(toggle).toBeEnabled();
    await expect(
      page.getByText("Multi-agent · uses more of your limits"),
    ).toBeVisible();
    return;
  }
  await expect(toggle).toBeDisabled();
  if (offered === "false") {
    await expect(page.getByText(/^Not offered for /)).toBeVisible();
  } else {
    await expect(
      page.getByText("Multi-agent · uses more of your limits"),
    ).toBeVisible();
  }
}

async function setCarried(page: Page, carried: boolean): Promise<void> {
  await page.evaluate((value) => {
    const probe = window.__ultracodeRowProbe;
    if (probe === undefined) throw new Error("the fixture probe is missing");
    probe.setCarried(value);
  }, carried);
  const toggle = page.getByRole("switch", { name: "Ultracode" });
  if (carried) {
    await expect(toggle).toBeEnabled();
  } else {
    await expect(toggle).toBeDisabled();
  }
}

/**
 * The row's first frames are the panel zooming in (`duration-100`, scale
 * 0.95 and a short slide). A geometry read in that window is not the resting
 * seam.
 */
async function open(page: Page, query: string): Promise<void> {
  await page.goto(`${fixture("ultracode-picker-row")}${query}`);
  await expect(page.getByTestId("picker-ultracode-row")).toBeVisible();
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  const surface = await pickerSurface(page);
  await expect(surface).toBeVisible();
  await settled(surface);
}

/**
 * The model picker as the viewport draws it: the desktop popover named
 * "Select model", or below the phone breakpoint the bottom sheet headed
 * "Model".
 */
async function pickerSurface(page: Page): Promise<Locator> {
  const phone = await page.evaluate(
    () => window.matchMedia("(width < 768px)").matches,
  );
  return page.getByRole("dialog", { name: phone ? "Model" : "Select model" });
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
}

async function box(locator: Locator): Promise<Box> {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      height: rect.height,
    };
  });
}

/**
 * One layout snapshot of several elements. A separate read per element is a
 * separate paint, and the positioned popover can move between them, so a seam
 * measured that way can report a gap the screen never had.
 */
async function boxes(
  locators: readonly [Locator, Locator, ...Locator[]],
): Promise<Box[]> {
  const handles = await Promise.all(
    locators.map((locator) => locator.elementHandle()),
  );
  return locators[0].page().evaluate((elements) => {
    return elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        right: rect.right,
        top: rect.top,
        bottom: rect.bottom,
        height: rect.height,
      };
    });
  }, handles);
}

test("the row sits directly above the effort footer", async ({ page }) => {
  await open(page, "");
  const [rowBox, bandBox] = await boxes([
    page.getByTestId("picker-ultracode-row"),
    effortOf(page),
  ]);

  expect(Math.abs(rowBox.bottom - bandBox.top)).toBeLessThanOrEqual(1);
});

test("the hint stays on one line when the model name is very long", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await open(page, "?offered=false&label=long");
  const hint = page.getByText(/^Not offered for /);

  const oneLine = await hint.evaluate((element) => {
    const style = getComputedStyle(element);
    const lineHeight = Number.parseFloat(style.lineHeight);
    return element.getBoundingClientRect().height <= lineHeight + 1;
  });

  expect(oneLine).toBe(true);
});

test("the normal hint is one line and the switch lies inside the row", async ({
  page,
}) => {
  await open(page, "");
  const row = page.getByTestId("picker-ultracode-row");
  const hint = page.getByText("Multi-agent · uses more of your limits");
  const toggle = page.getByRole("switch", { name: "Ultracode" });

  const hintOneLine = await hint.evaluate((element) => {
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight);
    return element.getBoundingClientRect().height <= lineHeight + 1;
  });
  const [rowBox, toggleBox] = await boxes([row, toggle]);

  expect(hintOneLine).toBe(true);
  expect(toggleBox.left).toBeGreaterThanOrEqual(rowBox.left);
  expect(toggleBox.right).toBeLessThanOrEqual(rowBox.right);
  expect(toggleBox.top).toBeGreaterThanOrEqual(rowBox.top);
  expect(toggleBox.bottom).toBeLessThanOrEqual(rowBox.bottom);
});

for (const variant of [
  "?offered=true",
  "?offered=false",
  "?offered=unknown",
  "?offered=true&carried=0",
]) {
  test(`the row fits a phone-width viewport (${variant})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, variant);
    const row = page.getByTestId("picker-ultracode-row");

    const rowBox = await box(row);
    const overflowsPage = await page.evaluate(
      () =>
        document.documentElement.scrollWidth >
        document.documentElement.clientWidth,
    );

    expect(rowBox.left).toBeGreaterThanOrEqual(0);
    expect(rowBox.right).toBeLessThanOrEqual(320);
    expect(overflowsPage).toBe(false);
  });
}

interface Frame {
  readonly dialog: Box;
  readonly search: Box;
  readonly rail: Box;
  readonly effort: Box;
}

function railOf(page: Page): Locator {
  return page
    .getByRole("tablist", { name: "Model providers" })
    .locator("xpath=..");
}

function effortOf(page: Page): Locator {
  return page
    .getByRole("group", { name: "Thinking effort" })
    .locator("xpath=ancestor::div[contains(@class,'border-t')][1]");
}

/**
 * The chip's text changes its width, which moves the panel's transform origin;
 * the panel transitions that for a moment before it is back in place. Measure
 * once that animation, and any still running inside the dialog, has finished.
 * The dialog's own animation list misses the thumb's slide.
 */
async function settled(locator: Locator): Promise<void> {
  await expect
    .poll(
      () =>
        locator.evaluate(
          (element) =>
            !element.getAnimations({ subtree: true }).some((animation) => {
              if (animation.playState !== "running") return false;
              const end = animation.effect?.getComputedTiming().endTime;
              return end !== Infinity;
            }),
        ),
      { intervals: [16], message: "the picker was still animating" },
    )
    .toBe(true);
}

async function frameOf(page: Page): Promise<Frame> {
  const dialog = await pickerSurface(page);
  await settled(dialog);
  const [dialogBox, search, rail, effort] = await boxes([
    dialog,
    page.getByRole("textbox", { name: /^Search/ }),
    railOf(page),
    effortOf(page),
  ]);
  return { dialog: dialogBox, search, rail, effort };
}

function expectSameFrame(actual: Frame, expected: Frame): void {
  for (const part of ["dialog", "search", "rail", "effort"] as const) {
    for (const edge of ["left", "right", "top", "bottom"] as const) {
      expect(
        Math.abs(actual[part][edge] - expected[part][edge]),
        `${part}.${edge}`,
      ).toBeLessThanOrEqual(1);
    }
  }
}

test("the provider rail runs the full height of the picker body beside the row", async ({
  page,
}) => {
  await open(page, "");
  const frame = await frameOf(page);

  expect(Math.abs(frame.rail.bottom - frame.effort.bottom)).toBeLessThanOrEqual(
    1,
  );
  expect(frame.rail.top).toBeGreaterThanOrEqual(frame.search.bottom - 1);
});

test("the frame, search, rail and effort band do not move as the row's state changes", async ({
  page,
}) => {
  await open(page, "?offered=true");
  const baseline = await frameOf(page);

  for (const offered of ["false", "unknown", "true"] as const) {
    await setOffered(page, offered);
    await nextFrames(page, 2);
    expectSameFrame(await frameOf(page), baseline);
  }

  for (const carried of [false, true]) {
    await setCarried(page, carried);
    await nextFrames(page, 2);
    expectSameFrame(await frameOf(page), baseline);
  }
});

test("the frame does not move when the harness changes to another and back", async ({
  page,
}) => {
  await open(page, "");
  const baseline = await frameOf(page);

  await page.getByRole("tab", { name: /Codex/ }).click();
  await expect(page.getByTestId("picker-ultracode-row")).toHaveCount(0);
  await nextFrames(page, 2);
  expectSameFrame(await frameOf(page), baseline);

  await page.getByRole("tab", { name: /Claude/ }).click();
  await expect(page.getByTestId("picker-ultracode-row")).toBeVisible();
  await nextFrames(page, 2);
  expectSameFrame(await frameOf(page), baseline);
});

async function inside(inner: Locator, outer: Locator): Promise<boolean> {
  const [innerBox, outerBox] = await boxes([inner, outer]);
  return (
    innerBox.left >= outerBox.left &&
    innerBox.right <= outerBox.right &&
    innerBox.top >= outerBox.top &&
    innerBox.bottom <= outerBox.bottom
  );
}

/** Whether the element shows all of its text, rather than an ellipsis. */
async function unclipped(locator: Locator): Promise<boolean> {
  return locator.evaluate(
    (element) => element.scrollWidth <= element.clientWidth,
  );
}

/**
 * The model chip. On a phone the picker is a modal sheet, which hides the
 * page behind it from the accessibility tree while it is open; the chip is
 * still drawn there.
 */
function requestedChip(page: Page): Locator {
  return page.getByRole("button", {
    name: /Ultracode requested/,
    includeHidden: true,
  });
}

test("the chip writes Ultracode after the model while the model is offered", async ({
  page,
}) => {
  await open(page, "?offered=true");
  const chip = requestedChip(page);
  const text = chip.getByText("Ultracode", { exact: true });
  await expect(text).toBeVisible();
  expect(await chip.textContent()).toBe("ClaudeOpus 5.5·Ultracode");
  expect(await inside(text, chip)).toBe(true);

  await setOffered(page, "false");
  await expect(requestedChip(page)).toHaveCount(0);
  expect(
    await page.getByRole("button", { name: /^Opus 5\.5/ }).textContent(),
  ).toBe("ClaudeOpus 5.5");
});

for (const display of ["", "&display=responsive"]) {
  test(`a long model name truncates before Ultracode on a phone (${display || "model-only"})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await open(page, `?offered=true&label=long${display}`);
    const chip = requestedChip(page);
    const text = chip.getByText("Ultracode", { exact: true });
    await expect(text).toBeVisible();

    expect(await unclipped(text)).toBe(true);
    expect(await inside(text, chip)).toBe(true);
    expect((await box(chip)).right).toBeLessThanOrEqual(320);
  });
}

test("the desktop chip reads model, effort, then Ultracode, and the name truncates first", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, "?offered=true&display=responsive");
  const chip = requestedChip(page);
  // The text the chip draws, in order. The narrow container's family name is
  // in the tree but hidden at this width, and the harness is its glyph.
  expect(
    await chip.evaluate((element) =>
      element instanceof HTMLElement
        ? element.innerText.split("\n").map((part) => part.trim())
        : [],
    ),
  ).toEqual(["Opus 5.5", "·", "High", "·", "Ultracode"]);

  await open(page, "?offered=true&display=responsive&label=long");
  const longChip = requestedChip(page);
  const text = longChip.getByText("Ultracode", { exact: true });
  const name = longChip.getByText(/^Claude Opus 5\.5/);
  await expect(text).toBeVisible();
  expect(await unclipped(text)).toBe(true);
  expect(await unclipped(longChip.getByText("High", { exact: true }))).toBe(
    true,
  );
  expect(await unclipped(name)).toBe(false);
  expect(await inside(text, longChip)).toBe(true);
});

test("a narrow desktop composer keeps Ultracode beside the harness glyph", async ({
  page,
}) => {
  // A desktop window whose composer is 400px wide: a 400px window would be a
  // phone's, which draws the picker as a sheet.
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page, "?offered=true&display=responsive&composer=400");
  const chip = requestedChip(page);
  const text = chip.getByText("Ultracode", { exact: true });

  await expect(text).toBeVisible();
  await expect(chip.getByText("Opus 5.5", { exact: true })).toBeHidden();
  await expect(chip.getByText("High", { exact: true })).toBeHidden();
  expect(await unclipped(text)).toBe(true);
  expect(await inside(text, chip)).toBe(true);
});

test("a narrow desktop composer shows all of a name whose version is in brackets", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  // The narrowest composer that still names the model.
  await open(
    page,
    "?offered=false&display=responsive&label=bracketed&composer=320",
  );
  const chip = page.getByRole("button", { name: /^Default \(Opus 5\.6\)/ });
  const name = chip.getByText("Default (Opus 5.6)", { exact: true });

  await expect(name).toBeVisible();
  expect(await unclipped(name)).toBe(true);
  expect(await inside(name, chip)).toBe(true);
});

for (const [style, display, width] of [
  ["icon-text", "", 320],
  ["icon-text", "&display=responsive", 400],
  ["icon", "&display=responsive", 400],
] as const) {
  test(`the ${style} Ultracode style keeps its mark inside the chip at ${String(width)}px (${display || "model-only"})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 });
    await open(page, `?offered=true&label=long&ultracode=${style}${display}`);
    const chip = requestedChip(page);
    const icon = chip.getByTestId("model-ultracode-icon");

    await expect(icon).toBeVisible();
    expect(await inside(icon, chip)).toBe(true);
    expect((await box(chip)).right).toBeLessThanOrEqual(width);
    const text = chip.getByText("Ultracode", { exact: true });
    if (style === "icon") {
      await expect(text).toHaveCount(0);
      return;
    }
    expect(await unclipped(text)).toBe(true);
    expect(await inside(text, chip)).toBe(true);
  });
}

test("phone search results stay above the keyboard overlay", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, "");
  const search = page.getByRole("textbox", { name: /^Search/ });
  await search.click();
  await page.evaluate(() => {
    document.documentElement.classList.add("traycer-native-keyboard");
    document.documentElement.style.setProperty("--keyboard-inset", "336px");
  });
  await search.fill("opus");
  const picker = await pickerSurface(page);
  const result = picker.getByRole("option", { name: /Opus/ });
  await expect(result).toBeVisible();
  await settled(picker);
  expect((await box(result)).bottom).toBeLessThanOrEqual(844 - 336);
  await result.click();
  await page.evaluate(() => {
    document.documentElement.style.removeProperty("--keyboard-inset");
  });
  await settled(picker);
  expect((await box(picker)).bottom).toBe(844);
});
