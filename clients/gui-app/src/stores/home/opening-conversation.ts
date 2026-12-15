import { openingConversations } from "./opening-registry";
import { createStore } from "zustand/vanilla";
import { v4 as uuidv4 } from "uuid";
import type { ComposerPromptEditorHandle } from "@/components/chat/composer/composer-prompt-editor";
import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import {
  useComposerDraftStore,
  readComposerDraftSnapshot,
} from "@/stores/composer/composer-draft-store";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
  type InitialChatHandoffScope,
} from "@/stores/epics/initial-chat-handoff-store";
import type { PendingTaskView } from "./pending-task";

interface Destination extends InitialChatHandoffScope {
  readonly draftId: string;
  readonly tabId: string;
  readonly chatId: string;
  readonly messageId: string;
}

export class OpeningConversation {
  readonly view = createStore<PendingTaskView | null>(() => null);
  private timelineReady = false;
  private editor: ComposerPromptEditorHandle | null = null;
  private revision: number;
  private input: HTMLTextAreaElement | null = null;
  private composing = false;

  constructor(
    readonly destination: Destination,
    view: PendingTaskView,
  ) {
    this.view.setState(view, true);
    this.revision = readComposerDraftSnapshot(destination).revision;
  }

  show(): void {
    openingConversations.setState(
      new Map(openingConversations.getState()).set(
        this.destination.tabId,
        this,
      ),
      true,
    );
  }

  finish(): void {
    const next = new Map(openingConversations.getState());
    if (next.get(this.destination.tabId) !== this) return;
    next.delete(this.destination.tabId);
    openingConversations.setState(next, true);
  }

  type(input: string): void {
    const address = this.destination;
    if (readComposerDraftSnapshot(address).revision !== this.revision) {
      this.finish();
      return;
    }
    // The draft in memory takes the words even when saving them fails, so
    // the box follows it either way.
    try {
      useComposerDraftStore
        .getState()
        .replaceDraft(
          address,
          { type: "doc", content: plainTextParagraphs(input) },
          null,
        );
    } finally {
      this.revision = readComposerDraftSnapshot(address).revision;
      this.view.setState({ input });
    }
  }

  enqueue(): void {
    const { destination } = this;
    const text = this.view.getState()?.input;
    if (!text?.trim()) return;
    if (readComposerDraftSnapshot(destination).revision !== this.revision) {
      this.finish();
      return;
    }
    const store = useInitialChatHandoffStore.getState();
    const handoff = selectInitialChatHandoff(store, destination);
    const queued = [
      ...(handoff?.followUps ?? []),
      { text, messageId: uuidv4(), clientActionId: uuidv4() },
    ];
    if (
      handoff === null ||
      !store.attachFollowUps(
        destination,
        destination.chatId,
        destination.messageId,
        queued,
      )
    ) {
      // A consumed or refused handoff cannot accept another write. The
      // destination draft already contains these words.
      this.finish();
      return;
    }
    this.type("");
    this.view.setState({ queued });
  }

  // The virtual list can recycle the opener before the editor mounts,
  // or start at the tail of a long reply. Any real row in this chat
  // establishes that the timeline has content to show.
  timelineMounted(): void {
    this.timelineReady = true;
    this.reveal();
  }

  editorMounted(editor: ComposerPromptEditorHandle | null): void {
    this.editor = editor;
    this.reveal();
  }

  followUpInput(input: HTMLTextAreaElement | null, composing: boolean): void {
    this.input = input;
    this.composing = composing;
    if (input !== null) this.reveal();
  }

  private reveal(): void {
    const input = this.input;
    const editor = this.editor;
    if (
      this.composing ||
      !this.timelineReady ||
      !editor?.isReady() ||
      openingConversations.getState().get(this.destination.tabId) !== this
    )
      return;
    const focus = input !== null && input === document.activeElement;
    this.finish();
    if (!focus) return;
    // The covered surfaces are inert until React commits the removal.
    // Restore focus before paint, unless another control has claimed it.
    queueMicrotask(() => {
      const active = document.activeElement;
      if (
        !editor.isReady() ||
        (active !== document.body && active !== input && !editor.hasFocus())
      )
        return;
      const draft = readComposerDraftSnapshot(this.destination);
      editor.focusAtEnd("hold-view");
      if (draft.revision !== this.revision || input.value.length === 0) return;
      // Each newline adds a second paragraph boundary in the editor.
      const pos = (offset: number) =>
        offset + input.value.slice(0, offset).split("\n").length;
      editor.syncContent(draft.content, {
        from: pos(input.selectionStart),
        to: pos(input.selectionEnd),
      });
    });
  }
}
