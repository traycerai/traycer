import { expect, test, type Page } from "@playwright/test";
import { fixture, holdFrames, nextFrames } from "./support/fixtures.ts";

const first = "const first = 1;";
const second = "const second = 2;";
const original = first + "\n" + second;

function lines(page: Page) {
  return page.locator("diffs-container [data-content] > [data-line]");
}

async function start(page: Page, mode: string) {
  await page.goto(fixture("diff-edit-focus") + "?file&" + mode);
  await lines(page)
    .first()
    .click({ position: { x: 1, y: 8 } });
  await expect(page.locator("#test-state")).toHaveAttribute(
    "data-attached",
    "true",
  );
}

async function checkFile(page: Page, content: string) {
  const state = page.locator("#test-state");
  await expect(state).toHaveAttribute("data-model", content);
  await expect
    .poll(() => lines(page).allTextContents())
    .toEqual(content.split(/\r?\n/));
  await expect(state).toHaveAttribute("data-saved", content);
  await expect(state).toHaveAttribute("data-status", "clean");
}

for (const mode of ["cold", "missing", "plain"]) {
  test(
    "first keys reach the screen, model and autosave in order with " +
      mode +
      " highlighting",
    async ({ page }) => {
      const errors: string[] = [];
      const failures: string[] = [];
      page.on("console", (msg) => {
        if (msg.text().includes("[diffs/editor] grammar unavailable"))
          failures.push(msg.text());
      });
      page.on("pageerror", (error) => errors.push(error.message));
      await start(page, mode);
      await page.keyboard.type("abc");
      const edited = "abc" + original;
      await checkFile(page, edited);
      if (mode === "missing") {
        await page.keyboard.press("ControlOrMeta+z");
        await checkFile(page, original);
        await page.keyboard.press("ControlOrMeta+Shift+z");
        await checkFile(page, edited);
      }
      if (mode === "cold") {
        await expect(lines(page).first().locator("span[style]")).toHaveCount(0);
        await page.evaluate(() =>
          window.dispatchEvent(new Event("release-grammar")),
        );
        await page.keyboard.type("def");
        await expect(page.locator("html")).toHaveAttribute(
          "data-grammar-loaded",
          "true",
        );
        const complete = "abcdef" + original;
        await checkFile(page, complete);
        // The editor colours the existing rows even before a full redraw.
        await expect(
          lines(page).first().locator("span[style]").first(),
        ).toBeAttached();
        await page.locator("#wrap").dispatchEvent("click");
        await expect(
          lines(page).first().locator("span[style]").first(),
        ).toBeAttached();
        await checkFile(page, complete);
      }
      expect(failures).toHaveLength(mode === "missing" ? 1 : 0);
      expect(errors).toEqual([]);
    },
  );
}

test("edits keep their range when the grammar never loads", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await start(page, "missing");
  await page.keyboard.press("Shift+End");
  await page.keyboard.type("abc");
  await page.keyboard.press("Enter");
  await page.keyboard.type("X");
  await page.keyboard.press("Backspace");
  await page.evaluate(() => navigator.clipboard.writeText("pasted"));
  await page.keyboard.press("ControlOrMeta+v");
  await checkFile(page, "abc\npasted\n" + second);
  await page.keyboard.press("ControlOrMeta+z");
  await checkFile(page, "abc\n\n" + second);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await checkFile(page, "abc\npasted\n" + second);
});

for (const text of ["日本", "é"]) {
  test(
    "composing " + text + " advances the next insertion without highlighting",
    async ({ page, context }) => {
      await start(page, "missing");
      const cdp = await context.newCDPSession(page);
      await nextFrames(page, 4);
      if (text === "é")
        await cdp.send("Input.dispatchKeyEvent", {
          type: "rawKeyDown",
          key: "Dead",
          code: "Quote",
        });
      await cdp.send("Input.imeSetComposition", {
        text,
        selectionStart: text.length,
        selectionEnd: text.length,
      });
      await cdp.send("Input.insertText", { text });
      if (text === "é")
        await cdp.send("Input.dispatchKeyEvent", {
          type: "keyUp",
          key: "Dead",
          code: "Quote",
        });
      await page.keyboard.type("abc");
      await checkFile(page, text + "abc" + original);
    },
  );
}

