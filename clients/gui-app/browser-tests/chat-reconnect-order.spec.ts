import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { installFrameReader } from "./support/painted-frames.ts";
import { pasteHeldPicture } from "./support/held-picture.ts";
import { chooseQueueSize } from "./support/message-queue.ts";

/**
 * Where a pressed message is painted: the top of its bubble, "queue" for its
 * row in the Message queue, or "lost" unless it is in exactly one place.
 */
type Place = number | "queue" | "lost";

declare global {
  interface Window {
    __reconnectOrder: {
      lose(): void;
      reconnect(): void;
      sent(): { id: string; text: string; pictures: number }[];
      accept(index: number, via: "snapshot" | "event"): void;
      ack(index: number): void;
    };
    __finishOrder: () => Place[][];
  }
}

for (const scenario of [
  "two",
  "three",
  "picture",
  "another reconnect",
  "ack before echo",
  "live then one",
  "live then two",
]) {
  test(
    "keeps the order of waiting messages through reconnect — " + scenario,
    async ({ page }, info) => {
      // As a full row the queue shows each message's text.
      await chooseQueueSize(page, "full");
      await page.goto(fixture("chat-migration-composer"));
      await expect(page.getByText("An earlier message")).toBeVisible();
      const live = scenario.startsWith("live");
      const delayed = scenario === "ack before echo";
      await page.evaluate((online) => {
        window.__migrationComposer?.endReason();
        if (!online) window.__reconnectOrder.lose();
      }, live);
      const texts = ["Paper boat", "Amber lamp", "Glass bird"].slice(
        0,
        scenario === "two" || scenario === "live then one" ? 2 : 3,
      );
      const editor = page
        .getByTestId("chat-tile")
        .locator('[contenteditable="true"]');
      const sent = () => page.evaluate(() => window.__reconnectOrder.sent());
      const press = async (index: number) => {
        const text = texts[index];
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
      };
      const initial = delayed ? 2 : texts.length;
      await press(0);
      if (live) {
        await expect.poll(sent).toHaveLength(1);
        await page.evaluate(() => window.__reconnectOrder.lose());
      }
      for (let i = 1; i < initial; i++) await press(i);
      await expect(
        page.getByText("Sends when reconnected", { exact: true }),
      ).toHaveCount(initial - Number(live));
      expect(await sent()).toHaveLength(Number(live));
      await installFrameReader(page);
      await page.evaluate(
        ({ labels, initialCount }) => {
          let count = initialCount;
          const frames = new Map<number, Place[]>();
          const stop = window.__inEveryFrame((frame) => {
            const rows = Array.from(
              document.querySelectorAll("[data-user-message-display]"),
            );
            const queue = Array.from(
              document.querySelectorAll('[data-testid="queued-message-row"]'),
            );
            if (
              count < labels.length &&
              [...rows, ...queue].some((node) =>
                node.textContent.includes(labels[count]),
              )
            )
              count++;
            frames.set(
              frame,
              labels.slice(0, count).map((label) => {
                const matches = rows.filter((node) =>
                  node.textContent.includes(label),
                );
                const waiting = queue.filter(
                  (node) =>
                    node.textContent.includes(label) && node.checkVisibility(),
                );
                if (matches.length + waiting.length !== 1) return "lost";
                // A hidden row still has text and can keep its layout box.
                const row = waiting[0] ?? matches[0];
                const box = row.getBoundingClientRect();
                if (
                  !row.checkVisibility({
                    opacityProperty: true,
                    visibilityProperty: true,
                  }) ||
                  box.width <= 0 ||
                  box.height <= 0 ||
                  box.top < 0 ||
                  box.top >= innerHeight ||
                  box.right <= 0 ||
                  box.left >= innerWidth
                )
                  return "lost";
                return waiting.length === 1 ? "queue" : box.top;
              }),
            );
          });
          window.__finishOrder = () => {
            stop();
            return Array.from(frames.values());
          };
        },
        { labels: texts, initialCount: initial },
      );
      await nextFrames(page, 2);
      if (live) {
        // The first send was on the wire at disconnect. It returns in the
        // snapshot with a time later than every parked press.
        await page.evaluate(() =>
          window.__reconnectOrder.accept(0, "snapshot"),
        );
        await nextFrames(page, 4);
      } else {
        await page.evaluate(() => window.__reconnectOrder.reconnect());
        await expect.poll(sent).toHaveLength(1);
        await expect(
          page.getByText("Sends after the message above.", { exact: true }),
        ).toHaveCount(initial - 1);
      }
      for (let index = Number(live); index < texts.length; index++) {
        await expect.poll(sent).toHaveLength(index + 1);
        if (delayed && index === 1) {
          // B is acknowledged but still drawn locally when C is pressed.
          await page.evaluate(() => window.__reconnectOrder.ack(1));
          await nextFrames(page, 3);
          await page.evaluate(() => window.__reconnectOrder.lose());
          await press(2);
          await expect(
            page.getByText("Sends when reconnected", { exact: true }),
          ).toHaveCount(1);
          await nextFrames(page, 4);
          expect(await sent()).toHaveLength(2);
          await page.evaluate(() =>
            window.__reconnectOrder.accept(1, "snapshot"),
          );
          await nextFrames(page, 4);
          continue;
        }
        await page.evaluate(
          (i) => window.__reconnectOrder.accept(i, "event"),
          index,
        );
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
      expect(positions.at(-1)).toHaveLength(texts.length);
      expect(positions.length).toBeGreaterThan(4);
      expect(
        positions.find((places) => places.includes("lost")),
      ).toBeUndefined();
      // The bubbles stand in the order pressed, and all are bubbles at the end.
      const bubbles = positions.map((places) =>
        places.filter((place) => typeof place === "number"),
      );
      expect(
        bubbles.find((ys) => ys.some((y, i) => i > 0 && y <= ys[i - 1])),
      ).toBeUndefined();
      expect(bubbles.at(-1)).toHaveLength(texts.length);
    },
  );
}
