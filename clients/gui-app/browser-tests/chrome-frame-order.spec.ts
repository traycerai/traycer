import { execFileSync } from "node:child_process";

import { expect, test } from "@playwright/test";

/**
 * The deadlock this rules out (`NO_EARLY_MAIN_FRAMES` in `support/fixtures.ts`)
 * is too rare to repeat here, so this holds what makes it possible: Chrome
 * tells each page's process whether to start frames early.
 */
test("no page starts a frame before the last one is activated", async ({
  browser,
  page,
}) => {
  await page.goto("about:blank");
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  const pageProcesses = processInfo
    .filter(({ type }) => type === "renderer")
    .map(({ id }) => String(id));
  // One call for all: a spare process that has ended since is left out.
  const commands = execFileSync(
    "ps",
    ["-ww", "-o", "args=", "-p", pageProcesses.join(",")],
    { encoding: "utf8" },
  );
  expect(commands.includes("--type=renderer")).toBe(true);
  expect(commands.includes("--enable-main-frame-before-activation")).toBe(
    false,
  );
});
