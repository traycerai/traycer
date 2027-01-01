import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { installFrameReader } from "./support/painted-frames.ts";

declare global {
  interface Window {
    __restoreChat?: {
      stop: () => void;
      arrive: () => void;
      question: () => void;
      directory: () => void;
      folders: () => void;
      models: () => void;
      present: () => void;
      bindings: () => void;
      refuse: () => void;
      fatal: () => void;
      claim: () => void;
      saved: () => string;
      actions: () => string;
    };
    __taskReady?: () => void;
    __chatReturn?: {
      change: (kind: "establishing" | "ready", targetHostId: string) => void;
      blurToBody: () => void;
      openDialog: () => void;
      closeDialog: () => void;
      blurWindow: () => void;
      switchAway: () => void;
      switchBack: () => void;
    };
    __chatReturnFilm?: { stop: () => void };
    __chatReturnFrames?: Array<{
      visible: boolean;
      mounted: boolean;
      draft: string;
      scrollTop: number;
    }>;
    __chatReturnClicks?: number;
  }
}

async function openReturnChat(page: Page): Promise<void> {
  await page.goto(
    fixture("chat-unlabelled-closed") +
      "?restore&shell&known&long&sibling&returnFocus",
  );
  await page.waitForFunction(() => window.__taskReady !== undefined);
  await page.evaluate(() => window.__taskReady?.());
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  await page.evaluate(() => window.__restoreChat?.arrive());
  await expect(page.getByText("An earlier message")).toBeVisible();
  await expect(
    page.locator("[data-chat-composer] [contenteditable=true]"),
  ).toBeVisible();
}

async function establishReturn(
  page: Page,
  targetHostId: string,
): Promise<void> {
  await page.evaluate((hostId) => {
    window.__chatReturn?.change("establishing", hostId);
  }, targetHostId);
  await nextFrames(page, 3);
}

async function finishReturn(page: Page, targetHostId: string): Promise<void> {
  await page.evaluate((hostId) => {
    window.__chatReturn?.change("ready", hostId);
  }, targetHostId);
  await nextFrames(page, 6);
}

async function expectCaret(
  box: Locator,
  expected: { text: string; offset: number },
): Promise<void> {
  await expect(box).toBeFocused();
  expect(
    await box.evaluate((element) => {
      const selection = document.getSelection();
      return {
        focused: element.contains(document.activeElement),
        text: selection?.anchorNode?.textContent ?? "",
        offset: selection?.anchorOffset ?? -1,
      };
    }),
  ).toEqual({ focused: true, ...expected });
}

test("one and two computer changes keep the same chat, draft, caret, and scroll in every frame", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await openReturnChat(page);
  const box = page.locator("[data-chat-composer] [contenteditable=true]");
  await box.click();
  const draft = "Keep this draft through each computer change.";
  await page.keyboard.type(draft);
  const caret = await box.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const text = walker.nextNode();
    if (!(text instanceof Text) || text.data.length < 4)
      throw new Error("composer text node missing");
    const offset = Math.floor(text.data.length / 2);
    document.getSelection()?.collapse(text, offset);
    return { text: text.data, offset };
  });
  const scroller = page.getByTestId("chat-messages-scroll");
  const rect = await scroller.boundingBox();
  if (rect === null) throw new Error("chat scroller has no box");
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  await page.mouse.wheel(0, -520);
  await expect
    .poll(async () =>
      scroller.evaluate(
        (element) =>
          element.scrollHeight - element.clientHeight - element.scrollTop,
      ),
    )
    .toBeGreaterThan(100);

  await page.evaluate((expectedDraft) => {
    const tile = document.querySelector("[data-node-id]");
    const box = document.querySelector(
      "[data-chat-composer] [contenteditable=true]",
    );
    const scroller = document.querySelector(
      '[data-testid="chat-messages-scroll"]',
    );
    if (
      !(tile instanceof HTMLElement) ||
      !(box instanceof HTMLElement) ||
      !(scroller instanceof HTMLElement)
    )
      throw new Error("chat return fixture is incomplete");
    let running = true;
    const sample = () => {
      window.__chatReturnFrames?.push({
        visible: tile.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        }),
        mounted:
          tile.isConnected &&
          box.isConnected &&
          tile === document.querySelector("[data-node-id]") &&
          box ===
            document.querySelector(
              "[data-chat-composer] [contenteditable=true]",
            ),
        draft: box.textContent,
        scrollTop: scroller.scrollTop,
      });
      if (running) requestAnimationFrame(sample);
    };
    window.__chatReturnFilm = {
      stop: () => {
        running = false;
      },
    };
    if (box.textContent !== expectedDraft)
      throw new Error("typed draft was not retained before the return");
    window.__chatReturnFrames = [];
    requestAnimationFrame(sample);
  }, draft);
  const baseline = await page.evaluate(() => {
    const box = document.querySelector(
      "[data-chat-composer] [contenteditable=true]",
    );
    const scroller = document.querySelector(
      '[data-testid="chat-messages-scroll"]',
    );
    if (!(box instanceof HTMLElement) || !(scroller instanceof HTMLElement))
      throw new Error("chat return fixture is incomplete");
    return { scrollTop: scroller.scrollTop, draft: box.textContent };
  });

  await establishReturn(page, "peer-b");
  await expect(box).not.toBeFocused();
  await finishReturn(page, "peer-b");
  await expectCaret(box, caret);
  await expect(box).toHaveText(draft);
  await establishReturn(page, "peer-c");
  await expect(box).not.toBeFocused();
  await page.evaluate(() =>
    window.__chatReturn?.change("establishing", "peer-d"),
  );
  await nextFrames(page, 3);
  await finishReturn(page, "peer-d");
  await expectCaret(box, caret);
  await expect(box).toHaveText(draft);
  await nextFrames(page, 2);
  await page.evaluate(() => window.__chatReturnFilm?.stop());
  const frames = await page.evaluate(() => window.__chatReturnFrames);
  expect(frames?.length).toBeGreaterThan(5);
  for (const frame of frames ?? []) {
    expect(frame).toMatchObject({
      visible: true,
      mounted: true,
      draft: baseline.draft,
      scrollTop: baseline.scrollTop,
    });
  }
});

