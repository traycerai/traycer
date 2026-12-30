import { expect, test } from "@playwright/test";

import {
  NEW_ROW,
  OLD_CHAT_EYE_USE,
  OLD_ROW,
  REASON,
  expectDrawn,
  eye,
  openOldChat,
  watchText,
} from "./support/courier-old-chat-eye.ts";
import { nextFrames } from "./support/fixtures.ts";

test.use(OLD_CHAT_EYE_USE);

test("late facts: a disappearing work paragraph goes to the next question, away from both ends", async ({
  page,
}) => {
  await openOldChat(page, "none", null, "&uneven=60");
  const pane = page.getByTestId("chat-messages-scroll");
  await expect(
    pane.getByText("Question 59:", { exact: false }),
  ).toBeInViewport();
  await pane.hover();
  await page.mouse.wheel(0, -4280);
  await expect(pane).toHaveAttribute("data-scroll-mode", "free-scrolling");
  const part = await pane.evaluate(async (node) => {
    const frame = () =>
      new Promise<void>((done) => requestAnimationFrame(() => done()));
    for (let i = 0; i < 12; i++) await frame();
    const top = node.getBoundingClientRect().top;
    const work = Array.from(node.querySelectorAll("p")).find(
      (p) =>
        p.textContent.startsWith("Part ") &&
        p.getBoundingClientRect().top > top &&
        p.getBoundingClientRect().top < top + 500,
    );
    if (!work) throw new Error("missing work paragraph");
    const by = work.getBoundingClientRect().top - top + 7;
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: by, bubbles: true }));
    node.scrollBy(0, by);
    for (let i = 0; i < 12; i++) await frame();
    const turn = /of answer (\d+)/.exec(work.textContent);
    if (!turn) throw new Error("missing turn");
    return {
      next: Number(turn[1]) + 1,
      offset: work.getBoundingClientRect().top - top,
    };
  });
  expect(Math.abs(part.offset + 7)).toBeLessThanOrEqual(1);
  await page.evaluate(() => window.__eyeProbe?.settleHistory("new", false));
  await expect(eye(page)).toHaveAccessibleName("Detailed view");
  const question = pane.getByText("Question " + String(part.next) + ":", {
    exact: false,
  });
  await expect(question).toBeInViewport();
  await expect(pane).toHaveAttribute("data-scroll-mode", "free-scrolling");
  const position = await pane.evaluate((node) => [
    node.scrollTop,
    node.scrollHeight - node.clientHeight - node.scrollTop,
  ]);
  expect(Math.min(...position)).toBeGreaterThan(100);
});

for (const history of ["unfolded", "new"] as const) {
  test(`late facts: the saved paragraph arrives after scrolling the live ${history} pane`, async ({
    page,
  }) => {
    const saved = "assistant:message-uneven-assistant-3-turn";
    await openOldChat(
      page,
      "none",
      null,
      "&uneven=60&replies&held&late=20&leftAt=" + saved,
    );
    await page.evaluate(() => window.__eyeProbe?.answer());
    const pane = page.getByTestId("chat-messages-scroll");
    await expect(
      pane.getByText("Question 59:", { exact: false }),
    ).toBeInViewport();
    const before = await pane.evaluateHandle((n) => n);
    await page.evaluate(
      (value) => window.__eyeProbe?.settleHistory(value, false),
      history,
    );
    await expect(eye(page)).toHaveAccessibleName(
      history === "new" ? "Detailed view" : REASON,
    );
    await nextFrames(page, 10);
    await pane.hover();
    await page.mouse.wheel(0, -1153);
    await expect(pane).toHaveAttribute("data-scroll-mode", "free-scrolling");
    await nextFrames(page, 12);
    const paragraph = await pane.evaluate((n) => {
      const top = n.getBoundingClientRect().top;
      const question = Array.from(n.querySelectorAll("p")).find((el) => {
        const dy = el.getBoundingClientRect().top - top;
        return dy > 0 && dy < 580 && el.textContent.startsWith("Question ");
      });
      if (!question) throw new Error("expected a visible question");
      return {
        text: question.textContent,
        top: question.getBoundingClientRect().top,
      };
    });
    // The second answer includes the old target for the first time.
    await page.evaluate(() => window.__eyeProbe?.answer());
    await nextFrames(page, 18);
    expect(await before.evaluate((n) => n.isConnected)).toBe(true);
    const visible = pane.getByText(paragraph.text, { exact: true });
    await expect(visible).toBeInViewport();
    expect(
      Math.abs(
        (await visible.evaluate((n) => n.getBoundingClientRect().top)) -
          paragraph.top,
      ),
    ).toBeLessThanOrEqual(2);
  });
}

