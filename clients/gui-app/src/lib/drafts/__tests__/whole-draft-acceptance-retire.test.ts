import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  canonicalJsonStringify,
  isJsonValue,
} from "@traycer/protocol/persistence/chat-sync/json";
import {
  utf8Bytes,
  webCryptoSha256Hex,
} from "@traycer-clients/shared/cloud-chat/bytes";
import { serializeDraftHeadDocumentV11 } from "@traycer/protocol/persistence/draft/document";
import {
  draftComposerHeadSchemaV11,
  type DraftComposerHeadV11,
} from "@traycer/protocol/persistence/draft/schemas";
import { resetDraftMirrorCoordinatorForTests } from "@/lib/drafts/draft-mirror-coordinator";
import { drainPoolDraftEdits } from "@/lib/drafts/pool-drafts";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import {
  pendingWholeDraftAcceptances,
  recordWholeDraftAcceptance,
  submittedWholeDraftWitness,
  wholeDraftWasDeleted,
  resetLandingDraftRetirementsForTests,
} from "@/lib/drafts/landing-draft-retirement";
import {
  retireSentWholeDraft,
  flushAcceptedWholeDraftDeletes,
  wholeLandingDraft,
  wholeDraftSubmissionIsSuppressed,
} from "@/lib/drafts/save-unsent-whole-draft";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  emptyLandingDraftWorkspaceSnapshot,
  useLandingDraftStore,
} from "@/stores/home/landing-draft-store";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";

/**
 * The pool is the only thing faked: its request surface. The accepted send
 * hands its source row to the retirement receipt. The named Drafts drain
 * retries a delete the pool refused.
 */

const pool = vi.hoisted(() => ({
  request: vi.fn<(method: string, params: unknown) => Promise<unknown>>(),
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (load) => ({
    ...(await load<
      typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
    >()),
    readProcessHostRpcTierPlan: () => ({ pool: {} }),
  }),
);
vi.mock("@/lib/host/runtime", async (load) => ({
  ...(await load<typeof import("@/lib/host/runtime")>()),
  getAppHostClientSnapshot: () => ({}),
}));
vi.mock("@/lib/host/binding-host-client", () => ({
  resolvePoolTierHostClient: () => ({ request: pool.request }),
}));
vi.mock("@/lib/host/read-negotiated-method-version", () => ({
  readNegotiatedMethodVersion: () => ({ major: 1, minor: 0 }),
}));

const USER = "user-accept";
const SOURCE_ID = "3f856fd4-f92a-4622-9a51-896bbdc38989";
const ACTION = "send-action";
const SCOPE = "drafts-scope";

const FIRST_HEAD = draftComposerHeadSchemaV11.parse({
  dialect: "draft/v1",
  schemaVersion: { major: 1, minor: 1 },
  kind: "draft",
  surfaceKind: "landing",
  lastTouchedAt: 1,
  target: { epicId: null, chatId: null, blockId: null },
  hostLocal: { hostId: POOL_HOST_ID, workspace: null },
  portable: {
    content: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "submitted" }] },
      ],
    },
    selection: null,
    composerMode: "chat",
    runSettings: null,
    blobHashes: [],
    closed: true,
    annotations: [],
  },
});
const EDITED_HEAD = draftComposerHeadSchemaV11.parse({
  ...FIRST_HEAD,
  lastTouchedAt: 2,
  portable: {
    ...FIRST_HEAD.portable,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "edited after Send" }],
        },
      ],
    },
  },
});

async function headDigest(head: DraftComposerHeadV11): Promise<string> {
  if (!isJsonValue(head)) throw new Error("expected a JSON head");
  return webCryptoSha256Hex(utf8Bytes(canonicalJsonStringify(head)));
}

async function installSource(
  head: DraftComposerHeadV11,
  scopeId: string | undefined,
): Promise<boolean> {
  return useLandingDraftStore.getState().installLandingDraft({
    id: SOURCE_ID,
    replaceWholeDraft: wholeLandingDraft(SOURCE_ID),
    wholeDraftAnnotations: [],
    wholeDraftScopeId: scopeId,
    wholeDraftHeadSha256: await headDigest(head),
    content: head.portable.content,
    selection: null,
    lastTouchedAt: head.lastTouchedAt,
    settings: null,
    composerMode: "chat",
    workspace: emptyLandingDraftWorkspaceSnapshot(),
    closed: true,
    returnedSandbox: null,
    namedHostId: null,
    durability: "saved",
  });
}

function sourceWitness(): string {
  const source = wholeLandingDraft(SOURCE_ID);
  if (source === undefined) throw new Error("expected the whole source");
  return submittedWholeDraftWitness(source);
}

