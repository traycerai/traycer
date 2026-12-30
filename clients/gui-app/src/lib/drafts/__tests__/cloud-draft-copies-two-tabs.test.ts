/**
 * The "new agent" box in two browser tabs: the stores loaded twice over one
 * `localStorage`. Neither box store hears of the other's writes.
 */
import "fake-indexeddb/auto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { typed as doc } from "@/lib/drafts/__tests__/draft-listing-test-support";
import { PressLegs } from "@/hooks/use-write-press";
import type { WholeDraftMutation } from "@traycer/protocol/host/drafts/contracts";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  installFakeWebLocks,
  type FakeWebLocks,
} from "@/lib/persist/test-support/fake-web-locks";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

vi.mock("@/lib/drafts/cloud-draft-reader", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readWholeCloudDraft: vi.fn(),
}));
vi.mock("@/lib/drafts/cloud-draft-image-recovery", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recoverCloudDraftImages: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/lib/drafts/draft-mirror-coordinator", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  draftsCloudScopeId: () => "scope",
}));

const USER = "two-tabs-user";
const EPIC = "epic-1";

/** The last head of each copy, and every save and delete sent. */
const heads = new Map<string, unknown>();
const sent: WholeDraftMutation[] = [];

async function openTab() {
  vi.resetModules();
  const { setWebApp } = await import("@/lib/mobile-app");
  setWebApp(true);
  const auth = await import("@/stores/auth/auth-store");
  const box = await import("@/stores/epics/new-conversation-modal-store");
  const landing = await import("@/stores/home/landing-draft-store");
  const sync = await import("@/lib/drafts/cloud-draft-copy-sync");
  const copies = await import("@/lib/drafts/cloud-draft-copies");
  const writes = await import("@/lib/persist/phone-draft-commits");
  const reader = await import("@/lib/drafts/cloud-draft-reader");
  const sandbox = await import("@/lib/sandboxes/pending-sandbox-send");
  const sends = await import("@/stores/sandboxes/pending-sandbox-send-store");
  const staged = await import("@/stores/composer/staged-sandbox-store");
  const owners = await import("@/lib/sandboxes/pending-sandbox-send-ownership");
  const lifetimes = await import("@/lib/drafts/draft-mirror-write-lifetime");
  auth.useAuthStore
    .getState()
    .setSignedIn(
      { userId: USER, userName: USER, email: "u@example.com" },
      { userId: USER, username: USER },
      [],
    );
  vi.mocked(reader.readWholeCloudDraft).mockImplementation(({ identity }) => {
    const head = heads.get(identity.chatId);
    return Promise.resolve(
      head === undefined
        ? { kind: "unpublished" }
        : { kind: "ok", record: head as never },
    );
  });
  let loseSaveReply = false;
  const peer = {
    userId: USER,
    client: {
      // The server's rule: the later save wins, a delete is unconditional.
      requestWithOptions: (_method: string, mutation: WholeDraftMutation) => {
        sent.push(mutation);
        if (mutation.kind === "delete") heads.delete(mutation.draftId);
        else {
          const stored = heads.get(mutation.draftId) as
            | { readonly lastTouchedAt: number }
            | undefined;
          if (
            stored !== undefined &&
            mutation.head.lastTouchedAt <= stored.lastTouchedAt
          )
            return Promise.resolve({ kind: "saved", outcome: "kept" });
          heads.set(mutation.draftId, mutation.head);
          if (loseSaveReply) {
            loseSaveReply = false;
            return Promise.reject(new Error("the save reply was lost"));
          }
        }
        return Promise.resolve({ kind: "saved", outcome: "written" });
      },
    } as never,
    current: () => true,
    lifetime: lifetimes.draftMirrorSignalWhile(() => true),
    refreshScope: () => undefined,
  };
  const state = () => box.useNewConversationModalStore.getState();
  const held = () => state().draftPatchesByEpicId[EPIC];
  const saved = async (id: string | null | undefined) => {
    await writes.pendingPhoneDraftWrite(id ?? "");
  };
  return {
    read: vi.mocked(reader.readWholeCloudDraft),
    landing: () => landing.useLandingDraftStore.getState(),
    loseNextSaveReply: () => {
      loseSaveReply = true;
    },
    held,
    copies: () => copies.readCloudDraftCopies(USER),
    text: () => JSON.stringify(held()?.content ?? null),
    type: async (value: string) => {
      state().setContent(EPIC, doc(value));
      await saved(held()?.draftId);
    },
    send: async () => {
      const id = held()?.draftId;
      state().clearDraft(EPIC, {
        signIn: null,
        notice: { shows: () => false, hold: () => undefined },
        legs: new PressLegs(),
      });
      await saved(id);
    },
    /** Send to a sandbox that is not up yet. */
    sendToSandbox: async (): Promise<string> => {
      const draftId = held()?.draftId;
      if (typeof draftId !== "string") throw new Error("nothing typed");
      staged.useStagedSandboxStore.getState().stage("box", {
        kind: "new",
        configuration: { kind: "personal" },
        shape: {
          os: "linux",
          cpus: 2,
          memoryMb: 4096,
          diskMb: null,
          region: "us-east",
          idleMinutes: 30,
          destroyAfterRestingMinutes: null,
        },
        name: "",
        wakeString: null,
      });
      const id = sandbox.handPendingSandboxSend({
        fromSurfaceKey: "box",
        epicId: EPIC,
        request: { kind: "chat", parentId: null, placement: null },
        content: doc("queued"),
        text: "queued",
        settings: PICKED_SETTINGS,
        draft: { draftId, taskId: EPIC },
        epicConfirmed: true,
        now: 5_000,
      });
      if (id === null) throw new Error("the message was not handed over");
      state().clearDraft(EPIC, {
        signIn: null,
        notice: { shows: () => false, hold: () => undefined },
        legs: new PressLegs(),
      });
      await saved(draftId);
      return id;
    },
    deliver: async (id: string): Promise<boolean> => {
      const ownership = owners.holdPendingSandboxSendOwnership(id);
      await ownership.ready;
      const delivery = {
        chatId: "chat-1",
        hostId: "sandbox-host",
        sandboxId: "sandbox-1",
        readySeconds: 1,
      };
      staged.useStagedSandboxStore
        .getState()
        .report(sends.pendingSendSurfaceKey(id), {
          phase: "handoff",
          createdSandboxId: "sandbox-1",
          createdHostId: "sandbox-host",
        });
      sends.usePendingSandboxSendStore.getState().beginDispatch(id, {
        input: {
          epicId: EPIC,
          hostId: "sandbox-host",
          parentId: null,
          title: "",
          chatId: "chat-1",
          workspaceMode: "folderless",
          worktreeIntent: null,
          settings: PICKED_SETTINGS,
          initialMessage: {
            messageId: "message-1",
            clientActionId: "action-1",
            content: sendable(doc("queued")),
            sender: { type: "user", userId: USER },
            settings: PICKED_SETTINGS,
            accountContext: { type: "PERSONAL" },
            sentFromHostId: null,
          },
        },
        status: "sending",
        delivery,
      });
      const delivered = sends.usePendingSandboxSendStore
        .getState()
        .markDelivered(id, delivery);
      ownership.release();
      return delivered;
    },
    sync: () => sync.syncCloudDraftCopies(peer, () => true),
    restore: async (row: CloudChatSummary) => {
      await sync.restoreCloudDraftCopies(peer, [row]);
      await saved(held()?.draftId);
    },
  };
}

