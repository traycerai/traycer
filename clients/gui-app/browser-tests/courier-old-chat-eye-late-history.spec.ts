import { expect, test, type Page } from "@playwright/test";

import {
  CHAT_ID,
  NEW_ROW,
  OLD_CHAT_EYE_USE,
  OLD_ROW,
  REASON,
  expectDrawn,
  eye,
  openOldChat,
} from "./support/courier-old-chat-eye.ts";
import { nextFrames } from "./support/fixtures.ts";

test.use(OLD_CHAT_EYE_USE);

const changes = [
  {
    name: "notice in Detailed",
    start: "none",
    end: "unfolded",
    detailed: true,
  },
  {
    name: "updating notice to writable bot",
    start: "unfolded",
    end: "unfolded",
    kind: "updating",
  },
  { name: "pending to unfolded", start: "none", end: "unfolded" },
  { name: "pending to new", start: "none", end: "new" },
  {
    name: "missing kind to old bot",
    start: "unfolded",
    end: "unfolded",
    kind: "missing",
  },
  {
    name: "agent to old bot",
    start: "unfolded",
    end: "unfolded",
    kind: "agent",
  },
  { name: "reconnected as new", start: "none", end: "new", reconnect: true },
] as const;

for (const change of changes) {
  for (const bottom of [true, false]) {
    test(`late facts: ${change.name}, ${bottom ? "at bottom" : "while reading"}`, async ({
      page,
    }) => {
      const kind = "kind" in change ? "&lateKind=" + change.kind : "";
      await openOldChat(
        page,
        change.start,
        null,
        "&uneven=32" +
          kind +
          ("detailed" in change ? "&detailed" : "") +
          (change.end === "new" ? "&replies" : ""),
      );
      const updating = "kind" in change && change.kind === "updating";
      const editor = page
        .getByTestId("chat-tile")
        .locator('[contenteditable="true"]');
      if (updating) {
        await expect(
          page.getByText(
            /^This (bot|thread|agent) is read-only until its update finishes\.$/,
          ),
        ).toBeVisible();
        await expect(editor).toHaveCount(0);
      }
      const pane = page.getByTestId("chat-messages-scroll");
      await expect(
        pane.getByText("Question 31:", { exact: false }),
      ).toBeInViewport();
      await pane.hover();
      if (!bottom) {
        await page.mouse.wheel(0, -1143);
        await expect
          .poll(() =>
            pane.evaluate(
              (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
            ),
          )
          .toBeGreaterThan(500);
      }
      const samples = await pane.evaluate(
        async (node, input) => {
          const frame = () =>
            new Promise<void>((done) => requestAnimationFrame(() => done()));
          const paragraphs = () => {
            const view = node.getBoundingClientRect();
            return Array.from(node.querySelectorAll("p"), (el) => {
              const rect = el.getBoundingClientRect();
              return {
                text: el.textContent,
                top: rect.top,
                visible:
                  rect.bottom > view.top &&
                  rect.top < view.bottom - 165 &&
                  !!el.textContent &&
                  el.checkVisibility({
                    opacityProperty: true,
                    visibilityProperty: true,
                  }),
              };
            })
              .filter((p) => p.visible)
              .sort((a, b) => a.top - b.top);
          };
          for (let i = 0; i < 12; i++) await frame();
          const before = paragraphs();
          const anchor = input.bottom ? before.at(-1) : before.at(0);
          if (!anchor) throw new Error("no visible text before the answer");
          window.__eyeProbe?.settleHistory(input.state, input.reconnect);
          const readings = [];
          for (let i = 0; i < 24; i++) {
            await frame();
            const now = paragraphs();
            const same = now.find((p) => p.text === anchor.text);
            readings.push({
              connected: node.isConnected,
              visible: now.length,
              drift: same ? Math.abs(same.top - anchor.top) : null,
              anchor: anchor.text.slice(0, 28),
              top: now[0]?.text?.slice(0, 28),
              paneTop: node.getBoundingClientRect().top,
              gap: node.scrollHeight - node.scrollTop - node.clientHeight,
            });
          }
          return readings;
        },
        { bottom, state: change.end, reconnect: "reconnect" in change },
      );
      if (updating) await expect(editor).toBeVisible();
      const regular = change.end === "unfolded" ? REASON : "Detailed view";
      await expect(eye(page)).toHaveAccessibleName(
        "detailed" in change ? "Leave detailed view" : regular,
      );
      expect(
        samples.every((s) => s.connected),
        JSON.stringify(samples.slice(0, 3)),
      ).toBe(true);
      expect(samples.every((s) => s.visible > 0)).toBe(true);
      if (bottom)
        expect(Math.abs(samples.at(-1)?.gap ?? Infinity)).toBeLessThanOrEqual(
          1,
        );
      if (change.end === "unfolded" || !bottom) {
        expect(
          Math.max(...samples.map((s) => s.drift ?? Infinity)),
          JSON.stringify(samples),
        ).toBeLessThanOrEqual(change.end === "unfolded" ? 1 : 2);
      }
    });
  }
}

function observeFades(page: Page, hold: boolean) {
  const pane = page.getByTestId("chat-messages-scroll");
  return pane.evaluateHandle((node, pause) => {
    const fades: Animation[] = [];
    const animate = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "animate",
    )?.value as typeof Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const result = animate.call(this, frames, options);
      if (
        this.hasAttribute("data-chat-transcript") &&
        typeof options === "object" &&
        options.duration === 150
      ) {
        if (pause) result.pause();
        fades.push(result);
      }
      return result;
    };
    return { node, fades };
  }, hold);
}

