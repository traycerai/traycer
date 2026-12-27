import { act, cleanup, renderHook } from "@testing-library/react";
import { useEffect } from "react";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import {
  claimSandboxStart,
  type SandboxStartAuth,
} from "@/components/host/sandbox-starts";
import { sandboxHostEntryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  readNextBotHostId,
  useNewBotHostPin,
  useNewBotHostChoice,
} from "@/hooks/host/use-new-bot-host-pin";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  useComposerSurfaceHostKey,
  useComposerSurfacePick,
} from "@/hooks/host/use-composer-surface-host-pin";
import { AuthService } from "@/lib/auth/auth-service";
import { SETTINGS } from "@/lib/bots-in-tasks/__tests__/first-send-test-support";
import {
  TEAM_ID,
  computerRow,
  leasesOf,
  newBotFacts,
  sandboxRow,
  fleetEntry,
  VIEWER_ID,
} from "@/lib/composer/__tests__/new-bot-host-fixture";
import { newBotHost, type NewBotHostAnswer } from "@/lib/composer/new-bot-host";
import { listedComputerEntry } from "@/lib/host/test-support/listed-computer-entries";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  newBotSurfaceKey,
  newConversationSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";

/**
 * The dialog's pin hook over the real pin, draft and authority stores. The
 * rule is the real `newBotHost` over facts each case states; only the hook
 * that gathers those facts is stubbed.
 */

const mocks = vi.hoisted(() => ({
  answer: { current: null as NewBotHostAnswer | null },
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: sandboxAuth }),
}));

vi.mock("@/hooks/host/use-new-bot-host", () => ({
  useNewBotHost: () => requireAnswer(),
  readNewBotHost: () => requireAnswer(),
}));

const sandboxAuth: SandboxStartAuth = new AuthService({
  runnerHost: createFakeRunnerHost({}),
});

const EPIC = "task-1";
const OWN = { kind: "own" } as const;
const TEAM = { kind: "team", teamId: TEAM_ID } as const;

function requireAnswer(): NewBotHostAnswer {
  if (mocks.answer.current === null) throw new Error("no rule answer set");
  return mocks.answer.current;
}

/** The rule's answer with `ready` computers listed, `last` the person's last, and `read` or not. */
function rule(
  ready: readonly string[],
  more: {
    readonly lastUsedHostId: string | null;
    readonly chatsRead: boolean;
  },
): void {
  mocks.answer.current = newBotHost(
    newBotFacts({
      hosts: ready.map((hostId) =>
        computerRow(hostId, { owner: OWN, local: false, offline: false }),
      ),
      leases: leasesOf("ready", ...ready),
      ...more,
    }),
  );
}

function typed(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function type(text: string): void {
  act(() => {
    useNewConversationModalStore.getState().setContent(EPIC, typed(text));
  });
}

function placed() {
  return useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC]
    ?.placedHost;
}

function mount(namedHostId: string | null) {
  return renderHook(() => useNewBotHostPin(EPIC, namedHostId));
}

let directoryEntries: readonly HostDirectoryEntry[] = [];
const directoryListeners = new Set<() => void>();

function listDirectory(entries: readonly HostDirectoryEntry[]): void {
  directoryEntries = entries;
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) =>
        directoryEntries.find((entry) => entry.hostId === hostId) ?? null,
      onDirectoryChanged: (listener) => {
        directoryListeners.add(listener);
        return {
          dispose: () => {
            directoryListeners.delete(listener);
          },
        };
      },
    },
    leases: null,
  });
}

function pushDirectoryEntries(entries: readonly HostDirectoryEntry[]): void {
  directoryEntries = entries;
  for (const listener of [...directoryListeners]) listener();
}

beforeEach(() => {
  useSurfaceHostSelectionStore.getState().resetForTests();
  useNewConversationModalStore.getState().resetForTests();
  useSelectionAuthorityStore.getState().reset();
  directoryListeners.clear();
  listDirectory([]);
  rule(["pc-last", "pc-other"], { lastUsedHostId: "pc-last", chatsRead: true });
});

