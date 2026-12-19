import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JSONContent } from "@tiptap/core";
import { applyDraftEntryOperation } from "@traycer-clients/shared/draft-entry-operations";
import type { PreferenceFieldRecord } from "@traycer-clients/shared/preference-field-edits";
import {
  chatDraftAddressFromKey,
  chatDraftKey,
  type ChatDraftAddress,
} from "@/lib/drafts/chat-draft-address";

const STORAGE_KEY = "traycer-gui-app:composer-drafts-by-task";

const CHAT_ONE: ChatDraftAddress = { epicId: "epic-1", chatId: "chat-1" };
const CHAT_TWO: ChatDraftAddress = { epicId: "epic-1", chatId: "chat-2" };
const CHAT_THREE: ChatDraftAddress = { epicId: "epic-2", chatId: "chat-3" };
const CHAT_FOUR: ChatDraftAddress = { epicId: "epic-2", chatId: "chat-4" };

function doc(text: string): JSONContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function scopedKey(accountId: string, address: ChatDraftAddress): string {
  return `acct:${encodeURIComponent(accountId)}:${chatDraftKey(address)}`;
}

function oldParkedKey(accountId: string, address: ChatDraftAddress): string {
  return `acct\u0000${encodeURIComponent(accountId)}\u0000${chatDraftKey(address)}`;
}

function savedRow(text: string, accountId: string | null) {
  return {
    content: doc(text),
    selection: null,
    ...(accountId === null ? {} : { accountId }),
  };
}

function seedBlob(drafts: Record<string, unknown>): void {
  window.localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({ version: 1, state: { drafts } }),
  );
}

function rawDrafts(): Record<string, unknown> {
  const stored = window.localStorage.getItem(STORAGE_KEY);
  if (stored === null) throw new Error("expected a persisted composer record");
  const blob: unknown = JSON.parse(stored);
  if (
    typeof blob !== "object" ||
    blob === null ||
    !("state" in blob) ||
    typeof blob.state !== "object" ||
    blob.state === null ||
    !("drafts" in blob.state) ||
    typeof blob.state.drafts !== "object" ||
    blob.state.drafts === null
  ) {
    throw new Error("the persisted composer record has no drafts");
  }
  return Object.fromEntries(Object.entries(blob.state.drafts));
}

function savedKeys(): string[] {
  return Object.keys(rawDrafts()).sort();
}

function savedText(row: unknown): string | null {
  if (typeof row !== "object" || row === null || !("content" in row)) {
    return null;
  }
  return JSON.stringify(row.content).match(/"text":"([^"]*)"/)?.[1] ?? null;
}

/**
 * What a build that still has the released decoder reads from the blob: the
 * rows whose key `chatDraftAddressFromKey` accepts, by the key it reads.
 */
function readByReleasedBuild(): Record<string, string | null> {
  const seen: Record<string, string | null> = {};
  for (const [key, row] of Object.entries(rawDrafts())) {
    const address = chatDraftAddressFromKey(key);
    if (address !== null) seen[chatDraftKey(address)] = savedText(row);
  }
  return seen;
}

async function launch() {
  vi.resetModules();
  const composer = await import("../composer-draft-store");
  const auth = await import("@/stores/auth/auth-store");
  return {
    store: composer.useComposerDraftStore,
    readSnapshot: composer.readComposerDraftSnapshot,
    signIn: (userId: string) => {
      auth.useAuthStore
        .getState()
        .setSignedIn(
          { userId, userName: userId, email: `${userId}@test.dev` },
          { userId, username: userId },
          [],
        );
    },
    signOut: () => {
      auth.useAuthStore.getState().setSignedOut();
    },
  };
}

