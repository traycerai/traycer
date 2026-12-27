import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  MockHostMessenger,
  type MockHandlerMap,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { GuiAgentCommandOption } from "@traycer/protocol/host/index";
import {
  NO_LOCAL_SLASH_COMMANDS,
  useSlashCommands,
  type UseSlashCommandsResult,
} from "@/hooks/composer/use-slash-commands";
import {
  useAgentSkillsQuery,
  type AgentSkillsScope,
} from "@/hooks/harnesses/use-agent-skills-query";
import { useRefreshHarnessCatalogForClient } from "@/hooks/harnesses/use-gui-harness-catalog";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useComposerPickerItems } from "@/components/chat/composer/picker/use-composer-picker-items";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createAppQueryClient } from "@/lib/query-client";

/**
 * The `/` list of a chat: what every chat of a folder shares
 * (`agent.gui.listCommands`), with the skills of the chat's own agent
 * (`agent.gui.listAgentSkills`) on top. Real hooks over a real `HostClient`;
 * only the computer's answers are made up.
 */

// The picker's other source, which needs the whole task around it.
vi.mock("@/components/chat/composer/picker/use-mention-items", () => ({
  useMentionItems: () => undefined,
}));

const EPIC_ID = "epic-1";
const COMMANDS_READ = "agent.gui.listCommands";
const AGENT_SKILLS_READ = "agent.gui.listAgentSkills";

function chatScope(chatId: string): AgentSkillsScope {
  return { epicId: EPIC_ID, chat: { kind: "existing", chatId } };
}
const BOT_A = chatScope("bot-a");
const BOT_B = chatScope("bot-b");

function skill(name: string, path: string): GuiAgentCommandOption {
  return {
    harnessId: "claude",
    name,
    description: name,
    argumentHint: null,
    kind: "skill",
    metadata: { path },
  };
}

const SHARED = [
  skill("Deploy", "/environment/skills/deploy/SKILL.md"),
  skill("review", "/environment/skills/review/SKILL.md"),
];
const SKILLS_OF_CHAT: Record<string, ReadonlyArray<GuiAgentCommandOption>> = {
  "bot-a": [
    skill("deploy", "/bot-a/skills/deploy/SKILL.md"),
    skill("notes-of-a", "/bot-a/skills/notes-of-a/SKILL.md"),
  ],
  "bot-b": [skill("notes-of-b", "/bot-b/skills/notes-of-b/SKILL.md")],
};

const COMPUTER: MockHandlerMap<HostRpcRegistry> = {
  [COMMANDS_READ]: ({ harnessId }) => ({ harnessId, commands: [...SHARED] }),
  [AGENT_SKILLS_READ]: ({ chat }) => ({
    skills:
      chat.kind === "existing" ? [...(SKILLS_OF_CHAT[chat.chatId] ?? [])] : [],
  }),
};

function refusal(method: string): HostRpcError {
  return new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    message: "This computer cannot serve the read",
    requestId: "refused",
    method,
    fatalDetails: null,
  });
}

interface Fixture {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly Wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  /** The params of every request sent for `method`, in order. */
  readonly sent: (method: string) => ReadonlyArray<unknown>;
}

/**
 * A computer that answers with `handlers` and advertised `methods` in its
 * handshake, which the mock messenger does not record by itself.
 */
function createFixture(
  handlers: MockHandlerMap<HostRpcRegistry>,
  methods: ReadonlyArray<typeof COMMANDS_READ | typeof AGENT_SKILLS_READ>,
): Fixture {
  recordNegotiatedHostManifest(
    mockLocalHostEntry.hostId,
    Object.fromEntries(
      methods.map((method) => [
        method,
        { major: 1, minor: method === COMMANDS_READ ? 2 : 0 },
      ]),
    ),
  );
  const queryClient = createAppQueryClient();
  let requestCounter = 0;
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => `agent-skills-${String(++requestCounter)}`,
    handlers,
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return {
    client: spine.createRequester(mockLocalHostEntry),
    queryClient,
    Wrapper: (props) => (
      <QueryClientProvider client={queryClient}>
        {props.children}
      </QueryClientProvider>
    ),
    sent: (method) =>
      messenger.calls
        .filter((call) => call.method === method)
        .map((call) => call.params),
  };
}

const BOTH_READS = [COMMANDS_READ, AGENT_SKILLS_READ] as const;

