import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { chatDraftKey } from "@traycer-clients/shared/chat-draft-address";
import { legacyComposerDraftId } from "@traycer-clients/shared/legacy-composer-draft-id";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { DESKTOP_STATE_ROUTES } from "../desktop-state-routes";
import {
  DesktopStateService,
  nodeDesktopStateFs,
} from "../desktop-state-service";
import {
  LandingSendStore,
  type LandingDraftCopies,
} from "../landing-send-store";
import { nodeUndeliveredSendsFs } from "../undelivered-sends-store";
import { FakeClock } from "./desktop-state-test-support";
import { savedLandingSends } from "./saved-landing-sends";

const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";
const NEW_CONVERSATION_KEY = "traycer-gui-app:new-conversation-drafts";
const COMPOSER_FILE = "composer-drafts-by-task.json";

const ACCT_A = "acct-a";
const SPECIAL_ACCT = "acct/a@org:1 test";
const SPECIAL_ACCT_B = "acct/b@org:2 test";

const NO_COPIES: LandingDraftCopies = {};
const quiet = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const EMPTY_DOC: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function canvasAnnotation(id: string, comment: string) {
  return canvasAnnotationRecordSchema.parse({
    kind: "browser-annotation",
    annotationId: id,
    source: {
      kind: "canvas",
      artifactId: "artifact-1",
      boardPath: "boards/home.html",
      canvasPage: null,
      artifactTitle: "Study",
    },
    capturedAt: 1_700_000_000_000,
    comment,
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: null,
    imageHash: null,
  });
}

function stampedKey(owner: string, key: string): string {
  return `@${encodeURIComponent(owner)}/${key}`;
}

function neverTypedSerializedRow(draftId: string | null): string {
  return JSON.stringify({
    content: EMPTY_DOC,
    selection: { from: 1, to: 1 },
    browserAnnotations: [],
    resetEpoch: 0,
    revision: 0,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 0,
    syncedGeneration: 0,
    ...(draftId === null ? {} : { draftId }),
  });
}

function typedLegacyRowWithoutId(text: string): string {
  return JSON.stringify({
    content: typed(text),
    selection: { from: 1, to: 1 },
    browserAnnotations: [],
    resetEpoch: 0,
    revision: 1,
    hostRevision: 0,
    lastTouchedAt: 1_700_000_000_000,
    generation: 1,
    syncedGeneration: 0,
  });
}

async function composerStateFromSnapshot(
  service: DesktopStateService,
  requestId: string,
): Promise<Record<string, unknown>> {
  const snapshot = await service.open({
    requestId,
    importReport: { kind: "complete", values: {} },
  });
  const record = snapshot.records[COMPOSER_KEY]?.value;
  if (!isFieldRecord(record) || !isFieldRecord(record.state)) return {};
  return record.state;
}

async function draftsMapFromSnapshot(
  service: DesktopStateService,
  requestId: string,
): Promise<Record<string, unknown>> {
  const state = await composerStateFromSnapshot(service, requestId);
  return isFieldRecord(state.drafts) ? state.drafts : {};
}

