import { expect, test, type CDPSession, type Page } from "@playwright/test";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// What a phone's keyboard does around chips and lists, in the message box, an
// artifact and a comment. A leading buffer image interferes with Backspace
// and wrapping. Chrome can also insert an extra break on Enter before a chip.
// This is Chrome with an Android phone's identity and key events, not a phone.

declare global {
  interface Window {
    __writeEditor?: (content: JsonContent, at: number) => void;
  }
}

const SURFACES = ["message", "artifact", "comment"] as const;
type Surface = (typeof SURFACES)[number];

test.use({
  userAgent:
    "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36",
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
});

const text = (words: string): JsonContent => ({ type: "text", text: words });
const paragraph = (...content: JsonContent[]): JsonContent => ({
  type: "paragraph",
  content,
});

function chip(surface: Surface, label: string): JsonContent {
  return {
    type: "mention",
    attrs:
      surface === "comment"
        ? { id: "user-1", label }
        : {
            contextType: "file",
            id: "file-1",
            path: label,
            pathKind: "file",
            relPath: label,
            absolutePath: `/project/${label}`,
            workspacePath: "/project",
            label,
            description: "",
          },
  };
}

/** Opens the editor with these blocks, focused, with the cursor at `at`. */
async function open(
  page: Page,
  surface: Surface,
  blocks: readonly JsonContent[],
  at: number,
): Promise<CDPSession> {
  await page.goto(`${fixture("editor-keys")}?surface=${surface}`);
  await page.locator('[contenteditable="true"]').waitFor();
  await page.evaluate(
    ({ content, cursor }) => {
      window.__writeEditor?.({ type: "doc", content }, cursor);
    },
    { content: [...blocks], cursor: at },
  );
  await nextFrames(page, 3);
  return page.context().newCDPSession(page);
}

/** As Android's keyboard deletes: the page sees key 229, and Chrome deletes. */
async function phoneBackspace(page: Page, cdp: CDPSession): Promise<void> {
  const key = { windowsVirtualKeyCode: 229, key: "Unidentified", code: "" };
  await cdp.send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    ...key,
    commands: ["deleteBackward"],
  });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", ...key });
  await nextFrames(page, 3);
}

for (const surface of SURFACES) {
  test(`${surface}: Backspace at the start of a list item takes it out of the list`, async ({
    page,
  }) => {
    const item = (words: string): JsonContent => ({
      type: "listItem",
      content: [paragraph(text(words))],
    });
    const list = { type: "bulletList", content: [item("one"), item("two")] };
    const cdp = await open(page, surface, [list], 10);
    await phoneBackspace(page, cdp);
    await expect(page.locator("li")).toHaveText(["one"]);
    await expect(page.locator('[contenteditable="true"]')).toContainText("two");
  });

  test(`${surface}: Enter right before a chip starts one new line`, async ({
    page,
  }) => {
    const line = paragraph(text("one"), chip(surface, "a.ts"));
    await open(page, surface, [line], 4);
    await page.keyboard.press("Enter");
    const lines = page.locator('[contenteditable="true"] p');
    await expect(lines).toHaveText(["one", /a\.ts/]);
    await expect(
      lines.last().locator("br:not(.ProseMirror-trailingBreak)"),
    ).toHaveCount(0);
  });
}

test("message: a paused Android word stays once before the slash chip on Enter", async ({
  page,
}) => {
  await page.clock.install();
  const skill = {
    type: "slashCommand",
    attrs: { commandName: "traycer-implement", kind: "skill", trigger: "/" },
  };
  const cdp = await open(page, "message", [paragraph(skill, text(" -3"))], 1);
  for (const word of ["O", "On", "One"]) {
    await cdp.send("Input.imeSetComposition", {
      text: word,
      selectionStart: word.length,
      selectionEnd: word.length,
    });
  }
  // LatinIME still owns the word after ProseMirror's Android idle timeout.
  // Committing it should replace that range, then Enter splits the paragraph.
  await page.clock.fastForward(5100);
  await cdp.send("Input.insertText", { text: "One" });
  await page.keyboard.press("Enter");
  const lines = page.locator('[contenteditable="true"] p');
  await expect(lines).toHaveText(["One", /\/traycer-implement\s*-3/]);
  await page.keyboard.insertText("X");
  await expect(lines.last()).toHaveText(/^X\s*\/traycer-implement\s*-3$/);
});

test("message: Backspace at the start of a line keeps its file chip", async ({
  page,
}) => {
  const blocks = [paragraph(), paragraph(chip("message", "a.ts"))];
  const cdp = await open(page, "message", blocks, 3);
  const lines = page.locator('[contenteditable="true"] p');
  await expect(lines).toHaveCount(2);
  await phoneBackspace(page, cdp);
  await expect(lines).toHaveCount(1);
  await expect(lines.locator("[data-node-view-wrapper]")).toHaveText("a.ts");
});

test("message: a file chip wider than the box stands on the first line", async ({
  page,
}) => {
  const name = "a-very-long-name-that-is-wider-than-the-line-of-a-phone.ts";
  await open(page, "message", [paragraph(chip("message", name))], 2);
  const line = page.locator('[contenteditable="true"] p');
  const { y } = await boxOf(line);
  const drawn = await boxOf(line.locator("[data-node-view-wrapper]"));
  expect(drawn.y - y).toBeLessThan(drawn.height / 2);
});
