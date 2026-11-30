import { inflateSync } from "node:zlib";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Paint, caret, and the real clipboard. The fixture mounts the production
// prompt editor and the production sent-message renderer.

const EXAMPLE =
  "/review Compare Image#1 with @src/app.tsx and attach notes.pdf for the reviewer.";
const IMAGE_HASH = "cd".repeat(32);
const SELECTION_COLOR = "color-mix(in oklch, var(--primary) 35%, transparent)";

interface JsonNode {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: ReadonlyArray<{ type?: string }>;
  content?: JsonNode[];
}

interface Probe {
  ready: boolean;
  selection: { from: number; to: number };
  imageFetches: string[];
  copyObservation: { twins: boolean; labelHidden: boolean } | null;
  show: (preset: string) => void;
  retarget: (preset: string) => void;
  promptJSON: () => JsonNode;
  focusPrompt: () => void;
  releaseImageBytes: (result: "png" | "miss") => void;
  releaseNextImageBytes: (result: "png" | "miss") => void;
  reset: () => void;
}

declare global {
  interface Window {
    __chipSelection?: Probe;
  }
}

test.describe.configure({ mode: "default" });
test.use({
  viewport: { width: 900, height: 900 },
  deviceScaleFactor: 1,
});

let shared: Page;

test.beforeAll(async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    viewport: { width: 900, height: 900 },
    deviceScaleFactor: 1,
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  shared = await context.newPage();
  await shared.goto(fixture("chip-selection"));
  await shared.waitForFunction(
    () => window.__chipSelection?.ready === true,
    undefined,
    {
      timeout: 90_000,
    },
  );
  // After the chip listeners are installed, so this runs once they have
  // decided whether the copy draws chips as twins.
  await shared.evaluate(() => {
    document.addEventListener("copy", () => {
      const probe = window.__chipSelection;
      if (probe === undefined) return;
      const label = document.querySelector(
        "[data-composer-chip] > :not([data-composer-chip-twin])",
      );
      probe.copyObservation = {
        twins: document.documentElement.hasAttribute("data-chips-as-twins"),
        labelHidden:
          label instanceof Element &&
          getComputedStyle(label).display === "none",
      };
    });
  });
});

test.afterAll(async () => {
  await shared.context().close();
});

test.beforeEach(async () => {
  await shared.evaluate(() => {
    document.getElementById("chip-phone-select")?.remove();
    window.__chipSelection?.reset();
  });
  await nextFrames(shared, 1);
});

test("a click puts the caret on the side of the chip that was clicked", async () => {
  const kinds = [
    ["promptImage", "image-attachment"],
    ["promptFile", "file-attachment"],
    ["promptMentionOnly", "mention"],
    ["promptSlash", "slash-command"],
    ["promptBot", "mention"],
  ] as const;
  for (const [preset, kind] of kinds) {
    await show(preset);
    await clickChip(promptChip(kind), "left", 1);
    const left = await selection();
    expect(left.from).toBe(left.to);
    // A command chip only survives while it leads the prompt, so a character
    // typed on its left removes it. The caret position is the claim there.
    if (kind !== "slash-command") {
      await shared.keyboard.type("L");
      await expect.poll(() => sequence()).toEqual(["L", chipType(kind)]);
    }

    await show(preset);
    await clickChip(promptChip(kind), "right", 1);
    const right = await selection();
    expect(right.from).toBe(right.to);
    expect(right.from).toBeGreaterThan(left.from);
    await shared.keyboard.type("R");
    await expect.poll(() => sequence()).toEqual([chipType(kind), "R"]);
  }
});

test("Shift+click on a chip extends the selection through it", async () => {
  await show("promptAround");
  await shared.getByRole("textbox", { name: "Message" }).click();
  await shared.keyboard.press("Home");
  await expect.poll(async () => (await selection()).from).toBe(1);
  const before = await selection();
  await shiftClickChip(promptChip("image-attachment"), "left");
  await expect(promptChip("image-attachment")).toHaveAttribute(
    "data-chip-selected",
    "",
  );
  const after = await selection();
  expect(after.from).toBe(before.from);
  expect(after.to).toBeGreaterThan(before.to);
});

test("a double-click on a chip selects that chip", async () => {
  await show("promptAround");
  await clickChip(promptChip("mention"), "left", 2);
  await expect(promptChip("mention")).toHaveAttribute("data-chip-selected", "");
  await expect(promptChip("image-attachment")).not.toHaveAttribute(
    "data-chip-selected",
  );
  const selected = await selection();
  expect(selected.to - selected.from).toBe(1);
});

test("a triple-click on a chip selects its paragraph", async () => {
  await show("promptAround");
  await clickChip(promptChip("image-attachment"), "left", 3);
  await expect(promptChip("image-attachment")).toHaveAttribute(
    "data-chip-selected",
    "",
  );
  await expect(promptChip("mention")).toHaveAttribute("data-chip-selected", "");
  const selected = await selection();
  expect(selected.to - selected.from).toBeGreaterThan(1);
});