test("two carets advance together while the grammar is unavailable", async ({
  page,
}) => {
  await start(page, "missing");
  await page.keyboard.press("ControlOrMeta+d");
  await page.keyboard.press("ControlOrMeta+d");
  await page.keyboard.type("abc");
  await checkFile(page, original.replaceAll("const", "abc"));
});

test("undo and redo restore the full file after typing inside a line", async ({
  page,
}) => {
  await start(page, "missing");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type("abc");
  const edited = original.slice(0, 2) + "abc" + original.slice(2);
  await checkFile(page, edited);
  await page.keyboard.press("ControlOrMeta+z");
  await checkFile(page, original);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await checkFile(page, edited);
});

test("a clean reread resets undo and anchors the next key in the formatted text", async ({
  page,
}) => {
  await start(page, "plain");
  await page.keyboard.type("a");
  await checkFile(page, "a" + original);
  // An outside process doesn't take focus from the editor.
  await page.locator("#format").dispatchEvent("click");
  await checkFile(page, "agent-a" + original);
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.type("b");
  await checkFile(page, "agent-ab" + original);
  await page.keyboard.press("ControlOrMeta+z");
  await checkFile(page, "agent-a" + original);
});

test("a selection delays a reread until it collapses", async ({ page }) => {
  await start(page, "plain&multiline");
  await page.keyboard.type("x");
  await checkFile(page, "x" + original);
  await page.keyboard.press("Shift+End");
  await page.locator("#format").dispatchEvent("click");
  await expect(page.locator("#test-state")).toHaveAttribute(
    "data-read",
    "header\nx" + original,
  );
  await nextFrames(page, 3);
  await expect(lines(page).first()).toHaveText("x" + first);
  await page.keyboard.press("ArrowRight");
  await checkFile(page, "header\nx" + original);
  await page.keyboard.type("!");
  await checkFile(page, "header\nx" + first + "!\n" + second);
});

for (const mode of ["selection", "composition"]) {
  test(
    "a " + mode + " committed against old text keeps both versions in conflict",
    async ({ page, context }) => {
      await start(page, "plain");
      await page.keyboard.type("x");
      await checkFile(page, "x" + original);
      const cdp = await context.newCDPSession(page);
      if (mode === "selection") await page.keyboard.press("Shift+End");
      else
        await cdp.send("Input.imeSetComposition", {
          text: "日",
          selectionStart: 1,
          selectionEnd: 1,
        });
      await page.locator("#format").dispatchEvent("click");
      const state = page.locator("#test-state");
      await expect(state).toHaveAttribute("data-read", "agent-x" + original);
      await nextFrames(page, 3);
      if (mode === "selection") await page.keyboard.type("b");
      else await cdp.send("Input.insertText", { text: "日" });
      const local = mode === "selection" ? "xb\n" + second : "x日" + original;
      await expect(state).toHaveAttribute("data-status", "conflict");
      await expect(state).toHaveAttribute("data-model", local);
      expect(await lines(page).allTextContents()).toEqual(local.split("\n"));
      await expect(state).toHaveAttribute("data-saved", "agent-x" + original);
    },
  );
}

