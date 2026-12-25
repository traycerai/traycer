/**
 * Which half-answered questions a chat's stream closes, on this device and,
 * for a computer that keeps no drafts, in the cloud.
 *
 * Real: the chat store, the interview draft store and the coordinator's
 * delete. Faked: the chat stream and the pool's draft methods.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { installFreshIndexedDb } from "@/lib/composer/__tests__/fake-idb";
import {
  acquireDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import {
  forgetDraftComputers,
  registerDraftComputers,
} from "@/lib/drafts/__tests__/draft-computers";
import { interviewDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { FakeDraftCloud } from "@/lib/drafts/__tests__/fake-draft-cloud";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  selectInterviewDraft,
  useInterviewDraftStore,
} from "@/stores/composer/interview-draft-store";
import {
  answerRange,
  CHAT_ID,
  createServedHarness,
  emitSnapshot,
  emitWindowedSnapshot,
  EPIC_ID,
  HOST_ID,
  OWNER_ID,
  type Harness,
} from "./reaction-store-harness";

const binding = vi.hoisted(() => ({ current: null as object | null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => binding.current,
}));

const ADDRESS = { epicId: EPIC_ID, chatId: CHAT_ID };
let cloud: FakeDraftCloud;
let harness: Harness;
/** Resolves once the cloud is asked for its first delete. */
let deleteAsked: Promise<void>;

/** Half answers `blockId` and answers with the draft's id. */
function halfAnswer(blockId: string): string {
  useInterviewDraftStore.getState().saveDraft(ADDRESS, blockId, {
    pageIndex: 0,
    answers: [{ selected: ["Alpha"], otherText: "", otherSelected: false }],
  });
  const draftId = draftIdOf(blockId);
  if (draftId === null) throw new Error("the question minted no draft");
  return draftId;
}

function draftIdOf(blockId: string): string | null {
  return (
    selectInterviewDraft(
      useInterviewDraftStore.getState().draftsByAddress,
      ADDRESS,
      blockId,
    )?.draftId ?? null
  );
}

function open(servingHostId: string, pending: readonly string[]): void {
  harness = createServedHarness(servingHostId);
  harness.callbacks().onConnectionStatus("open", null, null, null);
  emitSnapshot(harness, {
    pendingInterviews: pending.map((blockId) => ({ blockId, requestedAt: 2 })),
  });
}

function deletedIds(): readonly string[] {
  return cloud.deletes.map(({ draftId }) => draftId);
}

beforeEach(() => {
  installFreshIndexedDb();
  window.localStorage.clear();
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: OWNER_ID, username: OWNER_ID },
  });
  cloud = new FakeDraftCloud(OWNER_ID);
  const asked = Promise.withResolvers<void>();
  deleteAsked = asked.promise;
  cloud.handlers.delete = (request) => {
    asked.resolve();
    return cloud.serve.delete(request);
  };
  binding.current = { hostClient: cloud.hostClient };
  registerDraftComputers(
    new Map([[HOST_ID, { kind: "team", id: "team-1", name: "Team" }]]),
  );
});

afterEach(() => {
  harness.handle.dispose();
  resetDraftMirrorCoordinatorForTests();
  useInterviewDraftStore.setState({ draftsByAddress: {} });
  forgetDraftComputers();
  useAuthStore.getState().setSignedOut();
  binding.current = null;
  vi.useRealTimers();
});

