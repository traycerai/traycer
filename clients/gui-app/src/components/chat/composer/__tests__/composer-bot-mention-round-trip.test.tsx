/**
 * A saved bot mention must cross the real editor intact. ProseMirror keeps
 * only the mention attrs its schema names, so a document built straight from
 * `mentionAttrsFromAttachment` cannot show a dropped `botId` or
 * `botTrunkChatId`.
 */
import { useState } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { jsonContentToMarkdown } from "@traycer/protocol/common/json-content-serializer";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { mentionAttrsFromAttachment } from "@/lib/composer/tiptap-json-content";
import type { MentionAttachment } from "@/lib/composer/types";
import { ComposerPromptEditor } from "../composer-prompt-editor";
import type { ComposerPromptEditorHandle } from "../composer-prompt-editor";
import { createComposerPickerStore } from "../picker/composer-picker-store";

afterEach(() => {
  cleanup();
});

const SAVED_MENTION: MentionAttachment = {
  kind: "mention",
  contextType: "bot",
  path: "bot:bot-1",
  pathKind: null,
  relPath: null,
  absolutePath: null,
  workspacePath: null,
  label: "Tracy · Acme",
  description: "Acme",
  epicId: "bot-1",
  artifactId: null,
  artifactType: null,
  chatId: null,
  terminalAgentId: null,
  terminalId: null,
  botId: "bot-1",
  botTrunkChatId: "trunk-1",
  status: null,
};

const PROJECTION = "@bot:Tracy · Acme (bot bot-1, trunk agent trunk-1)";

function toAgentText(json: JsonContent): string {
  return jsonContentToMarkdown(json, {
    mentionFormat: "llm",
    platform: "POSIX",
  }).trim();
}

interface HarnessProps {
  readonly handleRef: { current: ComposerPromptEditorHandle | null };
  readonly initialContent: JsonContent;
  readonly onEditorReady: () => void;
}

function Harness(props: HarnessProps) {
  const { handleRef, initialContent, onEditorReady } = props;
  const [pickerStore] = useState(() => createComposerPickerStore());
  return (
    <ComposerPromptEditor
      ref={(instance) => {
        handleRef.current = instance;
      }}
      initialContent={initialContent}
      initialSelection={null}
      pickerStore={pickerStore}
      placeholder="bot-mention"
      editorClassName={undefined}
      isActive={false}
      disabled={false}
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
      interceptKeyDown={null}
      onFocus={() => undefined}
      onBlur={() => undefined}
      onEditorReady={onEditorReady}
    />
  );
}

async function mountEditor(
  initialContent: JsonContent,
): Promise<ComposerPromptEditorHandle> {
  const handleRef: { current: ComposerPromptEditorHandle | null } = {
    current: null,
  };
  // The editor is created asynchronously; its ready signal is what makes the
  // handle's methods stop no-oping.
  const { promise: ready, resolve: markReady } = Promise.withResolvers<void>();
  render(
    <Harness
      handleRef={handleRef}
      initialContent={initialContent}
      onEditorReady={markReady}
    />,
  );
  await ready;
  const handle = handleRef.current;
  if (handle === null) throw new Error("editor handle missing");
  return handle;
}

describe("a saved bot mention through the composer editor", () => {
  it("a saved bot mention keeps its trunk agent id on load", async () => {
    const saved: JsonContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "mention",
              attrs: mentionAttrsFromAttachment(SAVED_MENTION),
            },
          ],
        },
      ],
    };
    const handle = await mountEditor(saved);

    expect(toAgentText(handle.getJSON())).toBe(PROJECTION);
  });
});
