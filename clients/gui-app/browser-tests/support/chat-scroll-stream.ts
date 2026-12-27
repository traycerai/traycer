import { expect, type Page } from "@playwright/test";
import {
  settle,
  startTimeline,
  transcriptMounted,
  type ReaderIntent,
} from "./chat-scroll-oracle";
import { fixture } from "./fixtures";

const TIMELINE_TAIL_LINES = 60;
export const SCROLL = '[data-testid="chat-messages-scroll"]';

export function openStreamFor(line: "legacy" | "windowed") {
  return async (page: Page): Promise<void> => {
    await page.setViewportSize({ width: 900, height: 700 });
    await page.goto(
      `${fixture("chat-scroll-model")}${line === "windowed" ? "?line=windowed" : ""}`,
    );
    await transcriptMounted(page);
    const view = await settle(page, 12);
    expect(view.mode, "mounted following the tail").toBe("following-end");
  };
}

export async function withTimeline(
  page: Page,
  body: () => Promise<void>,
): Promise<void> {
  const stop = await startTimeline(page);
  try {
    await body();
  } catch (error) {
    const lines = (await stop()).split("\n").slice(-TIMELINE_TAIL_LINES);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${message}\n  TIMELINE (last ${String(lines.length)} changes)\n${lines.join("\n")}`,
    );
  }
}

export async function scrollBox(
  page: Page,
): Promise<{ x: number; y: number; width: number; height: number }> {
  const box = await page.locator(SCROLL).boundingBox();
  if (box === null) throw new Error("no scroll node");
  return box;
}

export const stopStream = (page: Page): Promise<void> =>
  page.evaluate(() => window.__chatScrollProbe.stopStream());

export const TAIL: ReaderIntent = { kind: "tail" };