// A saved destination starts on a fresh scroller. Make its first positive
// write miss, as it can when content is still too short for the offset.
// Keep layout, visibility, the list's completion timers and rAF real.
for (const duration of [0, 150]) {
  test(`late facts: missed scroll at a saved destination (${duration === 0 ? "first write" : "150 ms"})`, async ({
    page,
  }) => {
    await openOldChat(
      page,
      "none",
      null,
      "&uneven=30&replies&leftAt=message-uneven-user-12&savedFocused",
    );
    const pane = page.getByTestId("chat-messages-scroll");
    await expect(
      pane.getByText("Question 29:", { exact: false }),
    ).toBeInViewport();
    await nextFrames(page, 12);
    const frames = await watchText(page);
    const probe = await pane.evaluateHandle((previous, holdMs) => {
      const original: unknown = Reflect.get(Element.prototype, "scrollTo");
      if (typeof original !== "function") throw new Error("Missing scrollTo");
      let start: number | undefined;
      let misses = 0;
      Element.prototype.scrollTo = function (
        this: Element,
        ...args: unknown[]
      ) {
        const first = args.at(0);
        if (
          this !== previous &&
          this.matches('[data-testid="chat-messages-scroll"]') &&
          typeof first === "object" &&
          first !== null &&
          Number(Reflect.get(first, "top")) > 0
        ) {
          const now = performance.now();
          if (start === undefined || now - start < holdMs) {
            start ??= now;
            misses++;
            return;
          }
        }
        Reflect.apply(original, this, args);
      };
      return () => {
        Reflect.set(Element.prototype, "scrollTo", original);
        return misses;
      };
    }, duration);
    await page.evaluate(() => window.__eyeProbe?.settleHistory("new", false));
    await expect(eye(page)).toHaveAccessibleName("Detailed view");
    await expect(
      pane.getByText("Question 12:", { exact: false }),
    ).toBeInViewport();
    await expect(page.locator("[data-chat-handoff]")).toHaveCount(0);
    await nextFrames(page, 5);
    expect(await probe.evaluate((stop) => stop())).toBeGreaterThan(0);
    await frames();
  });
}

for (const focused of [true, false]) {
  test(`late facts: saved destination in ${focused ? "Focused" : "Detailed"} without a gesture`, async ({
    page,
  }) => {
    await openOldChat(
      page,
      focused ? "none" : "new",
      null,
      "&uneven=30&replies&leftAt=message-uneven-user-12" +
        (focused ? "&savedFocused" : ""),
    );
    const pane = page.getByTestId("chat-messages-scroll");
    await expect(
      pane.getByText("Question 29:", { exact: false }),
    ).toBeInViewport();
    await nextFrames(page, 12);
    const initial = await pane.evaluateHandle((node) => node);
    const frames = await watchText(page);
    await page.evaluate((toFocused) => {
      if (toFocused) window.__eyeProbe?.settleHistory("new", false);
      else window.__eyeProbe?.setDefaultDetailed(true);
    }, focused);
    await expect(eye(page)).toHaveAccessibleName(
      focused ? "Detailed view" : "Leave detailed view",
    );
    await nextFrames(page, 15);
    await expect(
      pane.getByText("Question 12:", { exact: false }),
    ).toBeInViewport({ timeout: 2800 });
    expect(await initial.evaluate((node) => node.isConnected)).toBe(false);
    await frames();
  });
}

test("late fold: the visible old rows give way to their fold", async ({
  page,
}) => {
  await openOldChat(page, "folded", null, "&long=1&lateKind=missing");
  const pane = page.getByTestId("chat-messages-scroll");
  await expect(
    pane.getByText("Checked step 8:", { exact: false }),
  ).toBeInViewport();
  await pane.hover();
  await page.mouse.wheel(0, -2700);
  await nextFrames(page, 16);
  await expect(pane.getByText(NEW_ROW)).not.toBeInViewport();
  expect(await pane.evaluate((n) => n.scrollTop)).toBeGreaterThan(20);
  await page.evaluate(() => window.__eyeProbe?.settleHistory("folded", false));
  await expect(eye(page)).toHaveAccessibleName("Detailed view");
  await nextFrames(page, 20);
  expect(await pane.evaluate((n) => n.scrollTop)).toBeLessThanOrEqual(2);
  await expect(page.getByTestId("old-history-fold")).toBeInViewport();
});