test("a press elsewhere, body blur, dialog, or real tile-tab switch cancels focus return", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await openReturnChat(page);
  await page.getByRole("textbox").click();
  await page.keyboard.type("Do not take focus back.");

  await establishReturn(page, "peer-b");
  const interrupt = page.getByRole("button", { name: "Interrupt chat focus" });
  await interrupt.click();
  await finishReturn(page, "peer-b");
  await expect(interrupt).toBeFocused();

  await page.getByRole("textbox").click();
  await establishReturn(page, "peer-c");
  await interrupt.click();
  await page.evaluate(() => window.__chatReturn?.blurToBody());
  await expect
    .poll(() => page.evaluate(() => document.activeElement === document.body))
    .toBe(true);
  await finishReturn(page, "peer-c");
  await expect(page.getByRole("textbox")).not.toBeFocused();
  await expect
    .poll(() => page.evaluate(() => document.activeElement === document.body))
    .toBe(true);

  await page.getByRole("textbox").click();
  await establishReturn(page, "peer-d");
  await page.evaluate(() => window.__chatReturn?.blurWindow());
  await finishReturn(page, "peer-d");
  await expect(page.getByRole("textbox")).not.toBeFocused();

  await page.getByRole("textbox").click();
  await establishReturn(page, "peer-e");
  await page.evaluate(() => window.__chatReturn?.openDialog());
  const dialogButton = page.getByRole("button", {
    name: "Close interrupt dialog",
  });
  await expect(dialogButton).toBeFocused();
  await finishReturn(page, "peer-e");
  await expect(dialogButton).toBeFocused();
  await page.evaluate(() => window.__chatReturn?.closeDialog());

  await page.getByRole("textbox").click();
  await establishReturn(page, "peer-f");
  await page.evaluate(() => window.__chatReturn?.switchAway());
  await expect(page.getByText("The previous conversation")).toBeVisible();
  // The surface host keeps the inactive tab mounted for a later return.
  const inactiveChat = page
    .locator('[aria-hidden="true"]')
    .getByText("An earlier message");
  await expect(inactiveChat).toBeAttached();
  await nextFrames(page, 2);
  await page.evaluate(() => window.__chatReturn?.switchBack());
  await expect(inactiveChat).not.toBeAttached();
  await expect(page.getByText("An earlier message")).toBeVisible();
  await finishReturn(page, "peer-f");
  await expect(page.getByRole("textbox")).not.toBeFocused();
});

test("the changing chat guard stays inert and ignores a click", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await openReturnChat(page);
  await page.getByRole("textbox").click();
  await establishReturn(page, "peer-b");
  const box = page.locator("[data-chat-composer] [contenteditable=true]");
  await expect(box).not.toBeFocused();
  await expect
    .poll(() => box.evaluate((element) => element.closest("[inert]") !== null))
    .toBe(true);
  await box.evaluate((element) => {
    window.__chatReturnClicks = 0;
    element.addEventListener("click", () => {
      window.__chatReturnClicks = (window.__chatReturnClicks ?? 0) + 1;
    });
  });
  const rect = await box.boundingBox();
  if (rect === null) throw new Error("inert composer has no box");
  await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
  expect(await page.evaluate(() => window.__chatReturnClicks)).toBe(0);
  await expect(box).not.toBeFocused();
  await finishReturn(page, "peer-b");
  await expect(box).not.toBeFocused();
});

function launchCase(variant: string, hold: boolean) {
  const saved = variant.includes("saved");
  const typed = variant.includes("typing");
  const background = variant.includes("background");
  const marks = variant.includes("every mark");
  const url =
    fixture("chat-unlabelled-closed") +
    "?restore" +
    (hold ? "&holdReads&known" : "") +
    (marks ? "&personal&ultracode&auto" : "") +
    (background ? "&background" : "") +
    (typed ? "&typed&long" : "") +
    (saved ? "&saved&holdClaim" : "");
  let selector = "[data-message-id]";
  if (typed) selector = '[data-message-id="message-35"]';
  if (saved) selector = '[data-message-id="message-10"]';
  const controls = marks
    ? ["Sonnet, Thinking High, Fast on, Ultracode requested, Work", "Auto"]
    : ["Sonnet", "Supervised"];
  return { saved, typed, background, url, selector, controls };
}