test("one arrow press passes an @-mention", async () => {
  await show("promptMention");
  await clickChip(promptChip("mention"), "left", 1);
  await shared.keyboard.press("ArrowRight");
  await shared.keyboard.type("Z");
  await expect.poll(() => projected()).toMatch(/«mention»Z/);

  await show("promptMention");
  await clickChip(promptChip("mention"), "right", 1);
  await shared.keyboard.press("ArrowLeft");
  await shared.keyboard.type("Z");
  await expect.poll(() => projected()).toMatch(/Z«mention»/);
});

test("Shift+Arrow, a drag, and Select all include a chip", async () => {
  await show("promptAround");
  await shared.getByRole("textbox", { name: "Message" }).click();
  await shared.keyboard.press("Home");
  for (let step = 0; step < 12; step += 1) {
    await shared.keyboard.press("Shift+ArrowRight");
  }
  await expect(promptChip("image-attachment")).toHaveAttribute(
    "data-chip-selected",
    "",
  );

  await show("promptAround");
  const start = await wordPoint("[data-composer-editor]", "hello", "start");
  const end = await wordPoint("[data-composer-editor]", "world", "end");
  await shared.mouse.move(start.x, start.y);
  await shared.mouse.down();
  await shared.mouse.move(end.x, end.y, { steps: 8 });
  await shared.mouse.up();
  await expect(promptChip("mention")).toHaveAttribute("data-chip-selected", "");

  await show("promptAround");
  await shared.getByRole("textbox", { name: "Message" }).click();
  await shared.keyboard.press("ControlOrMeta+a");
  await expect(promptChip("image-attachment")).toHaveAttribute(
    "data-chip-selected",
    "",
  );
  await expect(promptChip("mention")).toHaveAttribute("data-chip-selected", "");
});

test("the file chip's remove button removes the file and leaves the text", async () => {
  await show("promptFileText");
  await shared.getByRole("button", { name: "Remove notes.pdf" }).click();
  await expect.poll(() => nodes("fileAttachment")).toEqual([]);
  await expect.poll(() => projected()).toContain("keep");
  await expect.poll(() => projected()).toContain("this");
});

test("a covered chip in the prompt box takes the selection colour and loses it when the selection collapses", async () => {
  await show("promptAround");
  const chip = promptChip("image-attachment");
  const before = await paintOf(chip);
  const hello = await wordPoint("[data-composer-editor]", "hello", "start");
  const helloEnd = await wordPoint("[data-composer-editor]", "hello", "end");
  await drag(hello, helloEnd);
  await expect(chip).not.toHaveAttribute("data-chip-selected");

  await shared.keyboard.press("ControlOrMeta+a");
  await expect(chip).toHaveAttribute("data-chip-selected", "");
  const covered = await paintOf(chip);
  const selectionColor = await swatch(SELECTION_COLOR);
  expect(covered.background).toBe(selectionColor);
  expect(covered.radius).toBe(before.radius);
  expect(covered.width).toBe(before.width);
  expect(covered.height).toBe(before.height);

  await shared.keyboard.press("ArrowRight");
  await expect(chip).not.toHaveAttribute("data-chip-selected");
  const cleared = await paintOf(chip);
  expect(cleared.background).toBe(before.background);
  expect(cleared.radius).toBe(before.radius);
  expect(cleared.width).toBe(before.width);
  expect(cleared.height).toBe(before.height);
});

test("a covered chip in a sent message takes the selection colour and loses it when the selection collapses", async () => {
  await show("sentTint");
  const chip = sentChip("image-attachment");
  const before = await paintOf(chip);
  const hello = await wordPoint("[data-sent='a']", "hello", "start");
  const helloEnd = await wordPoint("[data-sent='a']", "hello", "end");
  await drag(hello, helloEnd);
  await expect(chip).not.toHaveAttribute("data-chip-selected");
  // A press on the selection already made would drag that text instead of
  // starting a new one.
  await shared.mouse.click(20, 500);

  const start = await wordPoint("[data-sent='a']", "hello", "start");
  const end = await wordPoint("[data-sent='a']", "world", "end");
  await drag(start, end);
  await expect(chip).toHaveAttribute("data-chip-selected", "");
  expect((await paintOf(chip)).background).toBe(await swatch(SELECTION_COLOR));
  expect((await paintOf(chip)).radius).toBe(before.radius);
  expect((await paintOf(chip)).width).toBe(before.width);
  expect((await paintOf(chip)).height).toBe(before.height);

  await shared.mouse.click(hello.x, hello.y);
  await nextFrames(shared, 1);
  await expect(chip).not.toHaveAttribute("data-chip-selected");
  expect((await paintOf(chip)).background).toBe(before.background);
});

test("a chip alone in its paragraph, selected through its twin, is tinted and pastes as an image", async () => {
  await show("sentChipOnly");
  await selectTwinInterior("[data-sent='a']");
  const chip = sentChip("image-attachment");
  await expect(chip).toHaveAttribute("data-chip-selected", "");
  await releaseImageBytes();
  await copyText();
  await pasteIntoPrompt();
  await expect.poll(() => nodes("imageAttachment")).toHaveLength(1);
  const image = await nodeOf("imageAttachment");
  expect(image.attrs?.b64content).toBeTruthy();
  expect(image.attrs?.hash ?? null).toBeNull();
  expect(await projected()).not.toContain("Image#1");
});

