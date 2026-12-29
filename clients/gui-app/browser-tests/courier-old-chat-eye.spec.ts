import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// An old migrated bot chat, drawn as the real chat tile
// (`src/__tests__/browser/courier-old-chat-eye.tsx`). `?history=` is what the
// chat's host states about its old conversation. While nothing has been sent
// since the update the bots view draws the same classic rows as the Detailed
// view, so the chat offers no switch; her first message folds it and the eye
// comes. Each step keeps a full screenshot in the test's output.

test.use({
  colorScheme: "light",
  deviceScaleFactor: 1,
  viewport: { width: 1280, height: 800 },
});

const REASON = "Send a message to switch to Focused view";
const OLD_ROW = "Thanks. Summarise what we did.";
const NEW_ROW = "Now add a tag to it";
const CHAT_ID = "chat-old-chat-eye";

async function openOldChat(
  page: Page,
  history: "new" | "unfolded" | "folded" | "none",
  waitFor: string | null,
  extra: string,
): Promise<void> {
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=${history}${extra}`,
  );
  await expect(page.getByTestId("chat-tile")).toBeVisible();
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  if (waitFor !== null) {
    await expect(page.getByText(waitFor, { exact: true })).toBeVisible();
  }
}

async function shot(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  await page.screenshot({
    path: testInfo.outputPath(`${name}.png`),
    fullPage: true,
  });
}

/**
 * The row is painted where the person can see it: inside the window and not
 * faded out. `toBeVisible` alone also passes for text that is transparent or
 * scrolled out of the window.
 */
async function expectDrawn(page: Page, text: string): Promise<void> {
  const row = page.getByText(text, { exact: true });
  await expect(row).toBeVisible();
  await expect
    .poll(
      () =>
        row.evaluate((element) => {
          const box = element.getBoundingClientRect();
          let opacity = 1;
          for (
            let node: Element | null = element;
            node !== null;
            node = node.parentElement
          ) {
            opacity *= Number.parseFloat(getComputedStyle(node).opacity);
          }
          return (
            box.height > 0 &&
            box.bottom > 0 &&
            box.top < window.innerHeight &&
            opacity > 0.99
          );
        }),
      { timeout: 5_000 },
    )
    .toBe(true);
}

function eye(page: Page) {
  return page.getByTestId("courier-detailed-view-toggle");
}

/** The pane's top padding in px: the eye keeps no room at the top, so 0. */
function paneTopPadding(page: Page): Promise<number> {
  return page
    .locator("[data-chat-pane]")
    .first()
    .evaluate((pane) => Number.parseFloat(getComputedStyle(pane).paddingTop));
}

test("unfolded opens as the conversation with every old row drawn: disabled eye, and the pane keeps no top inset for it", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "unfolded", OLD_ROW, "");

  await expect(eye(page)).toBeDisabled();
  await expect(eye(page)).toHaveAccessibleName(REASON);
  await eye(page).focus();
  await expect(eye(page)).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveText(REASON);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await eye(page).click({ force: true });
  await expect(eye(page)).toBeDisabled();
  // The click leaves the pointer on the eye. Move beyond the tooltip’s hover
  // area so the next hover must open a new hint.
  await page.mouse.move(0, 0, { steps: 5 });
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await eye(page).hover();
  await expect(page.getByRole("tooltip")).toHaveText(REASON);
  await expectDrawn(page, OLD_ROW);
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "unfolded-default");
});

test("unfolded, then her first message folds it: the eye enables and switches the view both ways", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "unfolded", OLD_ROW, "");
  await expect(eye(page)).toBeDisabled();

  await page.evaluate(() =>
    window.__eyeProbe?.hostRecordsSend("Now add a tag to it"),
  );
  await expect(page.getByText(NEW_ROW, { exact: true })).toBeVisible();
  await expect(eye(page)).toHaveAttribute("aria-label", "Detailed view");
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "after-send-eye");

  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-label", "Leave detailed view");
  await expectDrawn(page, OLD_ROW);
  await shot(page, testInfo, "after-send-detailed");

  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-label", "Detailed view");
  await expect(page.getByText(NEW_ROW, { exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const container = document.querySelector<HTMLElement>(
          '[data-testid="chat-transcript-container"]',
        );
        if (container === null) return -1;
        return container
          .getAnimations()
          .filter((animation) => animation.playState === "running").length;
      }),
    )
    .toBe(0);
  await shot(page, testInfo, "after-send-back-in-bots-view");
});

test("a card answer enables the eye and its sent reply is visible", async ({
  page,
}) => {
  await openOldChat(page, "unfolded", OLD_ROW, "&card");
  await expect(eye(page)).toBeDisabled();
  await page.evaluate(() => window.__eyeProbe?.hostRecordsSend("MySQL"));
  await expect(eye(page)).toBeEnabled();
  await expect(page.getByText("Noted: MySQL", { exact: true })).toBeVisible();
});

test("unfolded kept in Detailed view by the person: the pill is there, and leaving it disables the eye", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "unfolded", OLD_ROW, "");
  await page.evaluate(() => window.__eyeProbe?.chooseView(true));

  await expect(eye(page)).toHaveAttribute("aria-label", "Leave detailed view");
  await expectDrawn(page, OLD_ROW);
  await shot(page, testInfo, "stored-detailed-pill");

  await eye(page).click();

  await expect(eye(page)).toBeDisabled();
  await expectDrawn(page, OLD_ROW);
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "stored-detailed-left");
});

test("folded: opens as the folded conversation with the eye, and the eye shows the Detailed view", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "folded", NEW_ROW, "");

  await expect(eye(page)).toHaveAttribute("aria-label", "Detailed view");
  await expect(page.getByText("Noted: Now add a tag to it")).toBeVisible();
  await shot(page, testInfo, "folded-default");
  await eye(page).click();
  await expect(eye(page)).toHaveAttribute("aria-label", "Leave detailed view");
  await expectDrawn(page, OLD_ROW);
});

test("folded, in the tile the phone's header is for: the eye floats over the conversation and there is no top inset", async ({
  page,
}, testInfo) => {
  await openOldChat(page, "folded", NEW_ROW, "&header=bot");

  await expect(eye(page)).toHaveCount(1);
  await expect.poll(() => paneTopPadding(page)).toBe(0);
  await shot(page, testInfo, "folded-under-header");
});

test.describe("the phone drawer's Detailed view row, read from the tile's own session", () => {
  const MENU = "&empty&menu";
  const item = (page: Page, name: string) =>
    page.getByRole("menuitem", { name });

  /** What this device's storage holds: the chat's own choice and the new-bots default. */
  async function stored(page: Page): Promise<{
    readonly chat: "detailed" | "conversation" | null;
    readonly newBotsDetailed: boolean | null;
  }> {
    const raw = await page.evaluate(() => {
      const read = (leaf: string): string | null => {
        const key = Object.keys(localStorage).find((name) =>
          name.endsWith(leaf),
        );
        return key === undefined ? null : localStorage.getItem(key);
      };
      return {
        record: read("courier-detailed-view"),
        defaults: read("courier-new-bots-view"),
      };
    });
    const state = (json: string | null): unknown => {
      if (json === null) return null;
      const parsed: unknown = JSON.parse(json);
      return typeof parsed === "object" && parsed !== null
        ? Reflect.get(parsed, "state")
        : null;
    };
    const chatIn = (record: unknown, field: string): boolean => {
      if (typeof record !== "object" || record === null) return false;
      const ids: unknown = Reflect.get(record, field);
      return (
        typeof ids === "object" && ids !== null && Object.hasOwn(ids, CHAT_ID)
      );
    };
    const record = state(raw.record);
    const defaults = state(raw.defaults);
    let chat: "detailed" | "conversation" | null = null;
    if (chatIn(record, "detailedChatIds")) chat = "detailed";
    if (chatIn(record, "conversationChatIds")) chat = "conversation";
    const detailed: unknown =
      typeof defaults === "object" && defaults !== null
        ? Reflect.get(defaults, "detailed")
        : null;
    return {
      chat,
      newBotsDetailed: typeof detailed === "boolean" ? detailed : null,
    };
  }

  test("the disabled drawer row explains how to switch", async ({ page }) => {
    await openOldChat(page, "unfolded", OLD_ROW, "&menu");
    const row = item(page, REASON);
    await expect(row).toBeDisabled();
    await expect(row).toContainText(REASON);
    await expect(row).toBeInViewport();
    await row.focus();
    await expect(row).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await row.click({ force: true });
    await expect(row).toBeDisabled();
    expect((await stored(page)).chat).toBeNull();
  });

  /** Chooses the row from the keyboard, as a person without a pointer does. */
  async function chooseByKeyboard(page: Page, name: string): Promise<void> {
    await item(page, name).focus();
    await page.keyboard.press("Enter");
  }

  test("a new bot with nothing in it offers the Detailed view row: choosing it sets the chat and the default, and once it has a message the row switches only the chat", async ({
    page,
  }, testInfo) => {
    await openOldChat(page, "new", null, MENU);
    await expect(page.getByTestId("chat-tile")).toBeVisible();
    await expect(item(page, "Detailed view")).toBeVisible();
    await expect
      .poll(() => stored(page))
      .toEqual({
        chat: null,
        newBotsDetailed: null,
      });
    await shot(page, testInfo, "menu-empty-bot");

    await chooseByKeyboard(page, "Detailed view");

    await expect(item(page, "Leave detailed view")).toBeVisible();
    await expect
      .poll(() => stored(page))
      .toEqual({
        chat: "detailed",
        newBotsDetailed: true,
      });

    await page.evaluate(() =>
      window.__eyeProbe?.hostRecordsSend("Now add a tag to it"),
    );
    await expect(page.getByText(NEW_ROW, { exact: true })).toBeVisible();
    await chooseByKeyboard(page, "Leave detailed view");

    await expect(item(page, "Detailed view")).toBeVisible();
    await expect
      .poll(() => stored(page))
      .toEqual({
        chat: "conversation",
        newBotsDetailed: true,
      });
  });

  test("a new bot kept in Detailed view still offers the way out", async ({
    page,
  }) => {
    await openOldChat(page, "new", null, MENU);
    await page.evaluate(() => window.__eyeProbe?.chooseView(true));

    await expect(item(page, "Leave detailed view")).toBeVisible();
    await expect(eye(page)).toHaveAttribute(
      "aria-label",
      "Leave detailed view",
    );
  });
});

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

async function watchText(page: Page) {
  const tracker = await page.evaluateHandle(() => {
    const blank: number[] = [];
    const times: number[] = [];
    let frame = 0;
    let next = 0;
    function sample() {
      const pane = document.querySelector(
        '[data-testid="chat-messages-scroll"]',
      );
      const rect = pane?.getBoundingClientRect();
      const text =
        rect &&
        pane &&
        Array.from(document.querySelectorAll("[data-chat-transcript] p")).some(
          (el) => {
            const box = el.getBoundingClientRect();
            return (
              el.textContent &&
              box.bottom > rect.top &&
              box.top < rect.bottom - 165 &&
              el.checkVisibility({
                opacityProperty: true,
                visibilityProperty: true,
              })
            );
          },
        );
      times.push(performance.now());
      if (!text) blank.push(frame);
      frame++;
      next = requestAnimationFrame(sample);
    }
    sample();
    return () => {
      cancelAnimationFrame(next);
      return {
        frame,
        blank,
        durations: blank.map(
          (i) => (times[i + 1] ?? performance.now()) - times[i],
        ),
      };
    };
  });
  return async () => {
    const result = await tracker.evaluate((stop) => stop());
    expect(result.frame).toBeGreaterThan(2);
    expect(result.blank, JSON.stringify(result)).toEqual([]);
  };
}

for (const history of ["loaded", "paged"]) {
  test(`a message link reveals a worker reply omitted from Focused (${history})`, async ({
    page,
  }, testInfo) => {
    await openOldChat(
      page,
      "new",
      null,
      history === "paged" ? "&long=1&worker&ahead=4" : "&long=1&worker",
    );
    const pane = page.getByTestId("chat-messages-scroll");
    await expect(eye(page)).toHaveAccessibleName("Detailed view");
    await expect(pane.getByText("Checked step 8:")).toBeInViewport();
    const target = pane.getByText(
      "Follow-up step 1: verify the tag and branch list.",
    );
    await expect(target).toHaveCount(0);
    await page.evaluate(() => window.__eyeProbe?.jumpTo("message-new-extra-1"));
    await expect(eye(page)).toHaveAccessibleName("Leave detailed view");
    await expect(target).toBeInViewport();
    await nextFrames(page, 20);
    await expect(target).toBeInViewport();
    const row = pane.locator(
      '[data-message-id="message-new-extra-1"][data-navigation-highlighted]',
    );
    const insets = await row.evaluate((element) => {
      const style = getComputedStyle(element);
      const ring = getComputedStyle(element, "::after");
      return {
        highlight: [ring.left, ring.right],
        content: [style.paddingLeft, style.paddingRight],
      };
    });
    expect(insets.highlight).toEqual(insets.content);
    await shot(page, testInfo, "worker-reply-in-detailed");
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

for (const kind of ["agent", "set-aside"] as const) {
  test(
    "late dock: updating becomes " + kind + " without mounting an editor",
    async ({ page }) => {
      await openOldChat(
        page,
        "unfolded",
        null,
        "&uneven=32&lateKind=updating&afterKind=" + kind,
      );
      const pane = page.getByTestId("chat-messages-scroll");
      await expect(
        page.getByText(/is read-only until its update finishes/),
      ).toBeVisible();
      await expect(
        pane.getByText("Question 31:", { exact: false }),
      ).toBeInViewport();
      const frames = await watchText(page);
      await page.evaluate(() =>
        window.__eyeProbe?.settleHistory("unfolded", false),
      );
      await expect(
        page.getByText(
          kind === "agent"
            ? /Workers take their work/
            : /couldn't be updated to the new version/,
        ),
      ).toBeVisible();
      await nextFrames(page, 15);
      await expect(
        page.getByTestId("chat-tile").locator('[contenteditable="true"]'),
      ).toHaveCount(0);
      expect(
        await pane.evaluate((el) =>
          Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop),
        ),
      ).toBeLessThanOrEqual(2);
      await frames();
    },
  );
}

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
