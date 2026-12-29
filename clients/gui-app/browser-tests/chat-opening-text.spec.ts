import type { JsonContent } from "@traycer/protocol/common/registry";
import { installFrameReader } from "./support/painted-frames";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  centreOf,
  fixture,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures";
import {
  DEVICES,
  expectControlsStay,
  expectNoBlankFrame,
  expectTextStays,
  fontsLoaded,
  framesOfOpening,
  SAME_PLACE_PX,
  TILE,
  WATCHED_FRAMES,
} from "./support/opening-frames";

/**
 * A chat can be on screen while its host still asks the cloud whether the
 * reader may open it. What is drawn then is the finished picture: the answer
 * changes nothing in it, and a control pressed before it does its work with it.
 *
 * `courier-old-chat-eye.tsx` is the real chat tile over a host that sends the
 * rows a page at a time, and the chat ahead of its answer.
 */

const CHATS = [
  { chat: "in Detailed", query: "&detailed&history=unfolded" },
  { chat: "in Focused", query: "&history=new" },
  {
    chat: "in Focused, with its old part folded",
    query: "&history=folded&long=1",
  },
  { chat: "with a todo list and used context", query: "&history=new&todo=1" },
  { chat: "of a thread", query: "&history=new&thread=1" },
  { chat: "in a task just opened", query: "&history=new&shell" },
] as const;

/** Opens the tile on a chat whose host has sent nothing yet. */
async function openTile(page: Page, query: string): Promise<void> {
  const rows = query.includes("&resumeNotices")
    ? "uneven=116&held&ahead=126"
    : "uneven=60&held&ahead=24";
  await page.goto(`${fixture("courier-old-chat-eye")}?${rows}${query}`);
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  await expect(page.getByTestId("chat-tile")).toBeAttached();
  await fontsLoaded(page);
}

const sendText = (page: Page): Promise<void> =>
  page.evaluate(() => window.__eyeProbe?.sendText());

/** {@link openTile}, with the chat on screen and no answer yet. */
async function openOnText(page: Page, query: string): Promise<void> {
  await openTile(page, query);
  await sendText(page);
  await expect(page.getByTestId("composer-editor")).toBeVisible();
  await nextFrames(page, WATCHED_FRAMES);
}

/** The host's yes, and the frames in which the chat takes it. */
async function answer(page: Page): Promise<void> {
  await page.evaluate(() => window.__eyeProbe?.answer());
  await nextFrames(page, 2 * WATCHED_FRAMES);
}

test("resuming the index keeps the last reply after a Traycer notice still in every frame", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 777 });
  await openTile(page, "&detailed&history=unfolded&resumeNotices");
  const frames = await framesOfOpening(page, TILE, async () => {
    await sendText(page);
    await expect(
      page.getByRole("button", {
        name: /From Traycer The reader did not see reply 115/,
      }),
    ).toBeInViewport();
    await expect(
      page.getByText("The final reply after the notice."),
    ).toBeInViewport();
    await nextFrames(page, WATCHED_FRAMES);
    await answer(page);
    await page.evaluate(() => window.__eyeProbe?.finishResume());
    await nextFrames(page, WATCHED_FRAMES);
    await page.evaluate(() => window.__eyeProbe?.finishResume());
    await nextFrames(page, WATCHED_FRAMES);
  });
  expectNoBlankFrame(frames);
  const seen = frames.filter((frame) => frame.seen);
  expect(seen[0].inView).toContain("assistant:message-new-reply-turn");
  expect
    .soft(await page.evaluate(() => window.__eyeProbe?.resumeCounts()))
    .toEqual({
      snapshots: 1,
      resnapshots: 0,
      resumed: 1,
    });
  expectTextStays(frames);
});

/** Scrolls the rows by `deltaY`, and waits for those that come into view. */
async function scrollRows(page: Page, deltaY: number): Promise<void> {
  const { x, y } = await centreOf(page.locator(TILE));
  await page.mouse.move(x, y);
  await wheelsDelivered(page, [{ deltaX: 0, deltaY }], 0);
  await expect(
    page.locator(TILE).getByTestId("chat-transcript-placeholder-row"),
  ).toHaveCount(0);
  await nextFrames(page, 2 * WATCHED_FRAMES);
}

const inTile = (page: Page, name: string | RegExp): Locator =>
  page.getByTestId("chat-tile").getByRole("button", { name }).last();

const modelPicker = (page: Page): Locator =>
  page.getByRole("dialog", { name: /^(Select model|Model)$/ });