for (const { revert, undo, failures } of [
  { revert: false, undo: false, failures: 1 },
  { revert: false, undo: true, failures: 1 },
  { revert: true, undo: false, failures: 1 },
  { revert: true, undo: true, failures: 1 },
  { revert: true, undo: false, failures: 2 },
]) {
  test(`failed reread (${failures} paint failures) keeps the original ${undo ? "undo" : "caret"} and revision when disk ${revert ? "reverts" : "stays changed"}`, async ({
    page,
  }) => {
    await start(page, "plain");
    const state = page.locator("#test-state");
    const saved = "a" + original;
    await page.keyboard.type("a");
    await checkFile(page, saved);
    const revision = await state.getAttribute("data-revision");
    if (!revision) throw new Error("Missing saved revision");
    // Fail after the first row has already changed.
    await lines(page)
      .last()
      .evaluate((row, remaining) => {
        Object.defineProperty(row, "replaceChildren", {
          configurable: true,
          value() {
            if (--remaining === 0)
              Reflect.deleteProperty(row, "replaceChildren");
            throw new Error("interrupted file refresh");
          },
        });
      }, failures);
    const failure = page.waitForEvent("console", (message) =>
      message.text().includes("interrupted file refresh"),
    );
    await page.locator("#format").dispatchEvent("click");
    await failure;
    if (revert) {
      await page.locator("#revert-format").dispatchEvent("click");
      await expect(state).toHaveAttribute("data-read", saved);
    }
    await expect(state).toHaveAttribute("data-revision", revision);
    await expect(state).toHaveAttribute("data-model", saved);
    expect(await lines(page).allTextContents()).toEqual(saved.split("\n"));
    if (undo) await page.keyboard.press("ControlOrMeta+z");
    else await page.keyboard.type("b");
    const edited = undo ? original : "ab" + original;
    if (revert) {
      await checkFile(page, edited);
      await expect(state).not.toHaveAttribute("data-revision", revision);
    } else {
      await expect(state).toHaveAttribute("data-status", "conflict");
      await expect(state).toHaveAttribute("data-model", edited);
      expect(await lines(page).allTextContents()).toEqual(edited.split("\n"));
      await expect(state).toHaveAttribute("data-saved", "agent-" + saved);
      await expect(state).toHaveAttribute("data-revision", revision);
    }
  });
}

for (const cluster of ["😀", "👨‍👩‍👧‍👦", "👍🏽", "e\u0301", "\r\n"]) {
  test(
    "a reread snaps the caret to the edge of " + JSON.stringify(cluster),
    async ({ page }) => {
      await start(page, "plain&rewrite=" + encodeURIComponent(cluster + "xyz"));
      await page.keyboard.type("a");
      await checkFile(page, "a" + original);
      await page.locator("#format").dispatchEvent("click");
      await checkFile(page, cluster + "xyz");
      await page.keyboard.type("bc");
      await page.keyboard.press("Backspace");
      const expected = cluster === "\r\n" ? "b\r\nxyz" : cluster + "bxyz";
      await checkFile(page, expected);
    },
  );
}

test("typing in a saved file preserves the untouched row and saves every key", async ({
  page,
}) => {
  await start(page, "plain");
  await page.keyboard.type("a");
  await checkFile(page, "a" + original);
  const untouched = await lines(page).last().elementHandle();
  await page.keyboard.type("bcdef");
  await checkFile(page, "abcdef" + original);
  expect(await untouched.evaluate((row) => row.isConnected)).toBe(true);
});

test("a failed incremental redraw leaves the full file render available", async ({
  page,
}) => {
  await start(page, "plain");
  await page.keyboard.type("a");
  await checkFile(page, "a" + original);
  await lines(page)
    .first()
    .evaluate((row) => {
      Object.defineProperty(row, "replaceChildren", {
        configurable: true,
        value() {
          Reflect.deleteProperty(row, "replaceChildren");
          throw new Error("failed incremental paint");
        },
      });
    });
  const failure = page.waitForEvent("console", (message) =>
    message.text().includes("failed incremental paint"),
  );
  await page.keyboard.type("b");
  await failure;
  await checkFile(page, "ab" + original);
});

test("an early edit resumes colouring rows below an interrupted cold pass", async ({
  page,
}) => {
  await start(page, "cold&long");
  const last = lines(page).last();
  await expect(last).toHaveText("const value2999 = 2999;");
  const text = (await lines(page).allTextContents()).join("\n");
  await page.keyboard.type("a");
  await expect(page.locator("#test-state")).toHaveAttribute(
    "data-saved",
    "a" + text,
  );
  await expect(last.locator("span[style]")).toHaveCount(0);
  await page.evaluate(() => {
    // Hold only the second slice. The edit cancels this job and must
    // schedule its own continuation even if its first line settles.
    let firstJob: number | undefined;
    function interrupt(
      event: MessageEvent<{ type: string; jobId: number } | null>,
    ) {
      if (event.data?.type !== "tokenize") return;
      if (firstJob === undefined) {
        firstJob = event.data.jobId;
        return;
      }
      if (event.data.jobId !== firstJob) return;
      event.stopImmediatePropagation();
      window.removeEventListener("message", interrupt, true);
      document.documentElement.dataset.sweepPaused = "true";
    }
    window.addEventListener("message", interrupt, true);
    window.dispatchEvent(new Event("release-grammar"));
  });
  await expect(page.locator("html")).toHaveAttribute(
    "data-sweep-paused",
    "true",
  );
  await expect(
    lines(page).first().locator("span[style]").first(),
  ).toBeAttached();
  await expect(last.locator("span[style]")).toHaveCount(0);
  await page.keyboard.type("b");
  await expect(last.locator("span[style]").first()).toBeAttached();
  await page.keyboard.type("c");
  await checkFile(page, "abc" + text);
});

