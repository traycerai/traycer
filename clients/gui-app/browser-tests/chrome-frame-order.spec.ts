import { execFileSync } from "node:child_process";

import { expect, test } from "@playwright/test";

/**
 * The two hangs this rules out (`NO_EARLY_MAIN_FRAMES` and
 * `COLLECT_ON_THE_PAGE_THREAD` in `support/fixtures.ts`) are too rare to repeat
 * here, so this holds what makes them possible: Chrome tells each page's
 * process whether to start frames early and how to collect garbage.
 */
test("no page starts a frame early or collects garbage on other threads", async ({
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
  const pages = commands
    .split("\n")
    .filter((command) => command.includes("--type=renderer"));
  expect(
    pages.filter((command) => !command.includes("--single-threaded-gc")),
  ).toEqual([]);
});
