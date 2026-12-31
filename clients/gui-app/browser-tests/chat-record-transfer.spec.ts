import { expect, test, type Page } from "@playwright/test";
import { open, push, read, shows, type Paint } from "./support/record-paint";
import {
  reply,
  group,
  snapshot,
  whole,
  type Wire,
} from "./support/record-stream";
import { nextFrames } from "./support/fixtures";

function parts(
  frame: Wire,
  transferId: string,
  requestId: string | null,
): Wire[] {
  const bytes = Buffer.from(
    JSON.stringify({
      ...frame,
      epicId: "chat-scroll-model",
      chatId: "chat-scroll-model-chat",
      hasBinaryPayload: false,
    }),
  );
  const result: Wire[] = [];
  const slice = 512 * 1024;
  for (let offset = 0; offset < bytes.length; offset += slice) {
    result.push({
      kind: "part",
      transferId,
      frameKind: frame.kind,
      ref: { kind: "message", id: "Alpha", tag: "11" },
      requestId,
      totalBytes: bytes.length,
      offset,
      data: bytes.subarray(offset, offset + slice).toString("base64"),
    });
  }
  return result;
}

async function touch(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const finger = async (
    type: "touchStart" | "touchMove" | "touchEnd",
    y: number,
  ) => {
    await cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x: 180, y }],
    });
  };
  await finger("touchStart", 145);
  await finger("touchMove", 210);
  return {
    move: (y: number) => finger("touchMove", y),
    async finish() {
      await finger("touchEnd", 0);
      await cdp.detach();
    },
  };
}

for (const phone of [false, true]) {
  test.describe(phone ? "phone" : "desktop", () => {
    test.use({
      hasTouch: phone,
      isMobile: phone,
      viewport: phone
        ? { width: 390, height: 844 }
        : { width: 1080, height: 960 },
    });
    for (const view of ["focused", "detailed"] as const) {
      test(
        view + " keeps the last complete message through a cut transfer",
        async ({ page }, info) => {
          await open(page, view, false, {});
          const lines = Array.from(
            { length: 44 },
            (_, i) => "Paragraph " + (i + 1) + ".",
          ).join("\n\n");
          const before = reply(view, "Alpha", "Earlier\n\n" + lines, {});
          // A long invisible Markdown reference makes a multi-part body without
          // putting a megabyte of glyphs in the measured paragraph.
          const after = reply(
            view,
            "Alpha",
            "Repaired\n\n" +
              lines +
              "\n\n[archive]: https://example.org/" +
              "a".repeat(1200000),
            {},
          );
          const old = await group(page, [before], {});
          const index = await group(page, [after], { tag: "11" });
          await push(page, "opening", await snapshot(page, view, old, {}));
          const first = parts(whole(after, "10", "11"), "partial", null);
          expect(first.length).toBeGreaterThan(2);
          const drag = phone ? await touch(page) : null;
          await push(page, "partial", first.slice(0, 1));
          await drag?.move(315);
          await page.evaluate(() => window.__recordHost.disconnect());
          const reconnect = await snapshot(page, view, index, {});
          const opening = reconnect[0].snapshot;
          await push(page, "index", [
            {
              kind: "snapshot",
              snapshot: {
                ...opening,
                tail: {
                  fromOrdinal: 1,
                  messages: [],
                  events: [],
                  recordTags: { messages: {}, events: {} },
                },
              },
            },
            reconnect[1],
          ]);
          await drag?.move(430);
          const request = await page.evaluate(
            () =>
              window.__recordHost.sent().find((f) => f.kind === "readTurn")
                ?.request,
          );
          if (
            !request ||
            typeof request !== "object" ||
            !("requestId" in request) ||
            typeof request.requestId !== "string"
          )
            throw new Error("Missing read after interrupted transfer");
          const { requestId } = request;
          const retry = parts(
            {
              kind: "turn",
              turns: [index.manifest],
              bodies: index.bodies,
              answer: {
                requestId,
                turnId: "t/first",
                status: "ok",
                unavailable: [],
                unchanged: [],
              },
            },
            "retry",
            requestId,
          );
          await push(page, "retry", retry.slice(0, -1));
          await drag?.move(540);
          await push(page, "complete", retry.slice(-1));
          await drag?.finish();
          await nextFrames(page, 6);
          const valid = (f: Paint) =>
            shows(f, "Paragraph 33.") && f.rows[0].pixels.length === 0;
          const frames = await read(page, info, valid, "");
          const checking = frames.filter((f) =>
            ["partial", "index", "retry", "complete"].includes(f.phase),
          );
          expect(checking.find((f) => !valid(f))).toBeUndefined();
          const states = checking.map((f) =>
            f.rows[0].text.includes("Repaired") ? "new" : "old",
          );
          expect(states.filter((v, i) => v !== states[i - 1])).toEqual([
            "old",
            "new",
          ]);
          expect(
            checking.find((f) => f.rows[0].text.includes("Repaired"))?.phase,
          ).toBe("complete");
          if (phone)
            expect(
              checking.some((f) => f.offset < checking[0].offset - 80),
            ).toBe(true);
        },
      );
    }
  });
}
