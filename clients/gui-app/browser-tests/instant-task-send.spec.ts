import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __instantTaskSend?: {
      readonly uploads: () => number;
      readonly released: () => boolean;
      readonly release: () => void;
      readonly create: () => void;
      readonly subscribed: () => boolean;
      readonly showTask: () => void;
      readonly showMessage: () => void;
      readonly listBot: () => void;
      readonly sent: () => readonly string[];
      readonly startDelivery: () => void;
      readonly closeChat: () => boolean;
      readonly chatDraftText: () => string | null;
      readonly setDetailed: (detailed: boolean) => void;
    };
    __instantTaskTiming?: { started: number | null; ready: number | null };
  }
}

test("a sent task shows four pasted images and accepts a follow-up while upload is held", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixture("new-draft-shortcut")}?pending=1`);
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("Please inspect these images");

  // Four distinct PNGs go through the composer's paste ingestion, not a seeded
  // editor document. Chrome still handles the Enter below as keyboard input.
  for (const index of [0, 1, 2, 3]) {
    await editor.evaluate(async (element, color) => {
      const canvas = document.createElement("canvas");
      canvas.width = 8;
      canvas.height = 8;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("canvas context unavailable");
      context.fillStyle = `rgb(${String(color * 50)}, 80, 160)`;
      context.fillRect(0, 0, 8, 8);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((value) => {
          if (value === null) reject(new Error("PNG encoding failed"));
          else resolve(value);
        }, "image/png");
      });
      const clipboard = new DataTransfer();
      clipboard.items.add(
        new File([blob], `image-${String(color)}.png`, { type: "image/png" }),
      );
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: clipboard,
        }),
      );
    }, index);
  }
  await expect(
    page.locator('[data-visible="true"] button[aria-label^="Open "] img'),
  ).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();

  await expect
    .poll(() => page.evaluate(() => window.__instantTaskSend?.uploads() ?? 0))
    .toBeGreaterThan(0);
  await page.evaluate(() => {
    window.__instantTaskTiming = { started: null, ready: null };
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" || window.__instantTaskTiming === undefined)
          return;
        window.__instantTaskTiming.started = performance.now();
        const watch = (): void => {
          const task = document.querySelector(
            '[aria-label="Task conversation"]',
          );
          const images = task?.querySelectorAll<HTMLImageElement>(
            'button[aria-label^="Open "] img',
          );
          if (
            task instanceof HTMLElement &&
            task.getBoundingClientRect().height > 0 &&
            task.querySelector("textarea:focus") !== null &&
            images?.length === 4 &&
            Array.from(images).every(
              (image) => image.complete && image.naturalWidth > 0,
            )
          ) {
            if (window.__instantTaskTiming !== undefined)
              window.__instantTaskTiming.ready = performance.now();
          } else requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      },
      { once: true, capture: true },
    );
  });
  await editor.click();
  await page.keyboard.press("Enter");
  const task = page.getByRole("region", { name: "Task conversation" });
  await expect(task).toBeVisible();
  await expect(task.getByText("Please inspect these images")).toBeVisible();
  const previews = task.locator('button[aria-label^="Open "] img');
  await expect(previews).toHaveCount(4);
  // Each image is one thumbnail and one inline reference, in the same order.
  for (const number of [1, 2, 3, 4]) {
    await expect(
      task.getByLabel(new RegExp(`^Open Image#${String(number)}\\b`)),
    ).toHaveCount(1);
    await expect(
      task.getByLabel(new RegExp(`^Attached Image#${String(number)}\\b`)),
    ).toHaveCount(1);
  }
  for (let index = 0; index < 4; index += 1) {
    await expect(previews.nth(index)).toBeVisible();
    await expect
      .poll(() =>
        previews
          .nth(index)
          .evaluate(
            (image) =>
              image instanceof HTMLImageElement &&
              image.complete &&
              image.naturalWidth > 0,
          ),
      )
      .toBe(true);
  }
  expect(await page.evaluate(() => window.__instantTaskSend?.released())).toBe(
    false,
  );
  const followUp = task.getByRole("textbox", { name: "Write a follow-up" });
  await expect(followUp).toBeFocused();
  await page.keyboard.type("One more detail");
  await expect(followUp).toHaveValue("One more detail");
  await expect
    .poll(() => page.evaluate(() => window.__instantTaskTiming?.ready ?? null))
    .not.toBeNull();
  const timing = await page.evaluate(() => window.__instantTaskTiming);
  await testInfo.attach("enter-to-pending-frame.json", {
    body: JSON.stringify({
      milliseconds:
        timing?.started !== null &&
        timing?.started !== undefined &&
        timing.ready !== null
          ? timing.ready - timing.started
          : null,
    }),
    contentType: "application/json",
  });
  await testInfo.attach("pending-task.png", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  expect(
    await page.evaluate(() => window.__newDraftShortcut?.createRequests()),
  ).toBe(0);
  await page.evaluate(() => window.__instantTaskSend?.release());
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.createRequests()),
    )
    .toBe(1);
  expect(await page.evaluate(() => window.__instantTaskSend?.uploads())).toBe(
    4,
  );
  await expect(followUp).toHaveValue("One more detail");
});