const PRESSES: readonly {
  readonly presses: string;
  readonly query: string;
  readonly control: (page: Page) => Locator;
  readonly opens: (page: Page) => Locator;
}[] = [
  {
    presses: "the model",
    query: CHATS[0].query,
    control: (page) => inTile(page, "Sonnet"),
    opens: modelPicker,
  },
  {
    presses: "the permissions",
    query: CHATS[0].query,
    control: (page) => inTile(page, /Supervised/),
    opens: (page) =>
      page
        .getByRole("menu", { name: /Supervised/ })
        .or(page.getByRole("dialog", { name: "Permissions", exact: true })),
  },
  {
    presses: "the computer",
    query: CHATS[0].query,
    control: (page) => inTile(page, /^Host:/),
    opens: (page) => page.getByTestId("settings-host-switcher-list"),
  },
  {
    presses: "the folder",
    query: CHATS[0].query,
    control: (page) => page.getByTestId("workspace-summary-trigger"),
    // The read-only hover preview is also a dialog while the press is held.
    opens: (page) => page.getByTestId("workspace-rows-popover"),
  },
  {
    presses: "Fork",
    query: CHATS[0].query,
    control: (page) => inTile(page, "Fork conversation"),
    opens: (page) => page.getByRole("dialog", { name: "Fork bot" }),
  },
];

async function watchLastReply(page: Page) {
  await installFrameReader(page);
  return page.evaluateHandle(() => {
    const frames = new Map<
      number,
      { top: number; overlap: number; withEditor: boolean } | null
    >();
    const stop = window.__inEveryFrame((frame) => {
      const reply = document.querySelector(
        '[data-row-key="assistant:message-new-reply-turn"]',
      );
      const editor = document.querySelector('[data-testid="composer-editor"]');
      const box = editor?.closest("[data-composer-shell]") ?? editor;
      if (
        !reply?.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        })
      ) {
        frames.set(frame, null);
        return;
      }
      // The retry row changes the top of the pane. Measure against the window.
      const { top, bottom } = reply.getBoundingClientRect();
      frames.set(frame, {
        top,
        withEditor: editor !== null,
        overlap: bottom - (box?.getBoundingClientRect().top ?? innerHeight),
      });
    });
    return () => {
      stop();
      const values = [...frames.values()];
      return values.slice(values.findIndex((value) => value !== null));
    };
  });
}

const reviewDraft =
  "Can you review the last change to the notes, and let me know if it is ready to send to everyone? Thanks!";
const multilineDraft = Array.from(
  { length: 8 },
  (_, index) => `${index + 1}. ${reviewDraft}`,
).join("\n");

function bulletList(count: number): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "bulletList",
        content: Array.from({ length: count }, (_, index) => ({
          type: "listItem",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: `Review the output for step ${index + 1}`,
                },
              ],
            },
          ],
        })),
      },
    ],
  };
}
const listDraft = bulletList(5);
const longListDraft = bulletList(10);
function chipDraft(
  chip: JsonContent,
  before: string,
  after: string,
): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: before },
          chip,
          { type: "text", text: after },
        ],
      },
    ],
  };
}
const pictureDraft = chipDraft(
  {
    type: "imageAttachment",
    attrs: {
      id: "screenshot",
      fileName: "screen.png",
      mimeType: "image/png",
      size: 68,
      b64content:
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    },
  },
  "See ",
  " Review this screenshot",
);
const mentionDraft = chipDraft(
  {
    type: "mention",
    attrs: {
      contextType: "file",
      id: "app.ts",
      path: "app.ts",
      relPath: "app.ts",
      pathKind: "file",
    },
  },
  "Please check the latest file ",
  " for me now.",
);
const fileDraft = chipDraft(
  {
    type: "fileAttachment",
    attrs: {
      id: "notes",
      fileName: "notes.pdf",
      hash: "ab".repeat(32),
      mediaType: "application/pdf",
      size: 48213,
    },
  },
  "Please check the latest file ",
  " for me.",
);
// The composer stores pasted headings as bold paragraphs.
const blocksDraft: JsonContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Output", marks: [{ type: "bold" }] }],
    },
    {
      type: "blockquote",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "See the example" },
            { type: "hardBreak" },
            { type: "text", text: "below" },
          ],
        },
      ],
    },
    { type: "paragraph" },
    { type: "codeBlock", content: [{ type: "text", text: "first\nsecond" }] },
    {
      type: "paragraph",
      content: [{ type: "text", text: "Check this output" }],
    },
  ],
};
async function expectRestoredDraft(
  page: Page,
  editor: Locator,
  draft: string | JsonContent,
  unsupported: boolean,
) {
  if (typeof draft === "string")
    await expect(editor).toHaveText(draft, { useInnerText: true });
  else if (draft === listDraft || draft === longListDraft)
    await expect(editor.locator("li")).toHaveCount(
      draft === listDraft ? 5 : 10,
    );
  else if (draft === pictureDraft) {
    await expect(
      page.locator("[data-composer-attachment-strip]"),
    ).toBeVisible();
    await expect(
      page.getByTestId("composer-image-unsupported-message"),
    ).toHaveCount(unsupported ? 1 : 0);
  } else if (draft === blocksDraft) {
    await expect(editor.locator("strong")).toHaveText("Output");
    await expect(editor.locator("blockquote br")).toHaveCount(1);
    await expect(editor.locator("pre")).toHaveText("first\nsecond");
  } else
    await expect(editor).toContainText(
      draft === fileDraft ? "notes.pdf" : "app.ts",
    );
}