afterEach(() => {
  cleanup();
  directoryListeners.clear();
  directoryEntries = [];
  resetHostConnectionRegistryForTest();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useNewConversationModalStore.getState().resetForTests();
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  mocks.answer.current = null;
});

describe("useNewBotHostPin holds the rule's answer on the draft", () => {
  it("follows the rule while the draft is empty, and holds once it has text and the answer is settled", () => {
    const { result } = mount(null);
    expect(result.current.resolvedHostId).toBe("pc-last");
    expect(placed()).toBeUndefined();

    type("hello");

    expect(placed()).toEqual({ hostId: "pc-last", chosenBy: "hold" });
  });

  it("holds nothing for early text while the task's chats are unread, and holds the right host once they arrive", () => {
    rule(["pc-last", "pc-other"], { lastUsedHostId: null, chatsRead: false });
    const { rerender } = mount(null);
    type("hello");
    expect(placed()).toBeUndefined();

    rule(["pc-last", "pc-other"], {
      lastUsedHostId: "pc-other",
      chatsRead: true,
    });
    rerender();

    expect(placed()).toEqual({ hostId: "pc-other", chosenBy: "hold" });
  });

  it("holds at once, before the chats are read, once a model is chosen for the host", () => {
    rule(["pc-last"], { lastUsedHostId: null, chatsRead: false });
    mount(null);
    type("hello");
    expect(placed()).toBeUndefined();

    act(() => {
      useNewConversationModalStore.getState().setSettings(EPIC, SETTINGS);
    });

    expect(placed()).toEqual({ hostId: "pc-last", chosenBy: "hold" });
  });

  it("holds the host for a draft that has only a model chosen", () => {
    mount(null);

    act(() => {
      useNewConversationModalStore.getState().setSettings(EPIC, SETTINGS);
    });

    expect(placed()).toEqual({ hostId: "pc-last", chosenBy: "hold" });
  });

  it("lets a held host go when the draft is emptied, but keeps one the person picked", () => {
    mount(null);
    type("hello");
    expect(placed()?.chosenBy).toBe("hold");

    type("");
    expect(placed()).toBeUndefined();

    type("again");
    act(() => {
      useNewConversationModalStore
        .getState()
        .setPlacedHost(EPIC, { hostId: "pc-other", chosenBy: "person" });
    });
    type("");
    expect(placed()).toEqual({ hostId: "pc-other", chosenBy: "person" });
  });

  it("lets this machine go when it proves to be a team's the task is not on, but not a pick of it", () => {
    const facts = (teamId: string | null) =>
      newBotFacts({
        hosts: [
          computerRow("pc-this", { owner: TEAM, local: true, offline: false }),
          computerRow("pc-other", { owner: OWN, local: false, offline: false }),
        ],
        leases: leasesOf("ready", "pc-this", "pc-other"),
        servingHostId: "pc-this",
        team: { kind: "read", teamId },
      });
    mocks.answer.current = newBotHost(facts(TEAM_ID));
    const { rerender } = mount(null);
    type("hello");
    expect(placed()).toEqual({ hostId: "pc-this", chosenBy: "hold" });

    mocks.answer.current = newBotHost(facts(null));
    rerender();
    expect(placed()).toEqual({ hostId: "pc-other", chosenBy: "hold" });

    act(() => {
      useNewConversationModalStore
        .getState()
        .setPlacedHost(EPIC, { hostId: "pc-this", chosenBy: "person" });
    });
    rerender();
    expect(placed()).toEqual({ hostId: "pc-this", chosenBy: "person" });
  });

  it("never holds a host the fleet says the account no longer has, and does not loop on it", () => {
    mountTestSelectionAuthority({
      accountId: VIEWER_ID,
      hosts: [fleetEntry("pc-other")],
    });
    const { rerender } = mount(null);

    type("hello");
    rerender();

    expect(placed()).toBeUndefined();
  });
});

