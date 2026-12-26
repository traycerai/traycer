import {
  computer,
  historyFilterSources,
  resetHistoryFilterSources,
} from "./history-filter-sources";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type {
  EnvironmentHostSummary,
  IdleSandboxes,
} from "@traycer-clients/shared/environment/configuration-hosts";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { RemoteHostFetchOutcome } from "@traycer-clients/shared/host-client/remote-fetcher";
import { useHistoryFilterSections } from "@/components/epics/history-filter-sections";
import type { HistoryFacets } from "@/hooks/home/use-history-query";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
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
  askedIdleSandboxes: new Set<string>(),
  /** The account's directory: what says whether its computers were read. */
  service: null as HostDirectoryService | null,
}));

vi.mock("@/lib/host", async (load) => ({
  ...(await load<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ directory: reads.service }),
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
    idleSandboxes: IdleSandboxes,
  ) => {
    reads.askedIdleSandboxes.add(idleSandboxes);
    const asked = enabled ? environmentIds : [];
    reads.askedEnvironmentIds.push(...asked);
    return {
      hostsByEnvironmentId: new Map(
        asked.map((id) => [id, reads.hostLists.get(id) ?? []]),
      ),
    };
  },
}));
/** A started directory whose registry read answers as `read` does. */
function directoryOf(
  read: () => Promise<RemoteHostFetchOutcome>,
): HostDirectoryService {
  reads.service?.dispose();
  reads.service = new HostDirectoryService({
    onRegistryPollTick: null,
    authContextId: () => "user-1",
    credentialGeneration: null,
    runnerHost: new MockRunnerHost({
      signInUrl: "https://auth.traycer.invalid/sign-in",
      authnBaseUrl: "http://localhost:5005",
      localHost: null,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    }),
    localHostIdSeeder: null,
    remoteFetcher: read,
  });
  return reads.service;
}

function answered(
  entries: ReadonlyArray<HostDirectoryEntry>,
): RemoteHostFetchOutcome {
  return { kind: "hosts", entries: [...entries] };
}

/** The Computers and Folders sections for tasks that ran on `hostIds`, as they stand at each call. */
function mountSections(hostIds: ReadonlyArray<string>) {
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
  return () => ({
    computers: new Map(options("host").map((option) => [option.value, option])),
    folderComputers: options("folder").map((option) => option.detail),
  });
}

function sectionsFor(hostIds: ReadonlyArray<string>) {
  return mountSections(hostIds)();
}

beforeEach(async () => {
  resetHistoryFilterSources();
  historyFilterSources.directory = [computer("host-here", "Studio Mac")];
  reads.hostLists = new Map();
  reads.askedEnvironmentIds = [];
  reads.askedIdleSandboxes = new Set();
  await directoryOf(() => Promise.resolve(answered([]))).start();
});

afterEach(() => {
  cleanup();
  reads.service?.dispose();
  reads.service = null;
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
    // A chat can be on a sandbox that has since gone idle.
    expect(reads.askedIdleSandboxes).toEqual(new Set(["listed"]));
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

    expect(computers.get("host-0123abcdef")?.label).toBe("Removed …abcdef");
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

  it.each([
    {
      state: "the read failed",
      read: () => Promise.resolve<RemoteHostFetchOutcome>({ kind: "failed" }),
      start: (service: HostDirectoryService) => service.start(),
    },
    {
      state: "the list is still being read",
      read: () => new Promise<RemoteHostFetchOutcome>(() => undefined),
      start: (service: HostDirectoryService) => service.startSeeded(),
    },
  ])("calls no computer removed while $state", async ({ read, start }) => {
    await start(directoryOf(read));
    reads.hostLists = new Map([
      ["team", [{ hostId: "host-named", hostLabel: "Build box" }]],
    ]);

    const { computers } = sectionsFor(["host-named", "host-unnamed"]);

    expect(computers.get("host-named")).toMatchObject({
      label: "Build box",
      host: { removed: false },
    });
    expect(computers.get("host-unnamed")).toMatchObject({
      label: "Unnamed computer",
      host: { removed: false },
    });
  });

  it("calls a computer removed once the list is read without it", async () => {
    const registry = Promise.withResolvers<RemoteHostFetchOutcome>();
    await directoryOf(() => registry.promise).startSeeded();
    const read = mountSections(["host-0123abcdef"]);
    expect(read().computers.get("host-0123abcdef")).toMatchObject({
      label: "Unnamed computer",
      host: { removed: false },
    });

    // The rows stay as they were: only the directory says the list was read.
    registry.resolve(answered([]));

    await waitFor(() =>
      expect(read().computers.get("host-0123abcdef")).toMatchObject({
        label: "Removed …abcdef",
        host: { removed: true },
      }),
    );
  });

  it("does not call a computer removed that the directory lists ahead of the rows", async () => {
    await directoryOf(() =>
      Promise.resolve(answered([mockRemoteHostEntry])),
    ).start();

    const { computers } = sectionsFor([mockRemoteHostEntry.hostId]);

    expect(computers.get(mockRemoteHostEntry.hostId)?.host?.removed).toBe(
      false,
    );
  });
});