for (const { width, variant, answers } of [
  { width: 960, variant: "", answers: [] },
  { width: 390, variant: "", answers: [] },
  {
    width: 960,
    variant: " with delayed model",
    answers: ["directory", "folders", "models"],
  },
  {
    width: 390,
    variant: " in a background tab",
    answers: ["models", "directory", "folders"],
  },
  {
    width: 390,
    variant: " with wrapped typing",
    answers: ["models", "folders", "directory"],
  },
  {
    width: 390,
    variant: " with late typing at a saved position",
    answers: ["directory", "models", "folders"],
  },
  {
    width: 960,
    variant: " with every mark on the model",
    answers: ["directory", "folders", "models"],
  },
  {
    width: 390,
    variant: " with every mark on the model",
    answers: ["models", "directory", "folders"],
  },
] as const) {
  test(`messages and controls arrive together at ${String(width)}px${variant}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 740 });
    const { saved, typed, background, url, selector, controls } = launchCase(
      variant,
      answers.length > 0,
    );
    await page.goto(url);
    await page.waitForFunction(() => window.__restoreChat !== undefined);
    await installFrameReader(page);
    const film = await page.evaluateHandle((selector) => {
      const frames: {
        message: number[] | null;
        box: number[] | null;
        controls: string;
      }[] = [];
      function bounds(node: Element) {
        const { left, top, width, height } = node.getBoundingClientRect();
        return [left, top, width, height];
      }
      function visibleRect(selector: string) {
        const node = document.querySelector(selector);
        return node?.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
          ? bounds(node)
          : null;
      }
      window.__inEveryFrame((frame) => {
        frames[frame - 1] = {
          message: visibleRect(selector),
          box: visibleRect("[data-chat-composer] [contenteditable=true]"),
          controls: Array.from(
            document.querySelectorAll("[data-chat-composer] button"),
          )
            .filter((b) =>
              b.checkVisibility({
                opacityProperty: true,
                visibilityProperty: true,
              }),
            )
            .map((b) =>
              [
                b.getAttribute("aria-label") ?? b.textContent,
                b.matches(":disabled"),
                b instanceof HTMLElement ? b.innerText : "",
                ...[b, ...b.querySelectorAll("span, svg")].flatMap(bounds),
              ].join(","),
            )
            .join("|"),
        };
      });
      return frames;
    }, selector);
    await nextFrames(page, 12);
    await page.screenshot({ path: info.outputPath("loading.png") });
    expect.soft(await page.locator("[contenteditable=true]").count()).toBe(0);
    await page.evaluate(() => window.__restoreChat?.stop());
    await nextFrames(page, 5);
    expect.soft(await page.locator("[contenteditable=true]").count()).toBe(0);
    const words =
      "Please check the saved conversation and retry the last operation with the original settings.";
    if (typed && !saved) await page.keyboard.type(words);
    await page.evaluate(() => window.__restoreChat?.arrive());
    if (background) {
      await nextFrames(page, 8);
      await expect(page.getByRole("textbox")).toHaveCount(0);
      await page.evaluate(() => window.__restoreChat?.present());
    }
    const message = page.getByText(
      saved ? "Earlier request 10" : "An earlier message",
    );
    await page
      .locator("[data-message-id]")
      .first()
      .waitFor({ state: "attached", timeout: 6000 });
    if (saved) {
      await page.keyboard.type(words);
      await page.evaluate(() => window.__restoreChat?.claim());
    }
    await expect(message).toBeVisible({ timeout: 2000 });
    await page.screenshot({ path: info.outputPath("pending.png") });
    for (const answer of answers) {
      await nextFrames(page, 6);
      await expect(message).toBeVisible();
      await expect(page.locator("[contenteditable=true]")).toBeVisible();
      await page.evaluate((key) => window.__restoreChat?.[key](), answer);
    }
    await expect(message).toBeVisible();
    await nextFrames(page, 18);
    await page.screenshot({ path: info.outputPath("arrived.png") });
    if (typed) await expect(page.getByRole("textbox")).toHaveText(words);
    const frames = await film.jsonValue();
    const last = frames.at(-1);
    expect(last?.message).toBeTruthy();
    expect(last?.box).toBeTruthy();
    if (saved) await expect(message).toBeInViewport();
    for (const label of [...controls, "This computer", "project", "Send"])
      expect(last?.controls).toContain(label);
    for (const frame of frames) {
      if (frame.message === null && frame.box === null) continue;
      expect(frame).toEqual(last);
    }
  });
}

test("a published read-only copy shows its message without an editor", async ({
  page,
}) => {
  await page.goto(fixture("chat-unlabelled-closed") + "?restore&copy");
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  await installFrameReader(page);
  const appearances = await page.evaluateHandle(() => {
    const frames: number[] = [];
    window.__inEveryFrame((frame) => {
      if (document.querySelector("[contenteditable=true]")) frames.push(frame);
    });
    return frames;
  });
  await nextFrames(page, 6);
  await page.evaluate(() => window.__restoreChat?.arrive());
  await expect(page.getByText("An earlier message")).toBeVisible();
  await nextFrames(page, 12);
  expect(await appearances.jsonValue()).toEqual([]);
});

test("a restored empty conversation can open without measuring a message", async ({
  page,
}) => {
  await page.goto(fixture("chat-unlabelled-closed") + "?restore&empty");
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  await page.evaluate(() => window.__restoreChat?.arrive());
  await expect(page.getByRole("textbox")).toBeVisible();
  await expect(page.getByText("Sonnet", { exact: true })).toBeVisible();
});

test("Stop stays under the pointer while a narrow chat links its folder", async ({
  page,
}) => {
  await page.goto(
    fixture("chat-unlabelled-closed") + "?restore&inherit&running",
  );
  await page.addStyleTag({ content: "#root { width: 285px }" });
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  await page.evaluate(() => window.__restoreChat?.arrive());
  const folder = page.getByTestId("workspace-summary-trigger");
  const stop = page.getByTestId("chat-stop-button");
  await expect(folder).toBeVisible();
  await expect(folder).toHaveAttribute("aria-busy", "true");
  await expect(folder).toContainText("Linking folder");
  await expect(stop).toBeVisible();
  await expect(stop).toBeEnabled();
  await installFrameReader(page);
  const recording = await stop.evaluateHandle((button) => {
    const start = button.getBoundingClientRect();
    const x = start.x + start.width / 2;
    const y = start.y + start.height / 2;
    const frames: Array<{ dx: number; dy: number; hit: boolean }> = [];
    const finish = window.__inEveryFrame((_, finalLayout) => {
      if (!finalLayout) return;
      const rect = button.getBoundingClientRect();
      frames.push({
        dx: rect.x - start.x,
        dy: rect.y - start.y,
        hit: button.contains(document.elementFromPoint(x, y)),
      });
    });
    return { finish, frames };
  });
  await nextFrames(page, 2);
  await page.evaluate(() => window.__restoreChat?.bindings());
  await expect(folder).toContainText("project");
  await expect(folder).toHaveAttribute("aria-busy", "false");
  await nextFrames(page, 2);
  const frames = await recording.evaluate(({ finish, frames }) => {
    finish();
    return frames;
  });
  expect(frames.length).toBeGreaterThan(1);
  for (const { dx, dy, hit } of frames) {
    expect(Math.max(Math.abs(dx), Math.abs(dy))).toBeLessThan(1);
    expect(hit).toBe(true);
  }
});

test("shows the draft while inherited folders still block Send", async ({
  page,
}) => {
  await page.goto(fixture("chat-unlabelled-closed") + "?restore&typed&inherit");
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  await page.keyboard.type("Ready to send");
  await page.evaluate(() => window.__restoreChat?.arrive());
  const message = page.getByText("An earlier message");
  await page
    .locator("[data-message-id]")
    .first()
    .waitFor({ state: "attached", timeout: 6000 });
  await nextFrames(page, 8);
  await expect(message).toBeVisible();
  const box = page.getByRole("textbox");
  await expect(box).toHaveText("Ready to send");
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeDisabled();
  await box.press("Enter");
  await expect(box).toHaveText("Ready to send");
  expect(
    await page.evaluate(() => window.__restoreChat?.actions()),
  ).not.toContain("send");
  const folder = page.getByTestId("workspace-summary-trigger");
  await expect(folder).toHaveAttribute("aria-busy", "true", { timeout: 1000 });
  await expect(folder).toContainText("Linking folder");
  await page.evaluate(() => window.__restoreChat?.bindings());
  await expect(folder).toContainText("project", { timeout: 1000 });
  await expect(message).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveText("Ready to send");
  await expect(
    page.getByRole("button", { name: "Send", exact: true }),
  ).toBeEnabled();
});

test("a terminal refusal before the snapshot saves the text without a box", async ({
  page,
}) => {
  await page.goto(fixture("chat-unlabelled-closed") + "?restore&typed");
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  await page.keyboard.type("Keep these words");
  await page.evaluate(() => window.__restoreChat?.refuse());
  await expect(
    page.getByTestId("chat-tile-set-aside-chat-unlabelled-closed"),
  ).toBeVisible();
  await expect(page.locator("[contenteditable=true]")).toHaveCount(0);
  expect(await page.evaluate(() => window.__restoreChat?.saved())).toContain(
    "Keep these words",
  );
});

test("a stream refusal saves typing before the first snapshot without a migration result", async ({
  page,
}) => {
  await page.goto(fixture("chat-unlabelled-closed") + "?restore&typed");
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  await page.keyboard.type("Before refusal");
  await page.evaluate(() => window.__restoreChat?.fatal());
  await expect(
    page.getByText(/couldn't be updated to the new version/),
  ).toBeVisible();
  await page.keyboard.type("after refusal");
  expect(await page.evaluate(() => window.__restoreChat?.saved())).toContain(
    "Before refusal",
  );
  expect(
    await page.evaluate(() => window.__restoreChat?.saved()),
  ).not.toContain("after refusal");
});
test("a late claim never exposes an empty editor ahead of wrapped startup words", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(
    fixture("chat-unlabelled-closed") + "?restore&typed&holdClaim",
  );
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  const words =
    "This should wrap across a couple of lines without a blank editor appearing first.";
  await page.keyboard.type(words);
  await page.evaluate(() => window.__restoreChat?.arrive());
  const message = page.getByText("An earlier message");
  await message.waitFor({ state: "attached", timeout: 6000 });
  await nextFrames(page, 20);
  await expect(message).toBeHidden({ timeout: 1000 });
  await expect(page.locator("[contenteditable=true]")).toBeHidden();
  await page.keyboard.type(" More");
  await page.evaluate(() => window.__restoreChat?.claim());
  await expect(message).toBeVisible();
  await expect(page.getByRole("textbox")).toHaveText(words + " More");
});

test("a foreign row neither receives the prefix nor holds the live chat", async ({
  page,
}) => {
  await page.goto(fixture("chat-unlabelled-closed") + "?restore&typed&foreign");
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  await page.keyboard.type("private prefix");
  await page.evaluate(() => window.__restoreChat?.arrive());
  await expect(page.getByText("An earlier message")).toBeVisible();
  await expect(page.getByRole("textbox")).toBeVisible();
  await expect(page.getByRole("textbox")).not.toContainText("private prefix");
  expect(
    await page.evaluate(() => window.__restoreChat?.saved()),
  ).not.toContain("private prefix");
});

function holdFrames(page: Page) {
  return page.evaluateHandle(() => {
    const original = window.requestAnimationFrame;
    let playing = false;
    window.requestAnimationFrame = (callback) => {
      function frame(time: number) {
        if (playing) callback(time);
        else original(frame);
      }
      return original(frame);
    };
    return () => {
      window.requestAnimationFrame = original;
      playing = true;
    };
  });
}

test("one undo removes words typed on either side of a layout wait", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto(
    fixture("chat-unlabelled-closed") + "?restore&typed&holdReads",
  );
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  const resume = await holdFrames(page);
  await page.keyboard.type("part one");
  await page.evaluate(() => window.__restoreChat?.arrive());
  const input = page.locator("[contenteditable=true]");
  await expect(input).toHaveText("part one");
  await expect(input).toBeHidden();
  await page.clock.fastForward(570);
  await page.keyboard.type(" and part two");
  await expect(input).toHaveText("part one and part two");
  await resume.evaluate((play) => play());
  await expect(input).toBeVisible();
  await input.press("Control+z");
  await expect(input).toHaveText("");
});

test("both chunks land at the saved caret and undo together", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto(
    fixture("chat-unlabelled-closed") + "?restore&typed&holdReads&caret",
  );
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  const resume = await holdFrames(page);
  await page.keyboard.type("X");
  await page.evaluate(() => window.__restoreChat?.arrive());
  const input = page.locator("[contenteditable=true]");
  await expect(input).toHaveText("abXcd");
  await expect(input).toBeHidden();
  await page.clock.fastForward(570);
  await page.keyboard.type("Y");
  await expect(input).toHaveText("abXYcd");
  await resume.evaluate((play) => play());
  await expect(input).toBeVisible();
  await input.press("Control+z");
  await expect(input).toHaveText("abcd");
});

for (const count of [1, 2]) {
  test(`the selected model is visible on the first complete frame of a ${count}-model list`, async ({
    page,
  }) => {
    const url = fixture("chat-unlabelled-closed") + "?restore&personal&known";
    await page.goto(count === 1 ? url : url + "&twoModels");
    await page.waitForFunction(() => window.__restoreChat !== undefined);
    await page.evaluate(() => window.__restoreChat?.arrive());
    await expect(page.getByText("An earlier message")).toBeVisible();
    await installFrameReader(page);
    const firstFrame = await page.evaluateHandle((size) => {
      const visible = { opacityProperty: true, visibilityProperty: true };
      const painted = new Promise<boolean>((resolve) => {
        const stop = window.__inEveryFrame((_, finalLayout) => {
          if (!finalLayout) return;
          const list = document.querySelector(
            '[role="dialog"] [role="listbox"]',
          );
          if (!list?.checkVisibility(visible)) return;
          const rows = list.querySelectorAll('[role="option"]');
          if (rows.length !== size) return;
          const selected = rows.item(size - 1);
          const box = list.getBoundingClientRect();
          const item = selected.getBoundingClientRect();
          resolve(
            selected.getAttribute("aria-selected") === "true" &&
              item.top >= box.top &&
              item.bottom <= box.bottom &&
              Array.from(rows).every((row) => row.checkVisibility(visible)),
          );
          stop();
        });
      });
      return { painted };
    }, count);

    await page.getByRole("button", { name: /^Sonnet/ }).click();
    expect(await firstFrame.evaluate((frame) => frame.painted)).toBe(true);
  });
}

for (const { kept, page: option, before, moves } of [
  {
    kept: "the name alone",
    page: "nameOnly",
    before: "Sonnet, Thinking High, Fast on",
    moves: false,
  },
  {
    kept: "a row without the chat's effort and speed",
    page: "olderRow",
    before: "Sonnet, Thinking High, Fast on, Work",
    moves: false,
  },
  {
    kept: "another name for the effort and the account",
    page: "stale",
    before: "Sonnet, Thinking Highest, Fast on, Old name",
    moves: true,
  },
]) {
  test(`a tab that kept ${kept} takes the computer's answer`, async ({
    page,
  }) => {
    await page.goto(
      fixture("chat-unlabelled-closed") +
        "?restore&personal&known&holdReads&" +
        option,
    );
    await page.waitForFunction(() => window.__restoreChat !== undefined);
    await page.evaluate(() => window.__restoreChat?.arrive());
    await expect(page.getByText("An earlier message")).toBeVisible();
    const chip = page.getByRole("button", { name: /^Sonnet/ });
    await expect(chip).toHaveAccessibleName(before);
    const drawn = await chip.boundingBox();
    await page.evaluate(() => window.__restoreChat?.models());
    await expect(chip).toHaveAccessibleName(
      "Sonnet, Thinking High, Fast on, Work",
    );
    if (!moves) expect(await chip.boundingBox()).toEqual(drawn);
  });
}