describe("the questions a chat's stream closes", () => {
  it("drops none for a snapshot the pool serves, which lists no question", async () => {
    const held = halfAnswer("block-1");

    open(POOL_HOST_ID, []);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(draftIdOf("block-1")).toBe(held);
    expect(deletedIds()).toEqual([]);
  });

  it("drops the ones the computer's own snapshot does not list as open", async () => {
    const closed = halfAnswer("block-closed");
    const stillOpen = halfAnswer("block-open");

    open(HOST_ID, ["block-open"]);

    expect(draftIdOf("block-closed")).toBeNull();
    expect(draftIdOf("block-open")).toBe(stillOpen);
    await deleteAsked;
    expect(deletedIds()).toEqual([closed]);
  });

  it("drops none for a late snapshot whose transcript is refused", async () => {
    open(HOST_ID, []);
    const asked = [{ blockId: "block-1", requestedAt: 2 }];
    emitWindowedSnapshot(harness, { pendingInterviews: asked });
    emitWindowedSnapshot(harness, {
      indexRevision: 2,
      pendingInterviews: asked,
    });
    const held = halfAnswer("block-1");

    emitWindowedSnapshot(harness, { indexRevision: 1, pendingInterviews: [] });

    await vi.advanceTimersByTimeAsync(1_000);
    expect(draftIdOf("block-1")).toBe(held);
    expect(deletedIds()).toEqual([]);
  });

  it("drops none for a refused snapshot that came while an accepted one waited for its rows", async () => {
    open(HOST_ID, []);
    const waiting = {
      rowCount: 1,
      tail: { fromOrdinal: 1, messages: [], events: [] },
    };
    emitWindowedSnapshot(harness, {
      ...waiting,
      indexRevision: 2,
      pendingInterviews: [{ blockId: "block-1", requestedAt: 2 }],
    });
    const held = halfAnswer("block-1");
    emitWindowedSnapshot(harness, {
      ...waiting,
      indexRevision: 1,
      pendingInterviews: [],
    });

    answerRange(harness);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(harness.handle.store.getState().messages).toHaveLength(1);
    expect(draftIdOf("block-1")).toBe(held);
    expect(deletedIds()).toEqual([]);
  });

  it("drops the ones an accepted snapshot closes once its rows are in", async () => {
    open(HOST_ID, ["block-1"]);
    const closed = halfAnswer("block-1");
    emitWindowedSnapshot(harness, {
      rowCount: 1,
      tail: { fromOrdinal: 1, messages: [], events: [] },
      pendingInterviews: [],
    });
    expect(draftIdOf("block-1")).toBe(closed);

    answerRange(harness);

    expect(draftIdOf("block-1")).toBeNull();
    await deleteAsked;
    expect(deletedIds()).toEqual([closed]);
  });

  it.each(["interviewAnswered", "interviewErrored"] as const)(
    "deletes the cloud draft of a question on %s",
    async (kind) => {
      open(HOST_ID, ["block-1", "block-2"]);
      const closed = halfAnswer("block-1");
      const other = halfAnswer("block-2");

      const frame = {
        hasBinaryPayload: false as const,
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        blockId: "block-1",
        settlementId: null,
        settlementSource: null,
        delivery: null,
      };
      if (kind === "interviewAnswered")
        harness.callbacks().onInterviewAnswered({
          ...frame,
          kind,
          answers: [],
          resolvedAt: 4,
        });
      else
        harness.callbacks().onInterviewErrored({
          ...frame,
          kind,
          reason: "cancelled",
          resolvedAt: 4,
          outcome: "failed",
          draftAnswers: [],
        });

      await deleteAsked;
      expect(deletedIds()).toEqual([closed]);
      expect(draftIdOf("block-2")).toBe(other);
    },
  );

  it("keeps a same-id question draft listed on another computer when this computer's snapshot closes it", async () => {
    const team = { kind: "team", id: "team-1", name: "Team" } as const;
    registerDraftComputers(
      new Map([
        [HOST_ID, team],
        ["host-other", team],
      ]),
    );
    const ownClosed = halfAnswer("block-closed");
    const otherDraftId = "other-host-question";
    cloud.put({
      ...interviewDocument(otherDraftId, 1, ADDRESS, "block-closed"),
      ownerHostId: "host-other",
      adoption: { state: "adopted", hostId: "host-other" },
    });
    const otherSession = acquireDraftMirrorSession({
      hostId: "host-other",
      client: cloud.client,
      streamClient: null,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    await otherSession.refresh();

    open(HOST_ID, []);

    await vi.advanceTimersByTimeAsync(1_000);
    expect(draftIdOf("block-closed")).toBeNull();
    expect(deletedIds()).toEqual([ownClosed]);
    expect(cloud.document(otherDraftId)).not.toBeNull();
  });

  it("keeps a question opened after an accepted snapshot while a cloud listing is in flight", async () => {
    const firstList = Promise.withResolvers<void>();
    cloud.handlers.list = async (request) => {
      await firstList.promise;
      return cloud.serve.list(request);
    };
    acquireDraftMirrorSession({
      hostId: HOST_ID,
      client: cloud.client,
      streamClient: null,
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });

    open(HOST_ID, []);
    harness.callbacks().onInterviewRequested({
      kind: "interviewRequested",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      blockId: "block-new",
      requestedAt: 4,
    });
    cloud.put({
      ...interviewDocument("live-answers", 1, ADDRESS, "block-new"),
      ownerHostId: HOST_ID,
      adoption: { state: "adopted", hostId: HOST_ID },
    });
    firstList.resolve();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(cloud.deletes).toEqual([]);
    expect(draftIdOf("block-new")).toBe("live-answers");
  });
});
