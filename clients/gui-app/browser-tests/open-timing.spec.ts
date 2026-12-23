import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";

test("a retained thread reports paint only after release and a row enters the viewport", async ({
  page,
}) => {
  await page.goto(`${fixture("kept-thread-switch")}?steps=40`);
  await page.waitForFunction(() => window.__switchProbe.ready());
  const long = page.getByTestId("stable-tile-surface-record-tile-long");
  const rows = long.locator("[data-message-id][data-row-key]");
  await page.getByTestId("strip-long").click();
  await expect(long).toContainText("LONG-END-MARKER");
  await page.getByTestId("strip-short").click();
  await expect(long).toHaveAttribute("aria-hidden", "true");
  await page.evaluate(`(async () => {
    const {installOpenSelection} = await import("/src/lib/perf/open-selection.ts");
    const {holdTileSurfacePaint} = await import("/src/components/epic-canvas/surface-host/tile-surface-environment-registry.ts");
    installOpenSelection();
    window.releaseOpenHold = holdTileSurfacePaint("tile-long");
    window.__switchProbe.appendTurn("long", "HIDDEN-ANSWER", 2);
  })()`);
  const lines: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("[open-timing]")) lines.push(message.text());
  });
  await page.getByTestId("strip-long").click();
  await expect(long).toContainText("HIDDEN-ANSWER");
  await expect(long).toHaveCSS("opacity", "0");
  await expect(rows.last()).toBeInViewport();
  expect(lines).toEqual([]);

  // Keep the virtualized rows mounted but beyond the clipping ancestor.
  const offscreen = await page.addStyleTag({
    content:
      "[data-message-id][data-row-key] { transform: translateY(500vh) !important }",
  });
  await page.evaluate("window.releaseOpenHold()");
  await expect(long).toHaveCSS("opacity", "1");
  await expect(rows.last()).not.toBeInViewport();
  expect(lines).toEqual([]);
  // The list can measure rows at their final positions before revealing them.
  const scroller = long.getByTestId("chat-messages-scroll");
  await scroller.evaluate((node) => {
    node.style.opacity = "0";
  });
  await offscreen.evaluate((node: HTMLStyleElement) => node.remove());
  await expect(rows.last()).toBeInViewport();
  await nextFrames(page, 5);
  expect(lines).toEqual([]);

  const paint = page.waitForEvent("console", (message) =>
    message.text().includes("[open-timing]"),
  );
  await scroller.evaluate((node) => node.style.removeProperty("opacity"));
  await paint;
  await expect(rows.last()).toBeInViewport();
  expect(lines).toEqual([expect.stringContaining('"outcome":"painted"')]);
  expect(lines[0]).toContain('"chatId":"chat-long"');
  expect(lines[0]).toContain('"selectedMs":0');
  expect(lines[0]).toMatch(/"rowsPaintedMs":\d+/);
});

test("a lookup before placement preserves the age of the trusted input across a synthetic click", async ({
  page,
}) => {
  await page.goto(`${fixture("kept-thread-switch")}?steps=40`);
  await page.waitForFunction(() => window.__switchProbe.ready());
  await page.evaluate(`(async () => {
    const {installOpenSelection} = await import("/src/lib/perf/open-selection.ts");
    installOpenSelection();
    const lookup = Promise.withResolvers();
    const button = document.createElement("button");
    button.textContent = "Resolve agent";
    button.style.cssText = "position:fixed;top:0;right:0;z-index:10000";
    button.onclick = async () => {
      const started = performance.now();
      window.finishLookup = () => {lookup.resolve(); return performance.now() - started;};
      await lookup.promise;
      document.querySelector('[data-testid="strip-long"]').click();
    };
    document.body.appendChild(button);
  })()`);
  await page.getByRole("button", { name: "Resolve agent" }).click();
  const paint = page.waitForEvent("console", (message) =>
    message.text().includes("[open-timing]"),
  );
  const elapsed = await page.evaluate<number>("window.finishLookup()");
  const line = (await paint).text();
  expect(elapsed).toBeGreaterThan(0);
  const age = /"lastInputAgeMs":(\d+)/.exec(line);
  expect(Number(age?.[1])).toBeGreaterThanOrEqual(Math.floor(elapsed));
  expect(line).not.toContain("fromGesture");
});

test("a closed history fold shown on its own finishes without a painted message", async ({
  page,
}) => {
  await page.goto(`${fixture("kept-thread-switch")}?steps=2&foldOnly`);
  await page.waitForFunction(() => window.__switchProbe.ready());
  await page.evaluate(`(async () => {
    const {installOpenSelection} = await import("/src/lib/perf/open-selection.ts");
    installOpenSelection();
  })()`);
  const offscreen = await page.addStyleTag({
    content:
      '[data-testid="old-history-fold"] { transform: translateX(-500vw) }',
  });
  const lines: string[] = [];
  page.on("console", (message) => {
    if (message.text().includes("[open-timing]")) lines.push(message.text());
  });
  await page.getByTestId("strip-long").click();
  const long = page.getByTestId("stable-tile-surface-record-tile-long");
  const divider = long.getByTestId("old-history-fold");
  await expect(divider).toBeAttached();
  await expect(divider).not.toBeInViewport();
  await expect(long.locator("[data-message-id][data-row-key]")).toHaveCount(0);
  expect(lines).toEqual([]);
  const result = page.waitForEvent("console", (message) =>
    message.text().includes("[open-timing]"),
  );
  await offscreen.evaluate((node: HTMLStyleElement) => node.remove());
  const line = (await result).text();
  await expect(divider).toBeInViewport();
  expect(line).toContain('"outcome":"folded"');
  expect(line).toContain('"rowsPaintedMs":null');
  expect(line).toMatch(/"tileShownMs":\d+/);
});
