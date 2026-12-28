import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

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
    .toEqual(content.split("\n"));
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
      if (mode === "cold") {
        for (const key of "def") {
          await nextFrames(page, 2);
          await page.keyboard.type(key);
        }
      }
      const edited = (mode === "cold" ? "abcdef" : "abc") + original;
      await checkFile(page, edited);
      if (mode === "missing") {
        await page.keyboard.press("ControlOrMeta+z");
        await checkFile(page, original);
        await page.keyboard.press("ControlOrMeta+Shift+z");
        await checkFile(page, edited);
      }
      if (mode === "cold")
        await expect(
          lines(page).first().locator("span[style]").first(),
        ).toBeAttached();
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
