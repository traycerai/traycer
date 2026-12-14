import { expect, test } from "@playwright/test";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures";
import "./support/chat-scroll-oracle";

interface SpanSnapshot {
  readonly epoch: number;
  readonly complete: boolean;
  readonly invalidated: boolean;
  readonly covered: number;
  readonly carried: number;
  readonly spans: readonly (readonly string[])[];
  readonly stale: readonly (readonly string[])[];
  readonly baseline: boolean;
  readonly current: boolean;
}

declare global {
  interface Window {
    __spanReview?: {
      start: () => void;
      finish: () => void;
      snapshot: (key: string) => SpanSnapshot;
    };
    __spanHeld?: Array<{
      readonly key: string;
      readonly generation: number;
      readonly candidate: number;
      readonly remainder: number;
    }>;
    __spanMounted?: HTMLElement[];
  }
}

test("a fresh range wakes a settled reader without changing the mounted rows or geometry", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&turns=3&passiveFollow=1`,
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const snapshot = window.__spanReview?.snapshot("");
        const geometry =
          "__chatScrollProbe" in window
            ? window.__chatScrollProbe.geometry()
            : null;
        return (
          snapshot !== undefined &&
          snapshot.complete &&
          snapshot.baseline &&
          snapshot.spans.length > 0 &&
          geometry !== null &&
          geometry.scrollTop > 0
        );
      }),
    )
    .toBe(true);
  await nextFrames(page, 10);
  const scroller = page.getByTestId("chat-messages-scroll");
  await scroller.evaluate((node) => {
    window.__spanHeld = [];
    node.addEventListener("legend-list-reader-anchor-held", (event) => {
      if (!(event instanceof CustomEvent)) return;
      const detail: unknown = event.detail;
      if (typeof detail !== "object" || detail === null) return;
      const key: unknown = Reflect.get(detail, "key");
      const generation: unknown = Reflect.get(detail, "generation");
      const candidate: unknown = Reflect.get(detail, "candidate");
      const remainder: unknown = Reflect.get(detail, "remainder");
      if (
        typeof key !== "string" ||
        typeof generation !== "number" ||
        typeof candidate !== "number" ||
        typeof remainder !== "number" ||
        remainder < 0
      )
        return;
      if (
        Reflect.get(detail, "pending") !== false ||
        Reflect.get(detail, "refused") !== false
      )
        return;
      if (node.scrollHeight - node.clientHeight - node.scrollTop <= 1)
        window.__spanHeld?.push({ key, generation, candidate, remainder });
    });
  });
  await page.evaluate(() => window.__spanReview?.start());
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = window.__spanReview?.snapshot("");
        return (
          state !== undefined &&
          state.epoch > 1 &&
          state.complete &&
          !state.invalidated &&
          state.carried === 0 &&
          state.baseline &&
          state.stale.length > 0 &&
          state.spans.length === 0
        );
      }),
    )
    .toBe(true);
  const box = await scroller.boundingBox();
  if (box === null) throw new Error("missing transcript viewport");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY: -700 }], 0);
  await expect
    .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
    .toBe("free-scrolling");
  await nextFrames(page, 14);
  await scroller.evaluate((node) => {
    const tail = Array.from(
      node.querySelectorAll<HTMLElement>("[data-row-key]"),
    ).at(-1);
    if (tail === undefined) throw new Error("missing stale tail");
    tail.style.height = "80px";
    tail.style.overflow = "hidden";
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const geometry = window.__chatScrollProbe.geometry();
        return (
          geometry !== null &&
          geometry.scrollHeight - geometry.clientHeight - geometry.scrollTop <=
            1 &&
          (window.__spanHeld?.length ?? 0) > 0
        );
      }),
    )
    .toBe(true);
  await nextFrames(page, 20);
  const before = await scroller.evaluate((node) => {
    const receipt = window.__spanHeld?.at(-1);
    if (receipt === undefined) throw new Error("missing settled receipt");
    window.__spanMounted = Array.from(
      node.querySelectorAll<HTMLElement>("[data-row-key]"),
    );
    return {
      receipt,
      geometry: window.__chatScrollProbe.geometry(),
      mode: window.__chatScrollProbe.mode(),
      state: window.__spanReview?.snapshot(receipt.key),
      mounted: window.__spanMounted.length,
    };
  });
  expect(before.mode).toBe("free-scrolling");
  expect(before.state).toMatchObject({
    complete: true,
    invalidated: false,
    carried: 0,
    baseline: true,
    current: false,
    spans: [],
  });
  expect(before.mounted).toBe(6);
  await page.evaluate(() => window.__spanReview?.finish());
  await expect
    .poll(() =>
      page.evaluate(
        (key) => window.__spanReview?.snapshot(key).current,
        before.receipt.key,
      ),
    )
    .toBe(true);
  await nextFrames(page, 20);
  const after = await scroller.evaluate((node, key) => {
    const mounted = Array.from(
      node.querySelectorAll<HTMLElement>("[data-row-key]"),
    );
    const prior = window.__spanMounted ?? [];
    return {
      geometry: window.__chatScrollProbe.geometry(),
      mode: window.__chatScrollProbe.mode(),
      state: window.__spanReview?.snapshot(key),
      sameMounted:
        prior.length === mounted.length &&
        prior.every((row, index) => row === mounted[index]),
    };
  }, before.receipt.key);
  expect(after.geometry).toEqual(before.geometry);
  expect(after.state?.epoch).toBe(before.state?.epoch);
  expect(after.sameMounted).toBe(true);
  expect(after.mode).toBe("following-end");
});
