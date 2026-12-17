import { createStore, get, promisifyRequest, set } from "idb-keyval";
import { v4 as uuid } from "uuid";
import { create } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatRunSettingsOverrideValues,
  ChatSettingsOverrideMask,
  CreateChatRequestV18,
  CreateChatThread,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import type { ThreadFork } from "@/lib/bots-in-tasks/start-thread";
import type { LocalDraftFile } from "@/lib/composer/file-attachment-upload";
import type { AnnotationImageAtom } from "@/lib/composer/annotation-image-atoms";
import type { DraftSelection } from "@/stores/composer/composer-draft-store";

interface DraftBody {
  content: JsonContent;
  selection: DraftSelection | null;
  browserAnnotations: BrowserAnnotationRecord[];
  crops: AnnotationImageAtom[];
  files: LocalDraftFile[];
  settings: ChatRunSettings | null;
  overrides: ChatRunSettingsOverrideValues;
  overrideMask: ChatSettingsOverrideMask;
}

interface DraftTarget {
  userId: string;
  epicId: string;
  hostId: string;
  thread: CreateChatThread | null;
  fork: ThreadFork | null;
}

export interface ChatDraft extends DraftTarget, DraftBody {
  id: string;
  chatId: string;
  messageId: string;
  clientActionId: string;
  revision: number;
  attempt: number;
  token: string | null;
  submission: {
    request: CreateChatRequestV18;
    revision: number;
    files: LocalDraftFile[];
  } | null;
  destination: string | null;
  issue: { message: string; retryable: boolean; code?: string } | null;
}

// Only the opaque tile address is in the canvas. This store has no draft
// mirror, publication, account-switch migration, or host persistence adapter.
let database: import("idb-keyval").UseStore | undefined;
function storage() {
  database ??= createStore("traycer-chat-drafts", "drafts");
  return database;
}
export const useChatDrafts = create<ReadonlyMap<string, ChatDraft>>(
  () => new Map(),
);

function publish(id: string, draft: ChatDraft | undefined): void {
  useChatDrafts.setState((state) => {
    const next = new Map(state);
    if (draft === undefined) next.delete(id);
    else next.set(id, draft);
    return next;
  }, true);
}

export async function createChatDraft(
  target: DraftTarget,
  quote: JsonContent | null,
): Promise<ChatDraft> {
  const draft: ChatDraft = {
    ...target,
    id: `chat-draft:${uuid()}`,
    chatId: uuid(),
    messageId: uuid(),
    clientActionId: uuid(),
    content: {
      type: "doc",
      content:
        quote === null
          ? [{ type: "paragraph" }]
          : [quote, { type: "paragraph" }],
    },
    selection: null,
    browserAnnotations: [],
    crops: [],
    files: [],
    settings: null,
    overrides: {},
    overrideMask: {
      harnessId: false,
      model: false,
      permissionMode: false,
      reasoningEffort: false,
      serviceTier: false,
      agentMode: false,
      profileId: false,
      ultracode: false,
    },
    revision: 0,
    attempt: 0,
    token: null,
    submission: null,
    destination: null,
    issue: null,
  };
  await set([draft.userId, draft.id], draft, storage());
  publish(draft.id, draft);
  return draft;
}

export async function readChatDraft(
  userId: string,
  id: string,
): Promise<ChatDraft | undefined> {
  const draft = await get<ChatDraft>([userId, id], storage());
  publish(id, draft);
  return draft;
}

/** Compare and write inside one transaction, including between windows. */
export async function changeChatDraft(
  address: Pick<ChatDraft, "userId" | "id">,
  change: (current: ChatDraft) => ChatDraft | null,
): Promise<ChatDraft | undefined> {
  const key = [address.userId, address.id];
  const result = await storage()("readwrite", async (store) => {
    const current = await promisifyRequest<ChatDraft | undefined>(
      store.get(key),
    );
    if (current === undefined) return undefined;
    const next = change(current);
    if (next === current) return current;
    if (next === null) store.delete(key);
    else store.put(next, key);
    await promisifyRequest(store.transaction);
    return next ?? undefined;
  });
  publish(address.id, result);
  return result;
}

export async function editChatDraft(
  draft: ChatDraft,
  patch: Partial<DraftBody>,
): Promise<void> {
  await changeChatDraft(draft, (current) => ({
    ...current,
    ...patch,
    revision: current.revision + 1,
  }));
}

export async function closeChatDraft(
  userId: string,
  id: string,
): Promise<void> {
  await changeChatDraft({ userId, id }, (current) =>
    current.submission === null ? null : current,
  );
}
