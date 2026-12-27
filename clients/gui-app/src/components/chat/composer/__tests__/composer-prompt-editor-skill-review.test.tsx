/**
 * Skills attached to a message for an agent to review are one card over the
 * message box. Their names are text the agent reads and the box does not show,
 * so editing the text must not take them along.
 */
import { useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonContentToMarkdown } from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { skillReviewNode, type SkillReview } from "@/lib/composer/skill-review";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../composer-prompt-editor";
import { createComposerPickerStore } from "../picker/composer-picker-store";
import { chatMention } from "./chat-mention-fixture";
import { editableIn, editorOf } from "./composer-editor-dom-support";

afterEach(() => {
  cleanup();
});

const SENTENCE = "Go through these skill changes waiting in Acme with me.";
const ALL_THREE =
  "Skills to review in Acme: deploy (new skill), triage (change), review-rules (2 changes).";
const ATTACHED_TEXT = `${SENTENCE}\n\n${ALL_THREE}`;

function toReview(
  name: string,
  what: string,
  changes: number,
): SkillReview["skills"][number] {
  return { skillId: name, name, what, changes, included: true };
}

const REVIEW: SkillReview = {
  environmentName: "Acme",
  skills: [
    toReview("deploy", "new skill", 1),
    toReview("triage", "change", 1),
    toReview("review-rules", "2 changes", 2),
  ],
};

function paragraph(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

function Harness({
  handleRef,
  review,
  disabled,
}: {
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly review: SkillReview;
  readonly disabled: boolean;
}): ReactNode {
  const [pickerStore] = useState(() => createComposerPickerStore());
  const setHandle = (handle: ComposerPromptEditorHandle | null): void => {
    handleRef.current = handle;
  };
  return (
    <ComposerPromptEditor
      ref={setHandle}
      initialContent={{
        type: "doc",
        content: [paragraph(SENTENCE), skillReviewNode(review)],
      }}
      initialSelection={null}
      pickerStore={pickerStore}
      placeholder="Message"
      editorClassName={undefined}
      isActive={false}
      disabled={disabled}
      slashProviderId="claude"
      hasPastedImageBytes={null}
      ingestPastedComposerImages={null}
      stabilizeImageAttachmentCaret={false}
      onDocumentChange={() => undefined}
      onSelectionChange={() => undefined}
      onSubmit={() => undefined}
      onPaste={() => undefined}
      onDragOver={() => undefined}
      onDrop={() => undefined}
      onKeyDown={undefined}
      onFocus={() => undefined}
      onBlur={() => undefined}
      onEditorReady={null}
    />
  );
}

interface MessageBox {
  readonly handle: ComposerPromptEditorHandle;
  readonly editable: HTMLElement;
  readonly editor: Editor;
}

async function mountBox(
  review: SkillReview,
  disabled: boolean,
): Promise<MessageBox> {
  const handleRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  const { container } = render(
    <Harness handleRef={handleRef} review={review} disabled={disabled} />,
  );
  await waitFor(() => {
    expect(handleRef.current?.isReady()).toBe(true);
  });
  if (handleRef.current === null) throw new Error("no editor handle");
  const editable = editableIn(container);
  return { handle: handleRef.current, editable, editor: editorOf(editable) };
}

/** What the message in the box says to an agent. */
function agentText(handle: ComposerPromptEditorHandle): string {
  return jsonContentToMarkdown(handle.getJSON(), {
    mentionFormat: "llm",
    platform: "POSIX",
  });
}

const CARD_NAME = /^\d+ skills? to review/;
const REMOVE_NAME = "Remove the skills to review";

function expectCard(skills: string, changes: string): void {
  const card = screen.getByRole("button", { name: CARD_NAME });
  expect(within(card).getByText(skills)).toBeTruthy();
  expect(within(card).getByText(changes)).toBeTruthy();
}

async function openList(user: UserEvent): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: CARD_NAME }));
  return screen.findByRole("dialog", { name: "Skills to review" });
}

/** Gives `control` the keyboard, then presses `keys`. */
async function pressOn(
  user: UserEvent,
  control: HTMLElement,
  keys: string,
): Promise<void> {
  control.focus();
  expect(document.activeElement).toBe(control);
  await user.keyboard(keys);
}

function selectAll(editable: HTMLElement): void {
  fireEvent.keyDown(editable, { key: "a", ctrlKey: true });
}

