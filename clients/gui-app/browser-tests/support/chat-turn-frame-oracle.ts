import type { Page } from "@playwright/test";
import { installFrameReader } from "./painted-frames";

export interface PaintedMessage {
  readonly id: string;
  readonly top: number;
  readonly text: string;
  readonly images: ReadonlyArray<{
    readonly src: string;
    readonly decoded: boolean;
  }>;
}

export interface PaintedFrame {
  readonly number: number;
  readonly messages: ReadonlyArray<PaintedMessage>;
}

declare global {
  interface Window {
    __chatTurnFrames?: PaintedFrame[];
    __stopChatTurnFrames?: () => void;
  }
}

/** Capture the transcript after every animation-frame layout. */
export async function startChatTurnFrames(page: Page): Promise<void> {
  await installFrameReader(page);
  await page.evaluate(() => {
    const messageId = (node: HTMLElement): string => {
      const key = node.dataset.rowKey;
      if (key !== undefined) return key.split("#", 1)[0] ?? "";
      const text = node.innerText;
      if (text.includes("First chart note.")) return "chart-first";
      if (text.includes("Second chart note.")) return "chart-second";
      if (text.includes("First")) return "first";
      if (text.includes("Second")) return "second";
      return "";
    };
    const frames: PaintedFrame[] = [];
    window.__chatTurnFrames = frames;
    let number = 0;
    let request = 0;
    let running = true;
    const read = (): void => {
      number += 1;
      const messages = Array.from(
        document.querySelectorAll<HTMLElement>("[data-row-key], .md-prose"),
      ).filter((node) => node.closest('[data-testid="chat-messages-scroll"]'));
      const snapshot: PaintedFrame = {
        number,
        messages: messages.map((node) => ({
          id: messageId(node),
          top: node.getBoundingClientRect().top,
          text: node.innerText,
          images: Array.from(node.querySelectorAll("img")).map((image) => ({
            src: image.currentSrc || image.src,
            decoded: image.complete && image.naturalWidth > 0,
          })),
        })),
      };
      const existing = frames.findIndex((frame) => frame.number === number);
      if (existing < 0) frames.push(snapshot);
      else frames[existing] = snapshot;
      if (running) request = requestAnimationFrame(read);
    };
    window.__stopChatTurnFrames = () => {
      running = false;
      cancelAnimationFrame(request);
    };
    request = requestAnimationFrame(read);
  });
}

export async function stopChatTurnFrames(page: Page): Promise<PaintedFrame[]> {
  return page.evaluate(() => {
    window.__stopChatTurnFrames?.();
    return window.__chatTurnFrames ?? [];
  });
}

export function assertTurnFrame(
  frame: PaintedFrame,
  expected: ReadonlyArray<{
    readonly id: string;
    readonly text: string;
    readonly pictures: number;
  }>,
): string | null {
  const matches = expected.map((want) =>
    frame.messages.filter((message) => message.id === want.id),
  );
  for (const [index, want] of expected.entries()) {
    const found = matches[index] ?? [];
    if (found.length !== 1)
      return `frame ${String(frame.number)}: ${want.id} appears ${String(found.length)} times`;
    const message = found[0];
    if (!message.text.includes(want.text))
      return `frame ${String(frame.number)}: ${want.id} has the wrong text`;
    if (message.images.length !== want.pictures)
      return `frame ${String(frame.number)}: ${want.id} has ${String(message.images.length)} pictures, expected ${String(want.pictures)}`;
    if (message.images.some((image) => !image.decoded))
      return `frame ${String(frame.number)}: ${want.id} has an undecoded picture`;
    const nextId = expected.at(index + 1)?.id;
    if (nextId !== undefined) {
      const next = frame.messages.find((candidate) => candidate.id === nextId);
      if (next !== undefined && message.top >= next.top)
        return `frame ${String(frame.number)}: ${want.id} is out of order`;
    }
  }
  return null;
}
