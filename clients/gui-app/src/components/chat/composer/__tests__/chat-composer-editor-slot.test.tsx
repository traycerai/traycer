import { createRef } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { modLabel } from "@/lib/keybindings/platform";
import { ChatComposerEditorSlot } from "@/components/chat/composer/chat-composer-editor-slot";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";

const narrowState = vi.hoisted(() => ({ value: false }));

vi.mock("@/components/home/composer/composer-narrow-hooks", () => ({
  useIsComposerNarrow: () => narrowState.value,
}));

interface MockComposerPromptEditorProps {
  readonly placeholder: string;
}

vi.mock("@/components/chat/composer/composer-prompt-editor", () => ({
  ComposerPromptEditor: (props: MockComposerPromptEditorProps) => (
    <div data-testid="composer-placeholder">{props.placeholder}</div>
  ),
}));

describe("ChatComposerEditorSlot", () => {
  afterEach(() => {
    cleanup();
    narrowState.value = false;
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  describe("placeholder", () => {
    it("uses a compact steering hint in a narrow composer", () => {
      narrowState.value = true;

      renderEditorSlot("epic-1", true);

      expect(screen.getByTestId("composer-placeholder").textContent).toBe(
        `${modLabel()}+Enter to steer`,
      );
    });

    it("keeps the queue-and-steer discovery hint in a wide composer", () => {
      renderEditorSlot("epic-1", true);

      expect(screen.getByTestId("composer-placeholder").textContent).toContain(
        "Enter to queue",
      );
    });

    it.each([
      [
        "the assistant task",
        assistantTaskIdFor("user-1"),
        "Ask anything, or use / to show available commands",
      ],
      [
        "another task",
        "epic-1",
        "Ask anything, @tag files/folder, or use / to show available commands",
      ],
    ])("names what a wide, idle box takes in %s", (_task, epicId, expected) => {
      useAuthStore.setState({
        contextMetadata: { userId: "user-1", username: "user-1" },
      });

      renderEditorSlot(epicId, false);

      expect(screen.getByTestId("composer-placeholder").textContent).toBe(
        expected,
      );
    });
  });
});

function renderEditorSlot(epicId: string, steerHintActive: boolean): void {
  render(
    <ChatComposerEditorSlot
      ref={createRef<ComposerPromptEditorHandle>()}
      epicId={epicId}
      chatId="chat-1"
      pickerStore={createComposerPickerStore()}
      initialContent={{ type: "doc", content: [{ type: "paragraph" }] }}
      initialSelection={null}
      slashProviderId="claude"
      hasPastedImageBytes={null}
      ingestPastedComposerImages={null}
      isActive
      disabled={false}
      onDocumentChange={() => undefined}
      onFocus={() => undefined}
      onSelectionChange={() => undefined}
      onSubmit={() => undefined}
      steerHintActive={steerHintActive}
      introPlaceholder={null}
      onPaste={() => undefined}
      onDragOver={() => undefined}
      onDrop={() => undefined}
      onEditorReady={null}
    />,
  );
}
