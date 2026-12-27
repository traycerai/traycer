import type {} from "../src/__tests__/browser/first-artifact-probe";
import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";
import { serveArtifacts } from "./support/phone-artifact.ts";

for (const [kind, id, body] of [
  ["Markdown", "notes", "A robin nested by the gate."],
  ["HTML", "pages", "Voice over the bot surface"],
  ["canvas", "canvas", "Update is ready"],
] as const) {
  test(`${kind} shows its content on the first click before any artifact is cached`, async ({
    page,
  }) => {
    await serveArtifacts(page);
    await page.goto(fixture("phone-artifact-tile") + "?first");
    const open = page.getByRole("button", { name: id, exact: true });
    await expect(open).toBeVisible();
    expect(await page.evaluate(() => window.__firstArtifact?.requested())).toBe(
      false,
    );
    await page.evaluate(() => window.__firstArtifact?.hold());
    await open.click();
    await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => window.__firstArtifact?.requested()))
      .toBe(true);
    expect(
      await page.evaluate((id) => window.__firstArtifact?.confirmed(id), id),
    ).toBe(false);
    // A confirmed answer in the real store must reach the already mounted tile.
    await page.evaluate(() => window.__firstArtifact?.answer());
    await expect
      .poll(() =>
        page.evaluate((id) => window.__firstArtifact?.confirmed(id), id),
      )
      .toBe(true);
    if (kind === "Markdown") {
      await expect(page.getByText(body, { exact: true })).toBeVisible();
    } else {
      const frame =
        kind === "canvas"
          ? 'iframe[title="1 · Update is ready (today)"]'
          : "iframe";
      await expect(
        page.frameLocator(frame).getByText(body, { exact: true }),
      ).toBeVisible();
    }
  });
}