async function draftsMapFromDisk(
  directory: string,
): Promise<Record<string, unknown>> {
  const raw = await readFile(join(directory, COMPOSER_FILE), "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (!isFieldRecord(parsed) || !isFieldRecord(parsed.body)) return {};
  if (!isFieldRecord(parsed.body.state)) return {};
  return isFieldRecord(parsed.body.state.drafts)
    ? parsed.body.state.drafts
    : {};
}

describe("per-account draft keys (desktop main process)", () => {
  const directories: string[] = [];
  const cleanupCallbacks: Array<() => Promise<void> | void> = [];

  async function makeDirectory(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), "traycer-per-acct-keys-"));
    directories.push(dir);
    return dir;
  }

  beforeEach(() => {
    cleanupCallbacks.length = 0;
  });

  afterEach(async () => {
    while (cleanupCallbacks.length > 0) {
      const fn = cleanupCallbacks.pop();
      if (fn !== undefined) await fn();
    }
    while (directories.length > 0) {
      const dir = directories.pop();
      if (dir !== undefined) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  async function pendingComposer() {
    const directory = await makeDirectory();
    const options = {
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock: new FakeClock(10_000),
      logger: quiet,
    };
    const service = new DesktopStateService(options);
    await service.load();
    const store = new LandingSendStore({
      ...options,
      fs: nodeUndeliveredSendsFs,
      ledger: service,
    });
    store.load();
    store.attachWindows(() => ["w1", "w2"]);
    const stop = service.trackMirroredDraftRetirements(store);
    cleanupCallbacks.push(async () => {
      stop();
      store.dispose();
      await service.flush();
    });
    const rawKey = chatDraftKey({ epicId: "epic-1", chatId: "chat-1" });
    const key = stampedKey(ACCT_A, rawKey);
    const id = { key: COMPOSER_KEY, accountId: null };
    const row = {
      draftId: "d",
      draftEditId: "w2:1",
      generation: 2,
      syncedGeneration: 0,
      hostRevision: 1,
      content: typed("hello world local"),
      desktopEditBase: typed("hello"),
      desktopEditStart: typed("hello world"),
      lastTouchedAt: 1_700_000_000_000,
      ownerHostId: "host-1",
      origin: "own",
      revision: 1,
      resetEpoch: 0,
      browserAnnotations: [],
      selection: null,
    };
    await service.setItem({
      requestId: "init",
      id,
      value: {
        version: 1,
        state: {
          ownerlessClaim: ACCT_A,
          drafts: { [key]: JSON.stringify(row) },
        },
      },
    });
    await service.flush();
    return { service, store, options, key, rawKey, id, row };
  }

  it.each([false, true])(
    "retains a newer edit's starting text and accepted revision after restart (delayed preference write %s)",
    async (lateCopy) => {
      const { service, options, key, id, row } = await pendingComposer();
      const content = typed("hello new");
      service.acceptComposerSave(
        { kind: "chat-composer", key },
        row.draftId,
        "w1:1",
        { hostId: "host-1", cloud: false, revision: 1, content },
        2,
      );
      await service.flush();
      if (lateCopy) {
        await service.setItem({
          requestId: "late",
          id,
          edit: {
            version: 1,
            fields: [
              {
                kind: "set",
                path: ["drafts", key],
                value: JSON.stringify({ ...row, desktopEditBase: content }),
              },
            ],
          },
        });
        await service.flush();
      }
      const restarted = new DesktopStateService(options);
      await restarted.load();
      const entry = (await draftsMapFromSnapshot(restarted, "read"))[key];
      if (typeof entry !== "string")
        throw new Error("Missing persisted composer");
      const data: unknown = JSON.parse(entry);
      expect(data).toMatchObject({
        hostRevision: 2,
        content: row.content,
        desktopEditStart: row.desktopEditStart,
        desktopEditBase: content,
        syncedGeneration: 0,
      });
    },
  );

  it.each([true, false])(
    "carries a pending save only along its numbering line (cloud save %s)",
    async (cloud) => {
      const { store, rawKey, row } = await pendingComposer();
      const address = { kind: "chat-composer" as const, key: rawKey };
      const claim = store.call(
        {
          kind: "claim-composer-save",
          hostId: "host-1",
          cloud,
          revision: 1,
          attempt: "a",
          release: false,
          acceptedRevision: null,
          accountId: ACCT_A,
          address,
          draftId: row.draftId,
          editId: row.draftEditId,
        },
        "w1",
        NO_COPIES,
      );
      expect(claim.response).toEqual({
        kind: "composer-save",
        result: "claimed",
      });
      const { response } = store.call(
        {
          kind: "author-draft",
          accountId: ACCT_A,
          edit: {
            address,
            draftId: row.draftId,
            editorId: "w2",
            sequence: 2,
            clearRevision: 0,
            row: JSON.stringify({
              ...row,
              generation: 3,
              content: typed("hello world local!"),
            }),
          },
        },
        "w2",
        NO_COPIES,
      );
      if (response.kind !== "draft-authored")
        throw new Error("Missing authored draft");
      expect(response.saving).toEqual(cloud ? undefined : row.content);
    },
  );

  it("keeps a neverTyped stamped composer row when its stamped pendingSubmittedDraftDeletes fence exists and drops unfenced ones", async () => {
    const directory = await makeDirectory();
    const service = new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock: new FakeClock(10_000),
      logger: quiet,
    });
    await service.load();
    const stopRetirements = service.trackMirroredDraftRetirements({
      retiredState: () => "live",
      retirementReady: () => true,
      onRetirementChange: () => () => undefined,
    });
    cleanupCallbacks.push(async () => {
      stopRetirements();
      await service.flush();
    });

    const fencedKey = stampedKey(ACCT_A, "epic-1:chat-fenced");
    const specialFencedKey = stampedKey(SPECIAL_ACCT, "epic-1:chat-special");
    const unfencedKey = stampedKey(ACCT_A, "epic-1:chat-unfenced");

    await service.setItem({
      requestId: "seed-never-typed-fenced",
      id: { key: COMPOSER_KEY, accountId: null },
      value: {
        version: 1,
        state: {
          ownerlessClaim: ACCT_A,
          pendingSubmittedDraftDeletes: {
            [stampedKey(ACCT_A, "draft-fenced")]: {
              hostId: "host-1",
              retract: false,
            },
            [stampedKey(SPECIAL_ACCT, "draft-special")]: {
              hostId: "host-1",
              retract: true,
            },
          },
          drafts: {
            [fencedKey]: neverTypedSerializedRow("draft-fenced"),
            [specialFencedKey]: neverTypedSerializedRow("draft-special"),
            [unfencedKey]: neverTypedSerializedRow("draft-unfenced"),
          },
        },
      },
    });
    await service.flush();

    const servedDrafts = await draftsMapFromSnapshot(service, "snap-1");
    expect(servedDrafts[fencedKey]).toBeDefined();
    expect(servedDrafts[specialFencedKey]).toBeDefined();
    expect(servedDrafts[unfencedKey]).toBeUndefined();

    const persistedDrafts = await draftsMapFromDisk(directory);
    expect(persistedDrafts[fencedKey]).toBeDefined();
    expect(persistedDrafts[specialFencedKey]).toBeDefined();
    expect(persistedDrafts[unfencedKey]).toBeUndefined();
  });

  it("strips the owner stamp in mirroredComposerChatId so legacy rows missing draftId resolve their chat-derived draftId accurately", async () => {
    const directory = await makeDirectory();
    const retiredChatId = "chat-retired";
    const retiredDerivedId = legacyComposerDraftId(retiredChatId);
    const fencedChatId = "chat-legacy-fenced";
    const fencedDerivedId = legacyComposerDraftId(fencedChatId);
    const liveChatId = "chat-legacy-live";

    const service = new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock: new FakeClock(10_000),
      logger: quiet,
    });
    await service.load();
    const stopRetirements = service.trackMirroredDraftRetirements({
      retiredState: (draftId) =>
        draftId === retiredDerivedId ? "retired" : "live",
      retirementReady: () => true,
      onRetirementChange: () => () => undefined,
    });
    cleanupCallbacks.push(async () => {
      stopRetirements();
      await service.flush();
    });

    // Include both URI-encoded special characters and an unencoded colon prefix in
    // `@owner/` so chatDraftAddressFromKey only parses when the owner stamp is stripped.
    const retiredStandardKey = stampedKey(ACCT_A, `epic-1:${retiredChatId}`);
    const retiredColonPrefixKey = `@acct:legacy/epic-1:${retiredChatId}`;
    const fencedMissingIdKey = stampedKey(ACCT_A, `epic-1:${fencedChatId}`);
    const unfencedMissingIdKey = stampedKey(ACCT_A, "epic-1:chat-legacy-bare");
    const liveMissingIdKey = stampedKey(SPECIAL_ACCT, `epic-1:${liveChatId}`);

    await service.setItem({
      requestId: "seed-legacy-derived-ids",
      id: { key: COMPOSER_KEY, accountId: null },
      value: {
        version: 1,
        state: {
          ownerlessClaim: ACCT_A,
          pendingSubmittedDraftDeletes: {
            [stampedKey(ACCT_A, fencedDerivedId)]: {
              hostId: "host-1",
              retract: false,
            },
          },
          drafts: {
            [retiredStandardKey]: typedLegacyRowWithoutId("Should retire"),
            [retiredColonPrefixKey]: typedLegacyRowWithoutId(
              "Should retire with colon owner",
            ),
            [fencedMissingIdKey]: neverTypedSerializedRow(null),
            [unfencedMissingIdKey]: neverTypedSerializedRow(null),
            [liveMissingIdKey]: typedLegacyRowWithoutId("Keep live legacy"),
          },
        },
      },
    });
    await service.flush();

    const servedDrafts = await draftsMapFromSnapshot(service, "snap-1");
    expect(servedDrafts[retiredStandardKey]).toBeUndefined();
    expect(servedDrafts[retiredColonPrefixKey]).toBeUndefined();
    expect(servedDrafts[fencedMissingIdKey]).toBeDefined();
    expect(servedDrafts[unfencedMissingIdKey]).toBeUndefined();
    expect(servedDrafts[liveMissingIdKey]).toBeDefined();

    const persistedDrafts = await draftsMapFromDisk(directory);
    expect(persistedDrafts[retiredStandardKey]).toBeUndefined();
    expect(persistedDrafts[retiredColonPrefixKey]).toBeUndefined();
    expect(persistedDrafts[fencedMissingIdKey]).toBeDefined();
    expect(persistedDrafts[unfencedMissingIdKey]).toBeUndefined();
    expect(persistedDrafts[liveMissingIdKey]).toBeDefined();
  });

  it("stamps boundChatHandBack returnedTo.address.key using the tracked send accountId (including special characters) and round-trips read-chat-draft-return", async () => {
    const directory = await makeDirectory();
    const clock = new FakeClock(10_000);
    const service = new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock,
      logger: quiet,
    });
    await service.load();
    await service.setItem({
      requestId: "init-composer",
      id: { key: COMPOSER_KEY, accountId: null },
      value: { version: 0, state: { drafts: {} } },
    });
    await service.setItem({
      requestId: "init-new-chat",
      id: { key: NEW_CONVERSATION_KEY, accountId: null },
      value: { version: 0, state: { draftPatchesByEpicId: {} } },
    });
    await service.flush();

    const store = new LandingSendStore({
      directory,
      fs: nodeUndeliveredSendsFs,
      clock,
      logger: quiet,
      ledger: service,
    });
    store.load();
    store.attachWindows(() => ["w1"]);
    const stopRetirements = service.trackMirroredDraftRetirements(store);
    cleanupCallbacks.push(async () => {
      stopRetirements();
      store.dispose();
      await service.flush();
    });

    const cases = [
      {
        accountId: ACCT_A,
        epicId: "epic-std",
        chatId: "chat-std",
        messageId: "msg-std",
        actionId: "act-std",
        sandboxReservation: "sbx-std",
        draftId: "draft-std",
      },
      {
        accountId: SPECIAL_ACCT,
        epicId: "epic-special",
        chatId: "chat-special",
        messageId: "msg-sp-a",
        actionId: "act-sp-a",
        sandboxReservation: "sbx-sp-a",
        draftId: "draft-sp-a",
      },
      {
        accountId: SPECIAL_ACCT_B,
        epicId: "epic-special",
        chatId: "chat-special",
        messageId: "msg-sp-b",
        actionId: "act-sp-b",
        sandboxReservation: "sbx-sp-b",
        draftId: "draft-sp-b",
      },
    ] as const;

    for (const entry of cases) {
      const scope = {
        hostId: "host-1",
        accountId: entry.accountId,
        epicId: entry.epicId,
        chatId: entry.chatId,
      };
      const expectedKey = stampedKey(
        entry.accountId,
        chatDraftKey({ epicId: entry.epicId, chatId: entry.chatId }),
      );

      const tracked = store.call(
        {
          kind: "track-chat-draft-send",
          send: {
            ...scope,
            messageId: entry.messageId,
            clientActionId: entry.actionId,
            sandboxReservation: entry.sandboxReservation,
            drafts: [
              {
                draftId: entry.draftId,
                target: { hostId: "host-1", accountId: entry.accountId },
                source: {
                  address: {
                    kind: "new-chat",
                    key: stampedKey(entry.accountId, entry.epicId),
                  },
                  draftId: entry.draftId,
                  row: JSON.stringify({
                    draftId: entry.draftId,
                    content: typed(`Prompt for ${entry.accountId}`),
                  }),
                  clearRevision: 0,
                  observedEditId: null,
                },
              },
            ],
          },
        },
        "w1",
        NO_COPIES,
      ).response;
      expect(tracked.kind).toBe("chat-draft-send-tracked");

      const refused = store.call(
        {
          kind: "refuse-chat-draft-send",
          scope,
          messageId: entry.messageId,
          clientActionId: entry.actionId,
          fromChat: true,
        },
        "w1",
        NO_COPIES,
      ).response;
      expect(refused).toMatchObject({
        kind: "chat-draft-send-settled",
        returned: "slot",
        returnedTo: {
          address: {
            kind: "chat-composer",
            key: expectedKey,
          },
        },
      });
      if (
        refused.kind !== "chat-draft-send-settled" ||
        refused.returnedTo === undefined
      ) {
        throw new Error("expected settled hand-back returnedTo");
      }

      await service.flush();

      const restored = store.call(
        {
          kind: "read-chat-draft-return",
          scope,
          messageId: entry.messageId,
          clientActionId: entry.actionId,
          returnedTo: refused.returnedTo,
        },
        "w1",
        NO_COPIES,
      ).response;
      expect(restored).toEqual({
        kind: "chat-draft-return",
        returned: "slot",
        returnedTo: refused.returnedTo,
        holdsReturn: true,
      });
    }

    const finalDrafts = await draftsMapFromSnapshot(service, "snap-final");
    expect(
      finalDrafts[
        stampedKey(
          ACCT_A,
          chatDraftKey({ epicId: "epic-std", chatId: "chat-std" }),
        )
      ],
    ).toBeDefined();
    expect(
      finalDrafts[
        stampedKey(
          SPECIAL_ACCT,
          chatDraftKey({ epicId: "epic-special", chatId: "chat-special" }),
        )
      ],
    ).toBeDefined();
    expect(
      finalDrafts[
        stampedKey(
          SPECIAL_ACCT_B,
          chatDraftKey({ epicId: "epic-special", chatId: "chat-special" }),
        )
      ],
    ).toBeDefined();
  });

  it("normalizes pre-update unstamped TrackedChatSend take.address on upgraded startup + drafts-claim-ownerless for restore, safety, and hand-back", async () => {
    const directory = await makeDirectory();
    const clock = new FakeClock(10_000);

    const slotRawKey = chatDraftKey({
      epicId: "epic-upg",
      chatId: "chat-slot",
    });
    const keptRawKey = chatDraftKey({
      epicId: "epic-upg",
      chatId: "chat-kept",
    });
    const typedRawKey = chatDraftKey({
      epicId: "epic-upg",
      chatId: "chat-typed",
    });

    {
      const pre = new DesktopStateService({
        directory,
        routes: DESKTOP_STATE_ROUTES,
        fs: nodeDesktopStateFs,
        clock,
        logger: quiet,
      });
      await pre.load();
      await pre.setItem({
        requestId: "seed-pre-update-composer",
        id: { key: COMPOSER_KEY, accountId: null },
        value: {
          version: 1,
          state: {
            drafts: {
              [keptRawKey]: JSON.stringify({
                draftId: "fresh-kept",
                content: typed("Kept typing before upgrade"),
                selection: { from: 1, to: 1 },
                browserAnnotations: [],
                resetEpoch: 0,
                revision: 1,
                hostRevision: 0,
                lastTouchedAt: 1_700_000_000_000,
                generation: 1,
                syncedGeneration: 0,
              }),
              [typedRawKey]: JSON.stringify({
                draftId: "fresh-typed",
                content: typed("User follow-up typed after send"),
                selection: { from: 1, to: 1 },
                browserAnnotations: [],
                resetEpoch: 0,
                revision: 1,
                hostRevision: 0,
                lastTouchedAt: 1_700_000_000_000,
                generation: 1,
                syncedGeneration: 0,
              }),
            },
            draftSlotsByAddress: {
              [slotRawKey]: { draftId: "fresh-slot", used: false },
              [keptRawKey]: { draftId: "fresh-kept", used: true },
              [typedRawKey]: { draftId: "fresh-typed", used: true },
            },
          },
        },
      });
      await pre.flush();
    }

    const preUpdateLandingSends = {
      formatVersion: 2,
      generation: 0,
      body: {
        chatSends: [
          {
            accountId: ACCT_A,
            hostId: "host-1",
            epicId: "epic-upg",
            chatId: "chat-slot",
            messageId: "msg-slot",
            clientActionId: "act-slot",
            drafts: [
              {
                draftId: "old-slot",
                target: { hostId: "host-1", accountId: ACCT_A },
                take: {
                  address: { kind: "chat-composer", key: slotRawKey },
                  draftId: "old-slot",
                  freshId: "fresh-slot",
                  clearRevision: 0,
                  clearGeneration: 0,
                  submitted: JSON.stringify({
                    draftId: "old-slot",
                    content: typed("Pre-update slot prompt"),
                    selection: { from: 1, to: 1 },
                    browserAnnotations: [],
                    resetEpoch: 0,
                    revision: 1,
                    hostRevision: 0,
                    lastTouchedAt: 1_700_000_000_000,
                    generation: 1,
                    syncedGeneration: 0,
                  }),
                  kept: null,
                },
              },
            ],
          },
          {
            accountId: ACCT_A,
            hostId: "host-1",
            epicId: "epic-upg",
            chatId: "chat-kept",
            messageId: "msg-kept",
            clientActionId: "act-kept",
            drafts: [
              {
                draftId: "old-kept",
                target: { hostId: "host-1", accountId: ACCT_A },
                take: {
                  address: { kind: "chat-composer", key: keptRawKey },
                  draftId: "old-kept",
                  freshId: "fresh-kept",
                  clearRevision: 0,
                  clearGeneration: 0,
                  submitted: JSON.stringify({
                    draftId: "old-kept",
                    content: typed("Submitted while typing kept"),
                  }),
                  kept: JSON.stringify({
                    draftId: "fresh-kept",
                    content: typed("Kept typing before upgrade"),
                  }),
                },
              },
            ],
          },
          {
            accountId: ACCT_A,
            hostId: "host-1",
            epicId: "epic-upg",
            chatId: "chat-typed",
            messageId: "msg-typed",
            clientActionId: "act-typed",
            drafts: [
              {
                draftId: "old-typed",
                target: { hostId: "host-1", accountId: ACCT_A },
                take: {
                  address: { kind: "chat-composer", key: typedRawKey },
                  draftId: "old-typed",
                  freshId: "fresh-typed",
                  clearRevision: 0,
                  clearGeneration: 0,
                  submitted: JSON.stringify({
                    draftId: "old-typed",
                    content: typed("Submitted before follow-up"),
                  }),
                  kept: null,
                },
              },
            ],
          },
        ],
        restoreReceipts: [],
        deliveries: [],
        deliveryRevision: 0,
        retirements: { sequence: 0, hardCapActive: false, entries: {} },
      },
    };
    await writeFile(
      join(directory, "landing-sends.json"),
      `${JSON.stringify(preUpdateLandingSends)}\n`,
      "utf8",
    );

    const service = new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock,
      logger: quiet,
    });
    await service.load();
    const store = new LandingSendStore({
      directory,
      fs: nodeUndeliveredSendsFs,
      clock,
      logger: quiet,
      ledger: service,
    });
    store.load();
    store.attachWindows(() => ["w1"]);
    const stopRetirements = service.trackMirroredDraftRetirements(store);
    cleanupCallbacks.push(async () => {
      stopRetirements();
      store.dispose();
      await service.flush();
    });

    await service.setItem({
      requestId: "claim-acct-a",
      id: { key: COMPOSER_KEY, accountId: null },
      edit: {
        version: 1,
        fields: [],
        operation: {
          kind: "drafts-claim-ownerless",
          record: COMPOSER_KEY,
          owner: ACCT_A,
        },
      },
    });
    await service.flush();

    const claimedDrafts = await draftsMapFromSnapshot(service, "snap-claimed");
    expect(claimedDrafts[stampedKey(ACCT_A, typedRawKey)]).toEqual(
      expect.stringContaining("User follow-up typed after send"),
    );

    const slotScope = {
      accountId: ACCT_A,
      hostId: "host-1",
      epicId: "epic-upg",
      chatId: "chat-slot",
    };
    const refused = store.call(
      {
        kind: "refuse-chat-draft-send",
        scope: slotScope,
        messageId: "msg-slot",
        clientActionId: "act-slot",
      },
      "w1",
      NO_COPIES,
    ).response;
    expect(refused).toEqual({
      kind: "chat-draft-send-settled",
      returned: "slot",
      returnedTo: {
        address: {
          kind: "chat-composer",
          key: stampedKey(ACCT_A, slotRawKey),
        },
        draftId: "fresh-slot",
      },
    });
    await service.flush();

    const afterRefuse = await draftsMapFromSnapshot(service, "snap-refuse");
    expect(afterRefuse[stampedKey(ACCT_A, slotRawKey)]).toEqual(
      expect.stringContaining("Pre-update slot prompt"),
    );
    expect(afterRefuse[slotRawKey]).toBeUndefined();

    const readReturn = store.call(
      {
        kind: "read-chat-draft-return",
        scope: slotScope,
        messageId: "msg-slot",
        clientActionId: "act-slot",
      },
      "w1",
      NO_COPIES,
    ).response;
    expect(readReturn).toEqual({
      kind: "chat-draft-return",
      returned: "slot",
      returnedTo: {
        address: {
          kind: "chat-composer",
          key: stampedKey(ACCT_A, slotRawKey),
        },
        draftId: "fresh-slot",
      },
      holdsReturn: true,
    });

    const confirmed = store.call(
      {
        kind: "confirm-chat-draft-sends",
        scope: {
          accountId: ACCT_A,
          hostId: "host-1",
          epicId: "epic-upg",
          chatId: "chat-kept",
        },
        messageIds: ["msg-kept"],
      },
      "w1",
      NO_COPIES,
    );
    expect(confirmed.changed).toBe(true);
    const listed = store.call({ kind: "list" }, "w1", NO_COPIES).response;
    if (listed.kind !== "listed") throw new Error("expected listed");
    expect(
      listed.view.deliveries.some((entry) => entry.draftId === "old-kept"),
    ).toBe(true);
  });

  it.each(["live A", "retired A"] as const)(
    "normalizes pre-update restore rows on upgraded startup for %s",
    async (accountState) => {
      const directory = await makeDirectory();
      const clock = new FakeClock(10_000);

      const lostRawKey = chatDraftKey({
        epicId: "epic-rcpt",
        chatId: "chat-lost",
      });
      const matchingRawKey = chatDraftKey({
        epicId: "epic-rcpt",
        chatId: "chat-matching",
      });
      const newerRawKey = chatDraftKey({
        epicId: "epic-rcpt",
        chatId: "chat-newer",
      });

      const unrelatedRawKey = chatDraftKey({
        epicId: "epic-rcpt",
        chatId: "chat-unrelated",
      });
      const annotations = (windowId: string, draft: string) =>
        JSON.stringify([canvasAnnotation(windowId + draft, draft)]);
      function canvasKeys(owner: string | null, other: string | null) {
        return Object.fromEntries(
          ["w1", "w2"].map((windowId) => [
            windowId,
            {
              [owner === null
                ? matchingRawKey
                : stampedKey(owner, matchingRawKey)]: annotations(
                windowId,
                "matching",
              ),
              [owner === null ? newerRawKey : stampedKey(owner, newerRawKey)]:
                annotations(windowId, "newer"),
              [other === null
                ? unrelatedRawKey
                : stampedKey(other, unrelatedRawKey)]: annotations(
                windowId,
                "unrelated",
              ),
            },
          ]),
        );
      }

      {
        const pre = new DesktopStateService({
          directory,
          routes: DESKTOP_STATE_ROUTES,
          fs: nodeDesktopStateFs,
          clock,
          logger: quiet,
        });
        await pre.load();
        await pre.setItem({
          requestId: "seed-pre-update-rcpt",
          id: { key: COMPOSER_KEY, accountId: null },
          value: {
            version: 1,
            state: {
              canvasByWindow: canvasKeys(null, null),
              drafts: {
                [matchingRawKey]: JSON.stringify({
                  draftId: "rcpt-matching-id",
                  draftEditId: "ed-matching:1",
                  content: typed("Already-written receipt row"),
                  selection: { from: 1, to: 1 },
                  browserAnnotations: [],
                  resetEpoch: 0,
                  revision: 1,
                  hostRevision: 0,
                  lastTouchedAt: 1_700_000_000_000,
                  generation: 1,
                  syncedGeneration: 0,
                }),
                [newerRawKey]: JSON.stringify({
                  draftId: "rcpt-newer-id",
                  draftEditId: "ed-2:1",
                  content: typed("Newer pre-update edit"),
                  selection: { from: 1, to: 1 },
                  browserAnnotations: [],
                  resetEpoch: 0,
                  revision: 2,
                  hostRevision: 0,
                  lastTouchedAt: 1_700_000_000_000,
                  generation: 2,
                  syncedGeneration: 0,
                }),
              },
            },
          },
        });
        await pre.flush();
      }

      const preUpdateReceipts = {
        formatVersion: 2,
        generation: 0,
        body: {
          chatSends: [],
          restoreReceipts: [
            {
              claim: {
                accountId: ACCT_A,
                hostId: "host-1",
                epicId: "epic-rcpt",
                chatId: "chat-lost",
                kind: "message-delivery",
                id: "msg-rcpt-lost",
              },
              address: { kind: "chat-composer", key: lostRawKey },
              draftId: "rcpt-lost-id",
              editId: "ed-lost:1",
              row: JSON.stringify({
                draftId: "rcpt-lost-id",
                content: typed("Reinstalled from pre-update receipt"),
                selection: { from: 1, to: 1 },
                browserAnnotations: [],
                resetEpoch: 0,
                revision: 1,
                hostRevision: 0,
                lastTouchedAt: 1_700_000_000_000,
                generation: 1,
                syncedGeneration: 0,
              }),
              clearGeneration: 0,
              acknowledged: true,
            },
            {
              claim: {
                accountId: ACCT_A,
                hostId: "host-1",
                epicId: "epic-rcpt",
                chatId: "chat-matching",
                kind: "message-delivery",
                id: "msg-rcpt-matching",
              },
              address: { kind: "chat-composer", key: matchingRawKey },
              draftId: "rcpt-matching-id",
              editId: "ed-matching:1",
              row: JSON.stringify({
                draftId: "rcpt-matching-id",
                content: typed("Already-written receipt row"),
                selection: { from: 1, to: 1 },
                browserAnnotations: [],
                resetEpoch: 0,
                revision: 1,
                hostRevision: 0,
                lastTouchedAt: 1_700_000_000_000,
                generation: 1,
                syncedGeneration: 0,
              }),
              clearGeneration: 0,
              acknowledged: false,
            },
            {
              claim: {
                accountId: ACCT_A,
                hostId: "host-1",
                epicId: "epic-rcpt",
                chatId: "chat-newer",
                kind: "message-delivery",
                id: "msg-rcpt-newer",
              },
              address: { kind: "chat-composer", key: newerRawKey },
              draftId: "rcpt-newer-id",
              editId: "ed-1:1",
              row: JSON.stringify({
                draftId: "rcpt-newer-id",
                content: typed("Older superseded receipt"),
                selection: { from: 1, to: 1 },
                browserAnnotations: [],
                resetEpoch: 0,
                revision: 1,
                hostRevision: 0,
                lastTouchedAt: 1_700_000_000_000,
                generation: 1,
                syncedGeneration: 0,
              }),
              clearGeneration: 0,
              acknowledged: false,
            },
          ],
          deliveries: [],
          deliveryRevision: 0,
          retirements: { sequence: 0, hardCapActive: false, entries: {} },
        },
      };
      await writeFile(
        join(directory, "landing-sends.json"),
        `${JSON.stringify(preUpdateReceipts)}\n`,
        "utf8",
      );

      const service = new DesktopStateService({
        directory,
        routes: DESKTOP_STATE_ROUTES,
        fs: nodeDesktopStateFs,
        clock,
        logger: quiet,
      });
      await service.load();
      const store = new LandingSendStore({
        directory,
        fs: nodeUndeliveredSendsFs,
        clock,
        logger: quiet,
        ledger: service,
      });
      store.attachWindows(() => ["w1"]);
      cleanupCallbacks.push(async () => {
        store.dispose();
        await service.flush();
      });
      if (accountState === "retired A") {
        const fence = service.clearFence();
        if (fence === null) throw new Error("expected a readable Clear fence");
        store.retireAccount(credentialAccountHash(ACCT_A), fence);
      } else {
        store.load();
      }
      const stopRetirements = service.trackMirroredDraftRetirements(store);
      cleanupCallbacks.push(() => stopRetirements());
      await service.flush();

      const afterBoot = await draftsMapFromSnapshot(service, "snap-rcpt-boot");
      expect(afterBoot[stampedKey(ACCT_A, matchingRawKey)]).toEqual(
        expect.stringContaining("Already-written receipt row"),
      );
      expect(afterBoot[matchingRawKey]).toBeUndefined();
      if (accountState === "live A") {
        expect(afterBoot[stampedKey(ACCT_A, lostRawKey)]).toEqual(
          expect.stringContaining("Reinstalled from pre-update receipt"),
        );
        expect(afterBoot[lostRawKey]).toBeUndefined();
        expect(afterBoot[stampedKey(ACCT_A, newerRawKey)]).toEqual(
          expect.stringContaining("Newer pre-update edit"),
        );
        expect(afterBoot[newerRawKey]).toBeUndefined();
      } else {
        expect(afterBoot[stampedKey(ACCT_A, lostRawKey)]).toBeUndefined();
        expect(afterBoot[lostRawKey]).toBeUndefined();
        expect(afterBoot[stampedKey(ACCT_A, newerRawKey)]).toEqual(
          expect.stringContaining("Newer pre-update edit"),
        );
        expect(afterBoot[newerRawKey]).toBeUndefined();
        const saved: {
          body: { restoreReceipts: { claim: { id: string } }[] };
        } = JSON.parse(savedLandingSends(directory));
        expect(saved.body.restoreReceipts.map(({ claim }) => claim.id)).toEqual(
          ["msg-rcpt-lost", "msg-rcpt-matching", "msg-rcpt-newer"],
        );
      }

      const beforeClaim = await composerStateFromSnapshot(
        service,
        "canvas-before-claim",
      );
      expect(beforeClaim.canvasByWindow).toEqual(canvasKeys(ACCT_A, null));
      const claimant = accountState === "live A" ? ACCT_A : SPECIAL_ACCT_B;
      await service.setItem({
        requestId: accountState === "live A" ? "claim-rcpt-a" : "claim-rcpt-b",
        id: { key: COMPOSER_KEY, accountId: null },
        edit: {
          version: 1,
          fields: [],
          operation: {
            kind: "drafts-claim-ownerless",
            record: COMPOSER_KEY,
            owner: claimant,
          },
        },
      });
      await service.flush();

      const claimed = await composerStateFromSnapshot(
        service,
        "canvas-after-claim",
      );
      expect(claimed.canvasByWindow).toEqual(canvasKeys(ACCT_A, claimant));
      const afterClaim = await draftsMapFromSnapshot(
        service,
        "snap-rcpt-claim",
      );
      expect(afterClaim[stampedKey(ACCT_A, matchingRawKey)]).toEqual(
        expect.stringContaining("Already-written receipt row"),
      );
      expect(afterClaim[matchingRawKey]).toBeUndefined();
      expect(afterClaim[stampedKey(ACCT_A, newerRawKey)]).toEqual(
        expect.stringContaining("Newer pre-update edit"),
      );
      expect(afterClaim[stampedKey(ACCT_A, newerRawKey)]).not.toContain(
        "Older superseded receipt",
      );
      expect(afterClaim[newerRawKey]).toBeUndefined();
      if (accountState === "live A") {
        expect(afterClaim[stampedKey(ACCT_A, lostRawKey)]).toEqual(
          expect.stringContaining("Reinstalled from pre-update receipt"),
        );
      } else {
        expect(afterClaim[stampedKey(ACCT_A, lostRawKey)]).toBeUndefined();
        expect(
          afterClaim[stampedKey(SPECIAL_ACCT_B, matchingRawKey)],
        ).toBeUndefined();
        expect(
          afterClaim[stampedKey(SPECIAL_ACCT_B, newerRawKey)],
        ).toBeUndefined();
      }
    },
  );
});