function listed(copyId: string): CloudChatSummary {
  return {
    identity: { taskId: "scope", chatId: copyId, ownerUserId: USER },
    ownerHostId: POOL_HOST_ID,
    createdAt: 1,
    visibility: "private",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 1,
    headSha256: "h",
    publishedAt: 1,
    throughRecordSeq: null,
    isOwnedByViewer: true,
  };
}

function inCloud(
  text: string,
  surfaceKind: "landing" | "new-chat",
): CloudChatSummary {
  const copyId = crypto.randomUUID();
  heads.set(copyId, {
    surfaceKind,
    target: {
      epicId: surfaceKind === "new-chat" ? EPIC : null,
      chatId: null,
      blockId: null,
    },
    lastTouchedAt: 10,
    portable: {
      content: doc(text),
      selection: null,
      runSettings: null,
      blobHashes: [],
    },
  });
  return listed(copyId);
}

let locks: FakeWebLocks;
beforeEach(() => {
  window.localStorage.clear();
  heads.clear();
  sent.length = 0;
  locks = installFakeWebLocks();
});

afterEach(() => {
  locks.releaseAll();
  locks.restore();
  vi.resetModules();
});

describe("cloud draft copies in two tabs", () => {
  it("does not install a held first answer after another tab restores and discards its source", async () => {
    const a = await openTab();
    const b = await openTab();
    const row = inCloud("discarded source", "landing");
    const readA = a.read.getMockImplementation();
    const readB = b.read.getMockImplementation();
    if (readA === undefined || readB === undefined)
      throw new Error("missing cloud reader");
    const readStarted = Promise.withResolvers<void>();
    const releaseAnswer = Promise.withResolvers<void>();
    a.read.mockImplementationOnce((input) => {
      readStarted.resolve();
      return readA(input);
    });
    b.read.mockImplementationOnce(async (input) => {
      const answer = await readB(input);
      await releaseAnswer.promise;
      return answer;
    });
    const entered = Promise.withResolvers<void>();
    const releaseTable = Promise.withResolvers<void>();
    const table = navigator.locks.request(
      `traycer-cloud-draft-copies:${USER}`,
      () => {
        entered.resolve();
        return releaseTable.promise;
      },
    );
    await entered.promise;
    const first = a.restore(row);
    await readStarted.promise;
    const delayed = b.restore(row);
    releaseTable.resolve();
    await table;
    await first;
    const [draft] = a.landing().drafts;
    a.landing().deleteDraft(draft.id);
    const retirement = a.sync();
    // With source serialization, retirement must wait for the held reader.
    // Without it, let retirement finish before delivering that stale answer.
    const { held } = await navigator.locks.query();
    if (
      held?.some(
        (lock) =>
          lock.name === `traycer-cloud-draft-copy:${row.identity.chatId}`,
      )
    )
      releaseAnswer.resolve();
    await retirement;
    releaseAnswer.resolve();
    await delayed;

    const reloaded = await openTab();
    expect(reloaded.landing().drafts).toEqual([]);
    expect(reloaded.copies()).toEqual([]);
  });

  it("keeps a local undo after a committed cloud save loses its reply and the page reloads", async () => {
    const a = await openTab();
    a.landing().createDraftWithId("undo", null);
    a.landing().setDraftContent("undo", doc("keep"), null);
    await a.sync();
    const [{ copyId }] = a.copies();
    a.loseNextSaveReply();
    a.landing().setDraftContent("undo", doc("keep private"), null);
    await expect(a.sync()).resolves.toBe("retry");
    a.landing().setDraftContent("undo", doc("keep"), null);

    const reloaded = await openTab();
    await reloaded.restore(listed(copyId));
    expect(reloaded.landing().drafts.map((draft) => draft.content)).toEqual([
      doc("keep"),
    ]);
    await reloaded.sync();
    expect(heads.get(copyId)).toMatchObject({
      portable: { content: doc("keep") },
    });
  });

  it("keeps a discard final while another tab backs up before row removal", async () => {
    const a = await openTab();
    await a.type("discard me");
    await a.sync();
    const [{ copyId }] = a.copies();
    const b = await openTab();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const heldLock = navigator.locks.request(
      "traycer-account-retirement",
      () => {
        entered.resolve();
        return release.promise;
      },
    );
    await entered.promise;
    const removal = a.send();
    try {
      await b.sync();
      await b.sync();
    } finally {
      release.resolve();
      await heldLock;
      await removal;
    }
    await b.sync();

    const reloaded = await openTab();
    await reloaded.restore(listed(copyId));
    expect(reloaded.held()).toBeUndefined();
  });

  it("leaves a message the other tab is sending where it is", async () => {
    const a = await openTab();
    await a.type("queued");
    await a.sync();
    const [copy] = a.copies();
    // Opened before the send: it never hears of it.
    const stale = await openTab();
    const id = await a.sendToSandbox();
    // Opened while the message waited: it never hears it arrived.
    const waiting = await openTab();

    for (const tab of [stale, waiting]) {
      await tab.restore(listed(copy.copyId));
      await tab.sync();
    }
    expect(sent.filter((mutation) => mutation.kind === "delete")).toEqual([]);

    expect(await a.deliver(id)).toBe(true);
    for (const tab of [waiting, stale, a]) {
      await tab.restore(listed(copy.copyId));
      await tab.sync();
    }

    expect(sent.filter((mutation) => mutation.kind === "delete")).toEqual([
      { kind: "delete", draftId: copy.copyId },
    ]);
    expect(sent.at(-1)).toMatchObject({ kind: "delete" });
    const after = await openTab();
    expect(after.held()).toBeUndefined();
  });

  it("sends only the saved text from a tab that still shows an old one", async () => {
    const a = await openTab();
    await a.type("old");
    const b = await openTab();
    expect(b.text()).toBe(JSON.stringify(doc("old")));
    await a.type("new");

    await b.sync();

    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      head: { portable: { content: doc("new") } },
    });
  });

  it("puts a copy in the box once, and it does not come back once sent", async () => {
    const a = await openTab();
    const b = await openTab();
    const row = inCloud("from the cloud", "new-chat");

    await a.restore(row);
    await b.restore(row);

    expect(a.text()).toBe(JSON.stringify(doc("from the cloud")));
    expect(a.copies()).toHaveLength(1);
    expect(b.held()?.draftId).toBe(a.held()?.draftId);

    await a.send();
    await b.restore(row);
    await b.sync();
    await a.restore(row);

    expect(a.held()).toBeUndefined();
    // The copy it came from is emptied, and its own never made one deleted.
    expect(sent.map((mutation) => mutation.kind)).toEqual(["save", "delete"]);
    expect(sent[0]?.draftId).toBe(row.identity.chatId);
  });

  it("does not put a copy over text the other tab typed", async () => {
    const a = await openTab();
    const b = await openTab();
    await a.type("typed in a");
    const row = inCloud("from the cloud", "new-chat");

    await b.restore(row);

    const c = await openTab();
    expect(c.text()).toBe(JSON.stringify(doc("typed in a")));
    expect(sent).toEqual([]);
  });
});