async function mockCloudHead(
  head: DraftComposerHeadV11,
  failFirstDelete: boolean,
): Promise<void> {
  const json = serializeDraftHeadDocumentV11({
    ...head,
    operationId: SOURCE_ID,
    requestSha256: await headDigest(head),
  });
  const sha256 = await webCryptoSha256Hex(utf8Bytes(json));
  let fail = failFirstDelete;
  pool.request.mockImplementation((method) => {
    if (method === "drafts.list")
      return Promise.resolve({
        drafts: [],
        tombstones: [],
        snapshotSeq: 0,
        scopeId: SCOPE,
      });
    if (method === "epic.resolveCloudChatHead")
      return Promise.resolve({
        outcome: { status: "ok", head: json, headSha256: sha256 },
      });
    if (!fail) return Promise.resolve({ kind: "deleted", draftId: SOURCE_ID });
    fail = false;
    return Promise.reject(new Error("pool offline"));
  });
}

function deleteRequests(): ReadonlyArray<unknown> {
  return pool.request.mock.calls
    .filter((call) => call[0] === "drafts.mutateWhole")
    .map((call) => call[1]);
}

beforeEach(() => {
  window.localStorage.clear();
  useInitialChatHandoffStore.setState({ handoffs: {} });
  resetLandingDraftRetirementsForTests();
  resetDraftMirrorCoordinatorForTests();
  useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: USER, username: USER },
  });
  pool.request.mockReset();
});

