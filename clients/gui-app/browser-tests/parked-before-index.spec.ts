import { expect, test } from "@playwright/test";
import { settle } from "./support/chat-scroll-oracle";
import { fixture } from "./support/fixtures";

interface ParkedIndexProbe {
  readonly finish: () => void;
  readonly absence: (
    rowId: string,
    ordinal: number,
  ) => {
    readonly complete: boolean;
    readonly invalidated: boolean;
    readonly indexed: boolean;
    readonly declared: boolean;
    readonly withheld: boolean;
  };
}

const saved = {
  mode: "free-scrolling",
  anchorMessageId: "assistant:turn-202",
  anchorRowKey: "assistant:turn-202",
  anchorIndex: 414,
  offset: -400,
} as const;

for (const action of ["complete", "wheel", "jump", "missing-record"] as const) {
  test(`early unavailable saved row preserves restore ownership (${action})`, async ({
    page,
  }) => {
    const navigations: string[] = [];
    page.on("console", (message) => {
      const log = message.text();
      if (
        log.includes("[transcript] end navigation") &&
        log.includes('"cause":"saved-anchor-gone"')
      ) {
        navigations.push(log);
      }
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&mountLater=1&parkedBeforeIndex=1` +
        `&turns=400&splitTurn=200&skeletonChunkMs=150&tailBytes=65536&appendSnapshot=none` +
        (action === "missing-record"
          ? "&missingRecordId=message-405"
          : `&incompleteRow=${encodeURIComponent(saved.anchorRowKey)}`),
    );
    await page.waitForFunction(() => "__chatScrollProbe" in window);
    await page.evaluate((seed) => {
      const probe = window.__chatScrollProbe;
      probe.holdRanges();
      probe.seedSaved(seed);
      probe.mountNow();
    }, saved);
    const ready = await page.waitForFunction(
      (key) => {
        const probe = window.__chatScrollProbe;
        const state = probe.windowState();
        const ordinal = probe.ordinalOf(key);
        if (
          ordinal === null ||
          state === null ||
          state.skeletonComplete ||
          state.invalidated
        ) {
          return false;
        }
        const frames = probe.frameLog();
        const final = frames.some(
          (line) =>
            line.includes(" skeletonChunk ") && line.endsWith("final=true"),
        );
        const narrow = frames.find(
          (line) =>
            line.includes(" loadRange ") &&
            line.endsWith(`[${ordinal},${ordinal}]`),
        );
        if (!final || narrow === undefined || probe.pendingRestore() === null)
          return false;
        return { request: narrow.split(" ")[2], ordinal };
      },
      saved.anchorRowKey,
      { timeout: 35_000 },
    );
    const found: unknown = await ready.jsonValue();
    if (
      typeof found !== "object" ||
      found === null ||
      !("request" in found) ||
      typeof found.request !== "string" ||
      !("ordinal" in found) ||
      typeof found.ordinal !== "number"
    ) {
      throw new Error("Expected the parked request and ordinal");
    }
    const { request, ordinal } = found;
    const before = await settle(page, 20);
    expect(before.mode).toBe("free-scrolling");
    const response = await page.evaluate(
      ({ request, ordinal, rowId }) => {
        const probe = window.__chatScrollProbe;
        const index: ParkedIndexProbe = Reflect.get(
          window,
          "__parkedBeforeIndex",
        ) as ParkedIndexProbe;
        probe.releaseRanges();
        return {
          ...index.absence(rowId, ordinal),
          delivered: probe
            .frameLog()
            .some((line) =>
              line.endsWith(` range ${request} [${ordinal},${ordinal + 1})`),
            ),
        };
      },
      { request, ordinal, rowId: saved.anchorRowKey },
    );
    expect(response).toEqual({
      complete: false,
      invalidated: false,
      indexed: true,
      declared: true,
      withheld: false,
      delivered: true,
    });
    const afterAbsence = await settle(page, 20);
    const restorePending = await page.evaluate(
      () => window.__chatScrollProbe.pendingRestore() !== null,
    );
    expect(restorePending).toBe(true);
    expect(afterAbsence.mode).toBe("free-scrolling");
    if (action === "wheel") {
      await page.locator('[data-testid="chat-messages-scroll"]').hover();
      await page.mouse.wheel(0, -500);
      await page.waitForFunction(
        () => window.__chatScrollProbe.pendingRestore() === null,
      );
    } else if (action === "jump") {
      await page.evaluate(() => window.__chatScrollProbe.holdOrdinal(500));
      await page.waitForFunction(
        () => window.__chatScrollProbe.pendingRestore() === null,
      );
    }
    await page.evaluate(() => {
      const index: ParkedIndexProbe = Reflect.get(
        window,
        "__parkedBeforeIndex",
      ) as ParkedIndexProbe;
      index.finish();
    });
    await page.waitForFunction(
      () => window.__chatScrollProbe.windowState()?.skeletonComplete === true,
    );
    const after = await settle(page, 20);
    if (action === "complete" || action === "missing-record") {
      expect(after.mode).toBe("following-end");
      expect(after.fromEnd).toBeLessThanOrEqual(1);
      expect(navigations).toHaveLength(1);
    } else {
      expect(after.mode).toBe("free-scrolling");
      expect(navigations).toHaveLength(0);
    }
  });
}