/** The `localStorage` of each browser; the cloud is one for all. */
const disks = new Map<string, ReadonlyArray<[string, string]>>();
let browser = "a";

function switchBrowser(name: string): void {
  disks.set(browser, Object.entries({ ...window.localStorage }));
  window.localStorage.clear();
  for (const [key, value] of disks.get(name) ?? [])
    window.localStorage.setItem(key, value);
  browser = name;
}

it("takes another browser's start-page draft once, also after a reload", async () => {
  const row = inCloud("half typed", "landing");
  const before = await openTab();
  await before.restore(row);
  const ids = before.landing().drafts.map(({ id }) => id);

  const reloaded = await openTab();
  await reloaded.restore(row);

  expect(ids).toHaveLength(1);
  expect(reloaded.landing().drafts.map(({ id }) => id)).toEqual(ids);
});

describe("a draft restored in another browser", () => {
  beforeEach(() => {
    disks.clear();
    browser = "a";
  });

  const textIn = (copyId: string): string =>
    JSON.stringify(
      (heads.get(copyId) as { portable: { content: unknown } }).portable
        .content,
    );

  /** Browser "a" typed and backed up; browser "b" read it back. */
  async function restoredInB() {
    const a = await openTab();
    await a.type("from a");
    await a.sync();
    const [{ copyId: source }] = a.copies();
    switchBrowser("b");
    const b = await openTab();
    await b.restore(listed(source));
    return { a, b, source };
  }

  /** What a browser that has nothing yet gets from the listing. */
  async function fresh(name: string, copyIds: readonly string[]) {
    switchBrowser(name);
    const tab = await openTab();
    for (const copyId of copyIds) await tab.restore(listed(copyId));
    return tab;
  }

  it.each(["start page", "new agent"])(
    "does not restore erased %s text in a fresh browser",
    async (surface) => {
      const a = await openTab();
      if (surface === "start page") {
        a.landing().createDraftWithId("draft", null);
        a.landing().setDraftContent("draft", doc("erase me"), null);
      } else await a.type("erase me");
      await a.sync();
      const [{ copyId }] = a.copies();

      if (surface === "start page")
        a.landing().setDraftContent("draft", doc(""), null);
      else await a.type("");
      await a.sync();

      const b = await fresh("fresh", [copyId]);
      expect(b.landing().drafts).toEqual([]);
      expect(b.held()).toBeUndefined();
    },
  );

  it("empties the source too when a restored draft is erased", async () => {
    const { b, source } = await restoredInB();
    await b.type("");
    await b.sync();
    const [{ copyId }] = b.copies();

    const c = await fresh("fresh", [source, copyId]);
    expect(c.held()).toBeUndefined();
  });

  it("keeps both texts when the first browser saves before the second lets go", async () => {
    const { a, b, source } = await restoredInB();
    await b.type("from b");
    switchBrowser("a");
    await a.type("from a, typed on");
    await a.sync();
    switchBrowser("b");

    await b.sync();

    const [{ copyId: own }] = b.copies();
    expect(textIn(source)).toBe(JSON.stringify(doc("from a, typed on")));
    expect(textIn(own)).toBe(JSON.stringify(doc("from b")));
  });

  it("lets the old copy go only after its own is written", async () => {
    const { b, source } = await restoredInB();
    await b.type("from b");
    sent.length = 0;

    await b.sync();

    const [{ copyId: own }] = b.copies();
    expect(sent.map((mutation) => mutation.draftId)).toEqual([own, source]);
    await b.restore(listed(source));
    expect(b.text()).toBe(JSON.stringify(doc("from b")));
    const c = await fresh("c", [source, own]);
    expect(c.text()).toBe(JSON.stringify(doc("from b")));
    expect(c.copies()).toHaveLength(1);
  });

  it.each(["as it came", "edited first"])(
    "does not come back anywhere once sent there, %s",
    async (how) => {
      const { b, source } = await restoredInB();
      if (how === "edited first") {
        await b.type("from b");
        await b.sync();
      }
      const own = b.copies()[0].copyId;

      await b.send();
      await b.sync();
      await b.restore(listed(source));

      expect(b.held()).toBeUndefined();
      const c = await fresh("c", [source, own]);
      expect(c.held()).toBeUndefined();
    },
  );
});
