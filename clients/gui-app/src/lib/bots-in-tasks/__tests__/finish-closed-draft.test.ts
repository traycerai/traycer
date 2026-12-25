import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { finishClosedDraft } from "@/lib/bots-in-tasks/finish-closed-draft";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  reconcileLocalChatDrafts,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import {
  changeChatDraft,
  createChatDraft,
  readChatDraft,
  sweepClosedChatDrafts,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

const USER = "user-closed-draft";
const EPIC = "epic-closed-draft";

function paragraph(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

const WITH_FILE: JsonContent = {
  type: "doc",
  content: [{ type: "fileAttachment", attrs: { name: "notes.txt" } }],
};

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId, username: "Person" },
    profile: { userId, userName: "Person", email: "person@example.com" },
  });
}

/** A closed tab's draft whose chat was created, still owed `later`. */
async function owedDraft(later: JsonContent): Promise<ChatDraft> {
  const created = await createChatDraft(
    {
      userId: USER,
      epicId: EPIC,
      hostId: "host-closed-draft",
      thread: null,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    null,
  );
  const owed = await changeChatDraft(created, (current) => ({
    ...current,
    destination: current.chatId,
    later,
  }));
  if (owed === undefined) throw new Error("expected the draft");
  return owed;
}

function chatBox(draft: ChatDraft): JsonContent {
  return readComposerDraftSnapshot({ epicId: EPIC, chatId: draft.chatId })
    .content;
}

async function sweepAndFinish(): Promise<void> {
  const owed = await sweepClosedChatDrafts(USER, new Set());
  await Promise.all(owed.map(finishClosedDraft));
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
  signIn(USER);
});

afterEach(() => {
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  useChatDrafts.setState(new Map(), true);
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  localStorage.clear();
});

describe("a closed draft whose chat is owed the later text", () => {
  it("hands the text to its chat's box at start-up, and is kept without it", async () => {
    const draft = await owedDraft(paragraph("typed after"));
    const handed = Promise.withResolvers<void>();
    const unsubscribe = useChatDrafts.subscribe((state) => {
      if (state.get(draft.id)?.later === null) handed.resolve();
    });

    reconcileLocalChatDrafts(USER, () => true);
    await handed.promise;
    unsubscribe();

    expect(chatBox(draft)).toEqual(paragraph("typed after"));
    expect(await readChatDraft(USER, draft.id)).toMatchObject({
      destination: draft.chatId,
      later: null,
    });
  });

  it("keeps text with a file, which only its own tab can upload", async () => {
    const draft = await owedDraft(WITH_FILE);
    const before = chatBox(draft);

    await sweepAndFinish();

    expect(chatBox(draft)).toEqual(before);
    expect((await readChatDraft(USER, draft.id))?.later).toEqual(WITH_FILE);
  });

  it("keeps the text when the chat's box already holds something", async () => {
    const draft = await owedDraft(paragraph("typed after"));
    useComposerDraftStore
      .getState()
      .replaceDraft(
        { epicId: EPIC, chatId: draft.chatId },
        paragraph("in the box"),
        null,
      );

    await sweepAndFinish();

    expect(chatBox(draft)).toEqual(paragraph("in the box"));
    expect((await readChatDraft(USER, draft.id))?.later).toEqual(
      paragraph("typed after"),
    );
  });

  it("is left alone while another account is signed in", async () => {
    const draft = await owedDraft(paragraph("typed after"));
    const before = chatBox(draft);
    signIn("another-account");

    await finishClosedDraft(draft);

    expect(chatBox(draft)).toEqual(before);
    expect((await readChatDraft(USER, draft.id))?.later).toEqual(
      paragraph("typed after"),
    );
  });

  it("keeps later text another window saved after the draft was read", async () => {
    const draft = await owedDraft(paragraph("typed after"));
    await changeChatDraft(draft, (current) => ({
      ...current,
      later: paragraph("from elsewhere"),
    }));

    await finishClosedDraft(draft);

    expect(chatBox(draft)).toEqual(paragraph("typed after"));
    expect((await readChatDraft(USER, draft.id))?.later).toEqual(
      paragraph("from elsewhere"),
    );
  });
});
