import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// The task panel's Workers tab lists a task's agents under the bot each works
// for, and a press on a row opens the agent's chat beside the bot, in the
// task's side pane. The fixture is the real `TaskPanelAgentsTab` over a task
// of two bots: one with two agents (the second with an agent of its own, drawn
// one level in) and one with none, whose heading is left out; a removed bot's
// agent is in a last group, "Workers". The task's canvas has no pane yet, as a
// task just opened. Hit testing and indentation are the claims, so the press
// is real input by coordinates.
//
// Pictures: the tab is attached; TASK_PANEL_AGENTS_SHOTS_DIR=<dir> also writes
// it into <dir>.

const SHOTS_DIR = process.env.TASK_PANEL_AGENTS_SHOTS_DIR;

interface AgentsTabProbe {
  readonly openedChatIds: () => ReadonlyArray<string>;
  readonly openedPanes: () => ReadonlyArray<readonly [string, string]>;
  readonly reset: () => void;
}

declare global {
  interface Window {
    __agentsTabProbe?: AgentsTabProbe;
  }
}

test.use({ viewport: { width: 420, height: 560 }, deviceScaleFactor: 1 });

async function open(page: Page): Promise<void> {
  await page.goto(fixture("task-panel-agents"));
  await page.waitForFunction(() => window.__agentsTabProbe !== undefined);
  await expect(rowOf(page, "agents-agent-tests")).toBeVisible();
  await nextFrames(page, 2);
}

/** The holder of an agent's row: it carries the chat id and the depth's indent. */
function holderOf(page: Page, chatId: string): Locator {
  return page.locator(`[data-chat-id="${chatId}"]`);
}

function rowOf(page: Page, chatId: string): Locator {
  return holderOf(page, chatId).getByTestId("task-panel-agent-row");
}

function openedChatIds(page: Page): Promise<ReadonlyArray<string>> {
  return page.evaluate(() => window.__agentsTabProbe?.openedChatIds() ?? []);
}

function openedPanes(
  page: Page,
): Promise<ReadonlyArray<readonly [string, string]>> {
  return page.evaluate(() => window.__agentsTabProbe?.openedPanes() ?? []);
}

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const shot = await page
    .getByTestId("agents-tab-column")
    .screenshot({ animations: "disabled" });
  await testInfo.attach(name, { body: shot, contentType: "image/png" });
  if (SHOTS_DIR !== undefined) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(path.join(SHOTS_DIR, `${name}.png`), shot);
  }
}

test("the tab lists a bot's agents under its heading, an agent's own agent one level in, and leaves out a bot with none", async ({
  page,
}, testInfo) => {
  await open(page);

  const column = page.getByTestId("agents-tab-column");
  await expect(column.getByText("Release helper")).toBeVisible();
  await expect(column.getByText("Deploy checker")).toHaveCount(0);
  // The removed bot has no heading of its own: its agent is in the last group.
  await expect(column.getByText("Retired helper")).toHaveCount(0);
  await expect(column.getByText("Workers", { exact: true })).toBeVisible();
  const lastGroup = await column
    .getByText("Workers", { exact: true })
    .boundingBox();
  const orphan = await rowOf(page, "agents-agent-orphan").boundingBox();
  const lastOfFirst = await rowOf(page, "agents-agent-changelog").boundingBox();
  if (lastGroup === null || orphan === null || lastOfFirst === null) {
    throw new Error("a heading or row has no box");
  }
  expect(lastGroup.y).toBeGreaterThan(lastOfFirst.y);
  expect(orphan.y).toBeGreaterThan(lastGroup.y);
  for (const name of [
    "Test runner",
    "Changelog writer",
    "Notes drafter",
    "Orphan agent",
  ]) {
    await expect(column.getByText(name, { exact: true })).toBeVisible();
  }
  const top = await rowOf(page, "agents-agent-changelog").boundingBox();
  const nested = await rowOf(page, "agents-agent-notes").boundingBox();
  if (top === null || nested === null) throw new Error("a row has no box");
  expect(nested.y).toBeGreaterThan(top.y);
  const topTitle = await column
    .getByText("Changelog writer", { exact: true })
    .boundingBox();
  const nestedTitle = await column
    .getByText("Notes drafter", { exact: true })
    .boundingBox();
  if (topTitle === null || nestedTitle === null) {
    throw new Error("a title has no box");
  }
  expect(nestedTitle.x - topTitle.x).toBeGreaterThanOrEqual(11);
  await picture(page, testInfo, "task-panel-agents-tab");
});

test("a press at an agent's title opens that agent's chat in the side pane, once however often, and a press on another opens it beside", async ({
  page,
}) => {
  await open(page);
  expect(await openedChatIds(page)).toEqual([]);

  const title = await centreOf(
    page.getByText("Changelog writer", { exact: true }),
  );
  await page.mouse.click(title.x, title.y);
  await expect
    .poll(() => openedChatIds(page))
    .toEqual(["agents-agent-changelog"]);

  // The task had no pane: the chat is in the side pane the press made.
  expect(await openedPanes(page)).toEqual([
    ["agents-agent-changelog", "threads"],
  ]);

  // The same row again focuses the open tab rather than opening a second.
  await page.mouse.click(title.x, title.y);
  await nextFrames(page, 2);
  expect(await openedChatIds(page)).toEqual(["agents-agent-changelog"]);

  const other = await centreOf(page.getByText("Test runner", { exact: true }));
  await page.mouse.click(other.x, other.y);
  await expect
    .poll(async () => [...(await openedChatIds(page))].sort())
    .toEqual(["agents-agent-changelog", "agents-agent-tests"]);
  // Both are tabs of the one side pane.
  expect(
    [...(await openedPanes(page))].sort(([a], [b]) => a.localeCompare(b)),
  ).toEqual([
    ["agents-agent-changelog", "threads"],
    ["agents-agent-tests", "threads"],
  ]);
});

test("Tab reaches each agent's row in order, and Enter on one opens its chat", async ({
  page,
}) => {
  await open(page);

  await rowOf(page, "agents-agent-tests").focus();
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveAccessibleName(/Changelog writer/);
  await page.keyboard.press("Tab");
  await expect(page.locator(":focus")).toHaveAccessibleName(/Notes drafter/);

  await page.keyboard.press("Enter");

  await expect.poll(() => openedChatIds(page)).toEqual(["agents-agent-notes"]);
});