async function launchSignedIn(userId: string) {
  vi.resetModules();
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@test.dev` },
    contextMetadata: { userId, username: userId },
  });
  return import("../composer-draft-store");
}

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  window.localStorage.clear();
});

describe("rollback privacy: account-scoped rows are unreadable by the released decoder", () => {
  it("saves the active account's row under a scoped key that decodes to no address", async () => {
    const { store, signIn } = await launch();
    signIn("alice");

    store.getState().setSnapshot(CHAT_ONE, doc("alice secret"), null);

    expect(savedKeys()).toEqual([scopedKey("alice", CHAT_ONE)]);
    expect(readByReleasedBuild()).toEqual({});
    expect(savedText(store.getState().drafts[chatDraftKey(CHAT_ONE)])).toBe(
      "alice secret",
    );
  });

  it("saves a switched-away account's row under a scoped key and keeps it hidden from the released decoder", async () => {
    const { store, signIn } = await launch();
    signIn("alice");
    store.getState().setSnapshot(CHAT_ONE, doc("alice secret"), null);
    signIn("bob");
    store.getState().setSnapshot(CHAT_TWO, doc("bob secret"), null);

    expect(savedKeys()).toEqual(
      [scopedKey("alice", CHAT_ONE), scopedKey("bob", CHAT_TWO)].sort(),
    );
    expect(readByReleasedBuild()).toEqual({});
    expect(store.getState().drafts[chatDraftKey(CHAT_ONE)]).toBeUndefined();

    signIn("alice");
    expect(savedText(store.getState().drafts[chatDraftKey(CHAT_ONE)])).toBe(
      "alice secret",
    );
    expect(store.getState().drafts[chatDraftKey(CHAT_TWO)]).toBeUndefined();
  });

  it("keeps two accounts' rows at one address apart under their own scoped keys", async () => {
    const { store, signIn } = await launch();
    signIn("alice");
    store.getState().setSnapshot(CHAT_ONE, doc("alice text"), null);
    signIn("bob");
    store.getState().setSnapshot(CHAT_ONE, doc("bob text"), null);

    expect(savedKeys()).toEqual(
      [scopedKey("alice", CHAT_ONE), scopedKey("bob", CHAT_ONE)].sort(),
    );
    expect(savedText(rawDrafts()[scopedKey("alice", CHAT_ONE)])).toBe(
      "alice text",
    );
    expect(savedText(rawDrafts()[scopedKey("bob", CHAT_ONE)])).toBe("bob text");
    expect(readByReleasedBuild()).toEqual({});
  });

  it("encodes an account id that contains key separators so the scoped key stays undecodable and round-trips", async () => {
    const accountId = "user:1/a b@x\u0000y";
    const { store, signIn } = await launch();
    signIn(accountId);
    store.getState().setSnapshot(CHAT_ONE, doc("odd id"), null);

    expect(savedKeys()).toEqual([scopedKey(accountId, CHAT_ONE)]);
    expect(readByReleasedBuild()).toEqual({});

    await store.persist.rehydrate();
    expect(savedText(store.getState().drafts[chatDraftKey(CHAT_ONE)])).toBe(
      "odd id",
    );
  });

  it("keeps unowned legacy rows canonical, readable by the released decoder, beside scoped rows it cannot read", async () => {
    seedBlob({
      [chatDraftKey(CHAT_ONE)]: savedRow("legacy one", null),
      [scopedKey("alice", CHAT_TWO)]: savedRow("alice scoped", "alice"),
    });
    const { store } = await launch();

    store.getState().setSnapshot(CHAT_THREE, doc("legacy edit"), null);

    expect(savedKeys()).toEqual(
      [
        chatDraftKey(CHAT_ONE),
        chatDraftKey(CHAT_THREE),
        scopedKey("alice", CHAT_TWO),
      ].sort(),
    );
    expect(readByReleasedBuild()).toEqual({
      [chatDraftKey(CHAT_ONE)]: "legacy one",
      [chatDraftKey(CHAT_THREE)]: "legacy edit",
    });
    expect(savedText(rawDrafts()[scopedKey("alice", CHAT_TWO)])).toBe(
      "alice scoped",
    );
  });
});

describe("claiming a browser legacy row while already signed in", () => {
  const canonical = chatDraftKey(CHAT_ONE);
  const untouched = chatDraftKey(CHAT_TWO);

  it.each(["first hydration", "active rehydrate"] as const)(
    "retires only the edited canonical predecessor after %s",
    async (hydration) => {
      const seed = {
        [canonical]: {
          ...savedRow("inherited text", null),
          draftId: "legacy-one",
        },
        [untouched]: {
          ...savedRow("untouched legacy", null),
          draftId: "legacy-two",
        },
      };
      if (hydration === "first hydration") seedBlob(seed);
      const alice = await launchSignedIn("alice");
      if (hydration === "active rehydrate") {
        seedBlob(seed);
        await alice.useComposerDraftStore.persist.rehydrate();
      }
      expect(readByReleasedBuild()).toEqual({
        [canonical]: "inherited text",
        [untouched]: "untouched legacy",
      });
      alice.useComposerDraftStore
        .getState()
        .setSnapshot(CHAT_ONE, doc("Alice's edit"), null);

      expect(readByReleasedBuild()).toEqual({
        [untouched]: "untouched legacy",
      });
      expect(savedText(rawDrafts()[scopedKey("alice", CHAT_ONE)])).toBe(
        "Alice's edit",
      );
      const bob = await launchSignedIn("bob");
      expect(bob.readComposerDraftSnapshot(CHAT_ONE).draftId).toBeNull();
      expect(bob.readComposerDraftSnapshot(CHAT_TWO).content).toEqual(
        doc("untouched legacy"),
      );
      const returned = await launchSignedIn("alice");
      expect(returned.readComposerDraftSnapshot(CHAT_ONE).content).toEqual(
        doc("Alice's edit"),
      );
    },
  );

  it("does not claim a concurrently replaced legacy row at the same address and ID", async () => {
    const untouchedRow = {
      ...savedRow("untouched legacy", null),
      draftId: "legacy-two",
    };
    seedBlob({
      [canonical]: {
        ...savedRow("inherited text", null),
        draftId: "legacy-one",
      },
      [untouched]: untouchedRow,
    });
    const alice = await launchSignedIn("alice");
    seedBlob({
      [canonical]: {
        ...savedRow("replacement text", null),
        draftId: "legacy-one",
      },
      [untouched]: untouchedRow,
    });

    alice.useComposerDraftStore
      .getState()
      .setSnapshot(CHAT_ONE, doc("stale edit"), null);

    expect(readByReleasedBuild()).toEqual({
      [canonical]: "replacement text",
      [untouched]: "untouched legacy",
    });
    expect(rawDrafts()[scopedKey("alice", CHAT_ONE)]).toBeUndefined();
    await alice.useComposerDraftStore.persist.rehydrate();
    expect(alice.readComposerDraftSnapshot(CHAT_ONE).content).toEqual(
      doc("replacement text"),
    );
  });
});

describe("rollback privacy: rows saved by the previous build move to the scoped key", () => {
  function seedPreviousBuild(): void {
    seedBlob({
      [chatDraftKey(CHAT_ONE)]: savedRow("alice canonical", "alice"),
      [oldParkedKey("bob", CHAT_ONE)]: savedRow("bob parked", "bob"),
      [chatDraftKey(CHAT_TWO)]: savedRow("bob canonical", "bob"),
      [oldParkedKey("alice", CHAT_THREE)]: savedRow("alice parked", "alice"),
      [chatDraftKey(CHAT_FOUR)]: savedRow("legacy unowned", null),
    });
  }

  it("moves canonical and parked rows of the active and inactive accounts, and keeps the unowned row canonical", async () => {
    seedPreviousBuild();
    const { store, signOut } = await launch();
    signOut();

    store
      .getState()
      .setSnapshot({ epicId: "epic-3", chatId: "c" }, doc("x"), null);

    const keys = savedKeys();
    expect(keys).toEqual(
      [
        scopedKey("alice", CHAT_ONE),
        scopedKey("bob", CHAT_ONE),
        scopedKey("bob", CHAT_TWO),
        scopedKey("alice", CHAT_THREE),
        chatDraftKey(CHAT_FOUR),
        chatDraftKey({ epicId: "epic-3", chatId: "c" }),
      ].sort(),
    );
    expect(keys.some((key) => key.startsWith("acct\u0000"))).toBe(false);
    const rows = rawDrafts();
    expect(savedText(rows[scopedKey("alice", CHAT_ONE)])).toBe(
      "alice canonical",
    );
    expect(savedText(rows[scopedKey("bob", CHAT_ONE)])).toBe("bob parked");
    expect(savedText(rows[scopedKey("bob", CHAT_TWO)])).toBe("bob canonical");
    expect(savedText(rows[scopedKey("alice", CHAT_THREE)])).toBe(
      "alice parked",
    );
    expect(readByReleasedBuild()).toEqual({
      [chatDraftKey(CHAT_FOUR)]: "legacy unowned",
      [chatDraftKey({ epicId: "epic-3", chatId: "c" })]: "x",
    });
  });

  it("gives each account its own text back from the moved rows", async () => {
    seedPreviousBuild();
    const { store, signIn } = await launch();

    signIn("alice");
    store
      .getState()
      .setSnapshot({ epicId: "epic-3", chatId: "c" }, doc("x"), null);
    expect(savedText(store.getState().drafts[chatDraftKey(CHAT_ONE)])).toBe(
      "alice canonical",
    );
    expect(savedText(store.getState().drafts[chatDraftKey(CHAT_THREE)])).toBe(
      "alice parked",
    );
    expect(store.getState().drafts[chatDraftKey(CHAT_TWO)]).toBeUndefined();

    signIn("bob");
    expect(savedText(store.getState().drafts[chatDraftKey(CHAT_ONE)])).toBe(
      "bob parked",
    );
    expect(savedText(store.getState().drafts[chatDraftKey(CHAT_TWO)])).toBe(
      "bob canonical",
    );
    expect(store.getState().drafts[chatDraftKey(CHAT_THREE)]).toBeUndefined();
    expect(readByReleasedBuild()).toEqual({});
  });

  it("adopts the unowned legacy row into the first account that signs in, under its scoped key", async () => {
    seedBlob({ [chatDraftKey(CHAT_FOUR)]: savedRow("legacy unowned", null) });
    const { signIn } = await launch();

    signIn("alice");

    expect(savedKeys()).toEqual([scopedKey("alice", CHAT_FOUR)]);
    expect(readByReleasedBuild()).toEqual({});
  });

  it("rewrites the record in the scoped form as soon as it is read, with no sign-in or edit needed", async () => {
    seedPreviousBuild();
    await launch();

    expect(savedKeys()).toEqual(
      [
        scopedKey("alice", CHAT_ONE),
        scopedKey("bob", CHAT_ONE),
        scopedKey("bob", CHAT_TWO),
        scopedKey("alice", CHAT_THREE),
        chatDraftKey(CHAT_FOUR),
      ].sort(),
    );
  });
});

describe("rollback privacy: the routed desktop record is scoped by one operation", () => {
  const scope = { kind: "composer-drafts-scope" } as const;

  function routedRecord(): PreferenceFieldRecord {
    return {
      version: 1,
      state: {
        drafts: {
          [chatDraftKey(CHAT_ONE)]: JSON.stringify(
            savedRow("alice canonical", "alice"),
          ),
          [oldParkedKey("bob", CHAT_ONE)]: JSON.stringify(
            savedRow("bob parked", "bob"),
          ),
          [oldParkedKey("alice", CHAT_ONE)]: JSON.stringify(
            savedRow("alice stale parked", "alice"),
          ),
          [chatDraftKey(CHAT_TWO)]: JSON.stringify(savedRow("bob only", "bob")),
          [chatDraftKey(CHAT_FOUR)]: JSON.stringify(
            savedRow("legacy unowned", null),
          ),
        },
        draftSlotsByAddress: { [chatDraftKey(CHAT_ONE)]: "slot" },
        canvasByWindow: { "window-1": { [chatDraftKey(CHAT_TWO)]: "notes" } },
      },
    };
  }

  function recordOf(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? { ...value }
      : {};
  }

  function stateOf(record: PreferenceFieldRecord | null): {
    readonly drafts: Record<string, unknown>;
    readonly slots: Record<string, unknown>;
    readonly windowCanvas: Record<string, unknown>;
  } {
    if (record === null) throw new Error("expected the operation to apply");
    const state = recordOf(record.state);
    return {
      drafts: recordOf(state.drafts),
      slots: recordOf(state.draftSlotsByAddress),
      windowCanvas: recordOf(recordOf(state.canvasByWindow)["window-1"]),
    };
  }

  it("moves every owned row to its scoped key, leaves the unowned row canonical, and keeps the owner's canonical copy over a stale parked one", () => {
    const { drafts } = stateOf(applyDraftEntryOperation(routedRecord(), scope));

    expect(Object.keys(drafts).sort()).toEqual(
      [
        scopedKey("alice", CHAT_ONE),
        scopedKey("bob", CHAT_ONE),
        scopedKey("bob", CHAT_TWO),
        chatDraftKey(CHAT_FOUR),
      ].sort(),
    );
    expect(
      savedText(JSON.parse(String(drafts[scopedKey("alice", CHAT_ONE)]))),
    ).toBe("alice canonical");
    expect(
      Object.keys(drafts)
        .map((key) => chatDraftAddressFromKey(key))
        .filter((address) => address !== null),
    ).toEqual([{ epicId: CHAT_FOUR.epicId, chatId: CHAT_FOUR.chatId }]);
  });

  it("moves the per-address slot and the window's annotations with their rows", () => {
    const { slots, windowCanvas } = stateOf(
      applyDraftEntryOperation(routedRecord(), scope),
    );

    expect(Object.keys(slots)).toEqual([scopedKey("alice", CHAT_ONE)]);
    expect(Object.keys(windowCanvas)).toEqual([scopedKey("bob", CHAT_TWO)]);
  });

  it("changes nothing the second time", () => {
    const once = applyDraftEntryOperation(routedRecord(), scope);

    expect(applyDraftEntryOperation(once, scope)).toBeNull();
  });
});