afterEach(() => {
  resetDraftMirrorCoordinatorForTests();
  resetLandingDraftRetirementsForTests();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("an accepted send's whole source draft", () => {
  it("suppresses the accepted head and a fresh pool drain re-reads it before retrying a refused delete", async () => {
    await mockCloudHead(FIRST_HEAD, true);
    expect(await installSource(FIRST_HEAD, SCOPE)).toBe(true);
    expect(retireSentWholeDraft(SOURCE_ID, sourceWitness(), USER, ACTION)).toBe(
      true,
    );
    expect(wholeLandingDraft(SOURCE_ID)).toBeUndefined();
    await vi.waitFor(() => expect(deleteRequests()).toHaveLength(1));
    expect(pendingWholeDraftAcceptances(USER, SOURCE_ID)).toHaveLength(1);

    resetDraftMirrorCoordinatorForTests();
    await drainPoolDraftEdits(USER);
    expect(wholeDraftWasDeleted(SOURCE_ID, USER, SCOPE)).toBe(true);
    expect(deleteRequests()).toEqual([
      { kind: "delete", draftId: SOURCE_ID, scopeId: SCOPE },
      { kind: "delete", draftId: SOURCE_ID, scopeId: SCOPE },
    ]);
    expect(
      pool.request.mock.calls.filter(
        ([method]) => method === "epic.resolveCloudChatHead",
      ),
    ).toHaveLength(2);
    expect(
      pool.request.mock.calls.filter(([method]) => method === "drafts.list"),
    ).toHaveLength(2);
  });

  it("does not replay a scoped receipt against a replacement scope with the same head", async () => {
    await mockCloudHead(FIRST_HEAD, true);
    expect(await installSource(FIRST_HEAD, SCOPE)).toBe(true);
    expect(retireSentWholeDraft(SOURCE_ID, sourceWitness(), USER, ACTION)).toBe(
      true,
    );
    await vi.waitFor(() => expect(deleteRequests()).toHaveLength(1));

    const replacementScope = "replacement-drafts-scope";
    await flushAcceptedWholeDraftDeletes(SOURCE_ID, replacementScope);
    expect(deleteRequests()).toEqual([
      { kind: "delete", draftId: SOURCE_ID, scopeId: SCOPE },
    ]);
    expect(await installSource(FIRST_HEAD, replacementScope)).toBe(true);
    expect(wholeLandingDraft(SOURCE_ID)?.wholeDraftScopeId).toBe(
      replacementScope,
    );
  });

  it.each(["pending", "deleted"] as const)(
    "does not apply a legacy %s receipt to the same head in a verified scope",
    async (deleteState) => {
      await mockCloudHead(FIRST_HEAD, false);
      expect(await installSource(FIRST_HEAD, undefined)).toBe(true);
      const key = `${persistKey(STORE_KEYS.landingDraftRetirement)}:accepted:${SOURCE_ID}:${ACTION}`;
      localStorage.setItem(
        key,
        JSON.stringify({
          draftId: SOURCE_ID,
          userId: USER,
          witness: sourceWitness(),
          deleteState,
        }),
      );
      expect(wholeDraftSubmissionIsSuppressed(SOURCE_ID)).toBe(true);
      useLandingDraftStore.setState({ drafts: [], activeDraftId: null });

      await flushAcceptedWholeDraftDeletes(SOURCE_ID, SCOPE);
      expect(deleteRequests()).toEqual([]);
      expect(pendingWholeDraftAcceptances(USER, SOURCE_ID)).toEqual([]);
      expect(wholeDraftWasDeleted(SOURCE_ID, USER, SCOPE)).toBe(false);
      expect(await installSource(FIRST_HEAD, SCOPE)).toBe(true);
      expect(wholeDraftSubmissionIsSuppressed(SOURCE_ID)).toBe(false);
    },
  );

  it("keeps a different cloud head visible and suppresses the exact accepted head after the edit", async () => {
    await mockCloudHead(EDITED_HEAD, false);
    expect(await installSource(FIRST_HEAD, SCOPE)).toBe(true);
    expect(retireSentWholeDraft(SOURCE_ID, sourceWitness(), USER, ACTION)).toBe(
      true,
    );
    await flushAcceptedWholeDraftDeletes(SOURCE_ID, undefined);

    expect(deleteRequests()).toEqual([]);
    expect(wholeDraftWasDeleted(SOURCE_ID, USER, SCOPE)).toBe(false);
    expect(await installSource(EDITED_HEAD, SCOPE)).toBe(true);
    expect(await installSource(FIRST_HEAD, SCOPE)).toBe(false);
    expect(wholeLandingDraft(SOURCE_ID)?.content).toEqual(
      EDITED_HEAD.portable.content,
    );
  });

  it("does not send a delete when this window already holds a newer edit", async () => {
    await mockCloudHead(FIRST_HEAD, false);
    expect(await installSource(FIRST_HEAD, SCOPE)).toBe(true);
    const witness = sourceWitness();
    useLandingDraftStore.getState().setDraftComposerMode(SOURCE_ID, "terminal");
    expect(retireSentWholeDraft(SOURCE_ID, witness, USER, ACTION)).toBe(true);
    await flushAcceptedWholeDraftDeletes(SOURCE_ID, undefined);
    expect(wholeLandingDraft(SOURCE_ID)?.composerMode).toBe("terminal");
    expect(deleteRequests()).toEqual([]);
    expect(pendingWholeDraftAcceptances(USER, SOURCE_ID)).toEqual([]);
    useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
    await flushAcceptedWholeDraftDeletes(SOURCE_ID, SCOPE);
    expect(deleteRequests()).toEqual([]);
    expect(await installSource(FIRST_HEAD, SCOPE)).toBe(false);
  });
  it.each(["ledger", "handoff"] as const)(
    "settles the %s delete when projection admission first sees a different head",
    async (proof) => {
      await mockCloudHead(FIRST_HEAD, false);
      expect(await installSource(FIRST_HEAD, SCOPE)).toBe(true);
      const witness = sourceWitness();
      if (proof === "ledger") {
        expect(
          recordWholeDraftAcceptance({
            draftId: SOURCE_ID,
            actionId: ACTION,
            userId: USER,
            witness,
          }),
        ).toBe(true);
      } else {
        const scope = { epicId: "epic", userId: USER, hostId: "computer" };
        const handoff = useInitialChatHandoffStore.getState();
        handoff.register({
          ...scope,
          chatId: "chat",
          content: FIRST_HEAD.portable.content,
          sourceWholeDraftId: SOURCE_ID,
          sourceWholeDraftWitness: witness,
          settings: PICKED_SETTINGS,
          worktreeIntent: null,
          placement: null,
          clientActionId: ACTION,
          messageId: "message",
          createdAt: 1,
        });
        expect(handoff.markInitialTurnStarted(scope, "chat")).toBe(true);
      }

      const readingHead = Promise.withResolvers<void>();
      const allowRead = Promise.withResolvers<void>();
      const answerCloud = pool.request.getMockImplementation();
      if (answerCloud === undefined) throw new Error("missing cloud fixture");
      pool.request.mockImplementation(async (method, params) => {
        if (method === "epic.resolveCloudChatHead") {
          readingHead.resolve();
          await allowRead.promise;
        }
        return answerCloud(method, params);
      });
      const deleting =
        proof === "ledger"
          ? flushAcceptedWholeDraftDeletes(SOURCE_ID, SCOPE)
          : Promise.resolve();
      try {
        if (proof === "ledger")
          await Promise.race([readingHead.promise, deleting]);
        expect(await installSource(EDITED_HEAD, SCOPE)).toBe(true);
        expect(wholeLandingDraft(SOURCE_ID)?.content).toEqual(
          EDITED_HEAD.portable.content,
        );
        useLandingDraftStore.setState({ drafts: [], activeDraftId: null });
      } finally {
        allowRead.resolve();
        await deleting;
      }

      expect(pendingWholeDraftAcceptances(USER, SOURCE_ID)).toEqual([]);
      await flushAcceptedWholeDraftDeletes(SOURCE_ID, SCOPE);
      expect(deleteRequests()).toEqual([]);
      expect(await installSource(FIRST_HEAD, SCOPE)).toBe(false);
    },
  );
});