describe("the skills attached to a message", () => {
  it("are one card that counts the skills and their changes, with no name and no blank line in the text", async () => {
    const { editable, editor } = await mountBox(REVIEW, false);

    // Any move of the caret is when a line would be put under the last block.
    act(() => {
      editor.commands.setTextSelection(1);
    });

    expectCard("3 skills to review", "Acme · 4 changes");
    expect(editable.textContent).toBe(SENTENCE);
    expect(editable.querySelectorAll(":scope > p")).toHaveLength(1);
  });

  it("are all listed when the card is pressed, 120 of them too", async () => {
    const many = Array.from({ length: 120 }, (_, index) =>
      toReview(
        `skill-${String(index + 1)}`,
        index % 2 === 0 ? "change" : "new skill",
        1,
      ),
    );
    await mountBox({ environmentName: "Acme", skills: many }, false);
    const user = userEvent.setup();
    expectCard("120 skills to review", "Acme · 120 changes");

    const list = await openList(user);

    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(many.map(({ name, what }) => `${name}${what}`));
    expect(
      within(list).getAllByRole("checkbox", { checked: true }),
    ).toHaveLength(120);
  });

  it("leave the counts and the agent's text as one is unticked, and return as it is ticked again", async () => {
    const { handle } = await mountBox(REVIEW, false);
    const user = userEvent.setup();
    expect(agentText(handle)).toBe(ATTACHED_TEXT);
    const list = await openList(user);
    const rules = within(list).getByRole("checkbox", { name: "review-rules" });

    await user.click(rules);

    expect(rules.getAttribute("aria-checked")).toBe("false");
    expectCard("2 skills to review", "Acme · 2 changes");
    expect(agentText(handle)).toBe(
      `${SENTENCE}\n\nSkills to review in Acme: deploy (new skill), triage (change).`,
    );

    await user.click(rules);

    expectCard("3 skills to review", "Acme · 4 changes");
    expect(agentText(handle)).toBe(ATTACHED_TEXT);
  });

  it("keep the last one ticked, while those taken out can still be put back", async () => {
    const { handle } = await mountBox(REVIEW, false);
    const user = userEvent.setup();
    const list = await openList(user);
    const box = (name: string) => within(list).getByRole("checkbox", { name });
    await user.click(box("triage"));
    await user.click(box("review-rules"));

    expect(box("deploy").hasAttribute("disabled")).toBe(true);
    expect(box("triage").hasAttribute("disabled")).toBe(false);
    await user.click(box("deploy"));

    expectCard("1 skill to review", "Acme · 1 change");
    expect(agentText(handle)).toBe(
      `${SENTENCE}\n\nSkills to review in Acme: deploy (new skill).`,
    );
  });

  it.each<{
    readonly by: string;
    readonly takeOff: (user: UserEvent) => Promise<void>;
  }>([
    {
      by: "the card's ×",
      takeOff: (user) =>
        user.click(screen.getByRole("button", { name: REMOVE_NAME })),
    },
    {
      by: "Delete on the card",
      takeOff: (user) =>
        pressOn(
          user,
          screen.getByRole("button", { name: CARD_NAME }),
          "{Delete}",
        ),
    },
    {
      by: "Backspace on the card",
      takeOff: (user) =>
        pressOn(
          user,
          screen.getByRole("button", { name: CARD_NAME }),
          "{Backspace}",
        ),
    },
    {
      by: "Delete on its ×",
      takeOff: (user) =>
        pressOn(
          user,
          screen.getByRole("button", { name: REMOVE_NAME }),
          "{Delete}",
        ),
    },
  ])(
    "are taken off by $by, which leaves the text and the keyboard in the box",
    async ({ takeOff }) => {
      const { handle, editable } = await mountBox(REVIEW, false);
      const user = userEvent.setup();

      await takeOff(user);

      expect(screen.queryByRole("button", { name: CARD_NAME })).toBeNull();
      expect(handle.getJSON()).toEqual({
        type: "doc",
        content: [paragraph(SENTENCE)],
      });
      // What had the keyboard goes with the card, and the box takes it a frame later.
      await waitFor(() => {
        expect(document.activeElement).toBe(editable);
      });
    },
  );

  it("stay when Delete or Backspace is pressed on a skill in the opened list", async () => {
    const { handle } = await mountBox(REVIEW, false);
    const user = userEvent.setup();
    const list = await openList(user);

    await pressOn(
      user,
      within(list).getByRole("checkbox", { name: "triage" }),
      "{Delete}{Backspace}",
    );

    expectCard("3 skills to review", "Acme · 4 changes");
    expect(agentText(handle)).toBe(ATTACHED_TEXT);
  });

  it("come back on Undo after the ×, and go again on Redo", async () => {
    const { handle, editable } = await mountBox(REVIEW, false);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: REMOVE_NAME }));

    fireEvent.keyDown(editable, { key: "z", ctrlKey: true });

    expectCard("3 skills to review", "Acme · 4 changes");
    expect(agentText(handle)).toBe(ATTACHED_TEXT);

    fireEvent.keyDown(editable, { key: "y", ctrlKey: true });

    expect(screen.queryByRole("button", { name: CARD_NAME })).toBeNull();
    expect(agentText(handle)).toBe(SENTENCE);
  });

  it.each<{
    readonly edit: string;
    readonly perform: (box: MessageBox) => void;
    readonly left: string;
  }>([
    {
      edit: "selecting all and typing",
      perform: ({ editable, editor }) => {
        selectAll(editable);
        act(() => {
          editor.view.dispatch(editor.state.tr.insertText("Something else"));
        });
      },
      left: `Something else\n\n${ALL_THREE}`,
    },
    {
      edit: "selecting all and deleting",
      perform: ({ editable }) => {
        selectAll(editable);
        fireEvent.keyDown(editable, { key: "Backspace" });
      },
      left: ALL_THREE,
    },
    {
      // A chip another chat left for this one is added at the document's end.
      edit: "a chip added at the end, which lands above them",
      perform: ({ handle }) => {
        act(() => {
          handle.insertMentionAttachment(chatMention("chat-1"), "end");
        });
      },
      left: `${SENTENCE}\n\n@agent:Chat chat-1 [agentId=chat-1]\n\n${ALL_THREE}`,
    },
    {
      edit: "Delete at the end",
      perform: ({ editable, editor }) => {
        act(() => {
          editor.commands.setTextSelection(SENTENCE.length + 1);
        });
        fireEvent.keyDown(editable, { key: "Delete" });
      },
      left: ATTACHED_TEXT,
    },
  ])("stay through $edit", async ({ perform, left }) => {
    const box = await mountBox(REVIEW, false);

    perform(box);

    expectCard("3 skills to review", "Acme · 4 changes");
    expect(agentText(box.handle)).toBe(left);
  });

  it("stay one, under the list, when all of the text becomes a list", async () => {
    const { handle, editable, editor } = await mountBox(REVIEW, false);
    selectAll(editable);

    act(() => {
      editor.commands.toggleBulletList();
    });

    expect(agentText(handle)).toBe(`- ${SENTENCE}\n\n${ALL_THREE}`);
  });

  it("leave a line to type on, with the caret in it, when Delete is pressed in an emptied box", async () => {
    const { editable, editor } = await mountBox(REVIEW, false);
    selectAll(editable);
    fireEvent.keyDown(editable, { key: "Backspace" });

    fireEvent.keyDown(editable, { key: "Delete" });

    expect(editable.querySelectorAll(":scope > p")).toHaveLength(1);
    expect(editor.state.selection.toJSON()).toEqual({
      type: "text",
      anchor: 1,
      head: 1,
    });
  });

  it.each<{
    readonly how: string;
    readonly replace: (handle: ComposerPromptEditorHandle) => void;
    readonly left: string;
  }>([
    {
      how: "another document is set in the box",
      replace: (handle) => {
        handle.setContent(
          { type: "doc", content: [paragraph("Another draft.")] },
          null,
        );
      },
      left: "Another draft.",
    },
    {
      how: "another host draft is applied to it",
      replace: (handle) => {
        handle.projectHostDraft(
          { type: "doc", content: [paragraph("Another draft.")] },
          null,
          true,
          {
            resetHistory: false,
            applySelection: true,
            applySelectionIfEquivalent: false,
          },
        );
      },
      left: "Another draft.",
    },
    {
      how: "the box is cleared",
      replace: (handle) => {
        handle.clear();
      },
      left: "",
    },
  ])("go when $how", async ({ replace, left }) => {
    const { handle } = await mountBox(REVIEW, false);

    act(() => {
      replace(handle);
    });

    expect(screen.queryByRole("button", { name: CARD_NAME })).toBeNull();
    expect(agentText(handle)).toBe(left);
  });

  it("are not copied with the text when all of it is", async () => {
    const { editable } = await mountBox(REVIEW, false);
    const setData = vi.fn<(type: string, value: string) => void>();
    selectAll(editable);

    fireEvent.copy(editable, {
      clipboardData: { clearData: () => {}, setData },
    });

    const written = new Map(setData.mock.calls);
    expect(written.get("text/plain")).toBe(SENTENCE);
    expect(written.get("text/html")).toContain(SENTENCE);
    expect(written.get("text/html")).not.toContain("skill-review");
  });

  it("cannot be changed from the card while the box is off", async () => {
    const { handle } = await mountBox(REVIEW, true);
    const user = userEvent.setup();
    const remove = screen.getByRole("button", { name: REMOVE_NAME });
    const list = await openList(user);
    const boxes = within(list).getAllByRole("checkbox");

    expect(
      [...boxes, remove].map((control) => control.hasAttribute("disabled")),
    ).toEqual([true, true, true, true]);
    for (const control of [...boxes, remove]) await user.click(control);
    // The × can't take the keyboard while it is off; the card still can.
    await pressOn(
      user,
      screen.getByRole("button", { name: CARD_NAME }),
      "{Delete}{Backspace}",
    );

    expect(agentText(handle)).toBe(ATTACHED_TEXT);
  });
});
