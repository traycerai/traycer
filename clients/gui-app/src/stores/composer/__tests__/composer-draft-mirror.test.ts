import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftWrite } from "@traycer/protocol/host";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import {
  acquireDraftMirrorSession,
  bindComposerDraftHost,
  collectDraftMirrorDirtyWrites,
  resetDraftMirrorCoordinatorForTests,
} from "@/lib/drafts/draft-mirror-coordinator";
import { documentFields } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { signallingDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { createAccountHost } from "@/lib/host/__tests__/account-host-fixtures";
import { PhoneDraftCommits } from "@/lib/persist/phone-draft-commits";
import { phoneDraftRowKey } from "@/lib/persist/phone-draft-journal";
import {
  ACCT_A,
  COMPOSER_KEY,
  refuseSecondAppend,
  typed,
} from "@/lib/persist/__tests__/per-account-task-drafts-phone.fixture";
import {
  collectComposerDirtyWrites,
  readComposerDraftSnapshot,
  applyComposerHostDelete,
  dropComposerAbsentFromList,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import {
  installComposerWebLocks,
  removeComposerWebLocks,
  type ComposerWebLocks,
} from "./composer-web-locks-fixture";

const EMPTY = {
  type: "doc" as const,
  content: [{ type: "paragraph" }],
};

const TYPED = {
  type: "doc" as const,
  content: [
    { type: "paragraph", content: [{ type: "text", text: "keep me" }] },
  ],
};

let locks: ComposerWebLocks;

beforeEach(async () => {
  locks = installComposerWebLocks();
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-mirror", username: "user-mirror" },
  });
  await useComposerDraftStore.persist.rehydrate();
});

afterEach(() => {
  useAuthStore.getState().setSignedOut();
  removeComposerWebLocks();
  window.localStorage.clear();
});

describe("composer draft host-mirror bookkeeping", () => {
  beforeEach(() => {
    useComposerDraftStore.setState({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
    });
    resetDraftMirrorCoordinatorForTests();
  });

  afterEach(() => {
    useComposerDraftStore.setState({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
    });
    resetDraftMirrorCoordinatorForTests();
  });

  it("mirrors a draft carrying a canvas annotation without the annotation, which stays in the local store", async () => {
    bindComposerDraftHost(epic1Chat("chat-canvas"), "host-a");
    const canvasAnnotation = canvasAnnotationRecordSchema.parse({
      kind: "browser-annotation",
      annotationId: "canvas-ann-1",
      source: {
        kind: "canvas",
        artifactId: "artifact-1",
        boardPath: "boards/hero.html",
        canvasPage: null,
        artifactTitle: "Hero",
      },
      capturedAt: 1,
      comment: "canvas-only comment",
      counts: { elements: 1, regions: 0, strokes: 0 },
      elements: [],
      imageFileName: null,
      imageHash: null,
    });
    const store = useComposerDraftStore.getState();
    store.setSnapshot(epic1Chat("chat-canvas"), TYPED, null);
    store.addBrowserAnnotation(epic1Chat("chat-canvas"), canvasAnnotation);

    await locks.idle();
    const dirty = collectDraftMirrorDirtyWrites("host-a");

    expect(dirty).toHaveLength(1);
    const serialized = JSON.stringify(dirty[0]?.write);
    expect(serialized).toContain("keep me");
    expect(serialized).not.toContain("canvas-ann-1");
    expect(serialized).not.toContain("canvas-only comment");
    expect(
      useComposerDraftStore.getState().drafts[
        chatDraftKey(epic1Chat("chat-canvas"))
      ]?.browserAnnotations,
    ).toEqual([canvasAnnotation]);
  });

  it("does not clear typed content when another host's list omits the draft", () => {
    useComposerDraftStore.setState({
      drafts: {
        [chatDraftKey(epic1Chat("chat-x"))]: {
          content: TYPED,
          selection: { from: 1, to: 8 },
          browserAnnotations: [],
          resetEpoch: 3,
          revision: 2,
          draftId: "draft-x",
          hostRevision: 4,
          lastTouchedAt: 1,
          generation: 1,
          syncedGeneration: 1,
          ownerHostId: null,
          origin: null,
          supersedes: null,
          publication: null,
          chatTitle: null,
          epicTitle: null,
        },
      },
    });
    dropComposerAbsentFromList(
      "host-b",
      new Set(),
      new Map([[chatDraftKey(epic1Chat("chat-x")), "host-a"]]),
    );
    const draft =
      useComposerDraftStore.getState().drafts[
        chatDraftKey(epic1Chat("chat-x"))
      ];
    expect(draft?.content).toEqual(TYPED);
    expect(draft?.resetEpoch).toBe(3);
    expect(draft?.hostRevision).toBe(4);
  });

  it("clears a stale second-window editor when the host delete frame arrives", () => {
    useComposerDraftStore
      .getState()
      .setSnapshot(epic1Chat("chat-window-b"), TYPED, {
        from: 1,
        to: 8,
      });
    const before =
      useComposerDraftStore.getState().drafts[
        chatDraftKey(epic1Chat("chat-window-b"))
      ];
    if (before?.draftId === null || before?.draftId === undefined) {
      throw new Error("missing draft id");
    }

    applyComposerHostDelete(before.draftId);

    const after =
      useComposerDraftStore.getState().drafts[
        chatDraftKey(epic1Chat("chat-window-b"))
      ];
    expect(after?.content).toEqual(EMPTY);
    expect(after?.resetEpoch).toBe(before.resetEpoch + 1);
  });
});

