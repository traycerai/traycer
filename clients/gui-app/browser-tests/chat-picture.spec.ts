import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { savedToolCall } from "../src/__tests__/browser/saved-conversation-messages";
import { fixture, nextFrames } from "./support/fixtures";
import { installFrameReader } from "./support/painted-frames";

interface Paint {
  before: number | undefined;
  after: number | undefined;
  pixels: string[];
}
declare global {
  interface Window {
    showChatPicture: (record: object, hash: string, bytes: string) => void;
    releaseChatPicture: () => void;
    picturePaints: Paint[];
  }
}

test.use({ viewport: { width: 1080, height: 1350 } });
async function draw(
  page: Page,
  color: string,
  width: number,
  card: boolean,
): Promise<void> {
  const height = width / 2;
  const bytes = await page.evaluate(
    ({ color, width, height }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("No canvas");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, width, height);
      return canvas.toDataURL().split(",")[1];
    },
    { color, width, height },
  );
  const png = Buffer.from(bytes, "base64");
  const hash = createHash("sha256").update(png).digest("hex");
  const image = {
    width,
    height,
    mediaType: "image/png" as const,
    attachmentHash: hash,
  };
  const source = "chart.png";
  const record: object = {
    role: "assistant",
    messageId: "m",
    turnId: "t",
    startedAt: 2,
    timestamp: 2,
    usage: null,
    serviceTier: null,
    reasoningEffort: null,
    envCredentialVar: null,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "claude",
      displayName: "Claude",
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks: card
      ? [
          savedToolCall("plot", "image_generation", 2, {
            detail: "Chart",
            stamps: {
              imageResults: [
                {
                  ...image,
                  byteLength: png.length,
                  alt: "chart",
                  revisedPrompt: null,
                  filePath: source,
                },
              ],
            },
          }),
        ]
      : [
          {
            type: "text",
            blockId: "plot",
            timestamp: 2,
            status: "completed",
            text: "![chart](chart.png)",
            externalReply: { sendId: "send", status: "posted" },
            providerNotice: null,
          },
        ],
    imageResolutions: card
      ? []
      : [{ ...image, state: "resolved", source, canonicalSource: source }],
  } satisfies Message;
  await page.evaluate(
    ({ record, hash, bytes }) => window.showChatPicture(record, hash, bytes),
    { record, hash, bytes },
  );
  await nextFrames(page, 4);
}

async function release(page: Page): Promise<void> {
  await page.evaluate(() => window.releaseChatPicture());
  await nextFrames(page, 12);
}

async function observe(page: Page): Promise<void> {
  await installFrameReader(page);
  await page.evaluate(() => {
    const ctx = document
      .createElement("canvas")
      .getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("No canvas");
    window.picturePaints = [];
    window.__inEveryFrame((_, final) => {
      if (!final) return;
      const rows = Array.from(
        document.querySelectorAll<HTMLElement>(
          "[data-row-key][data-message-id]",
        ),
      );
      const top = (word: string) =>
        rows
          .find((row) => row.innerText.includes(word))
          ?.getBoundingClientRect().top;
      const pixels: string[] = [];
      for (const img of document.querySelectorAll<HTMLImageElement>(
        'img[alt="chart"]',
      )) {
        if (
          !img.complete ||
          !img.naturalWidth ||
          !img.checkVisibility({
            opacityProperty: true,
            visibilityProperty: true,
          })
        )
          continue;
        ctx.drawImage(img, 0, 0, 1, 1);
        pixels.push(Array.from(ctx.getImageData(0, 0, 1, 1).data).join(","));
      }
      window.picturePaints.push({
        before: top("Before"),
        after: top("After"),
        pixels,
      });
    });
  });
  await nextFrames(page, 3);
}

for (const view of ["bots", "detailed", "worker"]) {
  test.describe(view, () => {
    test.beforeEach(async ({ page }) => {
      await page.goto(
        fixture("chat-scroll-model") +
          "?line=windowed&turns=1&noDock=1&pictures&view=" +
          view,
      );
      await page.waitForFunction(
        () =>
          Object.hasOwn(window, "showChatPicture") &&
          document.querySelector("[data-chat-transcript]"),
      );
    });
    for (const card of view === "bots" ? [false] : [false, true]) {
      test(
        "holds the decoded " +
          (card ? "generated" : "markdown") +
          " picture through a hash change",
        async ({ page }) => {
          await draw(page, "red", 96, card);
          await release(page);
          await observe(page);
          await draw(page, "blue", 96, card);
          await release(page);
          const frames = await page.evaluate(() => window.picturePaints);
          const red = "255,0,0,255";
          const blue = "0,0,255,255";
          expect(frames[0]).toMatchObject({
            before: expect.any(Number),
            after: expect.any(Number),
            pixels: [red],
          });
          const colors = frames.map((frame) => frame.pixels.join());
          expect(colors.filter((color, i) => color !== colors[i - 1])).toEqual([
            red,
            blue,
          ]);
          expect(
            frames.find(
              (f) =>
                f.after !== frames[0].after || f.before !== frames[0].before,
            ),
          ).toBeUndefined();
        },
      );
    }
    for (const width of [96, 1600]) {
      test(
        "holds its neighbours while loading " + width + "px",
        async ({ page }) => {
          await draw(page, "red", width, false);
          await observe(page);
          await release(page);
          const frames = await page.evaluate(() => window.picturePaints);
          expect(frames[0]).toMatchObject({
            before: expect.any(Number),
            after: expect.any(Number),
            pixels: [],
          });
          expect(frames.at(-1)?.pixels).toEqual(["255,0,0,255"]);
          expect(
            frames.find(
              (f) =>
                f.after !== frames[0].after || f.before !== frames[0].before,
            ),
          ).toBeUndefined();
        },
      );
    }
  });
}
