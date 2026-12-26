import { expect, test } from "@playwright/test";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures";
import "./support/chat-scroll-oracle";

declare global {
  interface Window {
    __digestReview?: {
      change: () => void;
      holdRanges: () => void;
      replay: () => void;
      snapshot: () => {
        ordinal: number;
        key: string | undefined;
        digest: string | undefined;
        complete: boolean;
        covered: number;
        spans: readonly (readonly string[])[];
        stale: readonly (readonly string[])[];
      };
    };
  }
}

for (const scenario of ["unchanged", "changed", "current", "wheel"] as const) {
  test(`completed restream: ${scenario}`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.clock.install();
    await page.setViewportSize({ width: 900, height: 700 });
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&turns=3&passiveFollow=1`,
    );
    await expect
      .poll(
        () =>
          page.evaluate(
            () =>
              window.__passiveFollowRestream?.coverage().complete === true &&
              Reflect.has(window, "__chatScrollProbe") &&
              window.__chatScrollProbe.mode() === "following-end" &&
              (window.__chatScrollProbe.geometry()?.scrollTop ?? 0) > 0,
          ),
        { timeout: 30_000 },
      )
      .toBe(true);
    const scroller = page.getByTestId("chat-messages-scroll");
    await scroller.evaluate((node) => {
      const observation: {
        heldAtEnd: string[];
        rows: Array<{ body: HTMLElement; stamp: string | null }>;
      } = { heldAtEnd: [], rows: [] };
      window.__passiveRestreamObservation = observation;
      node.addEventListener("legend-list-reader-anchor-held", (event) => {
        if (!(event instanceof CustomEvent)) return;
        const detail: unknown = event.detail;
        if (
          typeof detail !== "object" ||
          detail === null ||
          !("key" in detail) ||
          typeof detail.key !== "string" ||
          !("pending" in detail) ||
          detail.pending !== false ||
          !("refused" in detail) ||
          detail.refused !== false ||
          !("remainder" in detail) ||
          typeof detail.remainder !== "number" ||
          !Number.isFinite(detail.remainder) ||
          detail.remainder < 0 ||
          node.scrollHeight - node.clientHeight - node.scrollTop > 1
        ) {
          return;
        }
        observation.heldAtEnd.push(detail.key);
      });
    });
    if (scenario === "current") {
      await page.evaluate(() => {
        window.__digestReview?.change();
        window.__digestReview?.replay();
      });
      await expect(scroller).toContainText("Updated after the snapshot.");
    }
    const grants: string[] = [];
    page.on("console", (message) => {
      if (message.text().includes("[transcript] follow granted"))
        grants.push(message.text());
    });
    await page.evaluate(() => window.__passiveFollowRestream?.start());
    // All six previous names survive for display. None counts as a
    // received entry or grants follow before this stream proves the tail.
    await expect
      .poll(() =>
        page.evaluate(() => window.__passiveFollowRestream?.coverage()),
      )
      .toEqual({ complete: false, covered: 0, invalidated: false, carried: 6 });
    const box = await scroller.boundingBox();
    if (box === null) throw new Error("missing transcript viewport");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: -700 }], 0);
    await expect
      .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
      .toBe("free-scrolling");
    await scroller.evaluate((node) => {
      window.__followModeTransitions = [];
      new MutationObserver((changes) => {
        for (const change of changes) {
          if (change.oldValue !== null)
            window.__followModeTransitions?.push(change.oldValue);
        }
        window.__followModeTransitions?.push(node.dataset.scrollMode ?? "");
      }).observe(node, {
        attributes: true,
        attributeFilter: ["data-scroll-mode"],
        attributeOldValue: true,
      });
    });
    await nextFrames(page, 14);
    await scroller.evaluate((node) => {
      const tail = Array.from(
        node.querySelectorAll<HTMLElement>("[data-row-key]"),
      ).at(-1);
      if (tail === undefined) throw new Error("missing rendered tail");
      tail.style.height = "80px";
      tail.style.overflow = "hidden";
    });
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__passiveRestreamObservation?.heldAtEnd.length ?? 0,
        ),
      )
      .toBeGreaterThan(0);
    await nextFrames(page, 15);
    const before = await scroller.evaluate((node) => {
      const observation = window.__passiveRestreamObservation;
      const key = observation?.heldAtEnd.at(-1);
      if (observation === undefined || key === undefined) {
        throw new Error("missing settled hold at the end");
      }
      observation.rows = Array.from(
        node.querySelectorAll<HTMLElement>("[data-row-key]"),
        (body) => ({ body, stamp: body.getAttribute("data-follow-stamp") }),
      );
      return {
        key,
        witnesses: window.__passiveFixtureWitness?.(key),
        count: observation.heldAtEnd.length,
        geometry: window.__chatScrollProbe.geometry(),
        mode: window.__chatScrollProbe.mode(),
      };
    });
    expect(before.mode).toBe("free-scrolling");
    expect(before.witnesses).toMatchObject({
      registered: true,
      baseline: true,
      storeCurrent: false,
      rendered: true,
    });

    const old = await page.evaluate(() => window.__digestReview?.snapshot());
    if (scenario === "changed" || scenario === "wheel") {
      await page.evaluate(() => {
        window.__digestReview?.holdRanges();
        window.__digestReview?.change();
      });
    }
    await page.evaluate(() => window.__passiveFollowRestream?.finish());
    await expect
      .poll(() =>
        page.evaluate(() => window.__passiveFollowRestream?.coverage()),
      )
      .toEqual({ complete: true, covered: 6, invalidated: false, carried: 0 });
    await nextFrames(page, 20);
    const sample = () =>
      scroller.evaluate((node, key) => {
        const observation = window.__passiveRestreamObservation;
        if (observation === undefined)
          throw new Error("missing prior row observations");
        const bodies = Array.from(
          node.querySelectorAll<HTMLElement>("[data-row-key]"),
        );
        return {
          current: window.__passiveFixtureWitness?.(key).storeCurrent,
          sameRows:
            bodies.length === observation.rows.length &&
            observation.rows.every(
              ({ body, stamp }, index) =>
                body === bodies[index] &&
                stamp === body.getAttribute("data-follow-stamp"),
            ),
          count: observation.heldAtEnd.length,
          geometry: window.__chatScrollProbe.geometry(),
          mode: window.__chatScrollProbe.mode(),
        };
      }, before.key);
    const after = await sample();
    const completed = await page.evaluate(() =>
      window.__digestReview?.snapshot(),
    );
    if (scenario === "changed" || scenario === "wheel") {
      expect(completed?.digest).not.toBe(old?.digest);
      await expect(scroller).not.toContainText("Updated after the snapshot.");
      await page.clock.runFor(1_000);
      expect(await sample()).toEqual(after);
      await expect(scroller).not.toContainText("Updated after the snapshot.");
      expect(grants).toEqual([]);
      expect(
        await page.evaluate(() => window.__followModeTransitions),
      ).not.toContain("following-end");
    } else {
      expect(completed?.digest).toBe(old?.digest);
    }
    expect
      .soft(after.current)
      .toBe(scenario === "unchanged" || scenario === "current");
    expect(after.sameRows).toBe(true);
    expect(after.count).toBe(before.count);
    expect(after.geometry).toEqual(before.geometry);
    expect
      .soft(after.mode)
      .toBe(
        scenario === "unchanged" || scenario === "current"
          ? "following-end"
          : "free-scrolling",
      );
    if (scenario === "wheel") {
      await wheelsDelivered(page, [{ deltaX: 0, deltaY: 40 }], 0);
      await expect
        .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
        .toBe("following-end");
    }
    if (scenario === "changed") {
      await page.evaluate(() => window.__digestReview?.replay());
      await expect(scroller).toContainText("Updated after the snapshot.");
      await expect
        .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
        .toBe("following-end");
    }
    expect(grants.length).toBeGreaterThan(0);
  });
}
