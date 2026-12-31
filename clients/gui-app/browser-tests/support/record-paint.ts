import { writeFile } from "node:fs/promises";
import { expect, type Page, type TestInfo } from "@playwright/test";
import { fixture, nextFrames } from "./fixtures";
import { installPromptReader } from "./painted-prompt";
import { installFrameReader } from "./painted-frames";
import { createHash } from "node:crypto";

export type View = "focused" | "detailed" | "worker";
export interface Row {
  pane: string | null;
  id: string;
  top: number;
  bottom: number;
  text: string;
  pixels: string[];
  pending: number;
  anchor: number | null;
}
export interface Paint {
  actions: string[];
  phase: string;
  frame: number;
  time: number;
  rows: Row[];
  mode: string | null;
  offset: number;
}
declare global {
  interface Window {
    __recordPaint: { phase: string; frames: Paint[]; stop: () => void };
  }
}

export async function open(
  page: Page,
  view: View,
  legacy: boolean,
  options: { paired?: boolean; edit?: boolean },
) {
  await page.goto(
    fixture("chat-scroll-model") +
      "?line=windowed&turns=1&dock=none&paint&view=" +
      (view === "focused" ? "bots" : view) +
      (legacy ? "&legacy" : "") +
      (options.paired ? "&paired" : "") +
      (options.edit ? "&edit=1" : ""),
  );
  await page.waitForFunction(
    () =>
      Object.hasOwn(window, "__recordHost") &&
      document.querySelector("[data-chat-transcript]"),
    null,
    { timeout: 12000 },
  );
  await installFrameReader(page);
  if (options.paired) await installPromptReader(page);
  await page.evaluate((paired) => {
    const capture: Window["__recordPaint"] = {
      phase: "loading",
      frames: [],
      stop: () => {},
    };
    window.__recordPaint = capture;
    const ctx = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("missing canvas");
    function imagePixels(
      row: HTMLElement,
      bounds: DOMRect,
      ctx: CanvasRenderingContext2D,
    ): string[] {
      const pixels: string[] = [];
      for (const image of row.querySelectorAll<HTMLImageElement>(
        "img:not([inert])",
      )) {
        const box = image.getBoundingClientRect();
        if (
          box.height === 0 ||
          box.bottom <= bounds.top ||
          box.top >= bounds.bottom ||
          !image.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          })
        )
          continue;
        if (!image.complete || !image.naturalWidth) {
          pixels.push("loading");
          continue;
        }
        ctx.clearRect(0, 0, 1, 1);
        ctx.drawImage(image, 0, 0, 1, 1);
        pixels.push(Array.from(ctx.getImageData(0, 0, 1, 1).data).join(","));
      }
      return pixels;
    }
    function visibleRows(ctx: CanvasRenderingContext2D): Row[] {
      const rows: Row[] = [];
      for (const row of document.querySelectorAll<HTMLElement>(
        "[data-message-id][data-row-key]",
      )) {
        const bounds = row
          .closest('[data-testid="chat-messages-scroll"]')
          ?.getBoundingClientRect();
        const { top, bottom, height } = row.getBoundingClientRect();
        const pane =
          row.closest("[data-pane]")?.getAttribute("data-pane") ?? null;
        if (
          !bounds ||
          height <= 0 ||
          bottom <= bounds.top ||
          top >= bounds.bottom ||
          !row.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          })
        )
          continue;
        const pixels = imagePixels(row, bounds, ctx);
        const anchor = Array.from(row.querySelectorAll("p")).find(
          (p) => p.textContent === "Reading here",
        );
        rows.push({
          pane,
          anchor: anchor
            ? anchor.getBoundingClientRect().top - bounds.top
            : null,
          id: row.dataset.messageId ?? "",
          top: top - bounds.top,
          bottom: bottom - bounds.top,
          text: paired ? (window.__paintedPrompt(row) ?? "") : row.innerText,
          pixels,
          pending: row.querySelectorAll('[role="status"]').length,
        });
      }
      rows.sort((a, b) => a.top - b.top);
      return rows;
    }
    capture.stop = window.__inEveryFrame((frame, final) => {
      if (!final) return;
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="chat-messages-scroll"]',
      );

      const rows = visibleRows(ctx);
      const actions = Array.from(
        document.querySelectorAll<HTMLElement>(
          '[role="menuitem"],[data-request-card] [role="textbox"],[data-request-card] button:not([data-settled-toggle])',
        ),
      )
        .filter(
          (el) =>
            el.checkVisibility({
              visibilityProperty: true,
              opacityProperty: true,
            }) &&
            !el.closest("[inert]") &&
            !el.matches(":disabled,[aria-disabled=true]"),
        )
        .map((el) =>
          el.getAttribute("role") === "textbox"
            ? "Answer"
            : (el.getAttribute("aria-label") ?? el.innerText.trim()),
        );
      capture.frames.push({
        actions,
        phase: capture.phase,
        time: performance.now(),
        frame,
        rows,
        mode:
          document
            .querySelector("[data-scroll-mode]")
            ?.getAttribute("data-scroll-mode") ?? null,
        offset: scroller?.scrollTop ?? 0,
      });
    });
  }, options.paired);
  const make = async (color: string, height: number) => {
    const bytes = await page.evaluate(
      ({ c, height }) => {
        const canvas = document.createElement("canvas");
        canvas.width = 96;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("missing canvas");
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 96, height);
        return canvas.toDataURL("image/png").split(",")[1];
      },
      { c: color, height },
    );
    const hash = createHash("sha256")
      .update(Buffer.from(bytes, "base64"))
      .digest("hex");
    await page.evaluate(
      ({ hash, bytes }) => {
        window.__recordHost.register(hash, bytes);
      },
      { hash, bytes },
    );
    return {
      source: "chart.png",
      canonicalSource: "chart.png",
      state: "resolved" as const,
      attachmentHash: hash,
      mediaType: "image/png" as const,
      width: 96,
      height,
    };
  };
  return {
    red: await make("#e02814", 48),
    blue: await make("#1464dc", 48),
    tall: await make("#1464dc", 84),
  };
}