test("a triple-click in a sent message selects the paragraph, including a chip at its start", async () => {
  await show("sentLeading");
  const rest = await wordPoint("[data-sent='a']", "rest", "start");
  await shared.mouse.click(rest.x, rest.y, { clickCount: 3 });
  await expect(sentChip("slash-command")).toHaveAttribute(
    "data-chip-selected",
    "",
  );
  await expect.poll(() => selectedString()).toContain("rest of the line");
});

test("a double-click on a chip in a sent message selects nothing", async () => {
  await show("sentChipOnly");
  await clickChip(sentChip("image-attachment"), "left", 2);
  await nextFrames(shared, 2);
  expect(await selectedCollapsed()).toBe(true);
  await expect(sentChip("image-attachment")).not.toHaveAttribute(
    "data-chip-selected",
  );
});

test("copying a sent message keeps every chip on its line", async () => {
  await show("sentExample");
  await selectContents("[data-sent='a'] p");
  const copied = await copyText();
  expect(copied.trim()).toBe(EXAMPLE);
  expect(copied).not.toContain("\n");
  expect(copied).not.toContain("KiB");
});

test("a copy across two sent messages and an agent reply keeps each message's chips on their line", async () => {
  await show("sentPair");
  const start = await wordPoint("[data-sent='a']", "Compare", "start");
  const end = await wordPoint("[data-sent='b']", "here", "end");
  await drag(start, end);
  const copied = await copyText();
  expect(copied).toContain(
    "Compare Image#1 with @src/app.tsx and attach notes.pdf for the reviewer.",
  );
  expect(copied).toContain("agent says hello");
  expect(copied).toContain("Second note @src/app.tsx here");
  expect(copied).not.toMatch(/Compare\s*\n+\s*Image#1/);
  expect(copied).not.toMatch(/Second note\s*\n+\s*@src\/app\.tsx/);
});

test("a sent selection with an image pastes as real chips, with the image bytes", async () => {
  await show("sentRich");
  await selectContents("[data-sent='a'] [data-sent-content] > *");
  await releaseImageBytes();
  await copyText();
  await pasteIntoPrompt();
  await expect.poll(() => nodes("mention")).toHaveLength(1);
  expect((await nodeOf("mention")).attrs?.path).toBe("src/app.tsx");
  const image = await nodeOf("imageAttachment");
  expect(image.attrs?.b64content).toBeTruthy();
  expect(image.attrs?.hash ?? null).toBeNull();
  expect(await marked("bold")).toContain("See");
  expect(await marked("code")).toContain("snippet");
  expect((await nodes("bulletList")).length).toBe(1);
  expect(await projected()).toContain("item");
});

test("an image copied before its bytes arrive keeps its hash", async () => {
  await show("sentChipOnly");
  await selectTwinInterior("[data-sent='a']");
  await expect.poll(() => fetchCount()).toBeGreaterThan(0);
  await copyText();
  await pasteIntoPrompt();
  const image = await nodeOf("imageAttachment");
  expect(image.attrs?.hash).toBe("cd".repeat(32));
  expect(image.attrs?.b64content ?? null).toBeNull();
});

test("copying only the second image in the prompt box copies Image#2", async () => {
  await show("promptTwoImages");
  await clickChip(promptChip("image-attachment").nth(1), "left", 2);
  expect(await copyText()).toBe("Image#2");
});

test("copy and cut in the prompt box use the same chip text as a sent message", async () => {
  await show("promptExample");
  await shared.getByRole("textbox", { name: "Message" }).click();
  await shared.keyboard.press("ControlOrMeta+a");
  expect((await copyText()).trim()).toBe(EXAMPLE);

  await show("promptExample");
  await shared.getByRole("textbox", { name: "Message" }).click();
  await shared.keyboard.press("ControlOrMeta+a");
  await shared.evaluate(() => navigator.clipboard.writeText(""));
  await shared.keyboard.press("ControlOrMeta+x");
  await expect.poll(() => clipboardText()).toBe(EXAMPLE);
  await expect.poll(() => nodes("slashCommand")).toEqual([]);
  await expect.poll(() => nodes("imageAttachment")).toEqual([]);
  await expect.poll(() => projected()).not.toContain("Compare");
});

test("an unselected sent chip paints the same with and without its clipboard twin", async () => {
  await show("sentKinds");
  await nextFrames(shared, 2);
  for (const kind of [
    "image-attachment",
    "file-attachment",
    "mention",
    "slash-command",
  ]) {
    const chip = sentChip(kind);
    const shot = { animations: "disabled" as const, caret: "hide" as const };
    const before = await chip.boundingBox();
    if (before === null) throw new Error(`${kind} has no box`);
    const withTwin = await chip.screenshot(shot);
    await chip.locator("[data-composer-chip-twin]").evaluate((element) => {
      element.remove();
    });
    await nextFrames(shared, 2);
    const after = await chip.boundingBox();
    if (after === null) throw new Error(`${kind} has no box`);
    expect(after.width, kind).toBe(before.width);
    expect(after.height, kind).toBe(before.height);
    const delta = paintDelta(withTwin, await chip.screenshot(shot));
    // The border antialiases by a couple of levels between paints. A twin that
    // drew anything would move far more than that.
    expect(delta.maxChannel, kind).toBeLessThanOrEqual(4);
    expect(delta.pixels, kind).toBeLessThanOrEqual(12);
  }
});

test("a selection across an ordered list starting at 5 pastes as that list, with its chips", async () => {
  await show("sentOrdered");
  await shared.evaluate(() => {
    const items = document.querySelectorAll("[data-sent='a'] li");
    if (items.length < 2) throw new Error("list items missing");
    const first = items[0];
    const second = items[1];
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(second, second.childNodes.length);
    const content = first.closest("[data-sent-content]");
    if (content instanceof HTMLElement) content.focus();
    const selection = document.getSelection();
    if (selection === null) throw new Error("no selection");
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await copyText();
  await pasteIntoPrompt();
  const list = await nodeOf("orderedList");
  expect(list.attrs?.start).toBe(5);
  expect((await nodeOf("mention")).attrs?.path).toBe("src/app.tsx");
  expect((await nodeOf("fileAttachment")).attrs?.fileName).toBe("notes.pdf");
});

test("Shift+click on a chip after Select all in a list, then typing, keeps the list", async () => {
  await show("promptList");
  await shared.getByRole("textbox", { name: "Message" }).click();
  await shared.keyboard.press("ControlOrMeta+a");
  await shiftClickChip(promptChip("mention"), "left");
  await shared.keyboard.type("Z");
  await expect.poll(() => nodes("bulletList")).toHaveLength(1);
  await expect.poll(() => projected()).toContain("kept");
});

test("a file whose name has two spaces copies with both from a sent message", async () => {
  await show("sentDoubleSpace");
  await selectContents("[data-sent='a'] p");
  const copied = await copyText();
  expect(copied).toContain("Q1  report.pdf");
});

test("a selection inside a code block, with no chip, pastes back as a code block with its indentation", async () => {
  await show("sentCode");
  await selectContents("[data-sent='a'] pre");
  await copyText();
  await pasteIntoPrompt();
  const block = await nodeOf("codeBlock");
  const code = (block.content ?? []).map((node) => node.text ?? "").join("");
  expect(code).toContain("  indented");
  expect(code).toContain("    more");
});

test("a phone selection copies each chip once, inside one message and across two, then the chips draw again", async () => {
  await forceSelectableLabels();
  await show("sentExample");
  const fileName = sentChip("file-attachment").locator("span", {
    hasText: "notes.pdf",
  });
  expect(
    await fileName
      .first()
      .evaluate((element) => getComputedStyle(element).userSelect),
  ).toBe("text");
  await selectContents("[data-sent='a'] p");
  const copied = await copyText();
  expect(copied.trim()).toBe(EXAMPLE);
  expect(copied).not.toContain("\n");
  expect(copied).not.toContain("KiB");
  expect(occurrences(copied, "notes.pdf")).toBe(1);
  expect(occurrences(copied, "Image#1")).toBe(1);
  expect(occurrences(copied, "/review")).toBe(1);
  expect(occurrences(copied, "app.tsx")).toBe(1);
  const inside = await copyObservation();
  expect(inside.twins).toBe(true);
  expect(inside.labelHidden).toBe(true);
  await expectChipsDrawnAgain();

  await show("sentPair");
  const start = await wordPoint("[data-sent='a']", "Compare", "start");
  const end = await wordPoint("[data-sent='b']", "here", "end");
  await drag(start, end);
  const across = await copyText();
  expect(across).toContain(
    "Compare Image#1 with @src/app.tsx and attach notes.pdf for the reviewer.",
  );
  expect(across).toContain("agent says hello");
  expect(across).toContain("Second note @src/app.tsx here");
  expect(across).not.toMatch(/Compare\s*\n+\s*Image#1/);
  expect(across).not.toMatch(/Second note\s*\n+\s*@src\/app\.tsx/);
  expect(across).not.toContain("KiB");
  expect(occurrences(across, "notes.pdf")).toBe(1);
  expect(occurrences(across, "Image#1")).toBe(1);
  expect(occurrences(across, "app.tsx")).toBe(2);
  const spanning = await copyObservation();
  expect(spanning.twins).toBe(true);
  expect(spanning.labelHidden).toBe(true);
  await expectChipsDrawnAgain();
});

test("a selection that ends on a file chip's label copies the whole file", async () => {
  await forceSelectableLabels();
  await show("sentSeeFile");
  await selectSeeFile("label-end");
  await expect(sentChip("file-attachment")).toHaveAttribute(
    "data-chip-selected",
    "",
  );
  const copied = await copyText();
  expect(copied).toBe("see notes.pdf");
  expect(copied).not.toContain("KiB");
});

test("a selection of a file chip's label copies the file name", async () => {
  await forceSelectableLabels();
  await show("sentSeeFile");
  await selectSeeFile("label-only");
  const copied = await copyText();
  expect(copied).toBe("notes.pdf");
  expect(copied).not.toContain("KiB");
  expect(copied).not.toContain("see");
});

test("a selection that ends at the start of a file chip's twin leaves the file out", async () => {
  await show("sentSeeFile");
  await selectSeeFile("twin-start");
  await expect(sentChip("file-attachment")).not.toHaveAttribute(
    "data-chip-selected",
  );
  expect(await copyText()).toBe("see ");
});

test("a backward selection that ends on a file chip's label stays backward after the copy", async () => {
  await forceSelectableLabels();
  await show("sentSeeFile");
  await selectSeeFile("backward-label");
  expect(await selectionDirection()).toBe("backward");
  expect(await copyText()).toBe("see notes.pdf");
  expect(await selectionDirection()).toBe("backward");
});

test("a caret in a chip's twin copies nothing", async () => {
  await show("sentSeeFile");
  await shared.evaluate(() => navigator.clipboard.writeText("kept"));
  await selectSeeFile("caret");
  await copySelection();
  await nextFrames(shared, 2);
  expect(await clipboardText()).toBe("kept");
  expect((await copyObservation()).twins).toBe(false);
});

test("a drag across two sent messages pastes each image's bytes", async () => {
  await show("sentImagePair");
  await expect(shared.locator("[data-sent='b']")).toBeVisible();
  const twin = (label: string) =>
    shared.locator(`[data-sent='${label}'] [data-composer-chip-twin]`);
  await expect(twin("a")).toHaveAttribute("data-hash", IMAGE_HASH);
  await expect(twin("a")).not.toHaveAttribute("data-b64content");
  await expect(twin("b")).toHaveAttribute("data-hash", IMAGE_HASH);
  await expect(twin("b")).not.toHaveAttribute("data-b64content");
  const start = await wordPoint("[data-sent='a']", "Left", "start");
  const end = await wordPoint("[data-sent='b']", "far", "end");
  await drag(start, end);
  await expect.poll(() => fetchCount()).toBe(2);
  await releaseImageBytes();
  await expect
    .poll(() => twin("a").getAttribute("data-b64content"))
    .toBeTruthy();
  await expect
    .poll(() => twin("b").getAttribute("data-b64content"))
    .toBeTruthy();
  await expect(twin("a")).not.toHaveAttribute("data-hash");
  await expect(twin("b")).not.toHaveAttribute("data-hash");
  await copyText();
  await pasteIntoPrompt();
  await expect.poll(() => nodes("imageAttachment")).toHaveLength(2);
  for (const image of await nodes("imageAttachment")) {
    expect(image.attrs?.b64content).toBeTruthy();
    expect(image.attrs?.hash ?? null).toBeNull();
  }
});

test("a press in one sent message fetches an image only for that message", async () => {
  await show("sentSameImage");
  await expect(shared.locator("[data-sent='b']")).toBeVisible();
  const twin = (label: string) =>
    shared.locator(`[data-sent='${label}'] [data-composer-chip-twin]`);
  await expect(twin("a")).toHaveAttribute("data-hash", IMAGE_HASH);
  await expect(twin("b")).toHaveAttribute("data-hash", IMAGE_HASH);
  const before = await wordPoint("[data-sent='a']", "before", "start");
  await shared.mouse.click(before.x, before.y);
  await expect.poll(() => fetchCount()).toBe(1);
  await releaseImageBytes();
  await expect
    .poll(() => twin("a").getAttribute("data-b64content"))
    .toBeTruthy();
  await expect(twin("a")).not.toHaveAttribute("data-hash");
  await expect(twin("b")).toHaveAttribute("data-hash", IMAGE_HASH);
  await expect(twin("b")).not.toHaveAttribute("data-b64content");
  expect(await fetchCount()).toBe(1);
});

test("a fetch that answers after its image is gone does not fill the image drawn since", async () => {
  await show("sentChipOnly");
  await selectTwinInterior("[data-sent='a']");
  await expect.poll(() => fetchCount()).toBe(1);
  await retarget("sentWords");
  await expect(
    shared.locator("[data-sent='a'] [data-composer-chip]"),
  ).toHaveCount(0);
  expect(await fetchCount()).toBe(1);
  await retarget("sentChipOnly");
  const twin = shared.locator("[data-sent='a'] [data-composer-chip-twin]");
  await expect(twin).toHaveCount(1);
  if ((await fetchCount()) === 1) await selectTwinInterior("[data-sent='a']");
  await expect.poll(() => fetchCount()).toBe(2);
  await releaseNext("png");
  await nextFrames(shared, 2);
  await expect(twin).toHaveAttribute("data-hash", IMAGE_HASH);
  await expect(twin).not.toHaveAttribute("data-b64content");
  await releaseNext("png");
  await expect.poll(() => twin.getAttribute("data-b64content")).toBeTruthy();
  await expect(twin).not.toHaveAttribute("data-hash");
});

function occurrences(text: string, needle: string): number {
  let count = 0;
  let from = 0;
  while (from < text.length) {
    const at = text.indexOf(needle, from);
    if (at < 0) return count;
    count += 1;
    from = at + needle.length;
  }
  return count;
}

async function forceSelectableLabels(): Promise<void> {
  await shared.evaluate(() => {
    const style = document.createElement("style");
    style.id = "chip-phone-select";
    // A phone's selection handles take a chip's label despite select-none.
    style.textContent =
      "[data-composer-chip] * { -webkit-user-select: text !important; user-select: text !important; }";
    document.head.appendChild(style);
  });
}

async function copyObservation(): Promise<{
  twins: boolean;
  labelHidden: boolean;
}> {
  return shared.evaluate(() => {
    const observed = window.__chipSelection?.copyObservation ?? null;
    if (observed === null) throw new Error("copy was not observed");
    return observed;
  });
}

async function expectChipsDrawnAgain(): Promise<void> {
  await nextFrames(shared, 2);
  await expect(shared.locator("html")).not.toHaveAttribute(
    "data-chips-as-twins",
  );
  const label = shared
    .locator("[data-sent='a'] [data-composer-chip='file-attachment'] span")
    .filter({ hasText: /^notes\.pdf$/ })
    .first();
  await expect(label).toBeVisible();
  expect(
    await label.evaluate((element) => getComputedStyle(element).display),
  ).not.toBe("none");
}

async function retarget(preset: string): Promise<void> {
  await shared.evaluate(
    (name) => window.__chipSelection?.retarget(name),
    preset,
  );
}

async function releaseNext(result: "png" | "miss"): Promise<void> {
  await shared.evaluate(async (value) => {
    window.__chipSelection?.releaseNextImageBytes(value);
    await Promise.resolve();
    await Promise.resolve();
  }, result);
}

async function selectionDirection(): Promise<
  "forward" | "backward" | "collapsed"
> {
  return shared.evaluate(() => {
    const selection = document.getSelection();
    if (
      selection === null ||
      selection.anchorNode === null ||
      selection.focusNode === null ||
      selection.isCollapsed
    ) {
      return "collapsed";
    }
    const probe = document.createRange();
    probe.setStart(selection.anchorNode, selection.anchorOffset);
    probe.setEnd(selection.focusNode, selection.focusOffset);
    return probe.collapsed ? "backward" : "forward";
  });
}

interface SeeFileText {
  readonly scope: Element;
  readonly lead: Text;
  readonly label: Text;
  readonly twin: Text;
  readonly twinElement: Element;
  readonly at: number;
}

async function selectSeeFile(
  mode: "label-end" | "label-only" | "twin-start" | "backward-label" | "caret",
): Promise<void> {
  await shared.evaluate((which) => {
    const found = findSeeFileText();
    const content = found.scope.querySelector("[data-sent-content]");
    if (content instanceof HTMLElement) content.focus();
    const selection = document.getSelection();
    if (selection === null) throw new Error("no selection");
    placeSeeFileSelection(selection, found, which);

    function findSeeFileText(): SeeFileText {
      const scope = document.querySelector("[data-sent='a']");
      if (scope === null) throw new Error("no message");
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      let lead: Text | null = null;
      let label: Text | null = null;
      let twin: Text | null = null;
      for (
        let node = walker.nextNode();
        node !== null;
        node = walker.nextNode()
      ) {
        if (!(node instanceof Text)) continue;
        const hit = seeFileHit(node);
        if (hit === "lead") lead = node;
        if (hit === "label") label = node;
        if (hit === "twin") twin = node;
      }
      if (lead === null || label === null || twin === null) {
        throw new Error("see file text missing");
      }
      const twinElement = twin.parentElement;
      if (
        twinElement === null ||
        !twinElement.hasAttribute("data-composer-chip-twin")
      ) {
        throw new Error("twin element missing");
      }
      const at = lead.textContent.indexOf("see");
      if (at < 0) throw new Error("see");
      return { scope, lead, label, twin, twinElement, at };
    }

    function seeFileHit(node: Text): "lead" | "label" | "twin" | "none" {
      const parent = node.parentElement;
      const inTwin = parent?.closest("[data-composer-chip-twin]") !== null;
      const inChip = parent?.closest("[data-composer-chip]") !== null;
      const value = node.textContent;
      if (!inChip && value.includes("see")) return "lead";
      if (inChip && !inTwin && value === "notes.pdf") return "label";
      if (inTwin && value === "notes.pdf") return "twin";
      return "none";
    }

    function placeSeeFileSelection(
      selection: Selection,
      found: SeeFileText,
      which: typeof mode,
    ): void {
      const { lead, label, twin, twinElement, at } = found;
      if (which === "label-end") {
        selection.setBaseAndExtent(lead, at, label, label.length);
        return;
      }
      if (which === "label-only") {
        selection.setBaseAndExtent(label, 0, label, label.length);
        return;
      }
      if (which === "twin-start") {
        selection.setBaseAndExtent(lead, at, twinElement, 0);
        return;
      }
      if (which === "backward-label") {
        selection.setBaseAndExtent(label, label.length, lead, at);
        return;
      }
      selection.collapse(twin, 0);
    }
  }, mode);
}

async function show(preset: string): Promise<void> {
  await shared.evaluate((name) => window.__chipSelection?.show(name), preset);
  if (preset.startsWith("sent")) {
    await expect(shared.locator("[data-sent='a']")).toBeVisible();
  }
  if (preset.startsWith("prompt")) {
    await expect(
      shared.locator("[data-composer-editor] [data-composer-chip]").first(),
    ).toBeVisible();
  }
}

function promptChip(kind: string): Locator {
  return shared.locator(
    `[data-composer-editor] [data-composer-chip="${kind}"]`,
  );
}

function sentChip(kind: string): Locator {
  return shared.locator(`[data-sent="a"] [data-composer-chip="${kind}"]`);
}

async function shiftClickChip(
  chip: Locator,
  side: "left" | "right",
): Promise<void> {
  // The mouse click's own modifier list is not what this Playwright build puts
  // on the event. The keyboard's held Shift is.
  await shared.keyboard.down("Shift");
  try {
    await clickChip(chip, side, 1);
  } finally {
    await shared.keyboard.up("Shift");
  }
}

async function clickChip(
  chip: Locator,
  side: "left" | "right",
  clickCount: number,
): Promise<void> {
  const box = await chip.boundingBox();
  if (box === null) throw new Error("chip has no box");
  const button = chip.locator("button");
  let x = side === "left" ? box.x + 4 : box.x + box.width - 4;
  if (side === "right" && (await button.count()) > 0) {
    const buttonBox = await button.boundingBox();
    if (buttonBox !== null) {
      x = (box.x + box.width / 2 + buttonBox.x) / 2;
    }
  }
  const y = box.y + box.height / 2;
  await shared.mouse.click(x, y, { clickCount });
}

async function selection(): Promise<{ from: number; to: number }> {
  return shared.evaluate(
    () => window.__chipSelection?.selection ?? { from: 0, to: 0 },
  );
}

async function prompt(): Promise<JsonNode> {
  return shared.evaluate(() => window.__chipSelection?.promptJSON() ?? {});
}

function chipType(kind: string): string {
  if (kind === "image-attachment") return "imageAttachment";
  if (kind === "file-attachment") return "fileAttachment";
  if (kind === "slash-command") return "slashCommand";
  return "mention";
}

async function sequence(): Promise<string[]> {
  const node = await prompt();
  const paragraph = node.content?.[0];
  return (paragraph?.content ?? [])
    .map((child) =>
      child.type === "text" ? (child.text ?? "") : (child.type ?? ""),
    )
    .filter((part) => part !== "");
}

async function projected(): Promise<string> {
  const parts: string[] = [];
  const walk = (node: JsonNode): void => {
    if (node.type === "text") parts.push(node.text ?? "");
    else if (
      node.type !== undefined &&
      node.type !== "doc" &&
      node.type !== "paragraph"
    ) {
      parts.push(`«${node.type}»`);
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(await prompt());
  return parts.join("");
}

async function nodeOf(type: string): Promise<JsonNode> {
  const found = await nodes(type);
  if (found.length === 0) throw new Error(`missing ${type}`);
  return found[0];
}

async function nodes(type: string): Promise<JsonNode[]> {
  const found: JsonNode[] = [];
  const walk = (node: JsonNode): void => {
    if (node.type === type) found.push(node);
    for (const child of node.content ?? []) walk(child);
  };
  walk(await prompt());
  return found;
}

async function marked(mark: string): Promise<string> {
  const parts: string[] = [];
  const walk = (node: JsonNode): void => {
    if (
      node.type === "text" &&
      node.marks?.some((item) => item.type === mark)
    ) {
      parts.push(node.text ?? "");
    }
    for (const child of node.content ?? []) walk(child);
  };
  walk(await prompt());
  return parts.join("");
}

interface Point {
  readonly x: number;
  readonly y: number;
}

async function wordPoint(
  root: string,
  word: string,
  edge: "start" | "end",
): Promise<Point> {
  const point = await shared.evaluate(
    ({ rootSelector, needle, which }) => {
      const scope = document.querySelector(rootSelector);
      if (scope === null) return null;
      const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
      for (
        let node = walker.nextNode();
        node !== null;
        node = walker.nextNode()
      ) {
        if (node.parentElement?.closest("[data-composer-chip]") !== null)
          continue;
        const value = node.textContent ?? "";
        const at = value.indexOf(needle);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        const box = range.getBoundingClientRect();
        if (box.width === 0 && box.height === 0) continue;
        return {
          x: which === "start" ? box.left + 1 : box.right - 1,
          y: box.top + box.height / 2,
        };
      }
      return null;
    },
    { rootSelector: root, needle: word, which: edge },
  );
  if (point === null) throw new Error(`no “${word}” in ${root}`);
  return point;
}

async function drag(start: Point, end: Point): Promise<void> {
  await shared.mouse.move(start.x, start.y);
  await shared.mouse.down();
  await shared.mouse.move(end.x, end.y, { steps: 10 });
  await shared.mouse.up();
}

async function paintOf(chip: Locator): Promise<{
  background: string;
  radius: string;
  width: number;
  height: number;
}> {
  return chip.evaluate((element) => {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    return {
      background: style.backgroundColor,
      radius: style.borderRadius,
      width: box.width,
      height: box.height,
    };
  });
}

async function swatch(color: string): Promise<string> {
  return shared.evaluate((value) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = value;
    document.body.appendChild(probe);
    const painted = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return painted;
  }, color);
}

async function selectContents(selector: string): Promise<void> {
  await shared.evaluate((target) => {
    const element = document.querySelector(target);
    if (element === null) throw new Error(target);
    const range = document.createRange();
    range.selectNodeContents(element);
    const content = element.closest("[data-sent-content]");
    if (content instanceof HTMLElement) content.focus();
    const selection = document.getSelection();
    if (selection === null) throw new Error("no selection");
    selection.removeAllRanges();
    selection.addRange(range);
  }, selector);
}

async function selectTwinInterior(root: string): Promise<void> {
  await shared.evaluate((target) => {
    const text = document.querySelector(
      `${target} [data-composer-chip-twin]`,
    )?.firstChild;
    if (text === null || text === undefined)
      throw new Error("twin text missing");
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, text.textContent?.length ?? 0);
    const content = text.parentElement?.closest("[data-sent-content]") ?? null;
    if (content instanceof HTMLElement) content.focus();
    const selection = document.getSelection();
    if (selection === null) throw new Error("no selection");
    selection.removeAllRanges();
    selection.addRange(range);
  }, root);
}

async function fetchCount(): Promise<number> {
  return shared.evaluate(
    () => window.__chipSelection?.imageFetches.length ?? 0,
  );
}

async function releaseImageBytes(): Promise<void> {
  await expect.poll(() => fetchCount()).toBeGreaterThan(0);
  await shared.evaluate(async () => {
    window.__chipSelection?.releaseImageBytes("png");
    await Promise.resolve();
  });
}

async function copySelection(): Promise<void> {
  await shared.keyboard.press("ControlOrMeta+c");
}

async function clipboardText(): Promise<string> {
  return shared.evaluate(() => navigator.clipboard.readText());
}

async function copyText(): Promise<string> {
  await shared.evaluate(() => navigator.clipboard.writeText(""));
  await copySelection();
  let text = "";
  await expect
    .poll(async () => {
      text = await clipboardText();
      return text;
    })
    .not.toBe("");
  return text;
}

async function pasteIntoPrompt(): Promise<void> {
  await shared.evaluate(() => {
    window.__chipSelection?.show("empty");
    window.__chipSelection?.focusPrompt();
  });
  await nextFrames(shared, 1);
  await shared.keyboard.press("ControlOrMeta+v");
}

async function selectedString(): Promise<string> {
  return shared.evaluate(() => document.getSelection()?.toString() ?? "");
}

function paintDelta(
  before: Buffer,
  after: Buffer,
): { readonly pixels: number; readonly maxChannel: number } {
  const left = decodePng(before);
  const right = decodePng(after);
  if (left.width !== right.width || left.height !== right.height) {
    return {
      pixels: left.pixels.length + right.pixels.length,
      maxChannel: 255,
    };
  }
  const channels = left.channels;
  let pixels = 0;
  let maxChannel = 0;
  for (let index = 0; index < left.pixels.length; index += channels) {
    let changed = false;
    for (let channel = 0; channel < channels; channel += 1) {
      const delta = Math.abs(
        left.pixels[index + channel] - right.pixels[index + channel],
      );
      if (delta === 0) continue;
      changed = true;
      if (delta > maxChannel) maxChannel = delta;
    }
    if (changed) pixels += 1;
  }
  return { pixels, maxChannel };
}

function decodePng(png: Buffer): {
  readonly width: number;
  readonly height: number;
  readonly channels: number;
  readonly pixels: Uint8Array;
} {
  let offset = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const parts: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const chunk = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      colorType = chunk[9];
    } else if (type === "IDAT") {
      parts.push(chunk);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  if (colorType !== 2 && colorType !== 6) {
    throw new Error(`png color ${String(colorType)}`);
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = inflateSync(Buffer.concat(parts));
  const pixels = new Uint8Array(width * height * channels);
  const stride = width * channels;
  let source = 0;
  const previous = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[source];
    source += 1;
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    row.set(raw.subarray(source, source + stride));
    source += stride;
    unfilter(filter, row, previous, channels);
    previous.set(row);
  }
  return { width, height, channels, pixels };
}

function unfilter(
  filter: number,
  row: Uint8Array,
  previous: Uint8Array,
  channels: number,
): void {
  for (let index = 0; index < row.length; index += 1) {
    const left = index >= channels ? row[index - channels] : 0;
    const up = previous[index];
    const upLeft = index >= channels ? previous[index - channels] : 0;
    if (filter === 1) row[index] = (row[index] + left) & 255;
    else if (filter === 2) row[index] = (row[index] + up) & 255;
    else if (filter === 3)
      row[index] = (row[index] + Math.floor((left + up) / 2)) & 255;
    else if (filter === 4)
      row[index] = (row[index] + paeth(left, up, upLeft)) & 255;
  }
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upLeftDistance = Math.abs(estimate - upLeft);
  if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
  if (upDistance <= upLeftDistance) return up;
  return upLeft;
}

async function selectedCollapsed(): Promise<boolean> {
  return shared.evaluate(() => {
    const selection = document.getSelection();
    return selection === null || selection.isCollapsed;
  });
}