describe("useNewBotHostPin takes what the person chose", () => {
  it("writes the host the caller names as the person's choice", () => {
    mount("pc-named");

    type("hello");

    expect(placed()).toEqual({ hostId: "pc-named", chosenBy: "person" });
  });

  it("moves the task's pin onto a draft that has something in it, and clears it", () => {
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newBotSurfaceKey(EPIC), "pc-other");
    });
    const { result } = mount(null);
    expect(result.current.resolvedHostId).toBe("pc-other");

    type("hello");

    expect(placed()).toEqual({ hostId: "pc-other", chosenBy: "person" });
    expect(
      useSurfaceHostSelectionStore.getState().selections[
        newBotSurfaceKey(EPIC)
      ],
    ).toBeUndefined();
  });

  it("adopts the pin of an earlier version once for an unsent draft, and ignores it for an empty one", () => {
    const oldKey = newConversationSurfaceKey(EPIC);
    const selections = () => useSurfaceHostSelectionStore.getState().selections;
    act(() => {
      useSurfaceHostSelectionStore.getState().setSelection(oldKey, "pc-other");
    });
    mount(null);
    expect(placed()).toBeUndefined();
    expect(selections()[oldKey]).toBeUndefined();

    act(() => {
      useSurfaceHostSelectionStore.getState().setSelection(oldKey, "pc-other");
    });
    cleanup();
    type("hello");
    mount(null);

    expect(placed()).toEqual({ hostId: "pc-other", chosenBy: "person" });
    expect(selections()[oldKey]).toBeUndefined();
  });
});

describe("useNewBotHostPin holds nothing for a sandbox the person asked for", () => {
  it("holds nothing for a message returned to its sandbox", () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
    });
    act(() => {
      useNewConversationModalStore.getState().setContent(EPIC, typed("hello"));
      useNewConversationModalStore.getState().setReturnedSandbox(EPIC, {
        target: {
          kind: "existing",
          hostId: "sbx-host",
          sandboxId: "sbx-1",
          name: "build-box",
          configuration: { kind: "personal" },
          verb: "resume",
        },
        clientRequestId: null,
      });
    });

    mount(null);

    expect(placed()).toBeUndefined();
  });

  it("holds nothing while a Start a sandbox press of the task runs, and holds once it has ended", () => {
    const press = claimSandboxStart(sandboxAuth, {
      surfaceKey: "surface-chat",
      epicId: EPIC,
      draftId: null,
      isCurrent: () => true,
      releaseNamedHost: undefined,
    });
    if (press === null) throw new Error("expected the press to start");
    mount(null);

    type("hello");
    expect(placed()).toBeUndefined();

    act(() => {
      press.release();
    });
    expect(placed()).toEqual({ hostId: "pc-last", chosenBy: "hold" });
  });
});

const FOLDERS = [
  { path: "/repo", name: "repo", repoIdentifier: null, hostId: "pc-held" },
];

function holdWithFolders(hostId: string): void {
  const drafts = useNewConversationModalStore.getState();
  drafts.setContent(EPIC, typed("hello"));
  drafts.addResolvedFolders(
    EPIC,
    { folders: [], folderInfoByPath: {}, primaryPath: null },
    FOLDERS.map((folder) => ({ ...folder, hostId })),
  );
  drafts.setPlacedHost(EPIC, { hostId, chosenBy: "hold" });
}

function draftNow() {
  return useNewConversationModalStore.getState().draftPatchesByEpicId[EPIC];
}

function sandboxOnlyAnswer(): NewBotHostAnswer {
  return newBotHost(
    newBotFacts({
      hosts: [
        sandboxRow("sbx-1", {
          owner: OWN,
          state: "awake",
          summary: {},
          frozen: false,
        }),
      ],
      leases: leasesOf("ready", "sbx-1"),
    }),
  );
}