async function releaseOverInteraction(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        function observed(event: MessageEvent<{ type: string } | null>) {
          if (event.data?.type !== "tokenize") return;
          window.removeEventListener("message", observed);
          requestAnimationFrame(() => resolve());
        }
        window.addEventListener("message", observed);
        window.dispatchEvent(new Event("release-grammar"));
      }),
  );
}

test("cold colours preserve both Find ranges after focus leaves the editor", async ({
  page,
}) => {
  await start(page, "cold");
  await page.keyboard.type("a");
  await checkFile(page, "a" + original);
  await page.locator("#find").click();
  const ranges = () =>
    page.evaluate(() =>
      [...CSS.highlights]
        .filter(([name]) => name.startsWith("traycer-find-"))
        .flatMap(([, highlight]) =>
          [...highlight].map((range) =>
            range instanceof Range ? range.toString() : "",
          ),
        ),
    );
  await expect.poll(ranges).toEqual(["const", "const"]);
  await releaseOverInteraction(page);
  expect(await ranges()).toEqual(["const", "const"]);
  await page.locator("#find").click();
  await expect.poll(ranges).toEqual([]);
  await expect(
    lines(page).last().locator("span[style]").first(),
  ).toBeAttached();
  await checkFile(page, "a" + original);
});

async function firstWordBox(page: Page) {
  return lines(page)
    .first()
    .evaluate((row) => {
      const text = document
        .createTreeWalker(row, NodeFilter.SHOW_TEXT)
        .nextNode();
      if (!text) throw new Error("No text to drag over");
      const range = new Range();
      range.setStart(text, 7);
      range.setEnd(text, 12);
      const { left, right, top, height } = range.getBoundingClientRect();
      return { left, right, y: top + height / 2 };
    });
}

for (const mode of ["drag", "composition"]) {
  test(
    "cold colours reach the untouched row after " + mode,
    async ({ page, context }) => {
      await start(page, "cold");
      await page.keyboard.type("a");
      await checkFile(page, "a" + original);
      const last = lines(page).last().locator("span[style]");
      await expect(last).toHaveCount(0);
      const cdp = await context.newCDPSession(page);
      if (mode === "composition") {
        await cdp.send("Input.imeSetComposition", {
          text: "日",
          selectionStart: 1,
          selectionEnd: 1,
        });
      } else {
        const box = await firstWordBox(page);
        await page.mouse.move(box.left, box.y);
        await page.mouse.down();
        await page.mouse.move(box.right, box.y, { steps: 5 });
      }
      await releaseOverInteraction(page);
      if (mode === "composition")
        await cdp.send("Input.insertText", { text: "日" });
      else await page.mouse.up();
      await page.keyboard.type("bc");
      await checkFile(
        page,
        mode === "composition"
          ? "a日bc" + original
          : "a" + original.replace("first", "bc"),
      );
      await expect(last.first()).toBeAttached();
    },
  );
}

