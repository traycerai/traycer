import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import type {
  DraftTake,
  DraftTakeAddress,
  DraftTakeSource,
} from "@traycer-clients/shared/draft-take-operations";
import type { LandingSendsRequest } from "@traycer-clients/shared/landing-send-operations";
import type { DraftTakeSlot } from "../draft-takes";
import {
  LandingSendStore,
  type LandingDraftCopies,
  type LandingSendsLedger,
} from "../landing-send-store";
import { nodeUndeliveredSendsFs } from "../undelivered-sends-store";
import { FakeClock } from "./desktop-state-test-support";

/**
 * A slot request reaches only its own account's slots: an address stamped for
 * another account is refused before the ledger sees it.
 */
const NO_COPIES: LandingDraftCopies = {};
const quiet = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const ACCOUNT_A = "account-a";
const ACCOUNT_B = "account-b";
const RAW_KEY = "epic:chat";
const FOREIGN: DraftTakeAddress = {
  kind: "chat-composer",
  key: stampDraftKey(ACCOUNT_A, RAW_KEY),
};
const OWN: DraftTakeAddress = {
  kind: "chat-composer",
  key: stampDraftKey(ACCOUNT_B, RAW_KEY),
};
const UNSTAMPED: DraftTakeAddress = { kind: "chat-composer", key: RAW_KEY };

/** Every address the store hands the ledger, by key. */
class RecordingLedger implements LandingSendsLedger {
  readonly keys: string[] = [];

  admitDraftAuthorEdit(edit: { address: DraftTakeAddress; draftId: string }): {
    draftId: string;
  } {
    this.keys.push(edit.address.key);
    return { draftId: edit.draftId };
  }

  prepareDraftRestore(edit: {
    address: DraftTakeAddress;
    draftId: string;
    row: string;
  }): { kind: "admit"; slot: DraftTakeSlot } {
    this.keys.push(edit.address.key);
    return {
      kind: "admit",
      slot: {
        draftId: edit.draftId,
        row: edit.row,
        editId: null,
        used: true,
        leased: true,
      },
    };
  }

  installDraftRestore(edit: { address: DraftTakeAddress }): void {
    this.keys.push(edit.address.key);
  }

  currentDraftSlotId(address: DraftTakeAddress): string | null {
    this.keys.push(address.key);
    return null;
  }

  occupyDraftSlot(address: DraftTakeAddress): void {
    this.keys.push(address.key);
  }

  releaseDraftSlot(address: DraftTakeAddress): void {
    this.keys.push(address.key);
  }

  prepareChatDraftTake(source: DraftTakeSource): DraftTake {
    this.keys.push(source.address.key);
    return {
      address: source.address,
      draftId: source.draftId,
      freshId: "fresh-draft",
      clearRevision: 0,
      clearGeneration: 0,
      submitted: source.row,
      kept: null,
    };
  }

  clearFence(): { revision: number; generation: number; cutoff: number } {
    return { revision: 0, generation: 0, cutoff: 0 };
  }

  onChange(): () => void {
    return () => undefined;
  }
}

let directory: string;
let ledger: RecordingLedger;
let store: LandingSendStore;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "traycer-request-account-"));
  ledger = new RecordingLedger();
  store = new LandingSendStore({
    directory,
    fs: nodeUndeliveredSendsFs,
    clock: new FakeClock(10_000),
    logger: quiet,
    ledger,
  });
  store.load();
  store.attachWindows(() => ["w1"]);
});

afterEach(async () => {
  store.dispose();
  await rm(directory, { recursive: true, force: true });
});

function answer(request: LandingSendsRequest) {
  return store.call(request, "w1", NO_COPIES).response;
}

function allocateDraft(): string {
  const allocated = answer({ kind: "allocate-draft" });
  if (allocated.kind !== "draft-allocated") throw new Error("not allocated");
  return allocated.draftId;
}

function authorRequest(address: DraftTakeAddress): LandingSendsRequest {
  const draftId = allocateDraft();
  return {
    kind: "author-draft",
    accountId: ACCOUNT_B,
    edit: {
      address,
      draftId,
      editorId: "editor-1",
      sequence: 1,
      clearRevision: 0,
      row: JSON.stringify({ draftId, content: "typed" }),
    },
  };
}

function restoreRequest(address: DraftTakeAddress): LandingSendsRequest {
  const draftId = allocateDraft();
  return {
    kind: "restore-draft",
    accountId: ACCOUNT_B,
    edit: {
      address,
      draftId,
      editorId: "editor-1",
      sequence: 1,
      clearRevision: 0,
      row: JSON.stringify({ draftId, content: "restored" }),
    },
    expected: { kind: "empty" },
  };
}

function returnRequest(address: DraftTakeAddress): LandingSendsRequest {
  return {
    kind: "read-chat-draft-return",
    scope: {
      accountId: ACCOUNT_B,
      hostId: "host",
      epicId: "epic",
      chatId: "chat",
    },
    messageId: "message-1",
    returnedTo: { address, draftId: "returned-draft" },
  };
}

