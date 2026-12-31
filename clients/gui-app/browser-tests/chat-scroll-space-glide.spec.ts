import { expect, test, type CDPSession, type Page } from "@playwright/test";
import { readView, settle } from "./support/chat-scroll-oracle";
import {
  openAtRest,
  pointAtTranscript,
  wheel,
} from "./support/chat-scroll-windowed-line";
import { nativeThumb, showNativeScrollbar } from "./support/chat-scrollbar";
import { chromeLaunchOptions } from "./support/fixtures";

test.use({
  launchOptions: {
    ...chromeLaunchOptions(["--disable-features=OverlayScrollbar"]),
    ignoreDefaultArgs: ["--hide-scrollbars"],
  },
});

test.beforeEach(async ({ page }) => {
  await openAtRest(page, "&turns=40&dock=none");
  await showNativeScrollbar(page);
  await page.evaluate(() => window.__chatScrollProbe.appendTurn());
  await settle(page, 12);
  // Keep an older page from interrupting Space before the reader can.
  await page.evaluate(() => window.__chatScrollProbe.holdRanges());
  await pointAtTranscript(page);
  await wheel(page, [-510], 0);
  expect((await settle(page, 12)).fromEnd).toBe(510);
});

async function startGlide(page: Page, distance: number): Promise<void> {
  await page.keyboard.press("Space");
  await page.waitForFunction((start) => {
    const view = window.__chatScrollProbe.geometry();
    if (!view) return false;
    const gap = view.scrollHeight - view.clientHeight - view.scrollTop;
    return gap > 0 && gap < start;
  }, distance);
}

async function touchScreen(page: Page): Promise<CDPSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  return cdp;
}

async function touchDown(cdp: CDPSession): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 365, y: 110 }],
  });
}

async function lift(cdp: CDPSession): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

for (const [dimension, viewport, gap] of [
  ["width", { width: 1000, height: 700 }, 0],
  ["height", { width: 900, height: 600 }, 100],
] as const) {
  test(`a change in ${dimension} lets Space finish without resuming follow`, async ({
    page,
  }) => {
    await startGlide(page, 510);
    await page.setViewportSize(viewport);
    const after = await settle(page, 12);
    // Space keeps its original destination even when the end moves.
    expect(after.fromEnd).toBe(gap);
    expect(after.mode).toBe("free-scrolling");
  });
}

for (const [delta, scenario] of [
  [-250, "ordinary"],
  [150, "ordinary"],
  [-250, "tap"],
  [-250, "resize"],
] as const) {
  test(`a wheel of ${String(delta)} px replaces Space's glide once (${scenario})`, async ({
    page,
  }) => {
    // Leave room for the full wheel even if all 612 px of Space have
    // landed by the time Chrome delivers the wheel.
    const distance = delta > 0 ? 900 : 510;
    if (distance > 510) {
      await wheel(page, [510 - distance], 0);
      expect((await settle(page, 12)).fromEnd).toBe(distance);
    }
    const scroller = page.getByTestId("chat-messages-scroll");
    const input = await scroller.evaluateHandle((node) => ({
      gap: new Promise<number>((resolve) => {
        node.addEventListener(
          "wheel",
          () => resolve(node.scrollHeight - node.clientHeight - node.scrollTop),
          { capture: true, once: true },
        );
      }),
    }));
    if (scenario === "tap") {
      const cdp = await touchScreen(page);
      await touchDown(cdp);
      await lift(cdp);
    }
    await startGlide(page, distance);
    if (scenario === "resize")
      await page.setViewportSize({ width: 900, height: 730 });
    await wheel(page, [delta], 0);
    const before = await input.evaluate((value) => value.gap);
    const after = await settle(page, 12);
    expect(after.fromEnd).toBe(before - delta);
    expect(after.mode).toBe("free-scrolling");
  });
}

for (const tap of [false, true]) {
  test(`a finger on the transcript stops Space's glide${tap ? " after a tap" : ""}`, async ({
    page,
  }) => {
    const cdp = await touchScreen(page);
    if (tap) {
      await touchDown(cdp);
      await lift(cdp);
    }
    await startGlide(page, 510);
    await touchDown(cdp);
    const held = await settle(page, 12);
    await lift(cdp);
    expect(held.fromEnd).toBeGreaterThan(1);
    const lifted = await settle(page, 12);
    expect(lifted.fromEnd).toBe(held.fromEnd);
    expect(lifted.mode).toBe("free-scrolling");
  });
}