for (const action of ["click", "Enter", "kept look", "control"]) {
  test(
    "uses saved settings for " + action + " with the model list stalled",
    async ({ page }, info) => {
      await page.goto(
        fixture("chat-unlabelled-closed") +
          "?restore&typed&personal" +
          (action === "control" ? "" : "&holdReads") +
          (action === "kept look" ? "&known&olderRow" : ""),
      );
      await page.waitForFunction(() => window.__restoreChat !== undefined);
      await page.keyboard.type("Keep my settings");
      await page.evaluate(() => window.__restoreChat?.arrive());
      await expect(page.getByText("An earlier message")).toBeVisible({
        timeout: 2000,
      });
      await page.screenshot({ path: info.outputPath("without-name.png") });
      await expect(page.locator("[data-chat-composer]")).toContainText(
        action === "control" || action === "kept look"
          ? "Sonnet"
          : "claude-sonnet-4-5",
      );
      if (action === "click")
        await page
          .getByRole("button", { name: "Send", exact: true })
          .click({ timeout: 2200 });
      else await page.getByRole("textbox").press("Enter");
      await nextFrames(page, 5);
      const sent = await page.evaluate(() => window.__restoreChat?.actions());
      expect(JSON.parse(sent ?? "[]")).toEqual([
        expect.objectContaining({
          kind: "send",
          chatId: "chat-unlabelled-closed",
          sentFromHostId: "host-unlabelled-closed",
          worktreeIntent: null,
          settings: {
            harnessId: "claude",
            model: "claude-sonnet-4-5",
            permissionMode: "supervised",
            reasoningEffort: "high",
            serviceTier: "fast",
            profileId: "personal-account",
            agentMode: "regular",
            ultracode: false,
          },
        }),
      ]);
      expect(sent).toContain("Keep my settings");
      await page.evaluate(() => window.__restoreChat?.models());
      await expect(page.locator("[data-chat-composer]")).toContainText(
        "Sonnet",
        { timeout: 2000 },
      );
      await nextFrames(page, 10);
      expect(await page.evaluate(() => window.__restoreChat?.actions())).toBe(
        sent,
      );
    },
  );
}

