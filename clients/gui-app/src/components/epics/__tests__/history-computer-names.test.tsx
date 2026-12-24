import {
  computer,
  historyFilterSources,
  resetHistoryFilterSources,
} from "./history-filter-sources";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { EnvironmentHostSummary } from "@traycer-clients/shared/environment/configuration-hosts";
import { useHistoryFilterSections } from "@/components/epics/history-filter-sections";
import type { HistoryFacets } from "@/hooks/home/use-history-query";
import { parseHistorySearch } from "@/lib/history-search";
import {
  recordEndedSandboxHost,
  useEndedSandboxHostsStore,
} from "@/stores/sandboxes/ended-sandbox-hosts-store";

type ReportedHost = Pick<EnvironmentHostSummary, "hostId" | "hostLabel">;

const reads = vi.hoisted(() => ({
  /** What each environment's `environment.host.list` answers. */
  hostLists: new Map<string, ReportedHost[]>(),
  /** The environments each host-list read was allowed to ask. */
  askedEnvironmentIds: [] as string[],
}));

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    data: {
      environments: [
        { environmentId: "personal", kind: "personal", label: "Personal" },
        { environmentId: "team", kind: "team", label: "Team" },
      ],
    },
  }),
}));
vi.mock("@/hooks/environment/use-environment-host-lists-query", () => ({
  useEnvironmentHostLists: (
    environmentIds: ReadonlyArray<string>,
    enabled: boolean,
  ) => {
    const asked = enabled ? environmentIds : [];
    reads.askedEnvironmentIds.push(...asked);
    return {
      hostsByEnvironmentId: new Map(
        asked.map((id) => [id, reads.hostLists.get(id) ?? []]),
      ),
    };
  },
}));
/** The Computers and Folders sections for tasks that ran on `hostIds`. */
function sectionsFor(hostIds: ReadonlyArray<string>) {
  const facets: HistoryFacets = {
    repos: [],
    ownershipScopes: [],
    chatHosts: hostIds.map((hostId) => ({ hostId, count: 1 })),
    workspaces: hostIds.map((hostId) => ({
      workspace: { hostId, workspacePath: `/work/${hostId}` },
      count: 1,
    })),
  };
  const { result } = renderHook(() =>
    useHistoryFilterSections({
      search: parseHistorySearch({}),
      onSearchChange: () => undefined,
      facets,
      availableRepos: [],
      availableWorkspaces: [],
    }),
  );
  const options = (group: "host" | "folder") =>
    result.current.find((section) => section.group === group)?.options ?? [];
  return {
    computers: new Map(options("host").map((option) => [option.value, option])),
    folderComputers: options("folder").map((option) => option.detail),
  };
}

beforeEach(() => {
  resetHistoryFilterSources();
  historyFilterSources.directory = [computer("host-here", "Studio Mac")];
  reads.hostLists = new Map();
  reads.askedEnvironmentIds = [];
});

afterEach(() => {
  cleanup();
  useEndedSandboxHostsStore.setState(
    useEndedSandboxHostsStore.getInitialState(),
    true,
  );
});

describe("History computer names", () => {
  it("takes a missing computer's name from an environment's host list", () => {
    reads.hostLists = new Map([
      // The id as a label names nothing, so the next list is asked.
      ["personal", [{ hostId: "host-gone", hostLabel: "host-gone" }]],
      ["team", [{ hostId: "host-gone", hostLabel: "Build box" }]],
    ]);

    const { computers, folderComputers } = sectionsFor(["host-gone"]);

    expect(computers.get("host-gone")).toMatchObject({
      label: "Build box",
      host: { removed: true },
    });
    expect(folderComputers).toEqual(["Build box"]);
  });

  it("keeps the name of a sandbox that was destroyed", () => {
    recordEndedSandboxHost("sandbox-gone", {
      name: "review-sandbox",
      at: 1,
      actor: { userId: "user-1", displayName: "Sam" },
    });

    const { computers, folderComputers } = sectionsFor(["sandbox-gone"]);

    expect(computers.get("sandbox-gone")?.label).toBe("review-sandbox");
    expect(folderComputers).toEqual(["review-sandbox"]);
  });

  it("says a computer nobody can name was removed", () => {
    const { computers } = sectionsFor(["host-0123abcdef"]);

    expect(computers.get("host-0123abcdef")?.label).toBe(
      "Removed computer …abcdef",
    );
  });

  it("never shows a listed computer's id as its name", () => {
    historyFilterSources.directory = [computer("host-blank", "host-blank")];

    const { computers, folderComputers } = sectionsFor(["host-blank"]);

    expect(computers.get("host-blank")?.label).toBe("Unnamed computer");
    expect(folderComputers).toEqual(["Unnamed computer"]);
  });

  it("reads no host list while the directory holds every computer", () => {
    sectionsFor(["host-here"]);

    expect(reads.askedEnvironmentIds).toEqual([]);
  });
});
