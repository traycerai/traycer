/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
/**
 * A message box with skills attached to it, over the skill store's answers, as
 * the tests of the card and of its list mount it.
 */
import { useState, type ReactNode } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import type { Editor } from "@tiptap/core";
import { expect } from "vitest";
import { jsonContentToMarkdown } from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  mountTeamPage,
  poolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  SkillStoreShell,
  byBot,
  listedSkill,
  minutesAgo,
  signInAsPerson,
  waitingChange,
  type ListedSkill,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { skillReviewNode, type SkillReview } from "@/lib/composer/skill-review";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "../composer-prompt-editor";
import { createComposerPickerStore } from "../picker/composer-picker-store";
import { editableIn, editorOf } from "./composer-editor-dom-support";

export const SENTENCE =
  "Go through these skill changes waiting in Acme with me.";

export type Attached = SkillReview["skills"][number];

/** One attached skill; its id is its name, and `kind` is as its row says it. */
export function toReview(
  name: string,
  kind: "New skill" | "Change" | `${number} changes`,
): Attached {
  const changes = kind.endsWith("changes") ? Number(kind.split(" ")[0]) : 1;
  return {
    skillId: name,
    name,
    what: kind === "New skill" ? "new skill" : kind.toLowerCase(),
    kind,
    changes,
    included: true,
  };
}

export const REVIEW: SkillReview = {
  environmentId: "env-acme",
  environmentName: "Acme",
  skills: [
    toReview("deploy", "New skill"),
    toReview("triage", "Change"),
    toReview("review-rules", "2 changes"),
  ],
};

/** The attached skill as its environment's list has it, with what waits on it. */
export function listedFor(entry: Attached): ListedSkill {
  const { skillId } = entry;
  const waiting = Array.from({ length: entry.changes }, (_, index) =>
    waitingChange({
      version: `${skillId}-w${String(index + 1)}`,
      name: skillId,
      // The first is the newest.
      at: minutesAgo(10 * (index + 1)),
      by: byBot(index === 0 ? "Scribe" : "Linter"),
    }),
  );
  if (entry.kind === "New skill")
    return listedSkill({ skillId, shared: null, inUse: null, waiting });
  return listedSkill({ skillId, waiting });
}

export function shellFor(review: SkillReview): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = review.skills.map(listedFor);
  return shell;
}

export function paragraph(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

/** The sentence, and the skills of `review` attached to it. */
export function withAttached(review: SkillReview): JsonContent {
  return {
    type: "doc",
    content: [paragraph(SENTENCE), skillReviewNode(review)],
  };
}

function Harness({
  handleRef,
  content,
  disabled,
}: {
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly content: JsonContent;
  readonly disabled: boolean;
}): ReactNode {
  const [pickerStore] = useState(() => createComposerPickerStore());
  const setHandle = (handle: ComposerPromptEditorHandle | null): void => {
    handleRef.current = handle;
  };
  return (
    <ComposerPromptEditor
      ref={setHandle}
      initialContent={content}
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

export interface MessageBox {
  readonly handle: ComposerPromptEditorHandle;
  readonly editable: HTMLElement;
  readonly editor: Editor;
  readonly harness: TeamPageHarness;
  readonly unmount: () => void;
}

/** The box on `content`, the person signed in to the store `shell` stands for. */
export async function mountBoxOn(
  shell: SkillStoreShell,
  content: JsonContent,
  disabled: boolean,
): Promise<MessageBox> {
  const harness = mountTeamPage(poolSource("admin"), {});
  signInAsPerson(harness, shell);
  const handleRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  const { container, unmount } = render(
    <harness.Wrapper>
      <Harness handleRef={handleRef} content={content} disabled={disabled} />
    </harness.Wrapper>,
  );
  await waitFor(() => {
    expect(handleRef.current?.isReady()).toBe(true);
  });
  if (handleRef.current === null) throw new Error("no editor handle");
  const editable = editableIn(container);
  return {
    handle: handleRef.current,
    editable,
    editor: editorOf(editable),
    harness,
    unmount,
  };
}

/** The box with `review` attached, over a store whose list holds those changes. */
export function mountBox(
  review: SkillReview,
  disabled: boolean,
): Promise<MessageBox> {
  return mountBoxOn(shellFor(review), withAttached(review), disabled);
}

/** What the message in the box says to an agent. */
export function agentText(handle: ComposerPromptEditorHandle): string {
  return jsonContentToMarkdown(handle.getJSON(), {
    mentionFormat: "llm",
    platform: "POSIX",
  });
}

export const CARD_NAME = /^\d+ skills? to review/;
export const REMOVE_NAME = "Remove the skills to review";

export function card(): HTMLElement {
  return screen.getByRole("button", { name: CARD_NAME });
}

export function expectCard(skills: string, changes: string): void {
  expect(within(card()).getByText(skills)).toBeTruthy();
  expect(within(card()).getByText(changes)).toBeTruthy();
}

export function queryList(): HTMLElement | null {
  return screen.queryByRole("dialog", { name: "Skills to review" });
}

export async function openList(user: UserEvent): Promise<HTMLElement> {
  await user.click(card());
  return screen.findByRole("dialog", { name: "Skills to review" });
}