function ledgerSawAccountA(): boolean {
  return ledger.keys.some((key) => key.startsWith(`@${ACCOUNT_A}/`));
}

describe("a request from account B naming a slot stamped for account A", () => {
  it("author-draft answers unavailable and the ledger sees no address of A", () => {
    expect(answer(authorRequest(FOREIGN))).toEqual({
      kind: "unavailable",
      reason: "draft edit refused",
    });
    expect(ledgerSawAccountA()).toBe(false);
    expect(ledger.keys).toEqual([]);
  });

  it("restore-draft answers its refusal and the ledger sees no address of A", () => {
    expect(answer(restoreRequest(FOREIGN))).toEqual({
      kind: "unavailable",
      reason: "draft restore refused",
    });
    expect(ledgerSawAccountA()).toBe(false);
    expect(ledger.keys).toEqual([]);
  });

  it("occupy-draft-slot makes no ledger call", () => {
    answer({
      kind: "occupy-draft-slot",
      address: FOREIGN,
      clearRevision: 0,
      accountId: ACCOUNT_B,
    });
    expect(ledger.keys).toEqual([]);
  });

  it("release-draft-slot makes no ledger call", () => {
    answer({
      kind: "release-draft-slot",
      address: FOREIGN,
      draftId: "draft-1",
      clearRevision: 0,
      accountId: ACCOUNT_B,
    });
    expect(ledger.keys).toEqual([]);
  });

  it("read-chat-draft-return returns to nowhere and never asks the ledger about A's slot", () => {
    expect(answer(returnRequest(FOREIGN))).toEqual({
      kind: "chat-draft-return",
      returned: "gone",
      returnedTo: null,
      holdsReturn: false,
    });
    expect(ledger.keys).toEqual([]);
  });
});

describe("a request from account B naming its own slot", () => {
  const forms = [
    { name: "stamped for B", address: OWN },
    { name: "unstamped", address: UNSTAMPED },
  ];

  for (const { name, address } of forms) {
    it(`reaches the ledger as B's address when the address is ${name}`, () => {
      expect(answer(authorRequest(address)).kind).toBe("draft-authored");
      expect(answer(restoreRequest(address)).kind).toBe("draft-restored");
      answer({
        kind: "occupy-draft-slot",
        address,
        clearRevision: 0,
        accountId: ACCOUNT_B,
      });
      answer({
        kind: "release-draft-slot",
        address,
        draftId: "draft-1",
        clearRevision: 0,
        accountId: ACCOUNT_B,
      });
      const returned = answer(returnRequest(address));

      expect(returned).toMatchObject({
        kind: "chat-draft-return",
        returnedTo: { address: OWN, draftId: "returned-draft" },
      });
      expect(ledger.keys.length).toBeGreaterThan(0);
      expect(new Set(ledger.keys)).toEqual(new Set([OWN.key]));
    });
  }
});

function trackRequest(
  address: DraftTakeAddress,
  pendingAddress: DraftTakeAddress | null,
): LandingSendsRequest {
  const draftId = allocateDraft();
  const row = JSON.stringify({ draftId, content: "typed" });
  return {
    kind: "track-chat-draft-send",
    send: {
      accountId: ACCOUNT_B,
      hostId: "host",
      epicId: "epic",
      chatId: "chat",
      messageId: "message-1",
      drafts: [
        {
          draftId,
          target: { hostId: "host", accountId: ACCOUNT_B },
          source: {
            address,
            draftId,
            row,
            clearRevision: 0,
            observedEditId: null,
            ...(pendingAddress === null
              ? {}
              : {
                  pendingEdit: {
                    address: pendingAddress,
                    draftId,
                    editorId: "editor-1",
                    sequence: 1,
                    clearRevision: 0,
                    row,
                  },
                }),
          },
        },
      ],
    },
  };
}

describe("a send from account B whose draft source names account A's slot", () => {
  const refused = { kind: "unavailable", reason: "draft take refused" };

  it("prepares no take when the source address is stamped for A", () => {
    expect(answer(trackRequest(FOREIGN, null))).toEqual(refused);
    expect(ledger.keys).toEqual([]);
  });

  it("prepares no take when the pending edit's address is stamped for A", () => {
    expect(answer(trackRequest(OWN, FOREIGN))).toEqual(refused);
    expect(ledger.keys).toEqual([]);
  });

  for (const { name, address } of [
    { name: "stamped for B", address: OWN },
    { name: "unstamped", address: UNSTAMPED },
  ]) {
    it(`prepares the take on B's slot when the source and pending edit are ${name}`, () => {
      expect(answer(trackRequest(address, address))).toEqual({
        kind: "chat-draft-send-tracked",
      });
      expect(ledger.keys).toEqual([OWN.key]);
    });
  }
});
