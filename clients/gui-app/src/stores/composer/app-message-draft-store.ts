import { plainTextParagraphs } from "@/lib/composer/plain-text-paragraphs";
import { subscribeDraftOwnerLifetime } from "@/lib/persist/draft-owner";
import { create } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { appendBlocks } from "@/components/chat/quote/append-quote-to-draft";
import {
  chatDraftKey,
  writableChatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";
import {
  readComposerDraftSnapshot,
  selectComposerDraft,
  useComposerDraftStore,
  type DraftSelection,
} from "@/stores/composer/composer-draft-store";

/**
 * Which chat composers hold a message an MCP App asked to send. The app
 * never sends: its text lands in the composer, the composer shows a "From the
 * <app> app" chip with Discard, and the reader sends it or not.
 *
 * Session-only. The record is live only while the draft is exactly what the
 * insert left: its `revision` still equals the one the insert produced. Any
 * change after that - the reader typing, a send, a clear - retires it, and
 * with it every right to rewrite the draft. So:
 *
 * - Discard is offered only while the draft is untouched, and puts back the
 *   draft as it was before the app's text.
 * - A later message from the same app, while untouched, replaces that app's
 *   text. Any other message is appended to the draft as it now stands, so
 *   nothing the reader wrote, and no other app's text, is ever lost.
 */
interface AppMessageDraft {
  readonly appName: string;
  readonly revision: number;
  /** The draft before the app's text, which Discard puts back. */
  readonly before: {
    readonly content: JsonContent;
    readonly selection: DraftSelection | null;
  };
}

interface AppMessageDraftStore {
  /** Keyed by `chatDraftKey`, like the drafts they sit in. */
  readonly byDraft: Partial<Record<string, AppMessageDraft>>;
}

const useAppMessageDraftStore = create<AppMessageDraftStore>()(() => ({
  byDraft: {},
}));

// Revisions can repeat after the composer resets for a new owner.
subscribeDraftOwnerLifetime(() => {
  useAppMessageDraftStore.setState({ byDraft: {} });
});

function liveRecord(address: ChatDraftAddress): AppMessageDraft | null {
  const record =
    useAppMessageDraftStore.getState().byDraft[chatDraftKey(address)] ?? null;
  if (record === null) return null;
  return readComposerDraftSnapshot(address).revision === record.revision
    ? record
    : null;
}

function setRecord(
  address: ChatDraftAddress,
  record: AppMessageDraft | null,
): void {
  const key = writableChatDraftKey(address);
  if (key === null) return;
  useAppMessageDraftStore.setState((state) => {
    const byDraft = { ...state.byDraft };
    if (record === null) delete byDraft[key];
    else byDraft[key] = record;
    return { byDraft };
  });
}

/** Puts an app's message into the chat's composer (see the module note). */
export function insertAppMessageDraft(
  address: ChatDraftAddress,
  appName: string,
  text: string,
): void {
  const live = liveRecord(address);
  const current = readComposerDraftSnapshot(address);
  const before =
    live !== null && live.appName === appName
      ? live.before
      : { content: current.content, selection: current.selection };
  // `null` selection: the composer takes the new content and focuses its end.
  useComposerDraftStore
    .getState()
    .replaceDraft(
      address,
      appendBlocks(before.content, plainTextParagraphs(text)),
      null,
    );
  setRecord(address, {
    appName,
    revision: readComposerDraftSnapshot(address).revision,
    before,
  });
}

/** Puts the draft back as it was before the app's message, if untouched. */
export function discardAppMessageDraft(address: ChatDraftAddress): void {
  const live = liveRecord(address);
  setRecord(address, null);
  if (live === null) return;
  useComposerDraftStore
    .getState()
    .replaceDraft(address, live.before.content, live.before.selection);
}

/** The app whose untouched message the chat's composer holds, if any. */
export function useAppMessageDraftName(
  address: ChatDraftAddress,
): string | null {
  const record = useAppMessageDraftStore(
    (state) => state.byDraft[chatDraftKey(address)] ?? null,
  );
  const revision = useComposerDraftStore(
    (state) => selectComposerDraft(state.drafts, address)?.revision ?? 0,
  );
  return record !== null && record.revision === revision
    ? record.appName
    : null;
}
