import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { installFrameReader } from "./support/painted-frames.ts";

declare global {
  interface Window {
    __releaseArtifacts?: () => void;
    __botListReady?: () => void;
    __cancelOpen?: () => void;
  }
}

async function watchColumn(page: Page, checkEditor: boolean) {
  await installFrameReader(page);
  return page.evaluateHandle((editor) => {
    const film: string[] = [];
    function visible(selector: string) {
      const el = document.querySelector(selector);
      return (
        el?.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        }) && el.getBoundingClientRect().height > 0
      );
    }
    window.__inEveryFrame((i) => {
      const label =
        document.querySelector(
          "[data-left-panel-section-id=bots] button[aria-expanded]",
        )?.parentElement?.textContent ?? "";
      const count = label.match(/Bots\s*(\d+)/i)?.[1];
      const bot = visible("[data-testid=task-panel-bot-row]");
      const placeholder = visible(
        "[data-left-panel-section-id=bots] [data-slot=skeleton]",
      );
      const artifact = visible("[data-testid=epic-sidebar-item-plan]");
      const empty = visible("[data-testid=epic-artifact-sidebar-empty]");
      const tree = visible("[data-testid=artifacts-panel-skeleton]");
      const waitingBots = placeholder ? "rows" : "blank";
      const waitingArtifacts = tree ? "tree" : "blank";
      const answer = artifact ? "plan" : "empty";
      const message = visible("[data-message-id]");
      if (editor && !!message !== !!visible("[data-testid=composer-editor]")) {
        film[i - 1] = "editor and message appeared separately";
        return;
      }
      film[i - 1] = [
        message ? "message" : "waiting",
        bot ? "bot" : waitingBots,
        count ?? "-",
        artifact || empty ? answer : waitingArtifacts,
      ].join(" ");
    });
    return film;
  }, checkEditor);
}

function taskUrl(mode: string, held: boolean) {
  return (
    fixture("chat-unlabelled-closed") +
    "?restore&holdReads&shell&panel&known&arm&overflow" +
    (held ? "&holdArtifacts" : "") +
    (mode.endsWith("plan") ? "&plan" : "") +
    (mode === "start" ? "&typed" : "&firstOpen") +
    (mode === "filled" || mode === "landing" ? "&filledTree" : "") +
    (mode === "landing" ? "&landing" : "")
  );
}

function finalPanel(mode: string) {
  if (mode === "no space") return "blank";
  if (mode === "refuse index pending") return "tree";
  return mode.endsWith("plan") || mode === "filled" || mode === "landing"
    ? "plan"
    : "empty";
}

async function answerChat(page: Page, mode: string, delayed: boolean) {
  if (mode === "cancel") await page.evaluate(() => window.__cancelOpen?.());
  else if (mode.startsWith("refuse"))
    await page.evaluate(() => window.__restoreChat?.fatal());
  else {
    if (mode === "early plan")
      await page.evaluate(() => window.__releaseArtifacts?.());
    await page.evaluate(() => window.__restoreChat?.arrive());
    if (delayed) {
      await nextFrames(page, 12);
      await page.evaluate(() => window.__releaseArtifacts?.());
    }
    // The catalogue remains held while the message and panel appear.
    await expect(page.getByText("An earlier message")).toBeVisible();
    if (mode === "late") {
      await nextFrames(page, 4);
      await page.evaluate(() => window.__botListReady?.());
    }
  }
}

for (const mode of [
  "start",
  "empty index",
  "late plan",
  "early plan",
  "no space",
  "refuse index pending",
  "open",
  "filled",
  "landing",
  "late",
  "cancel",
  "refuse",
])
  test(
    "the first task picture includes the ready panel on " + mode,
    async ({ page }, info) => {
      await page.setViewportSize({ width: 1320, height: 810 });
      const plan = mode.endsWith("plan");
      const delayed = mode === "empty index" || mode === "late plan";
      const held =
        plan ||
        delayed ||
        mode === "no space" ||
        mode === "refuse index pending";
      await page.goto(taskUrl(mode, held));
      await page.waitForFunction(() => window.__mountTask !== undefined);
      if (mode !== "start")
        await page.getByText("Open task", { exact: true }).click();
      else await page.evaluate(() => window.__mountTask?.());
      await expect(
        page.getByText("Loading conversation…", { exact: true }).first(),
      ).toBeVisible();
      if (mode === "no space")
        await page.addStyleTag({
          content: '[data-left-panel-section-id="artifacts"] { max-height: 0 }',
        });
      const frames = await watchColumn(page, held);
      await nextFrames(page, 3);
      await page.evaluate(() => window.__giveHandle?.());
      await nextFrames(page, 4);
      await page.evaluate(() => window.__taskReady?.());
      if (mode === "landing") {
        await nextFrames(page, 6);
        await page.evaluate(() => window.__answerRecords?.(false));
      }
      await page.waitForFunction(() => !!window.__restoreChat);
      if (mode !== "late") await page.evaluate(() => window.__botListReady?.());
      await nextFrames(page, 6);
      await page.screenshot({ path: info.outputPath("waiting.png") });
      await answerChat(page, mode, delayed);
      await expect(page.getByTestId("task-panel-bot-row")).toBeVisible();
      await nextFrames(page, 5);
      await page.screenshot({ path: info.outputPath("ready.png") });
      const film = await frames.jsonValue();
      await frames.dispose();
      const body =
        mode === "cancel" || mode.startsWith("refuse") ? "waiting" : "message";
      const result = finalPanel(mode);
      expect(film.filter((frame, i) => frame !== film[i - 1])).toEqual([
        mode === "no space" ? "waiting rows - blank" : "waiting rows - tree",
        ...(mode === "late" ? ["message bot - empty"] : []),
        `${body} bot 1 ${result}`,
      ]);
    },
  );
