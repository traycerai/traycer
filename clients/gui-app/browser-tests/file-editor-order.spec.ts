import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, fixture, holdFrames, nextFrames } from "./support/fixtures.ts";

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
  await page.keyboard.press("ControlOrMeta+z");
  // The editor groups adjacent inserts. Replay must keep their order.
  await checkFile(page, original);
  await page.keyboard.press("ControlOrMeta+Shift+z");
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
  await page.locator("#wrap").focus();
  await expect(page.locator("#wrap")).toBeFocused();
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
      if (commit) {
        await cdp.send("Input.insertText", { text: "あ" });
      } else {
        // Check the redraw itself released composition, before any click or key.
        await page.locator("#format").dispatchEvent("click");
        await expect(page.locator("#test-state")).toHaveAttribute(
          "data-model",
          "agent-" + original,
        );
      }
      const prefix = (commit ? "あ" : "agent-") + first + "\n";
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

async function startWithoutEnd(page: Page) {
  await page.evaluate(() => {
    window.addEventListener(
      "compositionend",
      (event) => event.stopImmediatePropagation(),
      { capture: true, once: true },
    );
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", {
    text: "あ",
    selectionStart: 1,
    selectionEnd: 1,
  });
  await expect(lines(page).first()).toHaveText("あ" + first);
  return cdp;
}

test("a click after a dropped composition end places the next key", async ({
  page,
}) => {
  await start(page, "plain");
  const caret = page.locator("diffs-container [data-caret]");
  const caretIsOn = (line: Locator) =>
    expect
      .poll(async () => {
        const [at, row] = [await caret.boundingBox(), await boxOf(line)];
        if (at === null) return false;
        const middle = at.y + at.height / 2;
        return middle > row.y && middle < row.y + row.height;
      })
      .toBe(true);
  await caretIsOn(lines(page).first());
  await startWithoutEnd(page);
  await lines(page)
    .last()
    .click({ position: { x: 1, y: 8 } });
  // The editor paints its own caret once it has taken the click.
  await caretIsOn(lines(page).last());
  await page.keyboard.type("x");
  // Swallowing a real commit can leave Chromium's preedit on the first row.
  // Check the clicked row and the complete document the editor saves.
  await expect(lines(page).last()).toHaveText("x" + second);
  const state = page.locator("#test-state");
  await expect(state).toHaveAttribute("data-model", first + "\nx" + second);
  await expect(state).toHaveAttribute("data-saved", first + "\nx" + second);
  await expect(state).toHaveAttribute("data-status", "clean");
});

async function cancelWithoutEnd(page: Page) {
  const cdp = await startWithoutEnd(page);
  await cdp.send("Input.imeSetComposition", {
    text: "",
    selectionStart: 0,
    selectionEnd: 0,
  });
}

test("a slow click after a lost composition end and ArrowRight places the next key", async ({
  page,
}) => {
  await start(page, "plain");
  await nextFrames(page, 3);
  await cancelWithoutEnd(page);
  await page.keyboard.press("ArrowRight");
  await nextFrames(page, 3);
  const row = lines(page).last();
  const box = await boxOf(row);
  await page.mouse.move(box.x + 1, box.y + 8);
  // A quick click can deliver selectionchange after pointerup resets the guard.
  await row.evaluate((line) => {
    document.addEventListener("selectionchange", function observe() {
      const root = line.getRootNode();
      if (!(root instanceof ShadowRoot)) return;
      const range = document.getSelection()?.getComposedRanges({
        shadowRoots: [root],
      })[0];
      if (!range || !line.contains(range.startContainer)) return;
      line.setAttribute("data-selection-seen", "true");
      document.removeEventListener("selectionchange", observe);
    });
  });
  await page.mouse.down();
  await expect(row).toHaveAttribute("data-selection-seen", "true");
  await page.mouse.up();
  await page.keyboard.type("x");
  await checkFile(page, first + "\nx" + second);
});

test("typing after a lost composition end allows a clean disk reread", async ({
  page,
}) => {
  await start(page, "plain");
  await cancelWithoutEnd(page);
  await page.keyboard.type("x");
  await checkFile(page, "x" + original);
  await page.locator("#format").dispatchEvent("click");
  await checkFile(page, "agent-x" + original);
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
        await page.keyboard.type("x");
        await checkFile(page, "x\n" + second);
      }
    },
  );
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
        // Full-file views pick up deferred tokens on the next redraw.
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

test("a late report of the editor's own caret keeps a newer selection", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let held = 0;
    const hold = (event: Event): void => {
      held += 1;
      event.stopImmediatePropagation();
    };
    window.addEventListener("selectionchange", hold, true);
    window.addEventListener("deliver-held", () => {
      window.removeEventListener("selectionchange", hold, true);
      document.documentElement.dataset.heldReports = String(held);
      document.dispatchEvent(new Event("selectionchange"));
    });
  });
  await start(page, "plain");
  await page.keyboard.press("Shift+End");
  // The editor ignores reports for two frames after it places the caret.
  await nextFrames(page, 4);
  await page.evaluate(() => window.dispatchEvent(new Event("deliver-held")));
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-held-reports",
    "0",
  );
  await page.keyboard.type("abc");
  await checkFile(page, "abc\n" + second);
});

test("a click on the caret's own place drops the selection before the next key", async ({
  page,
}) => {
  await start(page, "plain");
  await nextFrames(page, 4);
  await page.keyboard.press("Shift+End");
  await nextFrames(page, 4);
  await lines(page)
    .first()
    .click({ position: { x: 1, y: 8 } });
  await page.keyboard.type("abc");
  await checkFile(page, "abc" + original);
});

test("a right click on the caret's own place keeps the selection", async ({
  page,
}) => {
  await start(page, "plain");
  await nextFrames(page, 4);
  await page.keyboard.press("Shift+End");
  await nextFrames(page, 4);
  await lines(page)
    .first()
    .click({ button: "right", position: { x: 1, y: 8 } });
  await page.keyboard.type("abc");
  await checkFile(page, "abc\n" + second);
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

for (const [firstBreak, secondBreak] of [
  ["\n", "\r\n"],
  ["\r\n", "\n"],
]) {
  test(`typing and undo preserve mixed line endings starting with ${firstBreak === "\n" ? "LF" : "CRLF"}`, async ({
    page,
  }) => {
    const initial = first + firstBreak + second + secondBreak + "tail";
    await start(page, "plain&initial=" + encodeURIComponent(initial));
    await page.keyboard.type("x");
    await checkFile(page, "x" + initial);
    await page.keyboard.press("ControlOrMeta+z");
    await checkFile(page, initial);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await checkFile(page, "x" + initial);
    await page.locator("#format").dispatchEvent("click");
    await checkFile(page, "agent-x" + initial);
    await page.keyboard.type("y");
    await checkFile(page, "agent-xy" + initial);
  });
}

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
  { revert: false, undo: false, failures: "cache" as const },
]) {
  test(`failed reread (${failures} paint failures) keeps the original ${undo ? "undo" : "caret"} and revision when disk ${revert ? "reverts" : "stays changed"}`, async ({
    page,
  }) => {
    await start(page, failures === "cache" ? "interrupt-cache" : "plain");
    const state = page.locator("#test-state");
    const saved = "a" + original;
    await page.keyboard.type("a");
    await checkFile(page, saved);
    const revision = await state.getAttribute("data-revision");
    if (!revision) throw new Error("Missing saved revision");
    if (failures === "cache") {
      await expect(
        lines(page).first().locator("span[style]").first(),
      ).toBeAttached();
    } else {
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
    }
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