test("a follow-up queued once the first row is mounted stays in the opening and is sent once when the task is ready", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("new-draft-shortcut") + "?pending=1&opening=1");
  const prompt = "Summarize the failing reports";
  const queued = "Also list the owners";
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await editor.click();
  await page.keyboard.insertText(prompt);
  await page.keyboard.press("Enter");
  const followUp = page.getByRole("textbox", { name: "Write a follow-up" });
  await expect(followUp).toBeFocused();
  await page.evaluate(() => window.__instantTaskSend?.create());
  await expect
    .poll(() => page.evaluate(() => window.__instantTaskSend?.subscribed()))
    .toBe(true);
  await page.evaluate(() => window.__instantTaskSend?.showMessage());
  await expect(
    page.locator("[data-row-key][data-message-id]").filter({ hasText: prompt }),
  ).toHaveCount(1);

  await page.keyboard.insertText(queued);
  await page.keyboard.press("Enter");
  await expect(followUp).toBeFocused();
  await expect(followUp).toHaveValue("");
  await expect(
    page.getByRole("region", { name: "Task conversation" }).getByText(queued),
  ).toHaveCount(1);
  expect(await page.evaluate(() => window.__instantTaskSend?.sent())).toEqual(
    [],
  );

  await page.evaluate(() => window.__instantTaskSend?.showTask());
  await expect(followUp).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => window.__instantTaskSend?.sent()))
    .toEqual([queued]);
  // A later render of the same task must not send it again.
  await page.evaluate(() => window.__instantTaskSend?.listBot());
  await expect(page.getByText("Release bot").first()).toBeVisible();
  expect(await page.evaluate(() => window.__instantTaskSend?.sent())).toEqual([
    queued,
  ]);
});

function sampleOpening() {
  const frames: Array<{
    count: number;
    box: number[];
    focused: boolean;
    clamped: boolean;
    overflow: boolean;
  }> = [];
  let frame = 0;
  function sample() {
    const bubbles = Array.from(
      document.querySelectorAll<HTMLElement>("[data-courier-bubble-box]"),
    ).filter((b) => {
      const r = b.getBoundingClientRect();
      return (
        r.width > 0 &&
        b.contains(
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
        )
      );
    });
    const bubble = bubbles.at(0);
    const r = bubble?.getBoundingClientRect();
    const composer = document.activeElement
      ?.closest("[data-composer-shell]")
      ?.getBoundingClientRect();
    frames.push({
      count: bubbles.length,
      clamped: Boolean(bubble?.querySelector("[aria-expanded=false]")),
      overflow: bubble ? bubble.scrollWidth > bubble.clientWidth : true,
      box:
        r && composer
          ? [
              r.x,
              r.y,
              r.width,
              r.height,
              composer.x,
              composer.y,
              composer.width,
              composer.height,
            ]
          : [],
      focused:
        document.activeElement?.matches('textarea,[contenteditable="true"]') ===
        true,
    });
    frame = requestAnimationFrame(sample);
  }
  sample();
  return () => {
    sample();
    cancelAnimationFrame(frame);
    return frames;
  };
}

