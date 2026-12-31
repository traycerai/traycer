import { savedToolCall } from "../src/__tests__/browser/saved-conversation-messages";
import { test, expect } from "@playwright/test";
import {
  open,
  push,
  chart,
  read,
  shows,
  redPixel,
  bluePixel,
  type Paint,
} from "./support/record-paint";
import { group, reply, snapshot, whole } from "./support/record-stream";
test.use({ viewport: { width: 1100, height: 1080 } });

for (const view of ["detailed", "worker", "focused"] as const) {
  test("chart " + view, async ({ page }, info) => {
    const { blue } = await open(page, view, false, {});
    const a = reply(view, "Alpha", chart("Alpha"), {});
    const b = reply(view, "Bravo", chart("Bravo"), { split: true, at: 130 });
    const start = await group(page, [a, b], {});
    await push(page, "opening", await snapshot(page, view, start, {}));
    await push(page, "resolution", [
      whole({ ...b, imageResolutions: [blue] }, "10", "11"),
    ]);
    const valid = (f: Paint) =>
      shows(f, "Alpha chart", "Steer now", "Bravo chart") &&
      f.rows[0].pixels.length === 0 &&
      f.rows[1].pixels.length === 0 &&
      f.rows[2].pixels.length <= 1 &&
      f.rows[2].pixels.every((c) => c === bluePixel);
    const frames = await read(page, info, valid, "");
    const first = frames.findIndex((f) => f.rows.length > 0);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(frames.slice(first).find((f) => !valid(f))).toBeUndefined();
    const pixels = frames.slice(first).map((f) => f.rows[2].pixels.length);
    expect(new Set(pixels)).toEqual(new Set([0, 1]));
    expect(pixels).toEqual([...pixels].sort());
  });
}

for (const view of ["detailed", "worker", "focused"] as const) {
  test("overlap " + view, async ({ page }, info) => {
    const { blue } = await open(page, view, false, {});
    const a = reply(view, "Alpha", chart("Alpha"), { image: blue });
    const start = await group(page, [a], {});
    await push(page, "opening", await snapshot(page, view, start, {}));
    await push(page, "overlap", [whole(a, "10", "11")]);
    const valid = (f: Paint) =>
      shows(f, "Alpha chart") && f.rows[0].pixels.join() === bluePixel;
    const frames = await read(page, info, valid, "");
    expect(
      frames.filter((f) => f.phase === "overlap").find((f) => !valid(f)),
    ).toBeUndefined();
    expect(valid(frames[frames.length - 1])).toBe(true);
  });
  for (const kind of ["markdown", "taller", "card"] as const) {
    if (kind === "card" && view === "focused") continue;
    test("reconnect " + view + " " + kind, async ({ page }, info) => {
      const { blue, red, tall } = await open(page, view, false, {});
      const message = (image: typeof red) => {
        const a = reply(view, "Alpha", chart("Alpha"), { image });
        if (kind !== "card") return a;
        const block = savedToolCall("img", "image_generation", 110, {
          detail: "Alpha chart",
          stamps: {
            imageResults: [
              {
                attachmentHash: image.attachmentHash,
                mediaType: image.mediaType,
                width: image.width,
                height: image.height,
                byteLength: 200,
                alt: "Alpha",
                revisedPrompt: null,
                filePath: "chart.png",
              },
            ],
          },
        });
        return { ...a, blocks: [block], imageResolutions: [] };
      };
      const a = message(red);
      const start = await group(page, [a], {});
      const latest = await group(
        page,
        [message(kind === "taller" ? tall : blue)],
        { tag: "11", terminal: true },
      );
      const tail = await group(
        page,
        [reply(view, "Bravo", "Bravo new", { turn: "second", at: 220 })],
        { start: 1 },
      );
      await push(page, "opening", await snapshot(page, view, start, {}));
      await push(page, "end", [
        {
          kind: "turnStateChanged",
          runStatus: "idle",
          activeTurn: null,
          turnInProgress: false,
          sendWouldQueue: false,
        },
      ]);
      await page.evaluate(() => window.__recordHost.disconnect());
      await push(page, "loss", []);
      await push(
        page,
        "reconnect",
        await snapshot(page, view, tail, {
          prefix: latest,
          activeId: "second",
        }),
      );
      const sent = await page.evaluate(() => window.__recordHost.sent());
      const request = sent.find((f) => f.kind === "readTurn")?.request;
      if (request && typeof request === "object" && "requestId" in request)
        await push(page, "replacement", [
          {
            kind: "turn",
            turns: [latest.manifest],
            bodies: latest.bodies,
            answer: {
              requestId: request.requestId,
              turnId: "t/first",
              status: "ok",
              unavailable: [],
              unchanged: [],
            },
          },
        ]);
      const valid = (f: Paint) =>
        shows(f, "Alpha chart", "Bravo new") &&
        [redPixel, bluePixel].includes(f.rows[0].pixels.join()) &&
        f.rows[1].pixels.length === 0;
      const frames = await read(page, info, valid, "");
      const rows = frames.filter((f) =>
        ["end", "loss", "reconnect", "replacement"].includes(f.phase),
      );
      const seen = rows.findIndex((f) => f.rows.length === 2);
      expect(seen).toBeGreaterThanOrEqual(0);
      expect(
        rows
          .slice(0, seen)
          .find(
            (f) =>
              !shows(f, "Alpha chart") || f.rows[0].pixels.join() !== redPixel,
          ),
      ).toBeUndefined();
      expect(rows.slice(seen).find((f) => !valid(f))).toBeUndefined();
      const colors = rows.map((f) => f.rows[0].pixels.join());
      expect(
        colors.filter((pixel, i) => i === 0 || pixel !== colors[i - 1]),
      ).toEqual([redPixel, bluePixel]);
      expect(
        rows.find((f) => f.rows[0].pixels.join() === bluePixel)?.phase,
      ).toBe("replacement");
      const tops = rows.slice(seen).map((f) => f.rows[1].top);
      expect(
        tops.filter((top, index) => index === 0 || top !== tops[index - 1]),
      ).toEqual(kind === "taller" ? [tops[0], tops[0] + 36] : [tops[0]]);
      expect(request).toMatchObject({
        turnId: "t/first",
        held: [{ id: "Alpha", tag: "10" }],
      });
    });
  }
}