for (const variant of ["missing", "longLabel"])
  test(
    "the model chip alone changes for " + variant,
    async ({ page }, info) => {
      await page.setViewportSize({ width: 390, height: 740 });
      await page.goto(
        fixture("chat-unlabelled-closed") +
          "?restore&typed&holdReads&" +
          variant,
      );
      await page.waitForFunction(() => window.__restoreChat !== undefined);
      await page.keyboard.type("My saved request");
      await page.evaluate(() => window.__restoreChat?.arrive());
      const message = page.getByText("An earlier message");
      await expect(message).toBeVisible({ timeout: 2000 });
      const input = page.getByRole("textbox");
      await expect(input).toHaveText("My saved request");
      const send = page.getByRole("button", { name: "Send", exact: true });
      const bounds = () =>
        Promise.all([
          message.boundingBox(),
          input.boundingBox(),
          send.boundingBox(),
        ]);
      const chip = page.locator("[data-chat-composer]");
      await expect(chip).toContainText(
        variant === "missing" ? "Select model" : "claude-sonnet-4-5",
      );
      const before = await bounds();
      await page.screenshot({ path: info.outputPath("pending.png") });
      await page.evaluate(() => {
        window.__restoreChat?.models();
        window.__restoreChat?.folders();
        window.__restoreChat?.directory();
      });
      await nextFrames(page, 12);
      await expect(chip).toContainText(
        variant === "missing"
          ? "Sonnet"
          : "Sonnet with an unusually long provider name",
      );
      expect(await bounds()).toEqual(before);
      await page.screenshot({ path: info.outputPath("settled.png") });
    },
  );