const LONG_PROMPT = [
  "Check the reports on both projects and find the cause of every failure. ".repeat(
    3,
  ),
  "https://example.invalid/" + "reports/".repeat(30) + "failure",
  "Summarize each one and suggest a change that prevents it happening again. ".repeat(
    3,
  ),
  "Then list who owns each fix.",
];

async function sendLongPrompt(page: Page, phone: boolean): Promise<void> {
  await page.goto(fixture("new-draft-shortcut") + "?pending=1&opening=1");
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await editor.click();
  for (const [index, text] of LONG_PROMPT.entries()) {
    if (index > 0) {
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.press("Shift+Enter");
    }
    await page.keyboard.insertText(text);
  }
  if (phone)
    await page.getByRole("button", { name: "Send", exact: true }).click();
  else await page.keyboard.press("Enter");
}

test("a queued follow-up stays visible while the host prepares the opening and is sent once it starts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(
    fixture("new-draft-shortcut") + "?pending=1&opening=1&delivery=preparing",
  );
  const prompt = "Summarize the failing reports";
  const queued = "Also list the owners";
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await editor.click();
  await page.keyboard.insertText(prompt);
  await page.keyboard.press("Enter");
  const followUp = page.getByRole("textbox", { name: "Write a follow-up" });
  await expect(followUp).toBeFocused();
  await page.keyboard.insertText(queued);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("region", { name: "Task conversation" }).getByText(queued),
  ).toHaveCount(1);
  await page.evaluate(() => window.__instantTaskSend?.create());
  await expect
    .poll(() => page.evaluate(() => window.__instantTaskSend?.subscribed()))
    .toBe(true);
  await page.evaluate(() => window.__instantTaskSend?.showMessage());
  await expect(
    page.locator("[data-row-key][data-message-id]").filter({ hasText: prompt }),
  ).toHaveCount(1);
  await page.evaluate(() => window.__instantTaskSend?.showTask());
  await expect(followUp).toHaveCount(0);
  await expect(page.getByText(queued).first()).toBeVisible();
  // A preparing opening is not started: nothing is dispatched yet.
  await page.evaluate(() => window.__instantTaskSend?.listBot());
  await expect(page.getByText("Release bot").first()).toBeVisible();
  expect(await page.evaluate(() => window.__instantTaskSend?.sent())).toEqual(
    [],
  );

  await page.evaluate(() => window.__instantTaskSend?.startDelivery());
  await expect
    .poll(() => page.evaluate(() => window.__instantTaskSend?.sent()))
    .toEqual([queued]);
  // A later render of the same started task must not send it again.
  await page.evaluate(() => window.__instantTaskSend?.startDelivery());
  await expect(page.getByText(queued).first()).toBeVisible();
  expect(await page.evaluate(() => window.__instantTaskSend?.sent())).toEqual([
    queued,
  ]);
});

test("a stopped opener held as a paused queued prompt offers Resume once its task shows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(
    fixture("new-draft-shortcut") + "?pending=1&opening=1&queue=paused",
  );
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await editor.click();
  await page.keyboard.insertText("Summarize the failing reports");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("textbox", { name: "Write a follow-up" }),
  ).toBeFocused();
  await page.evaluate(() => window.__instantTaskSend?.create());
  await expect
    .poll(() => page.evaluate(() => window.__instantTaskSend?.subscribed()))
    .toBe(true);
  await page.evaluate(() => window.__instantTaskSend?.showTask());
  await page.evaluate(() => window.__instantTaskSend?.showMessage());
  await expect(page.getByRole("button", { name: /Resume/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Resume/ })).toBeEnabled();
});

