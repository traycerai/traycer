import { expect, test } from "@playwright/test";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures";
import "./support/chat-scroll-oracle";

interface PassiveWitness {
  readonly registered: boolean;
  readonly baseline: boolean;
  readonly storeCurrent: boolean;
  readonly renderedCurrent: boolean;
  readonly rendered: boolean;
  readonly stamp: string | null;
}

interface PassiveRestreamObservation {
  readonly heldAtEnd: string[];
  rows: Array<{ readonly body: HTMLElement; readonly stamp: string | null }>;
}

declare global {
  interface Window {
    __followHeldReceipts?: unknown[];
    __followModeTransitions?: string[];
    __passiveFixtureWitnesses?: PassiveWitness[];
    __passiveFixtureWitness?: (key: string) => PassiveWitness;
    __followTailMadeStale?: boolean;
    __passiveUnavailableTail?: (mode: "exact" | "loading" | "wrong-id") => {
      readonly ordinal: number;
      readonly id: string;
      readonly complete: boolean;
      readonly covered: number;
      readonly rowCount: number;
      readonly declared: boolean;
    };
    __passiveBaseline?: () => {
      readonly loaded: boolean;
      readonly connection: string;
      readonly connectionEpoch: number;
      readonly baselineEpoch: number;
    };
    __appendPassiveUnavailable?: () => void;
    __restoreFollowTail?: () => void;
    __passiveFollowRestream?: {
      start: () => void;
      finish: () => void;
      coverage: () => {
        readonly covered: number;
        readonly complete: boolean;
        readonly invalidated: boolean;
        readonly carried: number;
      };
    };
    __passiveRestreamObservation?: PassiveRestreamObservation;
  }
}

