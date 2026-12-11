import type { ReactNode } from "react";
import { SendComposerShell } from "./send-composer-dock";
import type {
  SendComposerDockBinding,
  ShellInput,
} from "./send-composer-dock-context";
import { ComposerPromptEditor } from "./composer-prompt-editor";
import {
  chatComposerEditorProps,
  useChatComposerPlaceholder,
  type ChatComposerEditorSlotProps,
} from "./chat-composer-editor-props";

/**
 * Bound to the narrow context exposed by `<ComposerShell>` so the chat
 * composer can swap placeholders without ChatComposer re-rendering on
 * width changes.
 */
export function ChatComposerEditorSlot({
  ref,
  ...props
}: ChatComposerEditorSlotProps) {
  const placeholder = useChatComposerPlaceholder(props);
  return (
    <ComposerPromptEditor
      {...chatComposerEditorProps(props)}
      ref={ref}
      placeholder={placeholder}
    />
  );
}

export function SendChatComposerShell({
  binding,
  editorSlot,
  editorRef,
  dropTarget,
  shell,
}: {
  readonly binding: SendComposerDockBinding | null;
  readonly editorSlot: Omit<ChatComposerEditorSlotProps, "ref">;
  readonly editorRef: ChatComposerEditorSlotProps["ref"];
  readonly dropTarget: ShellInput["dropTarget"];
  readonly shell: Omit<ShellInput["shell"], "editor">;
}): ReactNode {
  const { chatId, introPlaceholder, steerHintActive } = editorSlot;
  return (
    <SendComposerShell
      binding={binding}
      editorRef={editorRef}
      editor={{ ...chatComposerEditorProps(editorSlot), placeholder: "" }}
      chat={{ chatId, introPlaceholder, steerHintActive }}
      dropTarget={dropTarget}
      shell={{
        ...shell,
        editor: <ChatComposerEditorSlot {...editorSlot} ref={editorRef} />,
      }}
    />
  );
}