test("closing the chat while the transcript is held removes the opening and keeps the unsent follow-up as the chat draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(fixture("new-draft-shortcut") + "?pending=1&opening=1");
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await editor.click();
  await page.keyboard.insertText("Summarize the failing reports");
  await page.keyboard.press("Enter");
  const followUp = page.getByRole("textbox", { name: "Write a follow-up" });
  await expect(followUp).toBeFocused();
  await page.keyboard.insertText("Unfinished words");
  await page.evaluate(() => window.__instantTaskSend?.create());
  await expect
    .poll(() => page.evaluate(() => window.__instantTaskSend?.subscribed()))
    .toBe(true);
  // The task has loaded; its transcript is still held.
  await page.evaluate(() => window.__instantTaskSend?.showTask());
  await expect(followUp).toBeVisible();
  expect(await page.evaluate(() => window.__instantTaskSend?.closeChat())).toBe(
    true,
  );
  await expect(followUp).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Task conversation" }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__instantTaskSend?.chatDraftText()),
  ).toBe("Unfinished words");
});

test.describe("phone, Detailed view", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test("a six-line unsent follow-up and the prompt keep their place when the chat takes over", async ({
    page,
  }) => {
    await page.goto(fixture("new-draft-shortcut") + "?pending=1&opening=1");
    await page.evaluate(() => window.__instantTaskSend?.setDetailed(true));
    const editor = page.locator(
      '[data-visible="true"] [data-testid="composer-editor"]',
    );
    await editor.click();
    await page.keyboard.insertText("Summarize the failing reports");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const followUp = page.getByRole("textbox", { name: "Write a follow-up" });
    await expect(followUp).toBeFocused();
    for (const [index, line] of [
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
    ].entries()) {
      if (index > 0) await page.keyboard.press("Shift+Enter");
      await page.keyboard.insertText(line);
    }
    const samples = await page.evaluateHandle(sampleOpening);
    await page.evaluate(() => window.__instantTaskSend?.create());
    await expect
      .poll(() => page.evaluate(() => window.__instantTaskSend?.subscribed()))
      .toBe(true);
    await page.evaluate(() => window.__instantTaskSend?.showMessage());
    const prompt = page
      .locator("[data-row-key][data-message-id]")
      .filter({ hasText: "Summarize the failing reports" });
    await expect(prompt).toHaveCount(1);
    expect(
      await prompt.evaluate((row) => Boolean(row.closest("[inert]"))),
    ).toBe(true);
    await page.evaluate(() => window.__instantTaskSend?.showTask());
    await expect(followUp).toHaveCount(0);
    const frames = await samples.evaluate((stop) => stop());
    const first = frames[0];
    expect(
      await prompt.evaluate((row) => Boolean(row.closest("[inert]"))),
    ).toBe(false);
    expect(first.box).toHaveLength(8);
    expect(
      frames.filter(
        (f) =>
          f.count !== 1 ||
          f.box.length !== 8 ||
          !f.focused ||
          f.box.some((n, i) => Math.abs(n - first.box[i]) > 1),
      ),
    ).toEqual([]);
  });
});

