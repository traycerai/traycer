import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";

function stageOf(line: string): string | null {
  const value: unknown = JSON.parse(line.slice("[traycer-perf] ".length));
  if (value === null || typeof value !== "object" || !("fields" in value))
    return null;
  const fields = value.fields;
  if (fields === null || typeof fields !== "object" || !("stage" in fields))
    return null;
  return typeof fields.stage === "string" ? fields.stage : null;
}

test("only the focused requested text after a paint opportunity completes the journey", async ({
  page,
}) => {
  const lines: string[] = [];
  page.on("console", (message) => {
    const line = message.text();
    if (!line.startsWith('[traycer-perf] {"name":"task.open"')) return;
    lines.push(line);
    if (process.env.TASK_OPEN_TRACE) process.stdout.write(`${line}\n`);
  });
  await page.goto(fixture("task-open"));
  await page.getByRole("button", { name: "Select", exact: true }).click();
  const stages = () => lines.map(stageOf);
  await page.getByRole("button", { name: "Chrome", exact: true }).click();
  await nextFrames(page, 3);
  expect(stages()).not.toContain("useful-paint");
  await page.getByRole("button", { name: "Wrong row" }).click();
  await nextFrames(page, 3);
  expect(stages()).not.toContain("useful-paint");
  await page.getByRole("button", { name: "Empty", exact: true }).click();
  await nextFrames(page, 3);
  const surface = page.locator("[data-pane-focused]");
  const before = await surface.screenshot();
  await page.getByRole("button", { name: "Show text" }).click();
  await nextFrames(page, 3);
  const held = await surface.screenshot();
  expect(before.equals(held)).toBe(true);
  expect(stages()).not.toContain("useful-paint");
  await page.getByRole("button", { name: "Hide pane" }).click();
  await page.getByRole("button", { name: "Release paint" }).click();
  await nextFrames(page, 3);
  expect(stages()).not.toContain("useful-paint");
  await page.getByRole("button", { name: "Focus pane" }).click();
  await expect
    .poll(() => stages().filter((stage) => stage === "useful-paint").length)
    .toBe(1);
  const released = await surface.screenshot();
  expect(before.equals(released)).toBe(false);
  expect(lines.join("\n")).not.toMatch(
    /synthetic-(epic|tab|content)|Synthetic readable text/,
  );
});

test("rotation cannot credit the first slot for the engaged second slot", async ({
  page,
}) => {
  const lines: string[] = [];
  page.on("console", (message) => {
    const line = message.text();
    if (!line.startsWith('[traycer-perf] {"name":"task.open"')) return;
    lines.push(line);
    if (process.env.TASK_OPEN_TRACE) process.stdout.write(`${line}\n`);
  });
  await page.goto(fixture("task-open"));
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Rotate to first" }).click();
  await page.getByRole("button", { name: "Show text" }).click();
  await page.getByRole("button", { name: "Release paint" }).click();
  await nextFrames(page, 3);
  const stages = () => lines.map(stageOf);
  expect(stages()).not.toContain("useful-paint");
  await page.getByRole("button", { name: "Engage second" }).click();
  await expect
    .poll(() => stages().filter((stage) => stage === "useful-paint").length)
    .toBe(1);
});

test("finds the visible target in a long row with an overscanned prefix", async ({
  page,
}) => {
  const lines: string[] = [];
  page.on("console", (message) => {
    const line = message.text();
    if (line.startsWith('[traycer-perf] {"name":"task.open"')) lines.push(line);
  });
  await page.goto(fixture("task-open"));
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.getByRole("button", { name: "Long row", exact: true }).click();
  await nextFrames(page, 3);
  const stages = () => lines.map(stageOf);
  expect(stages()).not.toContain("useful-paint");
  await page.getByRole("button", { name: "Release paint" }).click();
  await expect
    .poll(() => stages().filter((stage) => stage === "useful-paint").length)
    .toBe(1);
});

test("credits only a visible reconnect overlay on its unoccluded simulator", async ({
  page,
}) => {
  const lines: string[] = [];
  page.on("console", (message) => {
    const line = message.text();
    if (line.startsWith('[traycer-perf] {"name":"task.open"')) lines.push(line);
  });
  await page.goto(fixture("task-open"));
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  await page.getByRole("button", { name: "Release paint" }).click();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await nextFrames(page, 3);
  const stages = () => lines.map(stageOf);
  expect(stages()).not.toContain("fallback-a");

  await page.getByRole("button", { name: "Occlude surface" }).click();
  await page.getByRole("button", { name: "Show reconnect" }).click();
  await nextFrames(page, 3);
  expect(stages()).not.toContain("fallback-a");

  await page.getByRole("button", { name: "Remove occluder" }).click();
  await expect
    .poll(() => stages().filter((stage) => stage === "fallback-a").length)
    .toBe(1);
  await expect(
    page.locator(
      '[data-testid="simulator-surface"][data-lifecycle="reconnecting"] [data-testid="simulator-frame"]',
    ),
  ).toBeVisible();
});

test("holds a receipt jump over an already visible saved row", async ({
  page,
}) => {
  const lines: string[] = [];
  page.on("console", (message) => {
    const line = message.text();
    if (line.startsWith('[traycer-perf] {"name":"task.open"')) lines.push(line);
  });
  await page.goto(fixture("task-open"));
  await page.getByRole("button", { name: "Show text", exact: true }).click();
  await page
    .getByRole("button", { name: "Release paint", exact: true })
    .click();
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await expect.poll(() => lines.map(stageOf)).toContain("useful-paint");
  await expect(page.getByText("Synthetic readable text")).toBeVisible();
  lines.length = 0;

  await page.getByRole("button", { name: "Hold receipt", exact: true }).click();
  await nextFrames(page, 3);
  const stages = () => lines.map(stageOf);
  expect(stages()).not.toContain("dom-ready");
  expect(stages()).not.toContain("useful-paint");

  await page.getByRole("button", { name: "Land receipt", exact: true }).click();
  await expect
    .poll(() => stages().filter((stage) => stage === "useful-paint").length)
    .toBe(1);
  await expect(page.getByText("Projected sender card")).toBeVisible();
});