test("a scrollbar drag during Space keeps the reader where they let go", async ({
  page,
}) => {
  const thumb = await nativeThumb(page.getByTestId("chat-messages-scroll"));
  await page.mouse.move(thumb.x, thumb.y);
  await startGlide(page, 510);
  await page.mouse.down();
  await page.mouse.move(thumb.x, thumb.y - 100, { steps: 10 });
  await page.mouse.up();
  const after = await settle(page, 12);
  expect(after.fromEnd).toBeGreaterThan(510);
  expect(after.mode).toBe("free-scrolling");
});

test("a second Space can finish the glide and follow the reply", async ({
  page,
}) => {
  await startGlide(page, 510);
  await page.keyboard.press("Space");
  const after = await settle(page, 12);
  expect(after.fromEnd).toBeLessThanOrEqual(1);
  expect(after.mode).toBe("following-end");
});

for (const phase of ["before", "after"] as const) {
  test(`a page arriving ${phase} the first Space frame leaves no glide for the next wheel`, async ({
    page,
  }) => {
    const scroller = page.getByTestId("chat-messages-scroll");
    const rest = await scroller.evaluateHandle(
      (node, timing) => ({
        settled: new Promise<number>((resolve) => {
          const release = (): void => {
            const gap = node.scrollHeight - node.clientHeight - node.scrollTop;
            node.addEventListener("legend-list-scroller-settled", (event) => {
              if (event instanceof CustomEvent && event.detail === "scroll")
                resolve(gap);
            });
            window.__chatScrollProbe.releaseRanges();
          };
          if (timing === "before") {
            window.addEventListener(
              "keydown",
              () => requestAnimationFrame(release),
              { capture: true, once: true },
            );
          } else {
            node.addEventListener("scroll", release, { once: true });
          }
        }),
      }),
      phase,
    );
    await page.keyboard.press("Space");
    const atRelease = await rest.evaluate((value) => value.settled);
    if (phase === "before") expect(atRelease).toBe(510);
    else expect(atRelease).toBeLessThan(510);
    const stopped = await settle(page, 12);
    expect(stopped.fromEnd).toBeGreaterThan(1);

    // An instant write to the same offset is invisible in the final geometry.
    const writes = await scroller.evaluateHandle((node) => {
      const calls: number[] = [];
      node.scrollTo = new Proxy(node.scrollTo.bind(node), {
        apply(target, receiver, args) {
          calls.push(node.scrollTop);
          Reflect.apply(target, receiver, args);
        },
      });
      return calls;
    });
    await wheel(page, [-250], 0);
    expect((await settle(page, 12)).fromEnd).toBe(stopped.fromEnd + 250);
    expect(await writes.jsonValue()).toEqual([]);
  });
}

for (const distance of [510, 614]) {
  test(`Space after a tap with history arriving from ${String(distance)} px above the end`, async ({
    page,
  }) => {
    if (distance !== 510) {
      await wheel(page, [510 - distance], 0);
      expect((await settle(page, 12)).fromEnd).toBe(distance);
    }
    const before = await readView(page);
    const cdp = await touchScreen(page);
    await page.evaluate(() => {
      window.addEventListener(
        "keydown",
        () =>
          requestAnimationFrame(() => window.__chatScrollProbe.releaseRanges()),
        { capture: true, once: true },
      );
    });
    await touchDown(cdp);
    await lift(cdp);
    await page.keyboard.press("Space");
    const landed = await settle(page, 12);
    expect(landed.scrollHeight).toBeGreaterThan(before.scrollHeight);
    // Space moves at most 612 px in this viewport. The list translates
    // the view when the preceding touch settles.
    expect(landed.fromEnd).toBe(Math.max(0, distance - 612));
    await page.evaluate(() => {
      for (let i = 0; i < 9; i++) window.__chatScrollProbe.grow();
    });
    const after = await settle(page, 12);
    expect(after.scrollHeight).toBeGreaterThan(landed.scrollHeight);
    if (distance === 510) {
      expect(after.mode).toBe("following-end");
      expect(after.fromEnd).toBeLessThanOrEqual(1);
    } else {
      expect(after.mode).toBe("free-scrolling");
      expect(after.fromEnd).toBeGreaterThan(landed.fromEnd);
    }
  });
}
