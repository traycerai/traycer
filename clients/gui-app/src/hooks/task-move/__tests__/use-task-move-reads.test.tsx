import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SourceComputer } from "@/lib/task-move/task-move-overview";

interface Collaborators {
  readonly data:
    | {
        readonly directUsers: ReadonlyArray<unknown>;
        readonly ownerTeam: {
          readonly teamId: string;
          readonly role: "owner";
          readonly members: ReadonlyArray<{
            readonly userId: string;
            readonly displayName: string;
            readonly email: string;
          }>;
        } | null;
      }
    | undefined;
  readonly isError: boolean;
}

const harness = vi.hoisted(() => ({
  collaborators: { data: undefined, isError: false } as Collaborators,
  hostLists: new Map<string, ReadonlyArray<unknown> | null>(),
  asked: [] as ReadonlyArray<string>,
  // While set, every list read waits for it.
  gate: null as Promise<void> | null,
  projectedTitles: null as Record<string, { readonly title: string }> | null,
}));

vi.mock("@/lib/registries/epic-session-registry", () => ({
  getOpenEpicRegistry: () => ({
    peek: () =>
      harness.projectedTitles === null
        ? undefined
        : {
            store: {
              getState: () => ({ chats: { byId: harness.projectedTitles } }),
            },
          },
  }),
}));

vi.mock("@/lib/host", () => ({ useHostClient: () => null }));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
  useCloudChatList: () => ({
    data: {
      chats: [
        {
          identity: {
            taskId: "task-1",
            chatId: "c-box",
            ownerUserId: "env-acme",
          },
          ownerHostId: "host-box",
          visibility: "task",
          title: "On the team computer",
          parentChatId: null,
          isOwnedByViewer: false,
        },
        {
          identity: {
            taskId: "task-1",
            chatId: "c-dana",
            ownerUserId: "user-dana",
          },
          ownerHostId: "host-dana",
          visibility: "task",
          title: "On Dana's laptop",
          parentChatId: null,
          isOwnedByViewer: false,
        },
      ],
    },
  }),
}));
vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => harness.collaborators,
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: {
      environments: [
        {
          environmentId: "env-acme",
          kind: "team",
          ownerId: "team-acme",
          label: "Acme Platform",
        },
        {
          environmentId: "env-north",
          kind: "team",
          ownerId: "team-north",
          label: "Northwind",
        },
      ],
    },
  }),
}));
// The app's lists over the real query cache, with its one-minute freshness:
// a list read in the last minute is not read again on mount. An environment
// missing from `harness.hostLists` never answers; `null` fails.
vi.mock("@/hooks/environment/use-environment-host-lists-query", async () => {
  const { useQueries } = await import("@tanstack/react-query");
  const { environmentCloudQuery } =
    await import("@/hooks/environment/use-environment-cloud");
  return {
    useEnvironmentHostLists: (environmentIds: ReadonlyArray<string>) =>
      useQueries({
        queries: environmentIds.map((environmentId) => ({
          queryKey: environmentCloudQuery(
            "environment.host.list",
            { environmentId },
            "user-me",
            [],
          ).queryKey,
          queryFn: async () => {
            if (harness.gate !== null) await harness.gate;
            const hosts = harness.hostLists.get(environmentId);
            if (hosts === undefined) return new Promise<never>(() => {});
            if (hosts === null) throw new Error("refused");
            return { hosts };
          },
          staleTime: 60_000,
          retry: false,
        })),
        combine: (results) => {
          const hostsByEnvironmentId = new Map<
            string,
            ReadonlyArray<unknown>
          >();
          const failedEnvironmentIds = new Set<string>();
          results.forEach((result, index) => {
            if (result.status === "error") {
              failedEnvironmentIds.add(environmentIds[index]);
            } else if (result.data !== undefined) {
              hostsByEnvironmentId.set(
                environmentIds[index],
                result.data.hosts,
              );
            }
          });
          return { hostsByEnvironmentId, failedEnvironmentIds };
        },
      }),
  };
});
vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));
vi.mock("@/hooks/task-move/use-task-move-computers", () => ({
  useTaskMoveSourceComputers: (
    _taskId: string,
    hostIds: ReadonlyArray<string>,
  ): ReadonlyArray<SourceComputer> => {
    harness.asked = hostIds;
    return hostIds.map((hostId) => ({
      hostId,
      label: "build-box-01",
      state: "ok",
      facts: { chats: [], folders: [] },
    }));
  },
  useTaskMoveTargetComputers: () => [],
}));