function useList(
  fixture: Fixture,
  agentSkills: AgentSkillsScope | null,
  enabled: boolean,
): UseSlashCommandsResult {
  return useSlashCommands("", {
    hostClient: fixture.client,
    harnessId: "claude",
    profileId: null,
    workingDirectories: ["/repo"],
    agentSkills,
    enabled,
    localCommands: NO_LOCAL_SLASH_COMMANDS,
  });
}

/**
 * The list beside the agent's own read as the same render sees it, so a test
 * can tell that the list was drawn after that read answered.
 */
function useListAndOwnRead(fixture: Fixture) {
  return {
    list: useList(fixture, BOT_A, true),
    own: useAgentSkillsQuery(fixture.client, "claude", BOT_A, {
      enabled: true,
      subscribed: true,
    }),
  };
}

function rows(
  list: UseSlashCommandsResult,
): ReadonlyArray<{ readonly name: string; readonly path: unknown }> {
  return list.data.map((row) => ({
    name: row.name,
    path: row.source === "provider" ? row.metadata.path : null,
  }));
}

function names(list: UseSlashCommandsResult): ReadonlyArray<string> {
  return list.data.map((row) => row.name);
}

const SHARED_NAMES = ["Deploy", "review"];

describe("the / list with the skills of the chat's own agent", () => {
  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
    vi.restoreAllMocks();
  });

  it("lists the agent's own skill with its path, in place of a shared one of the same name in another case", async () => {
    const fixture = createFixture(COMPUTER, BOTH_READS);
    const { result } = renderHook(() => useList(fixture, BOT_A, true), {
      wrapper: fixture.Wrapper,
    });

    await waitFor(() => {
      expect(rows(result.current)).toEqual([
        { name: "deploy", path: "/bot-a/skills/deploy/SKILL.md" },
        { name: "notes-of-a", path: "/bot-a/skills/notes-of-a/SKILL.md" },
        { name: "review", path: "/environment/skills/review/SKILL.md" },
      ]);
    });
    expect(fixture.sent(AGENT_SKILLS_READ)).toEqual([
      { harnessId: "claude", ...BOT_A },
    ]);
  });

  it("puts the agent's skill in the box's / menu, and among the names it takes as commands when typed", async () => {
    const fixture = createFixture(COMPUTER, BOTH_READS);
    const pickerStore = createComposerPickerStore();
    renderHook(
      () =>
        useComposerPickerItems({
          pickerStore,
          hostClient: fixture.client,
          settingsPending: false,
          harnessId: "claude",
          profileId: null,
          mentionRoots: ["/repo"],
          currentEpicId: EPIC_ID,
          currentChatId: "bot-a",
          agentSkills: BOT_A,
          isActive: true,
          localSlashCommands: NO_LOCAL_SLASH_COMMANDS,
        }),
      { wrapper: fixture.Wrapper },
    );
    act(() => {
      pickerStore.getState().openPicker({
        sessionId: 1,
        kind: "slash",
        slashScope: "all",
        slashTrigger: "/",
        range: { from: 1, to: 2 },
        query: "",
        commit: () => undefined,
        dismiss: null,
        focusEditor: null,
        clientRect: null,
      });
    });

    await waitFor(() => {
      expect(
        pickerStore
          .getState()
          .items.flatMap((item) =>
            item.kind === "slash" ? [item.command.name] : [],
          ),
      ).toContain("notes-of-a");
      expect([
        ...(pickerStore.getState().knownSlashCommands?.keys() ?? []),
      ]).toContain("notes-of-a");
    });
  });

  it("asks for the shared list once for two bots of one folder, and gives each chat its own bot's skills alone", async () => {
    const fixture = createFixture(COMPUTER, BOTH_READS);
    const { result } = renderHook(
      () => ({
        ofA: useList(fixture, BOT_A, true),
        ofB: useList(fixture, BOT_B, true),
      }),
      { wrapper: fixture.Wrapper },
    );

    await waitFor(() => {
      expect(names(result.current.ofA)).toEqual([
        "deploy",
        "notes-of-a",
        "review",
      ]);
      expect(names(result.current.ofB)).toEqual([
        "Deploy",
        "notes-of-b",
        "review",
      ]);
    });
    expect(fixture.sent(COMMANDS_READ)).toHaveLength(1);
    expect(fixture.sent(AGENT_SKILLS_READ)).toEqual([
      { harnessId: "claude", ...BOT_A },
      { harnessId: "claude", ...BOT_B },
    ]);
  });

  it("asks for the agent's skills again at every opening, and for the shared list once", async () => {
    const fixture = createFixture(COMPUTER, BOTH_READS);
    const { result, rerender } = renderHook(
      (open: boolean) => useList(fixture, BOT_A, open),
      { wrapper: fixture.Wrapper, initialProps: true },
    );
    await waitFor(() => expect(names(result.current)).toContain("notes-of-a"));

    rerender(false);
    rerender(true);

    await waitFor(() => expect(fixture.queryClient.isFetching()).toBe(0));
    expect(fixture.sent(AGENT_SKILLS_READ)).toHaveLength(2);
    expect(fixture.sent(COMMANDS_READ)).toHaveLength(1);
  });

  it("asks for the agent's skills again when the catalog is refreshed", async () => {
    const fixture = createFixture(COMPUTER, BOTH_READS);
    const { result } = renderHook(
      () => ({
        list: useList(fixture, BOT_A, true),
        refresh: useRefreshHarnessCatalogForClient(fixture.client),
      }),
      { wrapper: fixture.Wrapper },
    );
    await waitFor(() =>
      expect(names(result.current.list)).toContain("notes-of-a"),
    );

    await act(async () => {
      await result.current.refresh();
    });

    expect(fixture.sent(AGENT_SKILLS_READ)).toHaveLength(2);
  });

  it("never sends the read to a computer that does not have it, and shows the shared list", async () => {
    const fixture = createFixture(COMPUTER, [COMMANDS_READ]);
    const { result } = renderHook(() => useList(fixture, BOT_A, true), {
      wrapper: fixture.Wrapper,
    });

    await waitFor(() => {
      expect(names(result.current)).toEqual(SHARED_NAMES);
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    expect(fixture.sent(AGENT_SKILLS_READ)).toEqual([]);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it("asks nothing about an agent for a box outside a task", async () => {
    const fixture = createFixture(COMPUTER, BOTH_READS);
    const { result } = renderHook(() => useList(fixture, null, true), {
      wrapper: fixture.Wrapper,
    });

    await waitFor(() => {
      expect(names(result.current)).toEqual(SHARED_NAMES);
      expect(fixture.queryClient.isFetching()).toBe(0);
    });
    expect(fixture.sent(AGENT_SKILLS_READ)).toEqual([]);
  });

  it("shows the shared list, with no failure and no notice, when the computer refuses the read", async () => {
    const errorNotice = vi.spyOn(toast, "error");
    const fixture = createFixture(
      {
        ...COMPUTER,
        [AGENT_SKILLS_READ]: () => {
          throw refusal(AGENT_SKILLS_READ);
        },
      },
      BOTH_READS,
    );
    const { result } = renderHook(() => useListAndOwnRead(fixture), {
      wrapper: fixture.Wrapper,
    });

    await waitFor(() => {
      expect(result.current.own.isError).toBe(true);
      expect(names(result.current.list)).toEqual(SHARED_NAMES);
    });
    expect(result.current.list.error).toBeNull();
    expect(result.current.list.isLoading).toBe(false);
    expect(errorNotice).not.toHaveBeenCalled();
  });

  it("does not show the agent's skills alone while the shared list loads", async () => {
    let answerCommands = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      answerCommands = resolve;
    });
    const fixture = createFixture(
      {
        ...COMPUTER,
        [COMMANDS_READ]: async ({ harnessId }) => {
          await held;
          return { harnessId, commands: [...SHARED] };
        },
      },
      BOTH_READS,
    );
    const { result } = renderHook(() => useListAndOwnRead(fixture), {
      wrapper: fixture.Wrapper,
    });

    await waitFor(() => expect(result.current.own.data).toBeDefined());
    expect(result.current.list.data).toEqual([]);
    expect(result.current.list.isLoading).toBe(true);

    act(() => answerCommands());
    await waitFor(() => {
      expect(names(result.current.list)).toEqual([
        "deploy",
        "notes-of-a",
        "review",
      ]);
    });
  });

  it("shows the failure of the shared list, without the agent's skills in its place", async () => {
    const fixture = createFixture(
      {
        ...COMPUTER,
        [COMMANDS_READ]: () => {
          throw refusal(COMMANDS_READ);
        },
      },
      BOTH_READS,
    );
    const { result } = renderHook(() => useListAndOwnRead(fixture), {
      wrapper: fixture.Wrapper,
    });

    await waitFor(() => {
      expect(result.current.own.data).toBeDefined();
      expect(result.current.list.error).not.toBeNull();
    });
    expect(result.current.list.data).toEqual([]);
  });
});
