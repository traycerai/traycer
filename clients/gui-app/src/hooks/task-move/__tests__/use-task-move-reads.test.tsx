import { cleanup, renderHook } from "@testing-library/react";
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
  hostLists: new Map<string, ReadonlyArray<unknown>>(),
  asked: [] as ReadonlyArray<string>,
}));

vi.mock("@/lib/host", () => ({ useHostClient: () => null }));
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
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
vi.mock("@/hooks/environment/use-environment-host-lists-query", () => ({
  useEnvironmentHostLists: () => ({
    hostsByEnvironmentId: harness.hostLists,
    failedEnvironmentIds: new Set(),
  }),
}));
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
});

afterEach(() => {
  cleanup();
});

describe("useTaskMoveReads for a team's task", () => {
  it("plans nothing until the owner and the owning team's computers are known", () => {
    const pending = renderHook(() => useTaskMoveReads(TARGET, false));
    expect(pending.result.current.loading).toBe(true);
    expect(pending.result.current.inputs.sources).toEqual([]);
    cleanup();

    harness.collaborators = TEAM_OWNED;
    const noHosts = renderHook(() => useTaskMoveReads(TARGET, false));
    expect(noHosts.result.current.loading).toBe(true);
    expect(harness.asked).toEqual([]);
  });

  it("shows a failed owner read as failed, never as the person's own task", () => {
    harness.collaborators = { data: undefined, isError: true };
    const { result } = renderHook(() => useTaskMoveReads(TARGET, false));
    expect(result.current.failed).toBe(true);
    expect(result.current.loading).toBe(false);
  });

  it("asks the team's computers that are on and names a member's computer it cannot reach by the member", () => {
    harness.collaborators = TEAM_OWNED;
    harness.hostLists = new Map([
      ["env-north", []],
      [
        "env-acme",
        [{ hostId: "host-box", hostLabel: "build-box-01", reachable: true }],
      ],
    ]);
    const { result } = renderHook(() => useTaskMoveReads(TARGET, false));
    expect(result.current.loading).toBe(false);
    expect(result.current.inputs.direction).toBe("team-to-team");
    expect(harness.asked).toEqual(["host-box"]);
    expect(
      result.current.inputs.sources.find(
        (source) => source.hostId === "host-dana",
      ),
    ).toEqual({ hostId: "host-dana", label: "Dana Whitfield", state: "off" });
  });
});