/**
 * `collectComposerDirtyWrites` withholds a dirty draft that is EMPTY and has
 * never been typed into (`revision === 0`): a caret move alone mints a
 * `draftId` and bumps `generation`, so publishing it would mint a cloud row
 * for an idle composer - the "Untitled draft" junk rows the fix removes.
 *
 * The gate is keyed on `revision`, not on "has no host row yet": a draft whose
 * first upsert committed with its reply lost still reads `hostRevision === 0`,
 * and keying on that would withhold its erasure forever while the cloud went
 * on serving the deleted content.
 */
describe("collectComposerDirtyWrites: never-typed empty draft gate", () => {
  beforeEach(() => {
    useComposerDraftStore.setState({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
    });
  });

  afterEach(() => {
    useComposerDraftStore.setState({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
    });
  });

  it("does not collect a dirty draft that is empty and has never been typed into", async () => {
    useComposerDraftStore.setState({
      drafts: {
        [chatDraftKey(epic1Chat("chat-empty"))]: {
          content: EMPTY,
          selection: null,
          browserAnnotations: [],
          resetEpoch: 0,
          // A caret move alone: `generation` bumped, `revision` did not.
          revision: 0,
          draftId: "draft-empty",
          hostRevision: 0,
          lastTouchedAt: 1,
          generation: 1,
          syncedGeneration: 0,
          ownerHostId: null,
          origin: null,
          supersedes: null,
          publication: null,
          chatTitle: null,
          epicTitle: null,
        },
      },
    });

    await locks.idle();
    expect(collectComposerDirtyWrites()).toEqual([]);
  });

  it("collects the same draft once it has typed content", async () => {
    useComposerDraftStore.setState({
      drafts: {
        [chatDraftKey(epic1Chat("chat-empty"))]: {
          content: TYPED,
          selection: null,
          browserAnnotations: [],
          resetEpoch: 0,
          revision: 1,
          draftId: "draft-empty",
          hostRevision: 0,
          lastTouchedAt: 1,
          generation: 1,
          syncedGeneration: 0,
          ownerHostId: null,
          origin: null,
          supersedes: null,
          publication: null,
          chatTitle: null,
          epicTitle: null,
        },
      },
    });

    await locks.idle();
    const dirty = collectComposerDirtyWrites();
    expect(dirty).toHaveLength(1);
    expect(dirty[0]?.address.chatId).toBe("chat-empty");
    expect(dirty[0]?.draft.content).toEqual(TYPED);
  });

  // The lost-ACK case: typed once (so `revision` moved), that first upsert
  // committed on the host but its reply never arrived (so `hostRevision` is
  // still 0), then erased. A gate keyed on `hostRevision` would withhold this
  // forever and leave the deleted content published.
  it("still collects an erased draft whose first upsert never acked", async () => {
    useComposerDraftStore.setState({
      drafts: {
        [chatDraftKey(epic1Chat("chat-synced"))]: {
          content: EMPTY,
          selection: null,
          browserAnnotations: [],
          resetEpoch: 1,
          revision: 2,
          draftId: "draft-synced",
          hostRevision: 0,
          lastTouchedAt: 1,
          generation: 2,
          syncedGeneration: 1,
          ownerHostId: "host-a",
          origin: "own",
          supersedes: null,
          publication: null,
          chatTitle: null,
          epicTitle: null,
        },
      },
    });

    await locks.idle();
    const dirty = collectComposerDirtyWrites();
    expect(dirty).toHaveLength(1);
    expect(dirty[0]?.address.chatId).toBe("chat-synced");
    expect(dirty[0]?.draft.content).toEqual(EMPTY);
  });
});

/**
 * The race rule: a pending inline image node means its background hash
 * rewrite has not landed yet, and publishing the draft NOW would put the
 * whole base64 snapshot on the wire - the exact megabyte-draft failure this
 * change exists to remove. The rewrite's own document change bumps
 * `generation` again moments later, so the draft is collectable on the next
 * pass regardless.
 */
