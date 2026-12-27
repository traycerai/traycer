import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { installFrameReader } from "./support/painted-frames.ts";
import { pasteHeldPicture } from "./support/held-picture.ts";

declare global {
  interface Window {
    __reconnectOrder: {
      lose(): void;
      reconnect(): void;
      sent(): { id: string; text: string; pictures: number }[];
      accept(index: number): void;
      ack(index: number): void;
    };
    __finishOrder: () => number[][];
  }
}

for (const scenario of ["two", "three", "picture", "another reconnect"]) {
  test(
    "keeps the order of waiting messages through reconnect — " + scenario,
    async ({ page }, info) => {
      await page.goto(fixture("chat-migration-composer"));
      await expect(page.getByText("An earlier message")).toBeVisible();
      await page.evaluate(() => {
        window.__migrationComposer?.endReason();
        window.__reconnectOrder.lose();
      });
      const texts = ["Paper boat", "Amber lamp", "Glass bird"].slice(
        0,
        scenario === "two" ? 2 : 3,
      );
      const editor = page
        .getByTestId("chat-tile")
        .locator('[contenteditable="true"]');
      const sent = () => page.evaluate(() => window.__reconnectOrder.sent());
      for (const [index, text] of texts.entries()) {
        await editor.click();
        await page.keyboard.type(text);
        if (index === 0 && scenario === "picture") {
          const release = await pasteHeldPicture(editor, 1);
          await page.keyboard.press("Enter");
          await nextFrames(page, 2);
          await expect(editor).toContainText(text);
          await expect(
            page.getByText("Sends when reconnected", { exact: true }),
          ).toHaveCount(0);
          await release("ready");
        } else await page.keyboard.press("Enter");
        await expect(editor).toHaveText("");
        await expect(
          page.locator("[data-user-message-display]").filter({ hasText: text }),
        ).toBeVisible();
      }
      await expect(
        page.getByText("Sends when reconnected", { exact: true }),
      ).toHaveCount(texts.length);
      expect(await sent()).toHaveLength(0);
      await installFrameReader(page);
      await page.evaluate((labels) => {
        const frames = new Map<number, number[]>();
        const stop = window.__inEveryFrame((frame) => {
          const rows = Array.from(
            document.querySelectorAll("[data-user-message-display]"),
          );
          frames.set(
            frame,
            labels.map((label) => {
              const matches = rows.filter((node) =>
                node.textContent.includes(label),
              );
              return matches.length === 1
                ? matches[0].getBoundingClientRect().top
                : -1;
            }),
          );
        });
        window.__finishOrder = () => {
          stop();
          return Array.from(frames.values());
        };
      }, texts);
      await nextFrames(page, 2);
      await page.evaluate(() => window.__reconnectOrder.reconnect());
      for (const index of texts.keys()) {
        await expect.poll(sent).toHaveLength(index + 1);
        if (index === 0)
          await expect(
            page.getByText("Sends after the message above.", { exact: true }),
          ).toHaveCount(texts.length - 1);
        // The host stamps this row after all the local presses. Paint the
        // accepted row alongside its waiting successors before acknowledging.
        await page.evaluate((i) => window.__reconnectOrder.accept(i), index);
        await nextFrames(page, 4);
        await page.evaluate((i) => window.__reconnectOrder.ack(i), index);
        if (index === 0 && scenario === "another reconnect") {
          await page.evaluate(() => window.__reconnectOrder.lose());
          await nextFrames(page, 3);
          await page.evaluate(() => window.__reconnectOrder.reconnect());
        }
      }
      await page.evaluate(() => window.__reconnectOrder.reconnect());
      await nextFrames(page, 4);
      const positions = await page.evaluate(() => window.__finishOrder());
      await info.attach("message positions by frame", {
        body: JSON.stringify(positions),
        contentType: "application/json",
      });
      const outgoing = await sent();
      expect(outgoing.map((frame) => frame.text)).toEqual(
        texts.map((text) => expect.stringContaining(text)),
      );
      expect(outgoing.map((frame) => frame.pictures)).toEqual(
        texts.map((_, i) => (scenario === "picture" && i === 0 ? 1 : 0)),
      );
      expect(new Set(outgoing.map((frame) => frame.id)).size).toBe(
        texts.length,
      );
      expect(positions.length).toBeGreaterThan(4);
      expect(
        positions.find((ys) =>
          ys.some((y, i) => y < 0 || (i > 0 && y <= ys[i - 1])),
        ),
      ).toBeUndefined();
    },
  );
}
