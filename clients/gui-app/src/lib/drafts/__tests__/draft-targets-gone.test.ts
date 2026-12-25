/**
 * What `notifyDraftTargetsGone` deletes: a closed question's, a deleted chat's
 * or a deleted task's drafts that are kept in the cloud.
 *
 * Real: the coordinator, the sessions, the four draft stores, the host client's
 * routing and queueing. Faked: the pool's draft methods.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftTarget } from "@traycer/protocol/persistence/draft/schemas";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import { notifyDraftTargetsGone } from "@/lib/drafts/draft-local-edits";
import {
  acquireDraftMirrorSession,
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import type { DraftMirrorSession } from "@/lib/drafts/draft-mirror-session";
import {
  draftKindRigs,
  RIG_ADDRESS,
  RIG_BLOCK_ID,
  type DraftKindRig,
} from "@/lib/drafts/__tests__/draft-kind-rigs";
import {
  forgetDraftComputers,
  registerDraftComputers,
  registerPersonalDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import { FakeDraftCloud } from "@/lib/drafts/__tests__/fake-draft-cloud";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { useInterviewDraftStore } from "@/stores/composer/interview-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";

const binding = vi.hoisted(() => ({ current: null as object | null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => binding.current,
}));

const COMPUTER = "host-gone-computer";
const [, COMPOSER, QUESTION, NEW_CHAT] = draftKindRigs(COMPUTER);

let cloud: FakeDraftCloud;

async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

async function openSession() {
  const session = acquireDraftMirrorSession({
    hostId: COMPUTER,
    client: cloud.client,
    streamClient: null,
    timing: { debounceMs: 0, maxWaitMs: 0 },
  });
  await settle();
  return session;
}

async function typeAndSave(
  session: DraftMirrorSession,
  rig: DraftKindRig,
  text: string,
): Promise<string> {
  const draftId = rig.type(COMPUTER, text);
  await session.flush([draftId]);
  return draftId;
}

function deletedIds(): readonly string[] {
  return cloud.deletes.map(({ draftId }) => draftId).sort();
}

const closedQuestion = (target: DraftTarget): boolean =>
  target.chatId === RIG_ADDRESS.chatId && target.blockId === RIG_BLOCK_ID;
const deletedChat = (target: DraftTarget): boolean =>
  target.epicId === RIG_ADDRESS.epicId && target.chatId === RIG_ADDRESS.chatId;
const deletedTask = (target: DraftTarget): boolean =>
  target.epicId === RIG_ADDRESS.epicId;

beforeEach(() => {
  installFreshIndexedDb();
  window.localStorage.clear();
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
    ],
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
  cloud = new FakeDraftCloud("user-1");
  binding.current = { hostClient: cloud.hostClient };
  registerDraftComputers(
    new Map([[COMPUTER, { kind: "team", id: "team-1", name: "Team" }]]),
  );
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  useNewConversationModalStore.getState().resetForTests();
  forgetDraftComputers();
  useAuthStore.getState().setSignedOut();
  binding.current = null;
  vi.useRealTimers();
});

describe("drafts for what is gone for good", () => {
  it("deletes a closed question's held draft and each listed one, also one refused here", async () => {
    const session = await openSession();
    const composer = await typeAndSave(session, COMPOSER, "a message");
    const held = await typeAndSave(session, QUESTION, "answered here");
    // Another device's answers to the same question: this one holds its own.
    cloud.put(QUESTION.document("answers-elsewhere", 1, "answered elsewhere"));
    await session.refresh();
    expect(QUESTION.held()).toMatchObject({ draftId: held });

    notifyDraftTargetsGone({ hostId: COMPUTER, includes: closedQuestion });
    await settle();

    expect(deletedIds()).toEqual([held, "answers-elsewhere"].sort());
    expect(QUESTION.held()).toBeNull();
    expect(COMPOSER.held()).toMatchObject({ draftId: composer });
  });

  it("deletes nothing for a person's computer, which does that itself", async () => {
    registerPersonalDraftComputers("user-1", [COMPUTER]);
    const held = QUESTION.type(COMPUTER, "answered here");

    notifyDraftTargetsGone({ hostId: COMPUTER, includes: closedQuestion });
    await settle();

    expect(cloud.deletes).toEqual([]);
    expect(QUESTION.held()).toMatchObject({ draftId: held });
  });

  it("keeps the drafts of a task with the same id on another computer", async () => {
    const session = await openSession();
    const composer = await typeAndSave(session, COMPOSER, "a message");
    cloud.put(COMPOSER.document("elsewhere", 1, "from another device"));
    await session.refresh();
    const deletedOn = (hostId: string) => ({
      hostId,
      includes: (target: DraftTarget, computer: string | null) =>
        deletedTask(target) && computer === hostId,
    });

    notifyDraftTargetsGone(deletedOn("host-other"));
    await settle();
    expect(cloud.deletes).toEqual([]);
    expect(COMPOSER.held()).toMatchObject({ draftId: composer });

    notifyDraftTargetsGone(deletedOn(COMPUTER));
    await settle();
    expect(deletedIds()).toEqual([composer, "elsewhere"].sort());
    expect(COMPOSER.held()).toBeNull();
  });

  it("deletes a deleted chat's composer and question drafts, and nothing else", async () => {
    const session = await openSession();
    const composer = await typeAndSave(session, COMPOSER, "a message");
    const question = await typeAndSave(session, QUESTION, "an answer");
    const newChat = await typeAndSave(session, NEW_CHAT, "a new chat");

    notifyDraftTargetsGone({ hostId: COMPUTER, includes: deletedChat });
    await settle();

    expect(deletedIds()).toEqual([composer, question].sort());
    expect(COMPOSER.held()).toBeNull();
    expect(QUESTION.held()).toBeNull();
    expect(NEW_CHAT.held()).toMatchObject({ draftId: newChat });
  });

  it("deletes all of a deleted task's own", async () => {
    const session = await openSession();
    const composer = await typeAndSave(session, COMPOSER, "a message");
    const question = await typeAndSave(session, QUESTION, "an answer");
    const newChat = await typeAndSave(session, NEW_CHAT, "a new chat");

    notifyDraftTargetsGone({
      hostId: null,
      includes: (target) => target.epicId === "epic-other",
    });
    await settle();
    expect(cloud.deletes).toEqual([]);

    notifyDraftTargetsGone({ hostId: null, includes: deletedTask });
    await settle();
    expect(deletedIds()).toEqual([composer, question, newChat].sort());
    expect(NEW_CHAT.held()).toBeNull();
  });

  it("goes to the pool directly when the computer has no session", async () => {
    const session = await openSession();
    const composer = await typeAndSave(session, COMPOSER, "a message");
    releaseDraftMirrorSession(COMPUTER);

    notifyDraftTargetsGone({ hostId: null, includes: deletedChat });
    await settle();

    expect(cloud.deletes).toEqual([
      { draftId: composer, expectedRevision: null },
    ]);
    expect(cloud.document(composer)).toBeNull();
    expect(COMPOSER.held()).toBeNull();
  });

  it("deletes and does not install a listed cloud draft whose target became gone while listing was in flight", async () => {
    cloud.put(COMPOSER.document("gone-chat-draft", 1, "for deleted chat"));
    cloud.put(
      QUESTION.document("gone-question-draft", 1, "for closed question"),
    );
    cloud.put(NEW_CHAT.document("keep-new-chat-draft", 1, "for open task"));
    const firstList = Promise.withResolvers<void>();
    cloud.handlers.list = async (request) => {
      await firstList.promise;
      return cloud.serve.list(request);
    };
    acquireDraftMirrorSession({
      hostId: COMPUTER,
      client: cloud.client,
      streamClient: null,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    notifyDraftTargetsGone({ hostId: COMPUTER, includes: deletedChat });
    firstList.resolve();
    await settle();

    expect(deletedIds()).toEqual(
      ["gone-chat-draft", "gone-question-draft"].sort(),
    );
    expect(cloud.document("gone-chat-draft")).toBeNull();
    expect(cloud.document("gone-question-draft")).toBeNull();
    expect(COMPOSER.held()).toBeNull();
    expect(QUESTION.held()).toBeNull();
    expect(NEW_CHAT.held()).toMatchObject({ draftId: "keep-new-chat-draft" });
  });

  it("keeps a question draft opened after a snapshot while a cloud listing is in flight", async () => {
    const firstList = Promise.withResolvers<void>();
    cloud.handlers.list = async (request) => {
      await firstList.promise;
      return cloud.serve.list(request);
    };
    acquireDraftMirrorSession({
      hostId: COMPUTER,
      client: cloud.client,
      streamClient: null,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    notifyDraftTargetsGone({
      hostId: COMPUTER,
      includes: ({ epicId, chatId, blockId }, computer) =>
        epicId === RIG_ADDRESS.epicId &&
        chatId === RIG_ADDRESS.chatId &&
        blockId !== null &&
        (computer === null || computer === COMPUTER),
      listedOnly: true,
    });
    cloud.put(QUESTION.document("live-answers", 1, "being answered elsewhere"));
    firstList.resolve();
    await settle();

    expect(cloud.deletes).toEqual([]);
    expect(QUESTION.held()).toMatchObject({ draftId: "live-answers" });
  });
});