for (const tail of ["current", "stale", "hidden"] as const) {
  test(`a real held reader checks a ${tail} tail after a shrink clamp`, async ({
    page,
  }) => {
    await page.clock.install();
    await page.setViewportSize({ width: 900, height: 700 });
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&turns=24&passiveFollow=1`,
    );
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            "__chatScrollProbe" in window &&
            window.__chatScrollProbe.geometry() !== null,
        ),
      )
      .toBe(true);
    const scroller = page.getByTestId("chat-messages-scroll");
    const box = await scroller.boundingBox();
    if (!box) throw new Error("missing transcript viewport");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: -700 }], 0);
    await expect
      .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
      .toBe("free-scrolling");
    await nextFrames(page, 8);
    await scroller.evaluate((node, tailState) => {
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
      const held: unknown[] = [];
      window.__followHeldReceipts = held;
      const witnesses: PassiveWitness[] = [];
      window.__passiveFixtureWitnesses = witnesses;
      node.addEventListener(
        "legend-list-reader-anchor-held",
        (event) => {
          if (!(event instanceof CustomEvent)) return;
          const detail: unknown = event.detail;
          if (
            typeof detail !== "object" ||
            detail === null ||
            !("key" in detail) ||
            typeof detail.key !== "string"
          )
            return;
          held.push(detail);
          const witness = window.__passiveFixtureWitness?.(detail.key);
          if (witness !== undefined) witnesses.push(witness);
          if (
            tailState !== "current" &&
            window.__followTailMadeStale !== true
          ) {
            const body = node.querySelector<HTMLElement>(
              `[data-row-key="${CSS.escape(detail.key)}"]`,
            );
            if (body) {
              const stamp = body.getAttribute("data-follow-stamp");
              const visibility = body.style.visibility;
              window.__restoreFollowTail = () => {
                if (stamp === null) body.removeAttribute("data-follow-stamp");
                else body.setAttribute("data-follow-stamp", stamp);
                body.style.visibility = visibility;
              };
              if (tailState === "stale") body.dataset.followStamp = "stale";
              else body.style.visibility = "hidden";
              window.__followTailMadeStale = true;
            }
          }
        },
        { capture: true },
      );
    }, tail);
    await scroller.evaluate((node) => {
      const bodies = node.querySelectorAll<HTMLElement>("[data-row-key]");
      const tail = Array.from(bodies).at(-1);
      if (tail === undefined) throw new Error("missing tail body");
      tail.style.height = "80px";
      tail.style.overflow = "hidden";
    });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const g = window.__chatScrollProbe.geometry();
          return g === null
            ? Infinity
            : g.scrollHeight - g.clientHeight - g.scrollTop;
        }),
      )
      .toBeLessThanOrEqual(1);
    await expect
      .poll(() =>
        page.evaluate(() => {
          return window.__followHeldReceipts?.length ?? 0;
        }),
      )
      .toBeGreaterThan(0);
    await nextFrames(page, 20);
    const evidence = await page.evaluate(() => ({
      geometry: window.__chatScrollProbe.geometry(),
      receipts: window.__followHeldReceipts,
      heldKey: window.__followHeldReceipts
        ?.flatMap((receipt) =>
          typeof receipt === "object" &&
          receipt !== null &&
          "key" in receipt &&
          typeof receipt.key === "string"
            ? [receipt.key]
            : [],
        )
        .at(-1),
      mode: window.__chatScrollProbe.mode(),
      witnesses: window.__passiveFixtureWitnesses,
    }));
    await test.info().attach("held-evidence.json", {
      body: JSON.stringify(evidence, null, 2),
      contentType: "application/json",
    });
    if (tail !== "current") {
      await nextFrames(page, 8);
      await page.clock.runFor(1_000);
      expect(await page.evaluate(() => window.__followTailMadeStale)).toBe(
        true,
      );
      expect(await page.evaluate(() => window.__chatScrollProbe.mode())).toBe(
        "free-scrolling",
      );
      expect(
        await page.evaluate(() => window.__followModeTransitions),
      ).not.toContain("following-end");
      if (tail === "stale") {
        await expect
          .poll(() =>
            page.evaluate(
              (key) =>
                key === undefined
                  ? undefined
                  : window.__passiveFixtureWitness?.(key),
              evidence.heldKey,
            ),
          )
          .toMatchObject({
            storeCurrent: true,
            rendered: true,
            renderedCurrent: false,
            stamp: "stale",
          });
      }
      await page.evaluate(() => window.__restoreFollowTail?.());
      await expect
        .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
        .toBe("following-end");
      if (tail === "stale") {
        await expect
          .poll(() =>
            page.evaluate(
              (key) =>
                key === undefined
                  ? undefined
                  : window.__passiveFixtureWitness?.(key).renderedCurrent,
              evidence.heldKey,
            ),
          )
          .toBe(true);
      }
      return;
    }
    expect(evidence.witnesses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          registered: true,
          baseline: true,
          rendered: true,
          stamp: expect.any(String),
        }),
      ]),
    );
    await expect
      .poll(() =>
        page.evaluate(
          (key) => ({
            mode: window.__chatScrollProbe.mode(),
            geometry: window.__chatScrollProbe.geometry(),
            witness:
              key === undefined
                ? undefined
                : window.__passiveFixtureWitness?.(key),
          }),
          evidence.heldKey,
        ),
      )
      .toMatchObject({
        mode: "following-end",
        geometry: evidence.geometry,
        witness: {
          registered: true,
          baseline: true,
          storeCurrent: true,
          renderedCurrent: true,
          rendered: true,
          stamp: expect.any(String),
        },
      });
    const heightBeforeHide = evidence.geometry?.scrollHeight;
    expect(heightBeforeHide).toEqual(expect.any(Number));
    await page.evaluate(() => window.__chatScrollProbe.hide("collapse"));
    await page.evaluate(() => window.__chatScrollProbe.grow());
    await page.evaluate(() => window.__chatScrollProbe.appendTurn());
    await page.evaluate(() => window.__chatScrollProbe.show());
    await expect
      .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
      .toBe("following-end");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const geometry = window.__chatScrollProbe.geometry();
          return geometry === null
            ? Infinity
            : geometry.scrollHeight -
                geometry.clientHeight -
                geometry.scrollTop;
        }),
      )
      .toBeLessThanOrEqual(1);
    // The clamped fixture's last row retains its explicit test height. Add a
    // new turn after reveal so the list's actual tail and scroll range grow.
    await page.evaluate(() => window.__chatScrollProbe.appendTurn());
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__chatScrollProbe.geometry()?.scrollHeight ?? 0,
        ),
      )
      .toBeGreaterThan(heightBeforeHide ?? 0);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const geometry = window.__chatScrollProbe.geometry();
          return geometry === null
            ? Infinity
            : geometry.scrollHeight -
                geometry.clientHeight -
                geometry.scrollTop;
        }),
      )
      .toBeLessThanOrEqual(1);
  });
}

for (const availability of ["exact", "loading", "wrong-id"] as const) {
  test(`a measured unavailable tail requires the current ordinal and row id: ${availability}`, async ({
    page,
  }) => {
    await page.clock.install();
    await page.setViewportSize({ width: 900, height: 700 });
    await page.goto(
      `${fixture("chat-scroll-model")}?line=windowed&turns=24&passiveFollow=1&unavailableTail=1`,
    );
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            "__chatScrollProbe" in window &&
            window.__chatScrollProbe.geometry() !== null,
        ),
      )
      .toBe(true);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const baseline = window.__passiveBaseline?.();
          return (
            baseline !== undefined &&
            baseline.loaded &&
            baseline.connection === "open" &&
            baseline.baselineEpoch >= 0 &&
            baseline.connectionEpoch === baseline.baselineEpoch
          );
        }),
      )
      .toBe(true);
    await page.evaluate(() => window.__appendPassiveUnavailable?.());
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__passiveUnavailableTail?.("exact").declared ?? false,
        ),
      )
      .toBe(true);
    const declared = await page.evaluate(() =>
      window.__passiveUnavailableTail?.("exact"),
    );
    expect(declared).toMatchObject({ complete: true, declared: true });
    expect(declared?.covered).toBe(declared?.rowCount);
    if (availability !== "exact") {
      await page.evaluate(
        (mode) => window.__passiveUnavailableTail?.(mode),
        availability,
      );
      expect(
        await page.evaluate(
          () => window.__passiveUnavailableTail?.("exact").declared,
        ),
      ).toBe(false);
    }
    const scroller = page.getByTestId("chat-messages-scroll");
    const box = await scroller.boundingBox();
    if (!box) throw new Error("missing transcript viewport");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: -700 }], 0);
    await expect
      .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
      .toBe("free-scrolling");
    await nextFrames(page, 8);
    await scroller.evaluate((node) => {
      window.__followHeldReceipts = [];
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
      node.addEventListener(
        "legend-list-reader-anchor-held",
        (event) => {
          if (event instanceof CustomEvent) {
            const detail: unknown = event.detail;
            window.__followHeldReceipts?.push(detail);
          }
        },
        { capture: true },
      );
      const tail = node.querySelector<HTMLElement>(
        '[data-row-key="assistant:turn-23"]',
      );
      if (tail === null)
        throw new Error("missing tall assistant row before unavailable tail");
      if (tail.getBoundingClientRect().height <= 700)
        throw new Error("preceding assistant row is not tall");
      tail.style.height = "80px";
      tail.style.overflow = "hidden";
    });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const geometry = window.__chatScrollProbe.geometry();
          return geometry === null
            ? Infinity
            : geometry.scrollHeight -
                geometry.clientHeight -
                geometry.scrollTop;
        }),
      )
      .toBeLessThanOrEqual(1);
    await expect
      .poll(() => page.evaluate(() => window.__followHeldReceipts?.length ?? 0))
      .toBeGreaterThan(0);
    const marker = page.locator(
      `[data-testid="chat-transcript-placeholder-row"][data-ordinal="${String(declared?.ordinal)}"]`,
    );
    await expect(marker).toBeAttached();
    expect(
      await marker.evaluate((node) => node.getBoundingClientRect().height),
    ).toBeGreaterThan(0);
    if (availability === "exact") {
      await expect(marker).toHaveAttribute("data-follow-unavailable", /.+/);
      await expect
        .poll(() => page.evaluate(() => window.__chatScrollProbe.mode()))
        .toBe("following-end");
    } else {
      await expect(marker).not.toHaveAttribute("data-follow-unavailable", /.+/);
      await nextFrames(page, 20);
      await page.clock.runFor(1_000);
      expect(await page.evaluate(() => window.__chatScrollProbe.mode())).toBe(
        "free-scrolling",
      );
      expect(
        await page.evaluate(() => window.__followModeTransitions),
      ).not.toContain("following-end");
    }
  });
}
