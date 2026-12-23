import { expect, test, type Page } from "@playwright/test";
import {
  PICK_OFFSET_PX,
  settle,
  type ChatScrollView,
} from "./support/chat-scroll-oracle";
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

interface JumpViewport {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

interface JumpLandingState {
  readonly issued: {
    readonly targetTop: number;
    readonly geometry: JumpViewport;
  } | null;
  readonly settlementHeld: boolean;
  readonly indexCommitted: boolean;
  readonly reports: readonly {
    requestId: number;
    outcome: string;
    heldOrdinal: number | null;
  }[];
  readonly heldOrdinal: number | null;
  readonly readerMoves: number;
  readonly geometry: JumpViewport | null;
}

interface JumpLandingReview {
  readonly requestOrdinal: (ordinal: number) => string;
  readonly canIssue: (messageId: string) => boolean;
  readonly issue: (messageId: string) => void;
  readonly finishPlacement: (apply: boolean) => void;
  readonly follow: () => void;
  readonly state: () => JumpLandingState;
}

declare global {
  interface Window {
    __jumpLandingReview: JumpLandingReview;
  }
}

type IssuedJumpAction = "land" | "cancel-issued" | "explicit-end";

function isIssuedJump(action: string): action is IssuedJumpAction {
  return (
    action === "land" || action === "cancel-issued" || action === "explicit-end"
  );
}

async function jumpState(page: Page): Promise<JumpLandingState> {
  return page.evaluate(() => window.__jumpLandingReview.state());
}

async function issueHeldJump(page: Page, target: string): Promise<number> {
  const targetOrdinal = await page.evaluate((target) => {
    const probe = window.__chatScrollProbe;
    const ordinal = probe.ordinalOf(target);
    if (ordinal === null) throw new Error("Jump target was not indexed");
    probe.holdOrdinal(ordinal);
    return ordinal;
  }, target);
  await page.waitForFunction((target) => {
    const jump = window.__jumpLandingReview;
    return (
      jump.canIssue(target) &&
      window.__chatScrollProbe.pendingRestore() === null
    );
  }, target);
  await page.evaluate((target) => {
    const jump = window.__jumpLandingReview;
    jump.issue(target);
  }, target);
  await page.waitForFunction(() => {
    const jump = window.__jumpLandingReview;
    return jump.state().issued !== null;
  });
  const issued = await jumpState(page);
  expect(issued.reports).toEqual([]);
  expect(issued.heldOrdinal).toBe(targetOrdinal);
  const sample = issued.issued;
  if (sample === null) throw new Error("Missing issued jump geometry");
  expect(sample.geometry.clientHeight).toBeGreaterThan(0);
  expect(sample.geometry.scrollTop - sample.targetTop).toBeGreaterThan(
    sample.geometry.clientHeight,
  );
  return targetOrdinal;
}

async function waitForMeasuredJumpEnd(page: Page): Promise<JumpLandingState> {
  const previous = await page.evaluateHandle(() => ({
    scrollHeight: 0,
    clientHeight: 0,
  }));
  try {
    const ready = await page.waitForFunction(
      (previous) => {
        const measured = window.__jumpLandingReview.state();
        const geometry = measured.geometry;
        // The pending jump can expand the list before the final index marker.
        // Wait for the completed index to commit, then measure the live end.
        if (
          !measured.indexCommitted ||
          geometry === null ||
          geometry.clientHeight === 0
        )
          return null;
        const stableExtent =
          geometry.scrollHeight === previous.scrollHeight &&
          geometry.clientHeight === previous.clientHeight;
        previous.scrollHeight = geometry.scrollHeight;
        previous.clientHeight = geometry.clientHeight;
        const end = geometry.scrollHeight - geometry.clientHeight;
        if (stableExtent && end - geometry.scrollTop <= 1) return measured;
        const node = document.querySelector(
          '[data-testid="chat-messages-scroll"]',
        );
        if (node instanceof HTMLElement) node.scrollTop = end;
        return null;
      },
      previous,
      { polling: "raf", timeout: 10_000 },
    );
    const measured = await ready.jsonValue();
    await ready.dispose();
    if (measured === null) throw new Error("Missing measured jump position");
    return measured;
  } finally {
    await previous.dispose();
  }
}

async function supersedeParkedRestore(
  page: Page,
  action: "wheel" | "jump",
): Promise<ChatScrollView> {
  if (action === "wheel") {
    await page.locator('[data-testid="chat-messages-scroll"]').hover();
    await page.mouse.wheel(0, -500);
  } else {
    await page.evaluate(() => window.__chatScrollProbe.holdOrdinal(500));
  }
  await page.waitForFunction(
    () => window.__chatScrollProbe.pendingRestore() === null,
  );
  return settle(page, 4);
}

async function settlePastNavigationRecovery(
  page: Page,
  before: ChatScrollView | null,
): Promise<ChatScrollView> {
  await settle(page, 20);
  // One 2,600 ms placement timeout plus three retries, each with two
  // quiet frames, followed by the 750 ms DOM end-settle fallback.
  await page.clock.runFor(12_000);
  const after = await settle(page, 8);
  if (before !== null) {
    const reading = before.reading;
    if (reading === null || reading.messageId === null) {
      expect(Math.abs(after.scrollTop - before.scrollTop)).toBeLessThanOrEqual(
        2,
      );
    } else {
      const top = await page.evaluate(
        (key) => window.__chatScrollProbe.rowTop(key),
        reading.messageId,
      );
      if (top === null)
        throw new Error("The settled reading row left the viewport");
      expect(Math.abs(top - reading.offset)).toBeLessThanOrEqual(2);
    }
  }
  return after;
}

interface IssuedJumpControl {
  readonly target: string;
  readonly targetOrdinal: number;
  readonly navigations: readonly string[];
  readonly passiveGrants: readonly string[];
  readonly explicitEnd: readonly string[];
}

async function checkJumpLanding(
  page: Page,
  action: IssuedJumpAction,
  {
    target,
    targetOrdinal,
    navigations,
    passiveGrants,
    explicitEnd,
  }: IssuedJumpControl,
): Promise<void> {
  await page.waitForFunction(
    () => window.__jumpLandingReview.state().settlementHeld,
  );
  const beforeLanding = await waitForMeasuredJumpEnd(page);
  expect(beforeLanding.settlementHeld).toBe(true);
  const before = beforeLanding.geometry;
  if (before === null) throw new Error("Missing measured viewport");
  const beforeFromEnd =
    before.scrollHeight - before.clientHeight - before.scrollTop;
  expect(beforeLanding.reports).toEqual([]);
  expect(beforeLanding.heldOrdinal).toBe(targetOrdinal);
  expect(await page.evaluate(() => window.__chatScrollProbe.mode())).toBe(
    "free-scrolling",
  );
  if (action === "cancel-issued") {
    await page.mouse.move(200, 300);
    await page.mouse.wheel(0, -700);
    await page.waitForFunction(
      ({ moves, minFromEnd }) => {
        const state = window.__jumpLandingReview.state();
        const geometry = state.geometry;
        return (
          state.readerMoves > moves &&
          geometry !== null &&
          geometry.scrollHeight - geometry.clientHeight - geometry.scrollTop >
            minFromEnd
        );
      },
      { moves: beforeLanding.readerMoves, minFromEnd: beforeFromEnd + 100 },
    );
    expect((await jumpState(page)).reports).toEqual([]);
  } else if (action === "explicit-end") {
    await page.evaluate(() => {
      const jump = window.__jumpLandingReview;
      jump.follow();
    });
    await page.waitForFunction(() =>
      window.__jumpLandingReview
        .state()
        .reports.some(
          ({ requestId, outcome }) =>
            requestId === 701 && outcome === "cancelled",
        ),
    );
  }
  const heldPosition =
    action === "cancel-issued" ? await settle(page, 4) : null;
  await page.evaluate((apply) => {
    const jump = window.__jumpLandingReview;
    jump.finishPlacement(apply);
  }, action === "land");
  await page.waitForFunction(() => {
    return window.__jumpLandingReview.state().reports.length > 0;
  });
  const after = await settlePastNavigationRecovery(page, heldPosition);
  const result = await jumpState(page);
  expect(result.reports).toEqual([
    {
      requestId: 701,
      outcome: action === "land" ? "landed" : "cancelled",
      heldOrdinal: targetOrdinal,
    },
  ]);
  expect(result.heldOrdinal).toBeNull();
  expect(navigations).toHaveLength(0);
  expect(passiveGrants).toHaveLength(0);
  if (action === "explicit-end") {
    expect(explicitEnd).toHaveLength(1);
    expect(after.mode).toBe("following-end");
    expect(after.fromEnd).toBeLessThanOrEqual(1);
  } else {
    expect(explicitEnd).toHaveLength(0);
    expect(after.mode).toBe("free-scrolling");
    expect(after.fromEnd - beforeFromEnd).toBeGreaterThan(100);
    const targetAt = await page.evaluate((target) => {
      const probe = window.__chatScrollProbe;
      return {
        top: probe.rowTop(target),
        height: probe.rowHeight?.(target)?.height ?? null,
        placeholder: probe.isPlaceholder(target),
      };
    }, target);
    if (action === "land") {
      expect(targetAt.placeholder).toBe(false);
      if (targetAt.top === null || targetAt.height === null) {
        throw new Error(
          `Expected landed target ${target} to have mounted layout bounds (top=${String(targetAt.top)}, height=${String(targetAt.height)})`,
        );
      }
      expect(targetAt.height).toBeGreaterThan(0);
      expect(targetAt.top).toBeLessThan(after.clientHeight);
      // Allow the exact 0.5 CSS px layout-rounding tie around PICK_OFFSET_PX.
      expect(Math.abs(targetAt.top - PICK_OFFSET_PX)).toBeLessThanOrEqual(0.5);
    } else {
      expect(result.readerMoves).toBeGreaterThan(beforeLanding.readerMoves);
      // LegendList may leave the cancelled row mounted outside the viewport.
      const { top, height } = targetAt;
      expect(
        top === null ||
          top >= after.clientHeight ||
          (height !== null && top + height <= 0),
      ).toBe(true);
    }
  }
}

const saved = {
  mode: "free-scrolling",
  anchorMessageId: "assistant:turn-202",
  anchorRowKey: "assistant:turn-202",
  anchorIndex: 414,
  offset: -400,
} as const;

for (const action of [
  "complete",
  "wheel",
  "jump",
  "missing-record",
  "land",
  "cancel-issued",
  "explicit-end",
] as const) {
  test(`early unavailable saved row preserves restore ownership (${action})`, async ({
    page,
  }) => {
    const navigations: string[] = [];
    const passiveGrants: string[] = [];
    const explicitEnd: string[] = [];
    const target = "message-488";

    page.on("console", (message) => {
      const log = message.text();
      if (
        log.includes("[transcript] follow granted") &&
        (log.includes('"cause":"strict-bottom') ||
          (action !== "explicit-end" &&
            log.includes('"cause":"free-navigation-landed-at-end"')))
      ) {
        passiveGrants.push(log);
      }
      if (
        log.includes("[transcript] end navigation") &&
        log.includes('"cause":"end-request"')
      ) {
        explicitEnd.push(log);
      }
      if (
        log.includes("[transcript] end navigation") &&
        (log.includes('"cause":"saved-anchor-gone"') ||
          log.includes('"cause":"saved-restore-failed"'))
      ) {
        navigations.push(log);
      }
    });
    await page.clock.install();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&mountLater=1&proofSession=1&parkedBeforeIndex=1` +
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
    let heldPosition: ChatScrollView | null = null;
    if (action === "wheel" || action === "jump") {
      heldPosition = await supersedeParkedRestore(page, action);
    }
    const targetOrdinal = isIssuedJump(action)
      ? await issueHeldJump(page, target)
      : null;
    await page.evaluate(() => {
      const index: ParkedIndexProbe = Reflect.get(
        window,
        "__parkedBeforeIndex",
      ) as ParkedIndexProbe;
      index.finish();
    });
    await page.waitForFunction(
      () => window.__jumpLandingReview.state().indexCommitted,
    );
    if (isIssuedJump(action)) {
      if (targetOrdinal === null)
        throw new Error("Missing held jump before index completion");
      await checkJumpLanding(page, action, {
        target,
        targetOrdinal,
        navigations,
        passiveGrants,
        explicitEnd,
      });
      return;
    }
    const after = await settlePastNavigationRecovery(page, heldPosition);
    if (action === "complete" || action === "missing-record") {
      expect(after.mode).toBe("following-end");
      expect(after.fromEnd).toBeLessThanOrEqual(1);
      expect(navigations).toEqual([
        expect.stringContaining('"cause":"saved-anchor-gone"'),
      ]);
    } else {
      expect(after.mode).toBe("free-scrolling");
      expect(navigations).toHaveLength(0);
    }
  });
}

test("a saved row already declared unavailable waits for the index before restoring", async ({
  page,
}) => {
  const navigations: string[] = [];
  page.on("console", (message) => {
    const line = message.text();
    if (
      line.includes("[transcript] end navigation") &&
      line.includes('"cause":"saved-anchor-gone"')
    )
      navigations.push(line);
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&mountLater=1&proofSession=1&parkedBeforeIndex=1&turns=400&splitTurn=200&skeletonChunkMs=150&tailBytes=65536&appendSnapshot=none&incompleteRow=${encodeURIComponent(saved.anchorRowKey)}`,
  );
  await page.waitForFunction(
    (key) =>
      "__chatScrollProbe" in window &&
      window.__chatScrollProbe.ordinalOf(key) !== null,
    saved.anchorRowKey,
  );
  await page.evaluate((seed) => {
    const probe = window.__chatScrollProbe;
    probe.seedSaved(seed);
    probe.holdOrdinal(probe.ordinalOf(seed.anchorRowKey));
  }, saved);
  await page.waitForFunction((key) => {
    const probe = window.__chatScrollProbe;
    const ordinal = probe.ordinalOf(key);
    const index = Reflect.get(
      window,
      "__parkedBeforeIndex",
    ) as ParkedIndexProbe;
    return (
      ordinal !== null &&
      !index.absence(key, ordinal).complete &&
      index.absence(key, ordinal).declared
    );
  }, saved.anchorRowKey);
  await page.evaluate(() => {
    window.__chatScrollProbe.holdOrdinal(null);
    window.__chatScrollProbe.mountNow();
  });
  await page.waitForFunction(
    () =>
      window.__chatScrollProbe.pendingRestore() !== null &&
      window.__chatScrollProbe.geometry() !== null,
  );
  await page.waitForFunction(() =>
    window.__chatScrollProbe
      .frameLog()
      .some(
        (line) =>
          line.includes(" skeletonChunk ") && line.endsWith("final=true"),
      ),
  );
  await page.evaluate(() =>
    (Reflect.get(window, "__parkedBeforeIndex") as ParkedIndexProbe).finish(),
  );
  const view = await settle(page, 20);
  const state = await page.evaluate((key) => {
    const probe = window.__chatScrollProbe;
    const ordinal = probe.ordinalOf(key);
    const index = Reflect.get(
      window,
      "__parkedBeforeIndex",
    ) as ParkedIndexProbe;
    return {
      pending: probe.pendingRestore(),
      absence: ordinal === null ? null : index.absence(key, ordinal),
      frames: probe.frameLog().slice(-8),
    };
  }, saved.anchorRowKey);
  expect({ ...state, mode: view.mode }).toMatchObject({
    mode: "following-end",
    pending: null,
  });
  expect(view.fromEnd).toBeLessThanOrEqual(1);
  expect(navigations).toHaveLength(1);
});