test("a restored folderless chat offers Add folder without a folder chip", async ({
  page,
}) => {
  await page.goto(fixture("chat-unlabelled-closed") + "?restore&folderless");
  await page.waitForFunction(() => window.__restoreChat !== undefined);
  await page.evaluate(() => window.__restoreChat?.arrive());
  await expect(page.getByText("An earlier message")).toBeVisible();
  const add = page.getByRole("button", { name: "Add folder", exact: true });
  await expect(add).toBeVisible({ timeout: 1000 });
  await expect(add).toBeEnabled({ timeout: 1000 });
  await expect(page.getByTestId("workspace-summary-trigger")).toHaveCount(0, {
    timeout: 1000,
  });
});

// Step the shared status clock while the real host and layout waits are held.
async function openWait(page: Page, extra: string) {
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
  await page.goto(
    fixture("chat-unlabelled-closed") +
      "?restore&typed&holdReads&known" +
      extra,
  );
  await page.evaluate(() => document.fonts.ready);
  if (!new URLSearchParams(extra).has("arm")) {
    await page.clock.runFor(160);
    return;
  }

  // The armed shell stays closed until its layout effect installs the opener.
  for (let frame = 0; frame < 64; frame++) {
    await page.clock.runFor(16);
    const opened = await page.evaluate(() => {
      if (!window.__mountTask) return false;
      window.__mountTask();
      return true;
    });
    if (opened) return;
  }
  throw new Error("The task opener was never installed");
}

async function waitFrame(page: Page, text: string) {
  const status = page.getByRole("status").filter({ hasText: text });
  await expect(status).toHaveCount(1);
  expect([`- status: ${text}`, `- status:\n  - paragraph: ${text}`]).toContain(
    await status.ariaSnapshot(),
  );
  return status.evaluate((line) => {
    const spinner = line.querySelector('[aria-hidden="true"]');
    const glyph = Array.from(spinner?.children ?? [])
      .filter((node) =>
        node.checkVisibility({
          visibilityProperty: true,
          opacityProperty: true,
        }),
      )
      .map((node) => node.textContent)
      .join("");
    const label = line.querySelector("p") ?? line;
    const shimmer = label.querySelector<HTMLElement>(".working-text-shimmer");
    const range = document.createRange();
    range.selectNodeContents(label);
    const rect = range.getBoundingClientRect();
    const box = spinner?.getBoundingClientRect();
    return {
      glyph,
      sweep: shimmer?.style.backgroundPosition ?? "",
      gradient: shimmer ? getComputedStyle(shimmer).backgroundImage : "none",
      position: [Math.round(rect.x + rect.width / 2), rect.y, box?.x, box?.y],
    };
  });
}

test("the first chat cover continues the saved pane's dots on the phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 740 });
  await openWait(page, "&shell&arm&overflow");
  const text = "Loading conversation…";
  const first = await waitFrame(page, text);
  await page.clock.runFor(240);
  const next = await waitFrame(page, text);
  expect(next.glyph).not.toBe(first.glyph);
  expect(next.gradient).toContain("linear-gradient");
  expect(next.sweep).not.toBe(first.sweep);
  await page.evaluate(() => window.__giveHandle?.());
  await page.evaluate(() => window.__taskReady?.());
  await expect(page.getByTestId("first-chat-cover")).toBeVisible();
  expect(await waitFrame(page, text)).toEqual(next);
  await page.clock.runFor(80);
  const after = await waitFrame(page, text);
  expect(after.glyph).not.toBe(next.glyph);
  expect(after.sweep).not.toBe(next.sweep);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.runFor(400);
  expect(await waitFrame(page, text)).toEqual(after);
});

