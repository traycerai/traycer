import { credentialAccountHash } from "@traycer/protocol/config/credentials-wal";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { canvasAnnotationRecordSchema } from "@traycer/protocol/persistence/epic/schemas";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { isFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import type {
  ChatDraftRestoreClaim,
  LandingSendsRequest,
} from "@traycer-clients/shared/landing-send-operations";
import type { JsonValue } from "../../../ipc-contracts/window-types";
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

/**
 * Pre-update rows and saved takes and receipts, on the unstamped keys of the
 * build before per-account drafts: replay at boot stamps them for their
 * account, and a long key still reads back after the next restart.
 */
const COMPOSER_KEY = "traycer-gui-app:composer-drafts-by-task";
const COMPOSER_FILE = "composer-drafts-by-task.json";
const LANDING_FILE = "landing-sends.json";
const ACCT_A = "acct-a";
const ACCT_B = "acct-b";
const NO_COPIES: LandingDraftCopies = {};
const quiet = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function canvasAnnotation(id: string) {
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
    comment: id,
    counts: { elements: 1, regions: 0, strokes: 0 },
    elements: [],
    imageFileName: null,
    imageHash: null,
  });
}

function serializedRow(draftId: string, editId: string, text: string): string {
  return JSON.stringify({
    draftId,
    draftEditId: editId,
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

function landingSends(body: Record<string, unknown>): string {
  return `${JSON.stringify({
    formatVersion: 2,
    generation: 0,
    body: {
      chatSends: [],
      restoreReceipts: [],
      deliveries: [],
      deliveryRevision: 0,
      retirements: { sequence: 0, hardCapActive: false, entries: {} },
      ...body,
    },
  })}\n`;
}

function receiptFor(
  key: string,
  claimId: string,
  draftId: string,
  editId: string,
  row: string,
  acknowledged: boolean,
) {
  return {
    claim: {
      accountId: ACCT_A,
      hostId: "host-1",
      epicId: "epic-r",
      chatId: `chat-${claimId}`,
      kind: "message-delivery",
      id: claimId,
    },
    address: { kind: "chat-composer", key },
    draftId,
    editId,
    row,
    clearGeneration: 0,
    acknowledged,
  };
}

interface Process {
  readonly service: DesktopStateService;
  readonly store: LandingSendStore;
  readonly stop: () => Promise<void>;
}

describe("replay of pre-update drafts and saved takes", () => {
  let directory = "";
  const running: Process[] = [];

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "traycer-draft-replay-"));
  });

  afterEach(async () => {
    while (running.length > 0) {
      await running.pop()?.stop();
    }
    await rm(directory, { recursive: true, force: true });
  });

  function newService(): DesktopStateService {
    return new DesktopStateService({
      directory,
      routes: DESKTOP_STATE_ROUTES,
      fs: nodeDesktopStateFs,
      clock: new FakeClock(10_000),
      logger: quiet,
    });
  }

  /** The preference file as the build before per-account drafts left it. */
  async function seedComposer(state: {
    [key: string]: JsonValue;
  }): Promise<void> {
    const pre = newService();
    await pre.load();
    await pre.setItem({
      requestId: "seed-pre-update",
      id: { key: COMPOSER_KEY, accountId: null },
      value: { version: 1, state },
    });
    await pre.flush();
  }

  async function seedLanding(body: Record<string, unknown>): Promise<void> {
    await writeFile(join(directory, LANDING_FILE), landingSends(body), "utf8");
  }

  /** A process start on the same folder. */
  async function start(account: "active" | "retired"): Promise<Process> {
    const service = newService();
    await service.load();
    const store = new LandingSendStore({
      directory,
      fs: nodeUndeliveredSendsFs,
      clock: new FakeClock(10_000),
      logger: quiet,
      ledger: service,
    });
    if (account === "retired") {
      const fence = service.clearFence();
      if (fence === null) throw new Error("expected a readable Clear fence");
      store.retireAccount(credentialAccountHash(ACCT_A), fence);
    }
    store.load();
    store.attachWindows(() => ["w1"]);
    const stopRetirements = service.trackMirroredDraftRetirements(store);
    await service.flush();
    const started: Process = {
      service,
      store,
      stop: async () => {
        stopRetirements();
        store.dispose();
        await service.flush();
      },
    };
    running.push(started);
    return started;
  }

  async function restart(): Promise<Process> {
    await running.pop()?.stop();
    return start("active");
  }

  async function composerState(): Promise<Record<string, unknown>> {
    const parsed: unknown = JSON.parse(
      await readFile(join(directory, COMPOSER_FILE), "utf8"),
    );
    if (!isFieldRecord(parsed) || !isFieldRecord(parsed.body)) return {};
    return isFieldRecord(parsed.body.state) ? parsed.body.state : {};
  }

  async function mapOf(name: string): Promise<Record<string, unknown>> {
    const field = (await composerState())[name];
    return isFieldRecord(field) ? field : {};
  }

  async function landingBody(): Promise<Record<string, unknown>> {
    const parsed: unknown = JSON.parse(savedLandingSends(directory));
    return isFieldRecord(parsed) && isFieldRecord(parsed.body)
      ? parsed.body
      : {};
  }

  async function savedKeys(name: "chatSends" | "restoreReceipts") {
    const rows = (await landingBody())[name];
    if (!Array.isArray(rows)) return [];
    return rows.flatMap((row: unknown): string[] => {
      if (!isFieldRecord(row)) return [];
      if (isFieldRecord(row.address) && typeof row.address.key === "string")
        return [row.address.key];
      return Array.isArray(row.drafts)
        ? row.drafts.flatMap((draft: unknown): string[] =>
            isFieldRecord(draft) &&
            isFieldRecord(draft.take) &&
            isFieldRecord(draft.take.address) &&
            typeof draft.take.address.key === "string"
              ? [draft.take.address.key]
              : [],
          )
        : [];
    });
  }

  async function claimOwnerless(
    { service }: Process,
    owner: string,
  ): Promise<void> {
    await service.setItem({
      requestId: `claim-${owner}`,
      id: { key: COMPOSER_KEY, accountId: null },
      edit: {
        version: 1,
        fields: [],
        operation: {
          kind: "drafts-claim-ownerless",
          record: COMPOSER_KEY,
          owner,
        },
      },
    });
    await service.flush();
  }

  describe("an acknowledged restore receipt finding its row still at the raw key", () => {
    const rawKey = "epic-r:chat-held";

    async function seedHeldRow(rowEditId: string): Promise<void> {
      await seedComposer({
        drafts: { [rawKey]: serializedRow("rcpt-id", rowEditId, "Held row") },
        draftSlotsByAddress: { [rawKey]: { draftId: "rcpt-id", used: true } },
      });
      await seedLanding({
        restoreReceipts: [
          receiptFor(
            rawKey,
            "claim-held",
            "rcpt-id",
            "ed-1:1",
            serializedRow("rcpt-id", "ed-1:1", "Held row"),
            true,
          ),
        ],
      });
    }

    it("moves the row under the receipt's account, keeps the receipt for one start, and leaves nothing for another account's claim", async () => {
      await seedHeldRow("ed-1:1");

      await start("active");

      const drafts = await mapOf("drafts");
      expect(drafts[stampDraftKey(ACCT_A, rawKey)]).toEqual(
        expect.stringContaining("Held row"),
      );
      expect(drafts[rawKey]).toBeUndefined();
      expect((await mapOf("draftSlotsByAddress"))[rawKey]).toBeUndefined();
      expect(await savedKeys("restoreReceipts")).toHaveLength(1);

      const second = await restart();

      expect(await savedKeys("restoreReceipts")).toEqual([]);
      expect((await mapOf("drafts"))[stampDraftKey(ACCT_A, rawKey)]).toEqual(
        expect.stringContaining("Held row"),
      );

      await claimOwnerless(second, ACCT_B);

      const claimed = await mapOf("drafts");
      expect(claimed[stampDraftKey(ACCT_B, rawKey)]).toBeUndefined();
      expect(claimed[stampDraftKey(ACCT_A, rawKey)]).toEqual(
        expect.stringContaining("Held row"),
      );
    });

    it("keeps a newer edit with its owner when retirement follows the first read", async () => {
      await seedHeldRow("ed-newer:9");
      const first = await start("active");
      const fence = first.service.clearFence();
      if (fence === null) throw new Error("expected a readable Clear fence");
      first.store.retireAccount(credentialAccountHash(ACCT_A), fence);
      await claimOwnerless(first, ACCT_B);
      const owned = stampDraftKey(ACCT_A, rawKey);
      expect(await mapOf("drafts")).toEqual({
        [owned]: expect.stringContaining("ed-newer:9"),
      });
      expect(await mapOf("draftSlotsByAddress")).toEqual({
        [owned]: { draftId: "rcpt-id", used: true },
      });
    });

    it("preserves the release of a pre-update lease through a restart", async () => {
      const row = serializedRow("rcpt-id", "ed-1:1", "Held row");
      const lease = { draftId: "rcpt-id", used: true, released: true };
      await seedComposer({
        drafts: { [rawKey]: row },
        draftSlotsByAddress: { [rawKey]: lease },
      });
      await seedLanding({
        restoreReceipts: [
          receiptFor(rawKey, "claim-held", "rcpt-id", "ed-1:1", row, true),
        ],
      });
      await start("active");
      await restart();
      expect(await mapOf("draftSlotsByAddress")).toEqual({
        [stampDraftKey(ACCT_A, rawKey)]: lease,
      });
    });
  });

  it.each([ACCT_A, ACCT_B])(
    "keeps a rowless lease and annotations with %s despite A’s earlier mismatched receipt",
    async (owner) => {
      const key = "epic-r:chat-mismatch";
      const annotation = canvasAnnotation("lease-y-sidecar");
      await seedComposer({
        drafts: {},
        draftSlotsByAddress: { [key]: { draftId: "lease-y", used: true } },
        canvasByWindow: {
          w1: { [key]: JSON.stringify([annotation]) },
          w2: { [key]: JSON.stringify([annotation]) },
        },
      });
      const receiptX = receiptFor(
        key,
        "claim-x",
        "receipt-x",
        "ed-x:1",
        serializedRow("receipt-x", "ed-x:1", "A receipt X"),
        false,
      );
      const receiptY = receiptFor(
        key,
        "claim-y",
        "lease-y",
        "ed-y:1",
        serializedRow("lease-y", "ed-y:1", "Matching receipt Y"),
        true,
      );
      await seedLanding({
        restoreReceipts: [
          receiptX,
          { ...receiptY, claim: { ...receiptY.claim, accountId: owner } },
        ],
      });

      const first = await start("active");
      await claimOwnerless(first, ACCT_B);

      const slots = await mapOf("draftSlotsByAddress");
      expect((await mapOf("drafts"))[stampDraftKey(owner, key)]).toEqual(
        expect.stringContaining("Matching receipt Y"),
      );
      expect(slots[stampDraftKey(owner, key)]).toMatchObject({
        draftId: "lease-y",
        used: true,
      });
      const canvas = await mapOf("canvasByWindow");
      const expected = {
        [stampDraftKey(owner, key)]: JSON.stringify([annotation]),
      };
      expect(canvas).toEqual({ w1: expected, w2: expected });

      const second = await restart();
      await claimOwnerless(second, ACCT_B);
      expect(
        (await mapOf("draftSlotsByAddress"))[stampDraftKey(owner, key)],
      ).toMatchObject({
        draftId: "lease-y",
        used: true,
      });
      expect(await mapOf("canvasByWindow")).toEqual(canvas);
    },
  );

  it("finishes a take-to-receipt migration before B can claim its raw canvas sidecar", async () => {
    const key = "epic-r:chat-take-cleanup";
    const annotation = canvasAnnotation("take-cleanup-sidecar");
    const receipt = receiptFor(
      key,
      "claim-fresh",
      "fresh-f",
      "ed-f:1",
      serializedRow("fresh-f", "ed-f:1", "Receipt F"),
      false,
    );
    await seedComposer({
      drafts: { [key]: serializedRow("draft-d", "ed-d:1", "Submitted D") },
      canvasByWindow: {
        w1: { [key]: JSON.stringify([annotation]) },
        w2: { [key]: JSON.stringify([annotation]) },
      },
    });
    await seedLanding({
      chatSends: [
        {
          accountId: ACCT_A,
          hostId: "host-1",
          epicId: "epic-r",
          chatId: "chat-take-cleanup",
          messageId: "msg-take-cleanup",
          clientActionId: "act-take-cleanup",
          drafts: [
            {
              draftId: "draft-d",
              target: { hostId: "host-1", accountId: ACCT_A },
              take: {
                address: { kind: "chat-composer", key },
                draftId: "draft-d",
                freshId: "fresh-f",
                clearRevision: 0,
                clearGeneration: 0,
                submitted: JSON.stringify({
                  draftId: "draft-d",
                  content: typed("Submitted D"),
                }),
                kept: null,
              },
            },
          ],
        },
      ],
      restoreReceipts: [
        receiptFor(
          key,
          "claim-old",
          "draft-d",
          "ed-d:1",
          serializedRow("draft-d", "ed-d:1", "Submitted D"),
          true,
        ),
        receipt,
      ],
    });

    const first = await start("active");
    const drafts = await mapOf("drafts");
    expect(drafts[stampDraftKey(ACCT_A, key)]).toEqual(
      expect.stringContaining("Receipt F"),
    );
    expect(drafts[key]).toBeUndefined();
    const canvasBeforeClaim = await mapOf("canvasByWindow");
    const expected = {
      [stampDraftKey(ACCT_A, key)]: JSON.stringify([annotation]),
    };
    expect(canvasBeforeClaim).toEqual({ w1: expected, w2: expected });

    await claimOwnerless(first, ACCT_B);
    expect((await mapOf("drafts"))[stampDraftKey(ACCT_B, key)]).toBeUndefined();
    expect(await mapOf("canvasByWindow")).toEqual(canvasBeforeClaim);
    const second = await restart();
    await claimOwnerless(second, ACCT_B);
    expect((await mapOf("drafts"))[stampDraftKey(ACCT_A, key)]).toEqual(
      expect.stringContaining("Receipt F"),
    );
    expect((await mapOf("drafts"))[stampDraftKey(ACCT_B, key)]).toBeUndefined();
    expect(await mapOf("canvasByWindow")).toEqual(canvasBeforeClaim);
  });

  it("keeps a released rowless receipt lease released after retirement and active replay", async () => {
    const key = "epic-r:chat-released-replay";
    const lease = { draftId: "release-id", used: true, released: true };
    const receipt = receiptFor(
      key,
      "claim-release",
      "release-id",
      "ed-release:1",
      serializedRow("release-id", "ed-release:1", "Released row"),
      false,
    );
    await seedComposer({ drafts: {}, draftSlotsByAddress: { [key]: lease } });
    await seedLanding({ restoreReceipts: [receipt] });

    const retired = await start("retired");
    expect(
      (await mapOf("draftSlotsByAddress"))[stampDraftKey(ACCT_A, key)],
    ).toEqual(lease);
    expect((await mapOf("draftSlotsByAddress"))[key]).toBeUndefined();
    await claimOwnerless(retired, ACCT_B);
    expect(
      (await mapOf("draftSlotsByAddress"))[stampDraftKey(ACCT_B, key)],
    ).toBeUndefined();
    await restart();

    expect(
      (await mapOf("draftSlotsByAddress"))[stampDraftKey(ACCT_A, key)],
    ).toEqual(lease);
    expect(
      (await mapOf("draftSlotsByAddress"))[stampDraftKey(ACCT_B, key)],
    ).toBeUndefined();
  });

  describe("a key of 1,024 characters from before the update", () => {
    const longKey = `epic-l:${"k".repeat(1_017)}`;
    const shortKey = "epic-l:chat-short";

    it("is still read after the take saved under it was rewritten stamped and the app restarted", async () => {
      expect(longKey).toHaveLength(1_024);
      const take = (key: string, id: string) => ({
        address: { kind: "chat-composer", key },
        draftId: `old-${id}`,
        freshId: `fresh-${id}`,
        clearRevision: 0,
        clearGeneration: 0,
        submitted: JSON.stringify({
          draftId: `old-${id}`,
          content: typed(`Prompt ${id}`),
        }),
        kept: null,
      });
      const send = (key: string, id: string) => ({
        accountId: ACCT_A,
        hostId: "host-1",
        epicId: "epic-l",
        chatId: `chat-${id}`,
        messageId: `msg-${id}`,
        clientActionId: `act-${id}`,
        drafts: [
          {
            draftId: `old-${id}`,
            target: { hostId: "host-1", accountId: ACCT_A },
            take: take(key, id),
          },
        ],
      });
      await seedComposer({
        drafts: {},
        draftSlotsByAddress: {
          [longKey]: { draftId: "fresh-long", used: false },
          [shortKey]: { draftId: "fresh-short", used: false },
        },
      });
      await seedLanding({
        chatSends: [send(longKey, "long"), send(shortKey, "short")],
      });

      const first = await start("active");
      // Any later write of the ledger saves what it holds, now stamped.
      first.store.call(
        {
          kind: "track-chat-draft-send",
          send: {
            accountId: ACCT_A,
            hostId: "host-1",
            epicId: "epic-l",
            chatId: "chat-other",
            messageId: "msg-other",
            drafts: [
              {
                draftId: "draft-other",
                target: { hostId: "host-1", accountId: ACCT_A },
                source: {
                  address: { kind: "chat-composer", key: "epic-l:chat-other" },
                  draftId: "draft-other",
                  row: JSON.stringify({ draftId: "draft-other" }),
                  clearRevision: 0,
                  observedEditId: null,
                },
              },
            ],
          },
        },
        "w1",
        NO_COPIES,
      );
      expect(await savedKeys("chatSends")).toEqual(
        expect.arrayContaining([
          stampDraftKey(ACCT_A, longKey),
          stampDraftKey(ACCT_A, shortKey),
        ]),
      );
      const second = await restart();

      for (const { id, key } of [
        { id: "long", key: longKey },
        { id: "short", key: shortKey },
      ]) {
        const returned = second.store.call(
          {
            kind: "refuse-chat-draft-send",
            scope: {
              accountId: ACCT_A,
              hostId: "host-1",
              epicId: "epic-l",
              chatId: `chat-${id}`,
            },
            messageId: `msg-${id}`,
            clientActionId: `act-${id}`,
          },
          "w1",
          NO_COPIES,
        ).response;
        expect(returned).toMatchObject({
          kind: "chat-draft-send-settled",
          returned: "slot",
          returnedTo: {
            address: { key: stampDraftKey(ACCT_A, key) },
            draftId: `fresh-${id}`,
          },
        });
      }
    });

    it("is still read after the restore receipt saved under it was rewritten stamped and the app restarted", async () => {
      await seedComposer({ drafts: {}, draftSlotsByAddress: {} });
      await seedLanding({
        restoreReceipts: [
          receiptFor(
            longKey,
            "claim-long",
            "rcpt-long",
            "ed-l:1",
            serializedRow("rcpt-long", "ed-l:1", "Long row"),
            false,
          ),
          receiptFor(
            shortKey,
            "claim-short",
            "rcpt-short",
            "ed-s:1",
            serializedRow("rcpt-short", "ed-s:1", "Short row"),
            false,
          ),
        ],
      });

      const first = await start("active");
      // Any later write of the ledger saves what it holds, now stamped.
      const allocated = first.store.call(
        { kind: "allocate-draft" },
        "w1",
        NO_COPIES,
      ).response;
      if (allocated.kind !== "draft-allocated")
        throw new Error("not allocated");
      first.store.call(
        {
          kind: "restore-draft",
          accountId: ACCT_A,
          edit: {
            address: { kind: "chat-composer", key: "epic-l:chat-other" },
            draftId: allocated.draftId,
            editorId: "editor-1",
            sequence: 1,
            clearRevision: 0,
            row: JSON.stringify({ draftId: allocated.draftId }),
          },
          expected: { kind: "empty" },
          claim: {
            accountId: ACCT_A,
            hostId: "host-1",
            epicId: "epic-l",
            chatId: "chat-other",
            kind: "message-delivery",
            id: "claim-other",
          },
        },
        "w1",
        NO_COPIES,
      );
      expect(await savedKeys("restoreReceipts")).toEqual(
        expect.arrayContaining([
          stampDraftKey(ACCT_A, longKey),
          stampDraftKey(ACCT_A, shortKey),
        ]),
      );
      const second = await restart();

      const drafts = await mapOf("drafts");
      expect(drafts[stampDraftKey(ACCT_A, longKey)]).toEqual(
        expect.stringContaining("Long row"),
      );
      expect(drafts[stampDraftKey(ACCT_A, shortKey)]).toEqual(
        expect.stringContaining("Short row"),
      );
      for (const { id, key } of [
        { id: "long", key: longKey },
        { id: "short", key: shortKey },
      ]) {
        const allocated = second.store.call(
          { kind: "allocate-draft" },
          "w1",
          NO_COPIES,
        ).response;
        if (allocated.kind !== "draft-allocated")
          throw new Error("not allocated");
        const claim: ChatDraftRestoreClaim = {
          accountId: ACCT_A,
          hostId: "host-1",
          epicId: "epic-r",
          chatId: `chat-claim-${id}`,
          kind: "message-delivery",
          id: `claim-${id}`,
        };
        const request: LandingSendsRequest = {
          kind: "restore-draft",
          accountId: ACCT_A,
          edit: {
            address: { kind: "chat-composer", key },
            draftId: allocated.draftId,
            editorId: "editor-1",
            sequence: 1,
            clearRevision: 0,
            row: JSON.stringify({ draftId: allocated.draftId }),
          },
          expected: { kind: "empty" },
          claim,
        };
        expect(second.store.call(request, "w1", NO_COPIES).response).toEqual({
          kind: "draft-restore-claimed",
          acknowledged: false,
        });
      }
    });

    it("is still read when its account id is 256 non-ASCII characters, which stamp to 2,306", async () => {
      const wideAccount = "字".repeat(256);
      expect(stampDraftKey(wideAccount, "").length).toBe(2_306);
      await seedComposer({ drafts: {}, draftSlotsByAddress: {} });
      const wide = receiptFor(
        longKey,
        "claim-wide",
        "rcpt-wide",
        "ed-w:1",
        serializedRow("rcpt-wide", "ed-w:1", "Wide row"),
        false,
      );
      await seedLanding({
        restoreReceipts: [
          { ...wide, claim: { ...wide.claim, accountId: wideAccount } },
        ],
      });

      const first = await start("active");
      // Any later write of the ledger saves what it holds, now stamped.
      const allocated = first.store.call(
        { kind: "allocate-draft" },
        "w1",
        NO_COPIES,
      ).response;
      if (allocated.kind !== "draft-allocated")
        throw new Error("not allocated");
      first.store.call(
        {
          kind: "restore-draft",
          accountId: ACCT_A,
          edit: {
            address: { kind: "chat-composer", key: "epic-l:chat-other" },
            draftId: allocated.draftId,
            editorId: "editor-1",
            sequence: 1,
            clearRevision: 0,
            row: JSON.stringify({ draftId: allocated.draftId }),
          },
          expected: { kind: "empty" },
          claim: {
            accountId: ACCT_A,
            hostId: "host-1",
            epicId: "epic-l",
            chatId: "chat-other",
            kind: "message-delivery",
            id: "claim-other",
          },
        },
        "w1",
        NO_COPIES,
      );
      expect(await savedKeys("restoreReceipts")).toContain(
        stampDraftKey(wideAccount, longKey),
      );
      const second = await restart();

      expect(
        (await mapOf("drafts"))[stampDraftKey(wideAccount, longKey)],
      ).toEqual(expect.stringContaining("Wide row"));
      // The saved receipt survived the restart: its claim is still claimed.
      const retried = second.store.call(
        {
          kind: "restore-draft",
          accountId: wideAccount,
          edit: {
            address: { kind: "chat-composer", key: longKey },
            draftId: "retry-draft",
            editorId: "editor-1",
            sequence: 1,
            clearRevision: 0,
            row: JSON.stringify({ draftId: "retry-draft" }),
          },
          expected: { kind: "empty" },
          claim: {
            accountId: wideAccount,
            hostId: wide.claim.hostId,
            epicId: wide.claim.epicId,
            chatId: wide.claim.chatId,
            kind: "message-delivery",
            id: wide.claim.id,
          },
        },
        "w1",
        NO_COPIES,
      ).response;
      expect(retried).toEqual({
        kind: "draft-restore-claimed",
        acknowledged: false,
      });
    });
  });
});