for (const { title, width, draft, timing } of [
  {
    title: "a saved draft",
    width: 1280,
    draft: "Review the notes at https://example.test/notes",
    timing: "reconnecting",
  },
  {
    title: "a draft wrapping on a narrow phone",
    width: 360,
    draft: reviewDraft,
    timing: "saved",
  },
  {
    title: "several paragraphs on a phone",
    width: 412,
    draft: multilineDraft,
    timing: "saved",
  },
  {
    title: "several paragraphs on desktop",
    width: 1280,
    draft: multilineDraft,
    timing: "saved",
  },
  {
    title: "a draft arriving with the editor",
    width: 412,
    draft: multilineDraft,
    timing: "late",
  },
  { title: "a list on a phone", width: 412, draft: listDraft, timing: "saved" },
  {
    title: "a list on desktop",
    width: 1280,
    draft: listDraft,
    timing: "saved",
  },
  {
    title: "a long list on desktop",
    width: 1280,
    draft: longListDraft,
    timing: "saved",
  },
  {
    title: "a picture on a phone",
    width: 360,
    draft: pictureDraft,
    timing: "saved",
  },
  {
    title: "a picture on a model without image input",
    width: 360,
    draft: pictureDraft,
    timing: "unsupported",
  },
  {
    title: "a file mention on a phone",
    width: 360,
    draft: mentionDraft,
    timing: "saved",
  },
  {
    title: "a file attachment on a phone",
    width: 360,
    draft: fileDraft,
    timing: "saved",
  },
  {
    title: "a quote and code on desktop",
    width: 1280,
    draft: blocksDraft,
    timing: "saved",
  },
  { title: "a set-aside notice", width: 1280, draft: "", timing: "refused" },
]) {
  test.describe(title, () => {
    test.use({ viewport: { width, height: 860 }, hasTouch: width < 768 });
    test("the last reply stays above the message area when the computer replaces a published copy", async ({
      page,
    }) => {
      // A set-aside chat opens in Detailed. Keep that view throughout.
      await openTile(
        page,
        "&history=new&fromCopy" +
          (timing === "unsupported" ? "&noImages" : "") +
          (timing === "refused" ? "&detailed&lateKind=set-aside" : ""),
      );
      if (timing === "saved" || timing === "unsupported")
        await page.evaluate(
          (text) => window.__eyeProbe?.saveDraft(text),
          draft,
        );
      const film = await watchLastReply(page);
      await sendText(page);
      const editor = page.getByTestId("composer-editor");
      await expect(
        page.getByText(/Showing the last published copy/i),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Retry", exact: true }),
      ).toBeVisible();
      await expect(editor).toHaveCount(0);
      await expect(
        page.getByText("Noted: Now add a tag to it"),
      ).toBeInViewport();
      if (timing === "reconnecting") {
        // Keep the computer offline for two seconds of painted frames.
        await page.waitForFunction(
          (start) => performance.now() - start >= 2000,
          await page.evaluate(() => performance.now()),
        );
        await page.evaluate(
          (text) => window.__eyeProbe?.saveDraft(text),
          draft,
        );
      }
      await page.evaluate(() => window.__eyeProbe?.restoreComputer());
      await expect(
        page.getByText(/Reconnecting to your computer/),
      ).toBeVisible();
      if (timing === "late") {
        await page.evaluate(
          (text) =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() => {
                window.__eyeProbe?.saveDraft(text);
                window.__eyeProbe?.answer();
                resolve();
              });
            }),
          draft,
        );
        await nextFrames(page, 2 * WATCHED_FRAMES);
      } else await answer(page);
      if (timing === "refused") {
        await expect(
          page.getByText(/couldn't be updated to the new version/),
        ).toBeVisible();
        await expect(editor).toHaveCount(0);
      } else {
        await expectRestoredDraft(
          page,
          editor,
          draft,
          timing === "unsupported",
        );
        await expect(editor).toBeVisible();
      }
      const frames = await film.evaluate((read) => read());
      expect(frames).not.toContain(null);
      const seen = frames.filter((value) => value !== null);

      expect
        .soft(
          Math.max(...seen.map((frame) => frame.overlap)),
          "reply pixels under the editor",
        )
        .toBeLessThanOrEqual(0);
      // A newly received draft may move the text once, before the draft paints.
      const steady =
        timing === "late" ? seen.filter((frame) => frame.withEditor) : seen;
      expect(steady.length).toBeGreaterThan(WATCHED_FRAMES);
      const tops = steady.map((frame) => frame.top);
      expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(SAME_PLACE_PX);
    });
  });
}