test("the dots keep moving when the transcript starts measuring", async ({
  page,
}) => {
  await openWait(page, "");
  const before = "Connecting to the host…";
  const first = await waitFrame(page, before);
  await page.clock.runFor(240);
  const next = await waitFrame(page, before);
  expect(next.glyph).not.toBe(first.glyph);
  const resume = await holdFrames(page);
  await page.evaluate(() => window.__restoreChat?.arrive());
  await expect(page.getByTestId("chat-tile-preparing")).toBeVisible();
  expect(next.gradient).toBe("none");
  const text = "Loading conversation…";
  const preparing = await waitFrame(page, text);
  expect(preparing.position).toEqual(next.position);
  expect(preparing.glyph).toBe(next.glyph);
  expect(preparing.gradient).toContain("linear-gradient");
  await page.clock.runFor(80);
  const after = await waitFrame(page, text);
  expect(after.glyph).not.toBe(next.glyph);
  expect(after.sweep).not.toBe(preparing.sweep);
  await resume.evaluate((play) => play());
  await page.clock.runFor(240);
  await expect(page.getByText("An earlier message")).toBeVisible();
});

test("the task wait keeps a single still glyph with reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
  await page.goto(fixture("task-column") + "?hold&recovery");
  await page.waitForFunction(() => window.__taskColumnProbe !== undefined);
  await page.evaluate(() => window.__taskColumnProbe?.startDiscovery());
  const task = page.getByText("Loading task…");
  await expect(task).toBeVisible();
  const first = await waitFrame(page, "Loading task…");
  expect(first.glyph).toHaveLength(1);
  expect(first.gradient).toBe("none");
  expect(first.sweep).toBe("");
  await page.clock.runFor(240);
  expect(await waitFrame(page, "Loading task…")).toEqual(first);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  // Chromium delivers the media change asynchronously. The shimmer writes
  // its first position when it rejoins the shared clock, even while paused.
  await expect(task).toHaveAttribute("style", /background-position:/);
  const normal = await waitFrame(page, "Loading task…");
  expect(normal.gradient).toContain("linear-gradient");
  expect(normal.glyph).toHaveLength(1);
  await page.clock.runFor(80);
  const next = await waitFrame(page, "Loading task…");
  expect(next.glyph).toHaveLength(1);
  expect(next.glyph).not.toBe(normal.glyph);
  expect(next.sweep).not.toBe(normal.sweep);
});

test("split panes show one spinner each on the same frame", async ({
  page,
}) => {
  await openWait(page, "&shell&arm&overflow&split");
  const lines = page
    .getByRole("status")
    .filter({ hasText: "Loading conversation…" });
  await expect(lines).toHaveCount(2);
  await page.clock.runFor(240);
  const glyphs = await lines.evaluateAll((nodes) =>
    nodes.map(
      (node) =>
        node.querySelector<HTMLElement>('[aria-hidden="true"]')?.innerText,
    ),
  );
  expect(glyphs[0]).toHaveLength(1);
  expect(glyphs[1]).toBe(glyphs[0]);
});

test("the first switch to a prewarmed bot paints no loading line", async ({
  page,
}) => {
  await page.goto(fixture("chat-unlabelled-closed") + "?restore&sibling&long");
  await expect(page.getByText("The previous conversation")).toBeVisible();
  await page.evaluate(() => window.__restoreChat?.arrive());
  await page.evaluate(() => document.fonts.ready);
  await nextFrames(page, 15);
  await installFrameReader(page);
  const film = await page.evaluateHandle(() => {
    const frames: {
      bot: string | undefined;
      previous: boolean;
      loading: boolean;
      covered: boolean;
      message: number | null;
      editor: number[] | null;
    }[] = [];
    const visible = (selector: string) =>
      Array.from(document.querySelectorAll(selector)).find((el) =>
        el.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
      );
    const cover = '[data-testid="chat-tile-preparing"]';
    const waits = [
      cover + " > *",
      '[data-testid^="chat-tile-pre-content-"]',
      '[data-testid="first-chat-cover"]',
      '[data-testid="chat-transcript-placeholder-row"]',
      '[data-testid="canvas-skeleton"]',
    ].join(",");
    const stop = window.__inEveryFrame((frame) => {
      const editor = visible(
        "[data-chat-composer] [contenteditable=true]",
      )?.getBoundingClientRect();
      const centre = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      frames[frame - 1] = {
        bot: document.querySelector<HTMLElement>('[data-testid="chat-tile"]')
          ?.dataset.nodeId,
        previous: !!visible('[data-message-id="other-message"]'),
        loading: !!visible(waits),
        covered:
          !!visible(cover) &&
          !!centre?.closest(".bg-canvas") &&
          !visible("[data-row-key]"),
        message:
          visible('[data-message-id="message-35"]')?.getBoundingClientRect()
            .top ?? null,
        editor: editor
          ? [editor.left, editor.top, editor.width, editor.height]
          : null,
      };
    });
    return { frames, stop };
  });
  await nextFrames(page, 2);
  await page.getByRole("button", { name: "Switch bot" }).click();
  await expect(page.getByText("An earlier message")).toBeVisible();
  await nextFrames(page, 15);
  const frames = await film.evaluate(({ frames, stop }) => {
    stop();
    return frames;
  });
  const first = frames.findIndex(
    (frame) => frame.bot === "chat-unlabelled-closed",
  );
  expect(first).toBeGreaterThan(0);
  expect(frames[first - 1].previous).toBe(true);
  const arriving = frames.slice(first);
  const last = arriving.at(-1);
  expect(last?.editor).toBeTruthy();
  expect(last?.message).toBeGreaterThan(0);
  expect(arriving.filter((frame) => frame.previous || frame.loading)).toEqual(
    [],
  );
  // Until the rows are ready only the tile background and the final message
  // box can show. The first visible message must already be at rest.
  const seen = arriving.findIndex((frame) => frame.message !== null);
  for (const [index, frame] of arriving.entries()) {
    expect(frame.editor).toEqual(last?.editor);
    if (index < seen) expect(frame.covered).toBe(true);
    else expect(frame.message).toBe(last?.message);
  }
});