for (const finish of ["drop", "lost dragend"]) {
  test(
    "cold colours resume when dragging selected text ends with " + finish,
    async ({ page }) => {
      await start(page, "cold");
      await page.keyboard.type("a");
      await checkFile(page, "a" + original);
      const { left, right, y } = await firstWordBox(page);
      const middle = (left + right) / 2;
      await page.mouse.dblclick(middle, y);
      await expect(
        page.locator("diffs-container [data-selection-range]").first(),
      ).toBeAttached();
      const events = await page.evaluateHandle(() => {
        const recorded: string[] = [];
        for (const type of [
          "dragstart",
          "pointercancel",
          "pointerup",
          "dragend",
        ]) {
          document.addEventListener(type, () => recorded.push(type), true);
        }
        window.addEventListener("blur", () => recorded.push("blur"), {
          once: true,
        });
        return recorded;
      });
      await page.mouse.move(middle, y);
      await page.mouse.down();
      await page.mouse.move(right + 50, y, { steps: 8 });
      const source = await lines(page)
        .first()
        .evaluateHandle((row) =>
          document.createTreeWalker(row, NodeFilter.SHOW_TEXT).nextNode(),
        );
      await page.evaluate((loseEnd) => {
        // Moving focus to another frame blurs this window during the drag.
        const frame = document.createElement("iframe");
        document.body.append(frame);
        frame.contentWindow?.focus();
        if (loseEnd)
          window.addEventListener(
            "dragend",
            (event) => event.stopPropagation(),
            { capture: true, once: true },
          );
      }, finish === "lost dragend");
      await releaseOverInteraction(page);
      await expect(lines(page).last().locator("span[style]")).toHaveCount(0);
      expect(await source.evaluate((node) => node?.isConnected)).toBe(true);
      expect(await events.jsonValue()).toEqual([
        "dragstart",
        "pointercancel",
        "blur",
      ]);
      await page.mouse.up();
      if (finish === "lost dragend") {
        await page.mouse.move(1, 1);
        await page.mouse.down();
        await expect(
          lines(page).last().locator("span[style]").first(),
        ).toBeAttached();
        await page.mouse.up();
      } else {
        await expect
          .poll(() => events.jsonValue())
          .toEqual(["dragstart", "pointercancel", "blur", "dragend"]);
      }
      await expect(
        lines(page).last().locator("span[style]").first(),
      ).toBeAttached();
      await checkFile(page, "a" + original);
    },
  );
}
for (const end of ["blur", "return"]) {
  test(
    "cold colours recover after a selection drag with " + end,
    async ({ page }) => {
      await start(page, "cold");
      await page.keyboard.type("a");
      await checkFile(page, "a" + original);
      const { left, right, y } = await firstWordBox(page);
      await page.mouse.move(left, y);
      await page.mouse.down();
      await page.mouse.move(right, y, { steps: 5 });
      const last = lines(page).last().locator("span[style]");
      await releaseOverInteraction(page);
      await expect(last).toHaveCount(0);
      if (end === "blur") {
        await page.evaluate(() => window.dispatchEvent(new Event("blur")));
        await expect(last.first()).toBeAttached();
        await page.mouse.up();
        await checkFile(page, "a" + original);
      } else {
        await page.mouse.move(-10, y);
        await page.mouse.move(right, y);
        await expect(last).toHaveCount(0);
        await page.mouse.up();
        await page.keyboard.type("bc");
        await checkFile(page, "a" + original.replace("first", "bc"));
        await expect(last.first()).toBeAttached();
      }
    },
  );
}

async function overlappingComposition(page: Page) {
  await start(page, "plain");
  await nextFrames(page, 3);
  const cdp = await page.context().newCDPSession(page);
  const compose = (text: string) =>
    cdp.send("Input.imeSetComposition", {
      text,
      selectionStart: text.length,
      selectionEnd: text.length,
    });
  await compose("日本");
  // Let the first edit's deferred focus finish inside the next preedit.
  const resume = await holdFrames(page);
  await cdp.send("Input.insertText", { text: "日本" });
  await compose("g");
  await resume.evaluate((play) => play());
  await nextFrames(page, 3);
  await compose("ご");
  await nextFrames(page, 2);
  return { cdp, compose };
}

test("delayed focus keeps the second composition at its insertion point", async ({
  page,
}) => {
  const { cdp, compose } = await overlappingComposition(page);
  await compose("語");
  await cdp.send("Input.insertText", { text: "語" });
  await checkFile(page, "日本語" + original);
});

test("Escape cancels the second composition and releases the caret", async ({
  page,
}) => {
  const { compose } = await overlappingComposition(page);
  await page.keyboard.press("Escape");
  // CDP has no candidate panel to cancel the preedit on Escape.
  await compose("");
  await page.keyboard.type("a");
  await checkFile(page, "日本a" + original);
});