for (const work of ["reply", "next"] as const) {
  test(`late fold: work after the cut gives way to the ${work} in the newer conversation`, async ({
    page,
  }) => {
    await openOldChat(
      page,
      "folded",
      null,
      "&long=1&lateKind=missing&postCutWork=" + work,
    );
    const pane = page.getByTestId("chat-messages-scroll");
    await expect(
      pane.getByText("Checked step 24:", { exact: false }),
    ).toBeInViewport();
    await pane.hover();
    const paragraph = pane
      .locator("p")
      .filter({ hasText: "Checking the newer branch." })
      .first();
    for (
      let attempt = 0;
      attempt < 12 && !(await paragraph.count());
      attempt++
    ) {
      await page.mouse.wheel(0, -550);
      await nextFrames(page, 6);
    }
    await expect(paragraph).toBeAttached();
    await paragraph.evaluate((p) => p.scrollIntoView({ block: "center" }));
    await nextFrames(page, 12);
    await expect(pane).toHaveAttribute("data-scroll-mode", "free-scrolling");
    const rect = await paragraph.boundingBox();
    const view = await pane.boundingBox();
    if (!rect || !view) throw new Error("Missing work paragraph");
    expect(rect.y).toBeLessThan(view.y);
    expect(rect.y + rect.height).toBeGreaterThan(view.y + view.height);
    await page.evaluate(() =>
      window.__eyeProbe?.settleHistory("folded", false),
    );
    await expect(eye(page)).toHaveAccessibleName("Detailed view");
    await nextFrames(page, 20);
    await expect(page.getByTestId("old-history-fold")).not.toBeInViewport();
    const target = pane.getByText(
      work === "reply" ? "The newer branch is ready." : "Follow-up step 13:",
      { exact: false },
    );
    await expect(target).toBeInViewport();
    await expect(pane).toHaveAttribute("data-scroll-mode", "free-scrolling");
    expect(await pane.evaluate((n) => n.scrollTop)).toBeGreaterThan(100);
  });
}

test("late end: a completed jump retires before a second jump or a later scroll and view change", async ({
  page,
}) => {
  await openOldChat(page, "folded", null, "&long=1&lateKind=missing");
  const pane = page.getByTestId("chat-messages-scroll");
  const tail = pane.getByText("Checked step 8:", { exact: false });
  await expect(tail).toBeInViewport();
  for (let i = 0; i < 3; i++) {
    await pane.hover();
    await page.mouse.wheel(0, -700);
    await nextFrames(page, 12);
    await expect(pane).toHaveAttribute("data-scroll-mode", "free-scrolling");
    await expect(tail).not.toBeInViewport();
    if (i === 2) break;
    await page.evaluate(() => window.__eyeProbe?.jumpEnd());
    await expect(tail).toBeInViewport();
    await expect(pane).toHaveAttribute("data-scroll-mode", "following-end");
    await nextFrames(page, 20);
  }
  const handle = await pane.evaluateHandle((n) => n);
  await page.evaluate(() => window.__eyeProbe?.settleHistory("folded", false));
  await expect(eye(page)).toHaveAccessibleName("Detailed view");
  await nextFrames(page, 16);
  expect(await handle.evaluate((n) => n.isConnected)).toBe(true);
  await expect(tail).not.toBeInViewport();
  await expect(pane).toHaveAttribute("data-scroll-mode", "free-scrolling");
});

test("late end: an end jump arriving with the kind still takes the reader to the end", async ({
  page,
}) => {
  await openOldChat(page, "folded", null, "&long=1&lateKind=missing");
  const pane = page.getByTestId("chat-messages-scroll");
  const tail = pane.getByText("Checked step 8:", { exact: false });
  await expect(tail).toBeInViewport();
  await pane.hover();
  await page.mouse.wheel(0, -900);
  await expect(tail).not.toBeInViewport();
  await page.evaluate(() => {
    window.__eyeProbe?.jumpEnd();
    window.__eyeProbe?.settleHistory("folded", false);
  });
  await expect(eye(page)).toHaveAccessibleName("Detailed view");
  await expect(tail).toBeInViewport();
  await expect(pane).toHaveAttribute("data-scroll-mode", "following-end");
});