for (const { device, size } of DEVICES) {
  test.describe(device, () => {
    test.use({ viewport: size, hasTouch: device === "phone" });

    for (const { chat, query } of CHATS)
      test(`the chat and its message box come in one step, and the answer changes nothing on screen: ${chat}`, async ({
        page,
      }) => {
        await openTile(page, query);
        const pictures: Buffer[] = [];
        const frames = await framesOfOpening(page, TILE, async () => {
          await sendText(page);
          await expect(page.getByTestId("composer-editor")).toBeVisible();
          await nextFrames(page, 2 * WATCHED_FRAMES);
          pictures.push(await page.screenshot());
          await answer(page);
        });
        const after = await page.screenshot();
        await expect(page.getByTestId("composer-call")).toBeVisible();
        expectNoBlankFrame(frames);
        expectTextStays(frames);
        expectControlsStay(frames);
        expect(pictures.map((before) => after.equals(before))).toEqual([true]);
      });

    test("a chat with no message yet is the same before and after the answer", async ({
      page,
    }) => {
      await openOnText(page, "&history=new&empty");
      const before = await page.screenshot();

      await answer(page);

      expect((await page.screenshot()).equals(before)).toBe(true);
    });

    test("rows further up load before the answer, which moves none of them", async ({
      page,
    }) => {
      await openOnText(page, CHATS[0].query);
      await scrollRows(page, -20_000);
      const before = await page.screenshot();

      await answer(page);

      expect((await page.screenshot()).equals(before)).toBe(true);
    });

    for (const { presses, query, control, opens } of PRESSES)
      test(`a press on ${presses} before the answer opens it with the answer`, async ({
        page,
      }) => {
        await openOnText(page, query);
        const pressed = control(page);
        await (device === "phone" ? pressed.tap() : pressed.click());
        await expect(pressed).toHaveAttribute("data-press-held", "");
        await nextFrames(page, WATCHED_FRAMES);
        await expect(opens(page)).toHaveCount(0);

        await answer(page);

        await expect(opens(page)).toBeVisible();
        await expect(page.locator("[data-press-held]")).toHaveCount(0);
        expect(await page.evaluate(() => window.__eyeProbe?.sent())).toEqual(
          [],
        );
      });

    test("a press held for long says what it waits for, and nothing else", async ({
      page,
    }) => {
      await openOnText(page, CHATS[0].query);
      const pressed = inTile(page, "Sonnet");
      await pressed.hover();
      const labels = page.locator('[data-slot="tooltip-content"]:visible');
      if (device === "desktop") await expect(labels).toHaveCount(1);
      await pressed.click();
      await expect(labels).toHaveText(["Checking access…"]);

      await answer(page);

      await expect(modelPicker(page)).toBeVisible();
      await expect(labels).toHaveCount(0);
    });

    test("a press held at a refusal is gone with the chat", async ({
      page,
    }) => {
      await openOnText(page, CHATS[0].query);
      await inTile(page, "Sonnet").click();
      await page.evaluate(() => window.__eyeProbe?.refuse());
      await expect(page.locator(TILE)).toHaveCount(0);
      await nextFrames(page, WATCHED_FRAMES);
      await expect(modelPicker(page)).toHaveCount(0);
    });
  });
}