for (const phone of [false, true]) {
  test.describe(phone ? "phone" : "desktop", () => {
    test.use({
      viewport: phone
        ? { width: 390, height: 844 }
        : { width: 1440, height: 900 },
      hasTouch: phone,
    });
    test("opening a task keeps one visible message and the follow-up across creation and bot arrival", async ({
      page,
    }) => {
      await page.goto(fixture("new-draft-shortcut") + "?pending=1&opening=1");
      const prompt =
        "Check all the reports on both projects and find the cause of the failures. Summarize each one and suggest a change that prevents it happening again.";
      const editor = page.locator(
        '[data-visible="true"] [data-testid="composer-editor"]',
      );
      await editor.click();
      await page.keyboard.insertText(prompt);
      if (phone)
        await page.getByRole("button", { name: "Send", exact: true }).click();
      else await page.keyboard.press("Enter");
      const followUp = page.getByRole("textbox", { name: "Write a follow-up" });
      await expect(followUp).toBeFocused();
      await page.keyboard.insertText("Double check");
      const samples = await page.evaluateHandle(sampleOpening);
      await page.evaluate(() => window.__instantTaskSend?.create());
      await expect
        .poll(() => page.evaluate(() => window.__instantTaskSend?.subscribed()))
        .toBe(true);
      await expect(followUp).toBeFocused();
      await page.keyboard.insertText(" the results");
      await page.keyboard.press("ArrowLeft");
      await page.evaluate(() => window.__instantTaskSend?.showMessage());
      const row = page
        .locator("[data-row-key][data-message-id]")
        .filter({ hasText: prompt });
      await expect(row).toHaveCount(1);
      await expect(followUp).toBeFocused();
      await page.evaluate(() => window.__instantTaskSend?.showTask());
      await expect(followUp).toHaveCount(0);
      await expect(row).toBeVisible();
      await page.evaluate(() => window.__instantTaskSend?.listBot());
      await expect(page.getByText("Release bot").first()).toBeVisible();
      const chatEditor = page.locator(
        '[data-chat-composer] [data-testid="composer-editor"]',
      );
      await expect(chatEditor).toBeFocused();
      await expect(chatEditor).toContainText("Double check the results");
      await page.keyboard.insertText("!");
      await expect(chatEditor).toContainText("Double check the result!s");
      const frames = await samples.evaluate((stop) => stop());
      const first = frames[0];
      expect(first).toMatchObject({ count: 1, focused: true });
      expect(
        frames.filter(
          (f) =>
            f.count !== 1 ||
            f.box.length !== 8 ||
            !f.focused ||
            f.box.some((n, i) => Math.abs(n - first.box[i]) > 1),
        ),
      ).toEqual([]);
    });

    test("a long multi-paragraph prompt keeps its clamped height and wrapping from opening to chat row", async ({
      page,
    }) => {
      await sendLongPrompt(page, phone);
      const showMore = page.getByRole("button", { name: "Show more" });
      await expect(showMore).toHaveCount(1);
      await expect(showMore).toHaveAttribute("aria-expanded", "false");
      const stop = await page.evaluateHandle(sampleOpening);
      await page.evaluate(() => window.__instantTaskSend?.create());
      await expect
        .poll(() => page.evaluate(() => window.__instantTaskSend?.subscribed()))
        .toBe(true);
      await page.evaluate(() => window.__instantTaskSend?.showMessage());
      await expect(page.locator("[data-row-key][data-message-id]")).toHaveCount(
        1,
      );
      await page.evaluate(() => window.__instantTaskSend?.showTask());
      await expect(
        page.getByRole("textbox", { name: "Write a follow-up" }),
      ).toHaveCount(0);
      await expect(showMore).toHaveCount(1);
      await expect(showMore).toHaveAttribute("aria-expanded", "false");
      const frames = await stop.evaluate((end) => end());
      const first = frames[0];
      expect(first.box).toHaveLength(8);
      expect(
        frames.filter(
          (f) =>
            f.count !== 1 ||
            !f.clamped ||
            f.overflow ||
            f.box.length !== 8 ||
            f.box.some((n, i) => Math.abs(n - first.box[i]) > 1),
        ),
      ).toEqual([]);
    });

    test("a prompt expanded during the opening stays expanded in the live row", async ({
      page,
    }) => {
      await sendLongPrompt(page, phone);
      await page.getByRole("button", { name: "Show more" }).click();
      const toggle = page.getByRole("button", { name: "Show less" });
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      const stop = await page.evaluateHandle(sampleOpening);
      await page.evaluate(() => window.__instantTaskSend?.create());
      await expect
        .poll(() => page.evaluate(() => window.__instantTaskSend?.subscribed()))
        .toBe(true);
      await page.evaluate(() => window.__instantTaskSend?.showMessage());
      await expect(page.locator("[data-row-key][data-message-id]")).toHaveCount(
        1,
      );
      await page.evaluate(() => window.__instantTaskSend?.showTask());
      await expect(
        page.getByRole("textbox", { name: "Write a follow-up" }),
      ).toHaveCount(0);
      await expect(toggle).toHaveCount(1);
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      const frames = await stop.evaluate((end) => end());
      const first = frames[0];
      expect(first.box).toHaveLength(8);
      expect(
        frames.filter(
          (f) =>
            f.count !== 1 ||
            f.clamped ||
            f.box.length !== 8 ||
            f.box.some((n, i) => Math.abs(n - first.box[i]) > 1),
        ),
      ).toEqual([]);
    });
  });
}
