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
  private row: HTMLElement | null = null;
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
    useComposerDraftStore
      .getState()
      .replaceDraft(
        address,
        { type: "doc", content: plainTextParagraphs(input) },
        null,
      );
    this.revision = readComposerDraftSnapshot(address).revision;
    this.view.setState({ input });
  }

  enqueue(): void {
    const { destination } = this;
    const text = this.view.getState()?.input;
    if (!text?.trim()) return;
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

  rowMounted(messageId: string, row: HTMLElement | null): void {
    if (messageId !== this.destination.messageId) return;
    this.row = row;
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
      !this.row?.isConnected ||
      !editor?.isReady() ||
      openingConversations.getState().get(this.destination.tabId) !== this
    )
      return;
    const { destination } = this;
    const draft = readComposerDraftSnapshot(destination);
    const focus = input !== null && input === document.activeElement;
    // Tiptap's focus command defers to a frame, leaving one keystroke
    // aimed at the body. Focus the editor view before restoring the range.
    if (focus) editor.focusAtEnd("hold-view");
    if (focus && draft.revision === this.revision && input.value.length > 0) {
      // Each paragraph adds an opening token, and each newline becomes
      // two paragraph boundaries in the editor.
      const pos = (offset: number) =>
        offset + input.value.slice(0, offset).split("\n").length;
      editor.syncContent(draft.content, {
        from: pos(input.selectionStart),
        to: pos(input.selectionEnd),
      });
    }
    this.finish();
  }
}