for (const motion of ["reduce", "no-preference"] as const) {
  test(`late fold: only the divider remains on a remote change with ${motion}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await openOldChat(page, "folded", null, "&rewound");
    const divider = page.getByTestId("old-history-fold");
    await expect(divider).toBeInViewport();
    for (const detailed of [true, false]) {
      const frames = await page.evaluate(async (pick) => {
        window.__eyeProbe?.setDefaultDetailed(pick);
        const samples = [];
        for (let i = 0; i < 14; i++) {
          await new Promise<void>((done) =>
            requestAnimationFrame(() => done()),
          );
          const layer = document.querySelector("[data-chat-handoff]");
          const painted = Array.from(
            document.querySelectorAll(
              '[data-row-key],[data-testid="old-history-fold"]',
            ),
          ).some(
            (el) =>
              el.checkVisibility({
                opacityProperty: true,
                visibilityProperty: true,
              }) && el.getBoundingClientRect().height > 0,
          );
          samples.push({ painted, held: !!layer });
        }
        return samples;
      }, detailed);
      expect(frames.filter((f) => f.painted === f.held)).toEqual([]);
      if (detailed) await expectDrawn(page, OLD_ROW);
      else await expect(divider).toBeInViewport();
      await expect(page.locator("[data-chat-handoff]")).toHaveCount(0);
    }
  });
}

test("late fold: a link waiting in the hidden tile opens the old target on return", async ({
  page,
}) => {
  await openOldChat(page, "folded", null, "&long=1&lateKind=missing");
  const pane = page.getByTestId("chat-messages-scroll");
  await expect(
    pane.getByText("Checked step 8:", { exact: false }),
  ).toBeInViewport();
  const target = pane.locator('[data-message-id="message-old-user-4"]');
  await expect(target).not.toBeInViewport();
  await page.evaluate(() => {
    window.__eyeProbe?.jumpTo("message-old-user-4");
    window.__eyeProbe?.setTileHidden(true);
  });
  await expect(pane).toBeHidden();
  await page.evaluate(() => window.__eyeProbe?.settleHistory("folded", false));
  await nextFrames(page, 6);
  await page.evaluate(() => window.__eyeProbe?.setTileHidden(false));
  await expect(eye(page)).toHaveAccessibleName("Detailed view");
  await expect(target).toBeInViewport();
  await nextFrames(page, 20);
  await expect(target).toBeInViewport();
});

test("late fold: an open fold closes on returning from the other window's Detailed choice", async ({
  page,
}) => {
  await openOldChat(page, "folded", NEW_ROW, "");
  const fold = page.getByTestId("old-history-fold");
  await fold.locator("button").first().click();
  await expectDrawn(page, OLD_ROW);
  const pane = page.getByTestId("chat-messages-scroll");
  await pane.hover();
  await page.mouse.wheel(0, 1400);
  await nextFrames(page, 12);
  const frames = await watchText(page);
  await page.evaluate(() => window.__eyeProbe?.setDefaultDetailed(true));
  await expect(eye(page)).toHaveAccessibleName("Leave detailed view");
  await nextFrames(page, 10);
  await page.evaluate(() => window.__eyeProbe?.setDefaultDetailed(false));
  await expect(eye(page)).toHaveAccessibleName("Detailed view");
  await expect(fold).toBeInViewport();
  await expect(pane.getByText(OLD_ROW)).toHaveCount(0);
  await nextFrames(page, 10);
  await frames();
});

for (const moved of [false, true]) {
  test(
    "late facts: both saved, " +
      (moved ? "a real scroll wins" : "the destination wins"),
    async ({ page }) => {
      await openOldChat(
        page,
        "none",
        null,
        "&uneven=30&replies&leftAt=message-uneven-user-12&savedFocused&otherPlace=message-uneven-user-6",
      );
      const pane = page.getByTestId("chat-messages-scroll");
      await expect(
        pane.getByText("Question 6:", { exact: false }),
      ).toBeInViewport();
      await nextFrames(page, 10);
      if (moved) {
        await pane.hover();
        await page.mouse.wheel(0, 390);
        await nextFrames(page, 12);
      }
      const original = await pane.evaluateHandle((n) => n);
      const frames = await watchText(page);
      await page.evaluate(() => window.__eyeProbe?.settleHistory("new", false));
      await expect(eye(page)).toHaveAccessibleName("Detailed view");
      await nextFrames(page, 16);
      expect(await original.evaluate((n) => n.isConnected)).toBe(moved);
      const destination = pane.getByText("Question 12:", { exact: false });
      if (moved) await expect(destination).not.toBeInViewport();
      else await expect(destination).toBeInViewport();
      await frames();
    },
  );
}