const { useTaskMoveReads } = await import("../use-task-move-reads");
const { environmentCloudQuery } =
  await import("@/hooks/environment/use-environment-cloud");

function newClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

function openReads(client: QueryClient) {
  return renderHook(() => useTaskMoveReads(TARGET, false), {
    wrapper: ({ children }: { readonly children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

const TARGET = {
  taskId: "task-1",
  taskTitle: "Checkout latency",
  environmentId: "env-north",
  teamName: "Northwind",
};

const TEAM_OWNED: Collaborators = {
  data: {
    directUsers: [],
    ownerTeam: {
      teamId: "team-acme",
      role: "owner",
      members: [
        {
          userId: "user-dana",
          displayName: "Dana Whitfield",
          email: "dana@acme.com",
        },
      ],
    },
  },
  isError: false,
};

beforeEach(() => {
  harness.collaborators = { data: undefined, isError: false };
  harness.hostLists = new Map([["env-north", []]]);
  harness.asked = [];
  harness.gate = null;
  harness.projectedTitles = null;
});

afterEach(() => {
  cleanup();
});

describe("useTaskMoveReads for a team's task", () => {
  it("plans nothing until the owner and the owning team's computers are known", async () => {
    const pending = openReads(newClient());
    expect(pending.result.current.loading).toBe(true);
    expect(pending.result.current.inputs.sources).toEqual([]);
    cleanup();

    harness.collaborators = TEAM_OWNED;
    const noHosts = openReads(newClient());
    await waitFor(() =>
      expect(noHosts.result.current.inputs.teamHostIds).toEqual(new Set()),
    );
    expect(noHosts.result.current.loading).toBe(true);
    expect(harness.asked).toEqual([]);
  });

  it("shows a failed owner read as failed, never as the person's own task", () => {
    harness.collaborators = { data: undefined, isError: true };
    const { result } = openReads(newClient());
    expect(result.current.failed).toBe(true);
    expect(result.current.loading).toBe(false);
  });

  it("asks the team's computers that are on and names a member's computer it cannot reach by the member", async () => {
    harness.collaborators = TEAM_OWNED;
    harness.hostLists = new Map([
      ["env-north", []],
      [
        "env-acme",
        [{ hostId: "host-box", hostLabel: "build-box-01", reachable: true }],
      ],
    ]);
    const { result } = openReads(newClient());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.inputs.direction).toBe("team-to-team");
    expect(harness.asked).toEqual(["host-box"]);
    expect(
      result.current.inputs.sources.find(
        (source) => source.hostId === "host-dana",
      ),
    ).toEqual({ hostId: "host-dana", label: "Dana Whitfield", state: "off" });
  });
});

describe("useTaskMoveReads with a list read in the last minute", () => {
  function cachedOff(): QueryClient {
    const client = newClient();
    client.setQueryData(
      environmentCloudQuery(
        "environment.host.list",
        { environmentId: "env-north" },
        "user-me",
        [],
      ).queryKey,
      {
        hosts: [
          { hostId: "host-box", hostLabel: "build-box-01", reachable: false },
        ],
      },
    );
    return client;
  }

  beforeEach(() => {
    harness.collaborators = {
      data: { directUsers: [], ownerTeam: null },
      isError: false,
    };
  });

  it("reads the team's computers again on open and plans only from that answer", async () => {
    let answer: () => void = () => undefined;
    harness.gate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    harness.hostLists = new Map([
      [
        "env-north",
        [{ hostId: "host-box", hostLabel: "build-box-01", reachable: true }],
      ],
    ]);
    const { result } = openReads(cachedOff());
    expect(result.current.loading).toBe(true);
    expect(result.current.inputs.teamHostIds).toEqual(new Set());

    answer();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.inputs.teamHostIds).toEqual(new Set(["host-box"]));
  });

  it("shows a team list that cannot be read again as failed, not checking", async () => {
    harness.hostLists = new Map([["env-north", null]]);
    const { result } = openReads(cachedOff());
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current.loading).toBe(false);
  });
});

describe("useTaskMoveReads names", () => {
  it("names an agent as the open task does, before the name Traycer cloud holds", () => {
    harness.collaborators = TEAM_OWNED;
    harness.projectedTitles = { "c-box": { title: "Bisect deploys" } };
    const { result } = openReads(newClient());
    expect(result.current.inputs.chats.map((chat) => chat.title)).toEqual([
      "Bisect deploys",
      "On Dana's laptop",
    ]);
  });
});
