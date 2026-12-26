import "fake-indexeddb/auto";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  fleetEntry,
  VIEWER_ID,
} from "@/lib/composer/__tests__/new-bot-host-fixture";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { sandboxHostEntryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";
import { bindAccountPreferences } from "@/lib/persist/preference-storage";
import {
  applyNewChatHostDelete,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  markDraftOnSandbox,
  markSentToSandbox,
} from "@/stores/host/in-use-sandboxes";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  surfaceHostKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  closeChatDraft,
  createChatDraft,
  setChatDraftHost,
} from "@/stores/task-bots/chat-draft-store";

const USER = "user-in-use";
const SANDBOX_A = "sandbox-a";
const SANDBOX_B = "sandbox-b";
const COMPUTER = "computer-1";

const directory = {
  current: new Map<string, HostDirectoryEntry>(),
};

function listDirectory(entries: readonly HostDirectoryEntry[]): void {
  directory.current = new Map(entries.map((entry) => [entry.hostId, entry]));
}

function marked(): Record<string, string | undefined> {
  const marks: Record<string, string | undefined> = {};
  const prefix = surfaceHostKey("in-use", "");
  for (const [key, hostId] of Object.entries(
    useSurfaceHostSelectionStore.getState().selections,
  ))
    if (key.startsWith(prefix)) marks[key.slice(prefix.length)] = hostId;
  return marks;
}

const TARGET = {
  userId: USER,
  epicId: "task-1",
  hostId: "host-1",
  hostChosenBy: "rule",
  thread: null,
  fork: null,
  anchorTitle: null,
  anchorText: null,
  startMessage: null,
} as const;

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useNewConversationModalStore.getState().resetForTests();
  useSelectionAuthorityStore.getState().reset();
  bindAccountPreferences({ accountId: USER, legacyEmail: null });
  listDirectory([
    sandboxHostEntryFixture(SANDBOX_A, "awake", false),
    sandboxHostEntryFixture(SANDBOX_B, "awake", false),
    listedComputerEntry(COMPUTER, "Studio", "connectable"),
  ]);
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => directory.current.get(hostId) ?? null,
      onDirectoryChanged: () => ({ dispose: () => undefined }),
    },
    leases: null,
  });
});

afterEach(() => {
  resetHostConnectionRegistryForTest();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useNewConversationModalStore.getState().resetForTests();
  useSelectionAuthorityStore.getState().reset();
  bindAccountPreferences(null);
});

describe("the sandboxes a person has a bot or a draft on", () => {
  it("marks a sandbox a bot was sent to, and no computer", () => {
    markSentToSandbox(SANDBOX_A);
    markSentToSandbox(COMPUTER);
    markSentToSandbox(null);

    expect(marked()).toEqual({ [`sent:${SANDBOX_A}`]: SANDBOX_A });
  });

  describe("for the New bot dialog's draft", () => {
    function occupiedDialogDraft(): void {
      useNewConversationModalStore.getState().setContent("task-1", {
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "hello" }] },
        ],
      });
    }

    it("marks the sandbox the draft keeps, and drops the mark when the host changes, lets go, or the draft ends", () => {
      occupiedDialogDraft();
      const drafts = useNewConversationModalStore.getState();

      drafts.setPlacedHost("task-1", { hostId: SANDBOX_A, chosenBy: "hold" });
      const onSandbox = marked();
      drafts.setPlacedHost("task-1", { hostId: COMPUTER, chosenBy: "person" });
      const onComputer = marked();
      drafts.setPlacedHost("task-1", { hostId: SANDBOX_B, chosenBy: "person" });
      const onOther = marked();
      drafts.setPlacedHost("task-1", null);
      const letGo = marked();
      drafts.setPlacedHost("task-1", { hostId: SANDBOX_A, chosenBy: "hold" });
      drafts.clearDraft("task-1", null);

      expect(onSandbox).toEqual({ "draft:task-1": SANDBOX_A });
      expect(onComputer).toEqual({});
      expect(onOther).toEqual({ "draft:task-1": SANDBOX_B });
      expect(letGo).toEqual({});
      expect(marked()).toEqual({});
    });

    it("drops the mark when the dialog's draft is deleted on another device", () => {
      occupiedDialogDraft();
      const drafts = useNewConversationModalStore.getState();
      drafts.setPlacedHost("task-1", { hostId: SANDBOX_A, chosenBy: "hold" });
      const draftId =
        useNewConversationModalStore.getState().draftPatchesByEpicId["task-1"]
          ?.draftId;
      if (draftId === undefined || draftId === null)
        throw new Error("expected a draft id");

      applyNewChatHostDelete(draftId);

      expect(marked()).toEqual({});
    });
  });

  describe("for a New bot tab's draft", () => {
    it("marks a held or picked sandbox, and not one the rule follows", async () => {
      const draft = await createChatDraft(TARGET, null);
      const afterCreate = marked();

      await setChatDraftHost(draft, SANDBOX_A, "hold");
      const held = marked();
      await setChatDraftHost(draft, SANDBOX_B, "person");
      const picked = marked();
      await setChatDraftHost(draft, COMPUTER, "person");
      const onComputer = marked();
      await setChatDraftHost(draft, SANDBOX_A, "person");
      await closeChatDraft(USER, draft.id);

      expect(afterCreate).toEqual({});
      expect(held).toEqual({ [`draft:${draft.id}`]: SANDBOX_A });
      expect(picked).toEqual({ [`draft:${draft.id}`]: SANDBOX_B });
      expect(onComputer).toEqual({});
      expect(marked()).toEqual({});
    });

    it("drops the mark when the rule takes the host back", async () => {
      const draft = await createChatDraft(TARGET, null);
      await setChatDraftHost(draft, SANDBOX_A, "hold");

      await setChatDraftHost(draft, COMPUTER, "rule");

      expect(marked()).toEqual({});
    });
  });

  it("keeps a mark while the directory cannot say what the host is, and still lets go on request", () => {
    markDraftOnSandbox("draft-1", SANDBOX_A);

    listDirectory([]);
    markDraftOnSandbox("draft-1", SANDBOX_A);
    const silent = marked();
    markDraftOnSandbox("draft-1", null);

    expect(silent).toEqual({ "draft:draft-1": SANDBOX_A });
    expect(marked()).toEqual({});
  });

  it("drops the marks of a host the account no longer lists when another is written", () => {
    markSentToSandbox(SANDBOX_A);
    mountTestSelectionAuthority({
      accountId: VIEWER_ID,
      hosts: [fleetEntry(SANDBOX_B)],
    });

    markSentToSandbox(SANDBOX_B);

    expect(marked()).toEqual({ [`sent:${SANDBOX_B}`]: SANDBOX_B });
  });
});