test("a late image keeps the reader in the first reply after a steer", async ({
  page,
}, info) => {
  const { red } = await open(page, "focused", false, {});
  const prose = Array.from({ length: 45 }, (_, i) => `Line ${String(i)}`).join(
    "\n\n",
  );
  const first = reply("focused", "Alpha", prose + "\n\n" + chart("Alpha"), {});
  const next = reply("focused", "Bravo", prose, { at: 130 });
  const start = await group(page, [first, next], {});
  const split = await group(
    page,
    [first, reply("focused", "Bravo", prose, { at: 130, split: true })],
    { tag: "11" },
  );
  await push(page, "opening", await snapshot(page, "focused", start, {}));

  // Put the image error at the reading edge, far from the start of the reply.
  const error = page.getByText("Couldn't display this image.", { exact: true });
  const distance = await error.evaluate((el) => {
    const scroller = el.closest('[data-testid="chat-messages-scroll"]');
    if (!scroller) throw new Error("Missing transcript");
    return (
      el.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    );
  });
  await page.mouse.move(300, 350);
  await page.mouse.wheel(0, distance + 1);
  await push(page, "reading", []);
  await push(page, "split", [
    {
      kind: "turn",
      turns: [split.manifest],
      bodies: split.bodies,
      answer: null,
    },
  ]);
  await push(page, "late", [
    whole({ ...first, imageResolutions: [red] }, "11", "12"),
  ]);

  const hasChart = (f: Paint) =>
    f.rows.some((r) => r.text.includes("Alpha chart"));
  const frames = await read(page, info, hasChart, "Alpha chart");
  const before = frames.filter((f) => f.phase === "reading").at(-1);
  if (!before) throw new Error("Missing reading frame");
  expect(before.offset).toBeGreaterThan(500);
  const after = frames.filter((f) => f.phase === "split" || f.phase === "late");
  expect(
    after.some(
      (f) =>
        f.phase === "split" && f.rows.some((r) => r.text.includes("Steer now")),
    ),
  ).toBe(true);
  expect(
    after.find((f) => !hasChart(f) || Math.abs(f.offset - before.offset) > 1),
  ).toBeUndefined();
  expect(after.at(-1)?.rows[0].pixels).toContain(redPixel);
});