export const active = (turnId: string) => ({
  turnId,
  agentMode: "regular",
  sameTurnSteeringSupported: true,
  status: "running",
  harnessId: "claude",
  model: "claude-sonnet-4-5",
  profileId: null,
  userMessageId: "prompt",
  startedAt: 100,
  updatedAt: 100,
  reasoningEffort: null,
  serviceTier: null,
});
export const content = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "Steer now" }] },
  ],
};
export const steer = {
  queueItemId: "queue",
  messageId: "steer",
  sender: null,
  blockId: "s",
  timestamp: 120,
  mode: "safe_point",
  content,
};
export const chart = (id: string) => id + " chart\n\n![chart](chart.png)";
export async function push(
  page: Page,
  phase: string,
  frames: readonly { kind: string; [key: string]: unknown }[],
) {
  await page.evaluate(
    ({ phase, frames }) => {
      window.__recordPaint.phase = phase;
      for (const frame of frames) window.__recordHost.deliver(frame);
    },
    { phase, frames },
  );
  await nextFrames(page, 8);
}

export const redPixel = "224,40,20,255";
export const bluePixel = "20,100,220,255";

export function shows(frame: Paint, ...expected: string[]): boolean {
  return (
    frame.rows.length === expected.length &&
    frame.rows.every((row, index) => {
      const label = expected[index];
      return (
        row.text.split(label).length === 2 &&
        (index === 0 || row.top >= frame.rows[index - 1].bottom - 1)
      );
    })
  );
}

// Force one bad replacement in the real page. A check that would accept it
// cannot certify the corresponding good frames.
export async function read(
  page: Page,
  info: TestInfo,
  valid: (frame: Paint) => boolean,
  breakLabel: string,
) {
  await nextFrames(page, 10);
  await page.evaluate((label) => {
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>("[data-message-id][data-row-key]"),
    );
    const target = rows.find((row) => {
      const bounds = row
        .closest('[data-testid="chat-messages-scroll"]')
        ?.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      return (
        bounds &&
        box.height > 0 &&
        box.bottom > bounds.top &&
        box.top < bounds.bottom &&
        (!label || row.innerText.includes(label))
      );
    });
    if (!target) throw new Error("No visible row to break");
    window.__recordPaint.phase = "broken";
    target.style.visibility = "hidden";
  }, breakLabel);
  await nextFrames(page, 3);
  const data = await page.evaluate(() => {
    const p = window.__recordPaint;
    p.stop();
    return {
      frames: p.frames,
      bytes: window.__recordHost.bytes(),
      sent: window.__recordHost.sent(),
    };
  });
  const path = info.outputPath("captures.json");
  await writeFile(path, JSON.stringify(data, null, 2));
  await info.attach("frames", { path, contentType: "application/json" });
  const good = data.frames.filter((f) => f.phase !== "broken");
  const broken = data.frames.filter((f) => f.phase === "broken");
  expect(good.length).toBeGreaterThan(0);
  expect(broken.length).toBeGreaterThan(0);
  expect(broken.some((f) => !valid(f))).toBe(true);
  return good;
}