describe("collectComposerDirtyWrites: pending inline image node race rule", () => {
  const WITH_PENDING_IMAGE: JsonContent = {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "pending-1",
          fileName: "shot.png",
          b64content: "aGVsbG8=",
          mimeType: "image/png",
          size: 5,
        },
      },
    ],
  };

  const WITH_HASH_ONLY_IMAGE: JsonContent = {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "pending-1",
          fileName: "shot.png",
          hash: "a".repeat(64),
          mimeType: "image/png",
          size: 5,
        },
      },
    ],
  };

  beforeEach(() => {
    useComposerDraftStore.setState({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
    });
  });

  afterEach(() => {
    useComposerDraftStore.setState({
      drafts: {},
      pendingSubmittedDraftDeletes: {},
    });
  });

  function draftWith(content: JsonContent) {
    return {
      content,
      selection: null,
      browserAnnotations: [],
      resetEpoch: 0,
      revision: 1,
      draftId: "draft-pending-image",
      hostRevision: 0,
      lastTouchedAt: 1,
      generation: 1,
      syncedGeneration: 0,
      ownerHostId: null,
      origin: null,
      publication: null,
      chatTitle: null,
      epicTitle: null,
      // `supersedes` names the ancestor a fork-only draft replaces (#1913);
      // this fixture is an ordinary draft, which never has one.
      supersedes: null,
    };
  }

  it("does not collect a draft while it still holds a pending (b64content) image node", async () => {
    useComposerDraftStore.setState({
      drafts: {
        [chatDraftKey(epic1Chat("chat-pending"))]:
          draftWith(WITH_PENDING_IMAGE),
      },
    });

    await locks.idle();
    expect(collectComposerDirtyWrites()).toEqual([]);
  });

  it("collects the same draft once the rewrite has landed (hash-only)", async () => {
    useComposerDraftStore.setState({
      drafts: {
        [chatDraftKey(epic1Chat("chat-pending"))]:
          draftWith(WITH_HASH_ONLY_IMAGE),
      },
    });

    await locks.idle();
    const dirty = collectComposerDirtyWrites();
    expect(dirty).toHaveLength(1);
    expect(dirty[0]?.address.chatId).toBe("chat-pending");
  });
});

describe("composer draft mirror publication", () => {
  it("publishes a held edit once after the rejected save is retried", async ({
    onTestFinished,
  }) => {
    const chat = epic1Chat("chat-1");
    const sent: DraftWrite[] = [];
    const published = Promise.withResolvers<void>();
    const host = createAccountHost({
      "drafts.list": () => ({
        drafts: [],
        tombstones: [],
        snapshotSeq: 0,
        scopeId: null,
      }),
      "drafts.upsert": ({ draft }) => {
        sent.push(draft);
        published.resolve();
        return {
          draft: {
            ...documentFields(draft.draftId, 1, draft.target),
            ...draft,
            revision: 1,
            ownerHostId: host.hostId,
            adoption: { state: "adopted", hostId: host.hostId },
          },
        };
      },
    });
    host.signIn(ACCT_A);
    await locks.idle();
    bindComposerDraftHost(chat, host.hostId);
    const subscribed = Promise.withResolvers<void>();
    const session = acquireDraftMirrorSession({
      hostId: host.hostId,
      client: host.client,
      streamClient: signallingDraftStreamClient(subscribed.resolve),
      timing: { debounceMs: 0, maxWaitMs: 0 },
    });
    onTestFinished(() => resetDraftMirrorCoordinatorForTests());
    await subscribed.promise;
    await locks.idle();

    const stored = phoneDraftRowKey(
      COMPOSER_KEY,
      ACCT_A,
      "drafts",
      stampDraftKey(ACCT_A, chatDraftKey(chat)),
    );
    const retryAfterRefusal = await refuseSecondAppend();
    const held = locks.hold();
    const waiting = Promise.withResolvers<void>();
    const wait = vi.spyOn(PhoneDraftCommits.prototype, "wait");
    wait.mockImplementationOnce(function (this: PhoneDraftCommits) {
      wait.mockRestore();
      waiting.resolve();
      return this.wait();
    });
    useComposerDraftStore.getState().replaceDraft(chat, typed("one two"), null);
    const id = readComposerDraftSnapshot(chat).draftId;
    if (id === null) throw new Error("expected a draft id");
    const flushing = session.flush([id]);
    await waiting.promise;
    expect(window.localStorage.getItem(stored)).toBeNull();
    expect(sent).toEqual([]);
    expect(readComposerDraftSnapshot(chat).content).toEqual(typed("one two"));
    held.release();
    await flushing;
    expect(window.localStorage.getItem(stored)).toBeNull();
    expect(sent).toEqual([]);
    expect(readComposerDraftSnapshot(chat).hostRevision).toBe(0);

    const retry = retryAfterRefusal(1);
    retry();
    await published.promise;
    expect(window.localStorage.getItem(stored)).toContain("one two");
    await session.drainWrites([id]);
    await locks.idle();
    expect(sent).toMatchObject([
      {
        draftId: id,
        kind: "chat-composer",
        target: chat,
        portable: { content: typed("one two") },
      },
    ]);
    expect(readComposerDraftSnapshot(chat).hostRevision).toBe(1);
  });
});
