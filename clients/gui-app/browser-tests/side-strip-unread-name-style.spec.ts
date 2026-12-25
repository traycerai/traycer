import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";
import { readNameToneColor } from "./support/read-name-tone.ts";

const MARKS = `${fixture("side-tab-strip")}?edge=left&tasks=marks&names=1&unread=1`;
const WEIGHT = { unread: "700", read: "400" } as const;

interface SideTabStripProbe {
  readonly activate: (epicId: string) => void;
  readonly setWidth: (widthPx: number) => void;
  readonly setCompletionUnread: (epicId: string, unread: boolean) => void;
}

async function activate(page: Page, epicId: string): Promise<void> {
  await page.evaluate((id) => {
    const probe = (
      window as Window & { __sideTabStripProbe?: SideTabStripProbe }
    ).__sideTabStripProbe;
    if (probe === undefined) throw new Error("side-tab strip probe is missing");
    probe.activate(id);
  }, epicId);
}

async function setWidth(page: Page, widthPx: number): Promise<void> {
  await page.evaluate((width) => {
    const probe = (
      window as Window & { __sideTabStripProbe?: SideTabStripProbe }
    ).__sideTabStripProbe;
    if (probe === undefined) throw new Error("side-tab strip probe is missing");
    probe.setWidth(width);
  }, widthPx);
}

async function setCompletionUnread(
  page: Page,
  epicId: string,
  unread: boolean,
): Promise<void> {
  await page.evaluate(
    ({ id, value }) => {
      const probe = (
        window as Window & { __sideTabStripProbe?: SideTabStripProbe }
      ).__sideTabStripProbe;
      if (probe === undefined)
        throw new Error("side-tab strip probe is missing");
      probe.setCompletionUnread(id, value);
    },
    { id: epicId, value: unread },
  );
}

async function open(page: Page): Promise<void> {
  await page.goto(MARKS);
  await page.waitForFunction("window.__sideTabStripProbe?.ready === true");
}

function nameFor(page: Page, id: string): Locator {
  return page
    .locator("[data-task-list-row]")
    .filter({ has: page.getByTestId(`tab-epic-fixture-${id}`) })
    .getByTestId("task-list-row-name")
    .locator("[data-task-row-name-text]");
}

async function colorToken(
  page: Page,
  token: "foreground" | "muted-foreground",
): Promise<string> {
  return page.evaluate((name) => {
    const probe = document.createElement("span");
    probe.className = `text-${name}`;
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  }, token);
}

async function assertStyle(
  locator: Locator,
  weight: string,
  color: string,
): Promise<void> {
  await expect
    .poll(() => locator.evaluate((node) => getComputedStyle(node).fontWeight))
    .toBe(weight);
  await expect
    .poll(() => locator.evaluate((node) => getComputedStyle(node).color))
    .toBe(color);
}

async function assertReadStates(page: Page): Promise<void> {
  const read = nameFor(page, "untouched");
  const full = await colorToken(page, "foreground");
  const readTone = await readNameToneColor(page);
  await page.mouse.move(1, 1);
  await assertStyle(nameFor(page, "renamed"), WEIGHT.unread, full);
  await assertStyle(read, WEIGHT.read, readTone);
  expect(await read.evaluate((node) => getComputedStyle(node).color)).not.toBe(
    full,
  );

  await read.hover();
  await assertStyle(read, WEIGHT.read, full);
  await page.mouse.move(1, 1);
  await assertStyle(read, WEIGHT.read, readTone);

  const focusTarget = read.locator("xpath=ancestor::*[@role='tab']");
  await focusTarget.focus();
  await page.keyboard.press("Shift");
  await expect
    .poll(() => focusTarget.evaluate((node) => node.matches(":focus-visible")))
    .toBe(true);
  await assertStyle(read, WEIGHT.read, full);
  await focusTarget.evaluate((node) => node.blur());
  await assertStyle(read, WEIGHT.read, readTone);

  const close = page.getByTestId("tab-close-epic-fixture-untouched");
  await close.focus();
  await page.keyboard.press("Shift");
  await expect
    .poll(() => close.evaluate((node) => node.matches(":focus-visible")))
    .toBe(true);
  await assertStyle(read, WEIGHT.read, full);
  await close.evaluate((node) => node.blur());
  await page.mouse.move(1, 1);
  await assertStyle(read, WEIGHT.read, readTone);

  await activate(page, "fixture-untouched");
  await expect(page.getByTestId("tab-epic-fixture-untouched")).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.mouse.move(1, 1);
  await assertStyle(read, WEIGHT.read, full);
}

test("desktop task names show unread weight and read name tones across interaction states", async ({
  page,
}) => {
  await open(page);
  await assertReadStates(page);

  await activate(page, "fixture-everything");
  await page.mouse.move(1, 1);
  await setWidth(page, 192);
  const row = page.locator('[data-task-list-row="fixture-untouched"]');
  const name = nameFor(page, "untouched");
  const marks = row.getByTestId("task-row-marks");
  const readTone = await readNameToneColor(page);
  const full = await colorToken(page, "foreground");
  await assertStyle(name, WEIGHT.read, readTone);
  expect(await name.evaluate((node) => getComputedStyle(node).color)).not.toBe(
    full,
  );
  const beforeX = (await marks.boundingBox())?.x;
  expect(beforeX).toBeDefined();

  await setCompletionUnread(page, "fixture-untouched", true);
  await assertStyle(name, WEIGHT.unread, full);
  const afterX = (await marks.boundingBox())?.x;
  expect(afterX).toBeDefined();
  expect(Math.abs((beforeX ?? 0) - (afterX ?? 0))).toBeLessThan(1);
});