for (const when of ["before", "during", "after"] as const) {
  test(`late facts: one deliberate switch ${when} history arrives`, async ({
    page,
  }) => {
    // With a stored Detailed choice the switch is available even while
    // earlier history is being classified.
    await openOldChat(page, "none", OLD_ROW, "&detailed");
    const toggle = eye(page);
    await expect(toggle).toHaveAccessibleName("Leave detailed view");
    const watch = await observeFades(page, false);
    if (when === "after")
      await page.evaluate(() => window.__eyeProbe?.settleHistory("new", false));
    if (when === "during") {
      await toggle.evaluate((node) => {
        if (node instanceof HTMLElement) node.click();
        window.__eyeProbe?.settleHistory("new", false);
      });
    } else {
      await toggle.click();
    }
    await expect(toggle).toHaveAccessibleName("Detailed view");
    if (when === "before")
      await page.evaluate(() => window.__eyeProbe?.settleHistory("new", false));
    await expectDrawn(page, OLD_ROW);
    expect(
      await watch.evaluate(({ node, fades }) => ({
        connected: node.isConnected,
        count: fades.length,
      })),
    ).toEqual({ connected: false, count: 1 });
  });
}

test("late facts: reversing a pick in the same event keeps the existing list", async ({
  page,
}) => {
  await openOldChat(page, "none", OLD_ROW, "&detailed");
  const pane = page.getByTestId("chat-messages-scroll");
  const original = await pane.evaluateHandle((node) => node);
  await page.evaluate(() => {
    const probe = window.__eyeProbe;
    probe?.chooseView(false);
    probe?.chooseView(true);
    probe?.settleHistory("new", false);
  });
  await expect(eye(page)).toHaveAccessibleName("Leave detailed view");
  await expect(page.getByTestId("chat-history-issue-notice")).toHaveCount(0);
  await expectDrawn(page, OLD_ROW);
  expect(await original.evaluate((node) => node.isConnected)).toBe(true);
});

test("late facts: another window's choice during a local fade settles the current pane", async ({
  page,
}) => {
  await openOldChat(page, "new", NEW_ROW, "&detailed");
  const toggle = eye(page);
  await expect(toggle).toHaveAccessibleName("Leave detailed view");
  const watch = await observeFades(page, true);
  await toggle.click();
  await expect(toggle).toHaveAccessibleName("Detailed view");
  const pane = page.getByTestId("chat-messages-scroll");
  const landed = await pane.evaluateHandle((node) => node);
  expect(
    await watch.evaluate(({ fades }) => fades.map((fade) => fade.playState)),
  ).toEqual(["paused"]);
  await page.evaluate((chat) => {
    const key = Object.keys(localStorage).find((k) =>
      k.endsWith("courier-detailed-view"),
    );
    if (!key) throw new Error("missing local view choice");
    const oldValue = localStorage.getItem(key);
    const newValue = JSON.stringify({
      version: 1,
      state: { detailedChatIds: { [chat]: true }, conversationChatIds: {} },
    });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(
      new StorageEvent("storage", { key, oldValue, newValue }),
    );
  }, CHAT_ID);
  await expect(toggle).toHaveAccessibleName("Leave detailed view");
  await expectDrawn(page, NEW_ROW);
  expect(await landed.evaluate((node) => node.isConnected)).toBe(false);
  expect(
    await watch.evaluate(({ fades }) => fades.map((fade) => fade.playState)),
  ).toEqual(["idle"]);
});

test("late facts: the end moves once with a taller composer and stays there when history settles", async ({
  page,
}) => {
  await openOldChat(page, "unfolded", null, "&uneven=32&lateKind=missing");
  const pane = page.getByTestId("chat-messages-scroll");
  const last = pane.getByText("Question 31:", { exact: false });
  await expect(last).toBeInViewport();
  await nextFrames(page, 10);
  const top = () => last.evaluate((el) => el.getBoundingClientRect().top);
  const before = await top();
  // The observed dock grew independently of the view change. Reserve the
  // same extra room here without depending on which banner is present.
  await page.getByTestId("chat-composer-banner-host").evaluate((el) => {
    el.style.height = "58px";
  });
  await expect
    .poll(async () => Math.abs(before - (await top()) - 58))
    .toBeLessThanOrEqual(1);
  const afterDock = await top();
  await page.evaluate(() =>
    window.__eyeProbe?.settleHistory("unfolded", false),
  );
  await expect(eye(page)).toHaveAccessibleName(REASON);
  await nextFrames(page, 10);
  expect(Math.abs((await top()) - afterDock)).toBeLessThanOrEqual(1);
  expect(
    await pane.evaluate((n) =>
      Math.abs(n.scrollHeight - n.clientHeight - n.scrollTop),
    ),
  ).toBeLessThanOrEqual(1);
});