describe("useNewBotHostPin keeps a computer's folders with the draft", () => {
  it("keeps a held computer, and its folders, while it is down", () => {
    listDirectory([
      listedComputerEntry("pc-held", "Studio", "connectable"),
      sandboxHostEntryFixture("sbx-1", "awake", false),
    ]);
    mocks.answer.current = sandboxOnlyAnswer();
    const authority = mountTestSelectionAuthority({
      accountId: VIEWER_ID,
      hosts: [fleetEntry("pc-held"), fleetEntry("sbx-1")],
      readyComputers: ["pc-held", "sbx-1"],
    });
    act(() => {
      holdWithFolders("pc-held");
      authority.goCold("pc-held");
    });

    const { result } = mount(null);

    expect(result.current.resolvedHostId).toBe("pc-held");
    expect(placed()).toEqual({ hostId: "pc-held", chosenBy: "hold" });
    expect(draftNow()?.workspace?.folders).toEqual(["/repo"]);
    expect(draftNow()?.keptWorkspace).toBeUndefined();
  });

  it("sets them aside when this machine proves to be another team's, and puts them back on a computer", () => {
    listDirectory([
      listedComputerEntry("pc-held", "Studio", "connectable"),
      listedComputerEntry("pc-other", "Other", "connectable"),
      sandboxHostEntryFixture("sbx-1", "awake", false),
    ]);
    const sandbox = sandboxRow("sbx-1", {
      owner: OWN,
      state: "awake",
      summary: {},
      frozen: false,
    });
    const machine = computerRow("pc-held", {
      owner: TEAM,
      local: true,
      offline: false,
    });
    const answerFor = (teamId: string | null) =>
      newBotHost(
        newBotFacts({
          hosts: [machine, sandbox],
          leases: leasesOf("ready", "pc-held", "pc-other", "sbx-1"),
          team: { kind: "read", teamId },
        }),
      );
    mocks.answer.current = answerFor(TEAM_ID);
    act(() => holdWithFolders("pc-held"));
    const { rerender } = mount(null);
    expect(draftNow()?.workspace?.folders).toEqual(["/repo"]);

    mocks.answer.current = answerFor(null);
    rerender();
    const aside = draftNow()?.keptWorkspace?.folders;
    const whileAside = draftNow()?.workspace;

    act(() => {
      useNewConversationModalStore
        .getState()
        .setPlacedHost(EPIC, { hostId: "pc-other", chosenBy: "person" });
    });
    rerender();

    expect(aside).toEqual(["/repo"]);
    expect(whileAside).toBeNull();
    expect(draftNow()?.keptWorkspace).toBeUndefined();
    expect(draftNow()?.workspace?.folders).toEqual(["/repo"]);
  });

  it("sets them aside when the held computer leaves the account, and puts them back on a computer", () => {
    listDirectory([
      listedComputerEntry("pc-held", "Studio", "connectable"),
      listedComputerEntry("pc-other", "Other", "connectable"),
      sandboxHostEntryFixture("sbx-1", "awake", false),
    ]);
    mocks.answer.current = sandboxOnlyAnswer();
    const authority = mountTestSelectionAuthority({
      accountId: VIEWER_ID,
      hosts: [fleetEntry("pc-held"), fleetEntry("sbx-1")],
      readyComputers: ["pc-held", "sbx-1"],
    });
    act(() => holdWithFolders("pc-held"));
    const { rerender } = mount(null);

    act(() => {
      authority.publishFleet([fleetEntry("sbx-1")], null);
    });
    const aside = draftNow()?.keptWorkspace?.folders;
    const whileAside = draftNow()?.workspace;

    act(() => {
      useNewConversationModalStore
        .getState()
        .setPlacedHost(EPIC, { hostId: "pc-other", chosenBy: "person" });
    });
    rerender();

    expect(aside).toEqual(["/repo"]);
    expect(whileAside).toBeNull();
    expect(draftNow()?.keptWorkspace).toBeUndefined();
    expect(draftNow()?.workspace?.folders).toEqual(["/repo"]);
  });

  it("keeps folders set aside while the computer's directory row is absent, and restores them when it arrives", () => {
    listDirectory([
      listedComputerEntry("pc-held", "Studio", "connectable"),
      sandboxHostEntryFixture("sbx-1", "awake", false),
    ]);
    const sandbox = sandboxRow("sbx-1", {
      owner: OWN,
      state: "awake",
      summary: {},
      frozen: false,
    });
    const machine = computerRow("pc-held", {
      owner: TEAM,
      local: true,
      offline: false,
    });
    const answerFor = (teamId: string | null) =>
      newBotHost(
        newBotFacts({
          hosts: [machine, sandbox],
          leases: leasesOf("ready", "pc-held", "pc-other", "sbx-1"),
          team: { kind: "read", teamId },
        }),
      );
    mocks.answer.current = answerFor(TEAM_ID);
    act(() => holdWithFolders("pc-held"));
    const { rerender } = mount(null);

    mocks.answer.current = answerFor(null);
    rerender();
    expect(draftNow()?.keptWorkspace?.folders).toEqual(["/repo"]);

    act(() => {
      useNewConversationModalStore
        .getState()
        .setPlacedHost(EPIC, { hostId: "pc-other", chosenBy: "person" });
    });
    rerender();

    expect(draftNow()?.workspace).toBeNull();
    expect(draftNow()?.keptWorkspace?.folders).toEqual(["/repo"]);

    act(() => {
      pushDirectoryEntries([
        listedComputerEntry("pc-held", "Studio", "connectable"),
        listedComputerEntry("pc-other", "Other", "connectable"),
        sandboxHostEntryFixture("sbx-1", "awake", false),
      ]);
    });

    expect(draftNow()?.keptWorkspace).toBeUndefined();
    expect(draftNow()?.workspace?.folders).toEqual(["/repo"]);
  });
});

