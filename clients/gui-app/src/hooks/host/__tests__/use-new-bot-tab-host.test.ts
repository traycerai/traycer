import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { act, cleanup, renderHook } from "@testing-library/react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import {
  claimSandboxStart,
  type SandboxStartAuth,
} from "@/components/host/sandbox-starts";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  draftHostHold,
  useFollowNewBotHost,
  useNewBotTabHost,
  type NewBotTabHost,
} from "@/hooks/host/use-new-bot-tab-host";
import { AuthService } from "@/lib/auth/auth-service";
import {
  VIEWER_ID,
  computerRow,
  fleetEntry,
  leasesOf,
  newBotFacts,
} from "@/lib/composer/__tests__/new-bot-host-fixture";
import { newBotHost, type NewBotHostAnswer } from "@/lib/composer/new-bot-host";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import {
  newBotSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import {
  createChatDraft,
  editChatDraft,
  useChatDrafts,
  type ChatDraft,
} from "@/stores/task-bots/chat-draft-store";

const machine = computerRow("pc-this", {
  owner: { kind: "own" },
  local: true,
  offline: false,
});

const HOST_A = "pc-a";
const HOST_B = "pc-b";
const EPIC = "epic-tab-host";
const USER = "user-tab-host";

const computerA = computerRow(HOST_A, {
  owner: { kind: "own" },
  local: false,
  offline: false,
});

const computerB = computerRow(HOST_B, {
  owner: { kind: "own" },
  local: false,
  offline: false,
});

const tabHostMocks = vi.hoisted(() => ({
  answer: null as NewBotHostAnswer | null,
  hosts: [] as readonly HostScopeOption[],
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: sandboxAuth }),
}));

vi.mock("@/hooks/host/use-new-bot-host", () => ({
  useNewBotHost: () => tabHostMocks.answer ?? ruleWith(true, null).answer,
  readNewBotHost: () => tabHostMocks.answer ?? ruleWith(true, null).answer,
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({ hosts: tabHostMocks.hosts }),
}));

const sandboxAuth: SandboxStartAuth = new AuthService({
  runnerHost: createFakeRunnerHost({}),
});

const TEXT_DOC: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "build it" }] },
  ],
};

const WORKSPACE_A: LandingDraftWorkspaceSnapshot = {
  folders: ["/repo"],
  folderInfoByPath: {
    "/repo": {
      path: "/repo",
      name: "repo",
      repoIdentifier: null,
      hostId: HOST_A,
    },
  },
  primaryPath: "/repo",
};

function ruleWith(ownerRead: boolean, taskPin: string | null): NewBotTabHost {
  const answer = newBotHost(
    newBotFacts({ hosts: [machine], leases: leasesOf("ready", "pc-this") }),
  );
  return {
    answer: { ...answer, ownerRead },
    taskPin,
    hostsKnown: true,
    hosts: [machine],
  };
}

function settledTabRule(hostId: string, taskPin: string | null): NewBotTabHost {
  const answer = newBotHost(
    newBotFacts({
      hosts: [computerA, computerB],
      leases: leasesOf("ready", HOST_A, HOST_B),
      lastUsedHostId: hostId,
      chatsRead: true,
    }),
  );
  return {
    answer,
    taskPin,
    hostsKnown: true,
    hosts: [computerA, computerB],
  };
}

async function draftOn(
  hostId: string,
  workspace: LandingDraftWorkspaceSnapshot | null,
): Promise<ChatDraft> {
  const created = await createChatDraft(
    {
      userId: USER,
      epicId: EPIC,
      hostId,
      hostChosenBy: "rule",
      thread: null,
      fork: null,
      anchorTitle: null,
      anchorText: null,
      startMessage: null,
    },
    null,
  );
  await editChatDraft(created, {
    content: TEXT_DOC,
    ...(workspace === null ? {} : { workspace }),
  });
  const stored = useChatDrafts.getState().get(created.id);
  if (stored === undefined) throw new Error("expected created draft in store");
  return stored;
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useChatDrafts.setState(new Map(), true);
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  tabHostMocks.answer = null;
  tabHostMocks.hosts = [];
});

afterEach(() => {
  cleanup();
  useSurfaceHostSelectionStore.getState().resetForTests();
  useChatDrafts.setState(new Map(), true);
  useAuthStore.setState({
    status: "signed-out",
    contextMetadata: null,
    profile: null,
  });
  tabHostMocks.answer = null;
  tabHostMocks.hosts = [];
});

