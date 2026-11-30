import { expect, test, type Locator } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

const offsetWithin = (pane: Locator, index: number) =>
  pane.evaluate((node, pageIndex) => {
    const entry = node.querySelector<HTMLElement>(
      `[data-log-page="${pageIndex}"]`,
    );
    if (entry === null) throw new Error(`Missing page ${pageIndex}`);
    return entry.offsetTop - node.scrollTop;
  }, index);

test("a log keeps its bounded window on a failed tail read and restarts traversal on retry", async ({
  page,
}) => {
  await page.goto(fixture("sandbox-setup-log-window"));
  await page.getByRole("button", { name: "Open log" }).click();
  const pane = page.getByRole("region", { name: "Open log" });
  const pages = pane.locator("[data-log-page]");
  await expect(pages).toHaveCount(1);
  await expect
    .poll(() =>
      pane.evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
      ),
    )
    .toBeLessThan(2);
  expect(
    await pane.evaluate((node) => node.scrollHeight - node.clientHeight),
  ).toBeGreaterThan(0);
  await pane.focus();
  await expect(pane).toBeFocused();

  for (let index = 1; index <= 8; index += 1) {
    const offset = await pane.evaluate((node, previousPage) => {
      node.scrollTop = 0;
      const entry = node.querySelector<HTMLElement>(
        `[data-log-page="${previousPage}"]`,
      );
      if (entry === null) throw new Error(`Missing page ${previousPage}`);
      return entry.offsetTop - node.scrollTop;
    }, index - 1);
    if (index === 3) {
      await expect(page.getByRole("alert")).toHaveText("Could not load setup.");
      await expect(pages).toHaveCount(3);
      await expect(pages.first()).toHaveAttribute("data-log-page", "2");
      await pane.press("PageUp");
      await expect(page.getByRole("alert")).toHaveCount(0);
    }
    await expect(pages.first()).toHaveAttribute("data-log-page", String(index));
    await expect(pages).toHaveCount(Math.min(index + 1, 4));
    expect(
      Math.abs((await offsetWithin(pane, index - 1)) - offset),
    ).toBeLessThan(2);
  }
  await pane.evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(pages.first()).toContainText("First byte of the log");
  await expect(pages.last()).toHaveAttribute("data-log-page", "5");

  await page.evaluate(() =>
    document.dispatchEvent(new Event("fixture:append-build-log-piece")),
  );
  for (let index = 4; index >= 1; index -= 1) {
    await pane.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect(pages.last()).toHaveAttribute("data-log-page", String(index));
    await expect(pages).toHaveCount(4);
  }
  const retainedText = await pane.textContent();
  if (retainedText === null) throw new Error("Missing log text");
  const scrollTop = await pane.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
    return node.scrollTop;
  });
  await expect(page.getByRole("alert")).toHaveText("Could not load setup.");
  await expect(pages).toHaveCount(4);
  await expect(pane).toHaveText(retainedText);
  expect(await pane.evaluate((node) => node.scrollTop)).toBe(scrollTop);

  await pane.press("End");
  await expect(pages).toHaveCount(1);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(pages.last()).toContainText("Piece 18");
  await expect
    .poll(() =>
      pane.evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
      ),
    )
    .toBeLessThan(2);

  const pieces: number[] = [];
  for (let index = 0; index <= 9; index += 1) {
    if (index > 0) {
      await pane.evaluate((node) => {
        node.scrollTop = 0;
      });
    }
    const entry = pages.first();
    await expect(entry).toHaveAttribute("data-log-page", String(index));
    const text = await entry.textContent();
    if (text === null) throw new Error("Missing log text");
    pieces.unshift(
      ...Array.from(text.matchAll(/^Piece (\d+)$/gm), (match) =>
        Number(match[1]),
      ),
    );
  }
  await expect(pages.first()).toContainText("First byte of the log");
  expect(pieces).toEqual(Array.from({ length: 19 }, (_, index) => index));
});