describe("useNewBotHostPin and the task's pin", () => {
  it("leaves the pin alone when another draft took it in the same commit", () => {
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newBotSurfaceKey(EPIC), "pc-other");
      type("hello");
    });

    renderHook(() => {
      useEffect(() => {
        useSurfaceHostSelectionStore
          .getState()
          .setSelection(newBotSurfaceKey(EPIC), null);
      }, []);
      return useNewBotHostPin(EPIC, null);
    });

    expect(placed()?.chosenBy).not.toBe("person");
  });

  it("keeps a task pin on a down host for readNextBotHostId, and drops it once membership confirms the host left", () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
      profile: {
        userId: VIEWER_ID,
        userName: VIEWER_ID,
        email: "",
        avatarUrl: null,
      },
    });
    const authority = mountTestSelectionAuthority({
      accountId: VIEWER_ID,
      hosts: [fleetEntry("pc-pin"), fleetEntry("pc-other")],
      readyComputers: ["pc-pin", "pc-other"],
    });
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newBotSurfaceKey(EPIC), "pc-pin");
      authority.goCold("pc-pin");
    });

    expect(readNextBotHostId(EPIC)).toBe("pc-pin");

    act(() => {
      authority.publishFleet([fleetEntry("pc-other")], null);
    });

    expect(readNextBotHostId(EPIC)).toBe("pc-last");
  });
});

function checkStage(surface: string, selection: () => string | null) {
  const hostId = "sbx-host";
  const stages = useStagedSandboxStore.getState();
  expect(selection()).toBe(hostId);
  act(() => {
    stages.stage(surface, {
      kind: "existing",
      hostId,
      sandboxId: "sbx-1",
      name: "build-box",
      configuration: { kind: "personal" },
      verb: "resume",
    });
  });
  try {
    expect(selection()).toBeNull();
  } finally {
    act(() => {
      stages.clear(surface);
    });
  }
  expect(selection()).toBe(hostId);
}

it("suspends the new bot pin while the same sandbox is staged", () => {
  useSurfaceHostSelectionStore
    .getState()
    .setSelection(newBotSurfaceKey(EPIC), "sbx-host");
  const { result } = renderHook(() => useNewBotHostChoice(EPIC));
  checkStage(
    newConversationSurfaceKey(EPIC),
    () => result.current.honoredSelection,
  );
});

it("suspends the Start page pin while the same sandbox is staged", () => {
  const { result } = renderHook(() => ({
    surface: useComposerSurfaceHostKey(),
    pick: useComposerSurfacePick(),
  }));
  const { surface } = result.current;
  act(() =>
    useSurfaceHostSelectionStore.getState().setSelection(surface, "sbx-host"),
  );
  checkStage(surface, () => result.current.pick.honoredSelection);
});