describe("draftHostHold", () => {
  it("holds Send while the owner of the machine the rule shows is still being read", () => {
    expect(
      draftHostHold(
        ruleWith(false, null),
        { hostId: "pc-this", chosenBy: "rule" },
        false,
      ),
    ).toEqual({ held: true, hint: null });
  });

  it.each([
    ["the owner is read", ruleWith(true, null), "rule"],
    ["a person picked the host", ruleWith(false, null), "person"],
    ["the task's pin names the host", ruleWith(false, "pc-this"), "rule"],
  ] as const)("does not hold Send when %s", (_name, rule, chosenBy) => {
    expect(draftHostHold(rule, { hostId: "pc-this", chosenBy }, false)).toEqual(
      { held: false, hint: null },
    );
  });

  it("holds a draft on this machine while its owner is still being read and the rule names another host, then releases once owners are read", () => {
    const unknownLocal: HostScopeOption = {
      ...machine,
      kind: null,
      item: null,
    };
    const answerFor = (ownersRead: boolean): NewBotTabHost => ({
      answer: newBotHost(
        newBotFacts({
          hosts: [unknownLocal, computerA],
          leases: leasesOf("ready", "pc-this", HOST_A),
          lastUsedHostId: HOST_A,
          ownersRead,
        }),
      ),
      taskPin: null,
      hostsKnown: true,
      hosts: [unknownLocal, computerA],
    });

    expect(
      draftHostHold(
        answerFor(false),
        { hostId: "pc-this", chosenBy: "hold" },
        false,
      ),
    ).toEqual({ held: true, hint: null });
    expect(
      draftHostHold(
        answerFor(true),
        { hostId: "pc-this", chosenBy: "hold" },
        false,
      ),
    ).toEqual({ held: false, hint: null });
  });
});

describe("useFollowNewBotHost", () => {
  it("waits on its current host while a Start a sandbox press of the task runs, then holds the rule's settled answer once it ends", async () => {
    const draft = await draftOn(HOST_A, null);
    const place = vi.fn();
    const press = claimSandboxStart(sandboxAuth, {
      surfaceKey: "surface-chat",
      epicId: EPIC,
      draftId: null,
      isCurrent: () => true,
      releaseNamedHost: undefined,
    });
    if (press === null) throw new Error("expected sandbox start claim");
    onTestFinished(() => press.release());

    renderHook(() =>
      useFollowNewBotHost({
        draft,
        content: TEXT_DOC,
        rule: settledTabRule(HOST_B, null),
        current: { hostId: HOST_A, chosenBy: "rule" },
        paused: false,
        place,
      }),
    );

    expect(place).not.toHaveBeenCalled();

    act(() => {
      press.release();
    });

    expect(place).toHaveBeenCalledExactlyOnceWith(HOST_B, "hold");
  });

  it("holds its current host when a folder was chosen there even if the rule answers another host", async () => {
    const draft = await draftOn(HOST_A, WORKSPACE_A);
    const place = vi.fn();

    renderHook(() =>
      useFollowNewBotHost({
        draft,
        content: TEXT_DOC,
        rule: settledTabRule(HOST_B, null),
        current: { hostId: HOST_A, chosenBy: "rule" },
        paused: false,
        place,
      }),
    );

    expect(place).toHaveBeenCalledExactlyOnceWith(HOST_A, "hold");
    expect(place).not.toHaveBeenCalledWith(HOST_B, expect.anything());
  });

  it("moves off POOL_HOST_ID to the rule's host when a real computer answers", async () => {
    const draft = await draftOn(POOL_HOST_ID, WORKSPACE_A);
    const place = vi.fn();

    renderHook(() =>
      useFollowNewBotHost({
        draft,
        content: TEXT_DOC,
        rule: settledTabRule(HOST_B, null),
        current: { hostId: POOL_HOST_ID, chosenBy: "rule" },
        paused: false,
        place,
      }),
    );

    expect(place).toHaveBeenCalledExactlyOnceWith(HOST_B, "hold");
  });
});

describe("useNewBotTabHost", () => {
  it("keeps a task pin on a down host as taskPin, and drops it once membership confirms the host left", () => {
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
      hosts: [fleetEntry(HOST_A), fleetEntry(HOST_B)],
      readyComputers: [HOST_A, HOST_B],
    });
    tabHostMocks.answer = settledTabRule(HOST_B, null).answer;
    tabHostMocks.hosts = [computerA, computerB];
    act(() => {
      useSurfaceHostSelectionStore
        .getState()
        .setSelection(newBotSurfaceKey(EPIC), HOST_A);
      authority.goCold(HOST_A);
    });

    const { result } = renderHook(() => useNewBotTabHost(EPIC));
    expect(result.current.taskPin).toBe(HOST_A);

    act(() => {
      authority.publishFleet([fleetEntry(HOST_B)], null);
    });
    expect(result.current.taskPin).toBeNull();
  });
});