test("leaving during composition lets the next click place the caret", async ({
  page,
}) => {
  await overlappingComposition(page);
  await page.locator("#find").focus();
  await expect(page.locator("#find")).toBeFocused();
  await lines(page)
    .last()
    .click({ position: { x: 1, y: 8 } });
  await nextFrames(page, 3);
  await page.keyboard.type("x");
  await checkFile(page, "日本ご" + first + "\nx" + second);
});

test("clicking after focus places the caret on the clicked line", async ({
  page,
}) => {
  await start(page, "plain");
  await lines(page)
    .last()
    .click({ position: { x: 1, y: 8 } });
  await nextFrames(page, 3);
  await page.keyboard.type("x");
  await checkFile(page, first + "\nx" + second);
});

for (const commit of [false, true]) {
  test(
    "clicks after a wrap redraw place the caret " +
      (commit ? "with a later insert" : "without a composition end"),
    async ({ page }) => {
      await start(page, "plain");
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", {
        text: "あ",
        selectionStart: 1,
        selectionEnd: 1,
      });
      await nextFrames(page, 2);
      // Replace the rows without moving focus. Chromium drops the preedit.
      await page.locator("#wrap").dispatchEvent("click");
      await nextFrames(page, 4);
      if (commit) await cdp.send("Input.insertText", { text: "あ" });
      const prefix = (commit ? "あ" : "") + first + "\n";
      await lines(page)
        .last()
        .click({ position: { x: 1, y: 8 } });
      await nextFrames(page, 4);
      await page.keyboard.type("x");
      await checkFile(page, prefix + "x" + second);
      await page.keyboard.press("ArrowRight");
      await lines(page)
        .last()
        .click({ position: { x: 1, y: 8 } });
      await nextFrames(page, 4);
      await page.keyboard.type("z");
      await checkFile(page, prefix + "zx" + second);
    },
  );
}

test("an ordinary key after a dropped composition end unlocks the next click", async ({
  page,
}) => {
  await start(page, "plain");
  await nextFrames(page, 4);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", {
    text: "あ",
    selectionStart: 1,
    selectionEnd: 1,
  });
  await nextFrames(page, 2);
  await lines(page)
    .last()
    .click({ position: { x: 1, y: 8 } });
  await nextFrames(page, 4);
  await page.keyboard.type("x");
  await nextFrames(page, 4);
  // The first click can be consumed by the input method. The next one must work.
  await page.keyboard.press("ArrowRight");
  await lines(page)
    .last()
    .click({ position: { x: 1, y: 8 } });
  await nextFrames(page, 4);
  await page.keyboard.type("z");
  await expect(lines(page).last()).toHaveText(/^zx?const second = 2;$/);
  await expect(page.locator("#test-state")).toHaveAttribute(
    "data-saved",
    /\nzx?const second = 2;$/,
  );
});

for (const data of ["", "あ"]) {
  test(
    "a late composition end after Wrap " +
      (data ? "replaces the selection once" : "leaves the selection intact"),
    async ({ page }) => {
      await start(page, "plain");
      await page.keyboard.press("Shift+End");
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.imeSetComposition", {
        text: "あ",
        selectionStart: 1,
        selectionEnd: 1,
      });
      await nextFrames(page, 2);
      const editable = await page
        .locator("diffs-container [data-content]")
        .elementHandle();
      await page.locator("#wrap").dispatchEvent("click");
      await nextFrames(page, 4);
      // Chromium drops the end here. Other input methods can still deliver it.
      await editable.evaluate(
        (el, text) =>
          el.dispatchEvent(
            new CompositionEvent("compositionend", {
              data: text,
              bubbles: true,
            }),
          ),
        data,
      );
      if (data) {
        await checkFile(page, data + "\n" + second);
      } else {
        const state = page.locator("#test-state");
        await expect(state).toHaveAttribute("data-model", original);
        await expect(lines(page)).toHaveText([first, second]);
        await expect(state).toHaveAttribute("data-status", "clean");
        await expect(state).toHaveAttribute("data-saved", "");
      }
    },
  );
}