test("a message sent while the first rows settle goes to the selected bot", async ({
  page,
}) => {
  await page.goto(fixture("chat-unlabelled-closed") + "?restore&sibling&long");
  await expect(page.getByText("The previous conversation")).toBeVisible();
  await page.evaluate(() => window.__restoreChat?.arrive());
  await nextFrames(page, 15);
  const resume = await holdFrames(page);
  await page
    .getByRole("button", { name: "Switch bot" })
    .evaluate((button: HTMLElement) => button.click());
  const input = page.getByTestId("composer-editor");
  await expect(page.getByTestId("chat-tile-preparing")).toBeVisible();
  await expect(page.getByText("An earlier message")).toBeHidden();
  const transcript = page.locator("[data-chat-transcript]");
  expect(await transcript.evaluate((el) => !!el.closest("[inert]"))).toBe(true);
  await input.click();
  await page.keyboard.type("New bot only");
  await expect(input).toHaveText("New bot only");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => window.__restoreChat?.actions()))
    .toContain("New bot only");
  const frames = await page.evaluate(() => window.__restoreChat?.actions());
  expect(JSON.parse(frames ?? "[]")).toEqual([
    expect.objectContaining({ kind: "send", chatId: "chat-unlabelled-closed" }),
  ]);
  await expect(page.getByTestId("chat-tile-preparing")).toBeVisible();
  await resume.evaluate((play) => play());
  await expect(page.getByText("An earlier message")).toBeVisible();
});

async function freezeBeforeLayout(
  page: Page,
  scene: "interview" | "background",
) {
  // A retrying assertion must never wait through the very blank it checks.
  await page.clock.install({ time: new Date("2026-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T00:00:01Z"));
  const query =
    scene === "interview"
      ? "?restore&sibling&long&interview"
      : "?restore&background&long&saved";
  await page.goto(fixture("chat-unlabelled-closed") + query);
  await page.evaluate(() => document.fonts.ready);

  // React can schedule the sibling's snapshot timer after the clock stops.
  // The background pane has no sibling and stays hidden until present().
  const previous = page.getByText("The previous conversation");
  for (let frame = 0; frame < 64; frame++) {
    await page.clock.runFor(16);
    if (!(await page.evaluate(() => window.__restoreChat !== undefined)))
      continue;
    if (scene === "background" || (await previous.isVisible())) return;
  }
  throw new Error(`The ${scene} chat did not finish mounting before restore`);
}

test("a prewarmed interview keeps a line while the card replaces the message box", async ({
  page,
}) => {
  await freezeBeforeLayout(page, "interview");
  await page.evaluate(() => window.__restoreChat?.arrive());
  await page.clock.runFor(400);
  await page
    .getByRole("button", { name: "Switch bot" })
    .evaluate((button: HTMLElement) => button.click());
  await expect(page.getByTestId("interview-card")).toBeAttached();
  await expect(page.getByTestId("chat-tile-preparing")).toBeVisible();
  expect(await page.getByText("Loading conversation…").isVisible()).toBe(true);
  await expect(page.getByTestId("interview-card")).toBeHidden();
  await page.clock.resume();
  await expect(page.getByTestId("interview-card")).toBeVisible();
  await expect(page.getByTestId("chat-tile-preparing")).toHaveCount(0);
});

test("a restore that receives its snapshot off screen keeps a line until the rows are ready", async ({
  page,
}) => {
  await freezeBeforeLayout(page, "background");
  await page.evaluate(() => window.__restoreChat?.arrive());
  await page.clock.runFor(400);
  await page.evaluate(() => window.__restoreChat?.present());
  await expect(page.getByTestId("chat-tile-preparing")).toBeVisible();
  expect(await page.getByText("Loading conversation…").isVisible()).toBe(true);
  await expect(page.getByTestId("composer-editor")).toBeHidden();
  await page.clock.resume();
  await expect(page.getByText("Earlier request 10")).toBeVisible();
});

test("a chat questioned during first layout never shows controls for the withdrawn text", async ({
  page,
}) => {
  await page.goto(
    fixture("chat-unlabelled-closed") + "?restore&sibling&long&ahead",
  );
  await expect(page.getByText("The previous conversation")).toBeVisible();
  await page.evaluate(() => window.__restoreChat?.arrive());
  await nextFrames(page, 15);
  const resume = await holdFrames(page);
  await page
    .getByRole("button", { name: "Switch bot" })
    .evaluate((button: HTMLElement) => button.click());
  const input = page.getByTestId("composer-editor");
  await expect(page.getByTestId("chat-tile-preparing")).toContainText(
    "Loading conversation…",
  );
  await expect(page.getByText("An earlier message")).toBeAttached();
  await expect(input).toBeHidden();
  await page.evaluate(() => window.__restoreChat?.question());
  await expect(page.getByText("An earlier message")).toHaveCount(0);
  await resume.evaluate((play) => play());
  await nextFrames(page, 4);
  await expect(input).toBeHidden();
});
