import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { chatDraftKey } from "@traycer-clients/shared/chat-draft-address";
import { legacyComposerDraftId } from "@traycer-clients/shared/legacy-composer-draft-id";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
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

async function draftsMapFromSnapshot(
  service: DesktopStateService,
  requestId: string,
): Promise<Record<string, unknown>> {
  const snapshot = await service.open({
    requestId,
    importReport: { kind: "complete", values: {} },
  });
  const record = snapshot.records[COMPOSER_KEY]?.value;
  if (!isFieldRecord(record) || !isFieldRecord(record.state)) return {};
  return isFieldRecord(record.state.drafts) ? record.state.drafts : {};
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
});
