import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { setTaskKindRequestSchema } from "@traycer/protocol/host/epic/task-kind";
import {
  listTasksRequestSchema,
  listTasksResponseSchema,
} from "@traycer/protocol/host/epic/unary-schemas";

// Cloud task.list and host epic.listTasks share the canonical schemas.
// Identity catches copies that structural checks would miss. Cloud reuse
// is tested in the consumer package.
describe("epic.listTasks instance identity", () => {
  // The LATEST installed minor, which `@1.14` now is - bump alongside
  // `latestMinor` in the registry. The index is spelled rather than derived
  // because the invariant is about the canonical contract specifically; a
  // derived lookup would keep passing while silently pointing at whatever
  // happened to be last.
  const hostContract =
    hostRpcRegistry["epic.listTasks"][1].versions[14].contract;

  it("host request schema is the canonical listTasksRequestSchema instance", () => {
    expect(hostContract.requestSchema).toBe(listTasksRequestSchema);
  });

  it("host response schema is the canonical listTasksResponseSchema instance", () => {
    expect(hostContract.responseSchema).toBe(listTasksResponseSchema);
  });

  it("keeps @1.14 request compatibility and carries TaskHome on new rows", () => {
    const line = hostRpcRegistry["epic.listTasks"][1];
    expect(line.latestMinor).toBe(14);
    expect(Object.keys(line.versions)).toEqual(["11", "12", "13", "14"]);
    expect(line.versions[11].upgradeFromPreviousVersion).toBeNull();
    expect(line.versions[12].upgradeFromPreviousVersion).not.toBeNull();
    const pending = {
      tasks: [],
      hasMore: false,
      syncPendingTaskIds: ["task-a"],
    };
    expect(
      line.versions[11].contract.responseSchema.parse(pending),
    ).not.toHaveProperty("syncPendingTaskIds");
    expect(listTasksResponseSchema.parse(pending).syncPendingTaskIds).toEqual([
      "task-a",
    ]);

    for (const minor of [11, 12] as const) {
      const parsed = line.versions[minor].contract.requestSchema.parse({
        limit: 20,
        filters: null,
        extensionPhaseVersion: "1.0.0",
        extensionEpicVersion: "2.0.0",
        omitFacets: "all",
      });
      expect(parsed).not.toHaveProperty("omitFacets");
    }
    expect(
      line.versions[13].contract.requestSchema.parse({
        limit: 20,
        filters: null,
        extensionPhaseVersion: "1.0.0",
        extensionEpicVersion: "2.0.0",
        omitFacets: "all",
      }),
    ).toHaveProperty("omitFacets", "all");

    const request = {
      limit: 20,
      filters: null,
      sort: "created-desc",
      extensionPhaseVersion: "1.0.0",
      extensionEpicVersion: "2.0.0",
      localFirstPhase: "initial",
    } as const;
    const parsedRequest = listTasksRequestSchema.parse(request);
    expect(parsedRequest.sort).toBe("created-desc");
    expect(parsedRequest.localFirstPhase).toBe("initial");

    const page = {
      tasks: [
        {
          epic: null,
          phase: null,
          pinned: false,
          home: "local",
          preservation: "orphaned-local-edits",
          recentAt: 1_700_000_000_000,
          ownerEnvironmentId: "env-1",
          chatHostIds: ["host-a"],
          kind: "factory",
          appearance: {
            color: "a-colour-no-client-draws-yet",
            mascot: { kind: "mascot", shape: "owl" },
            pattern: { stripes: 3 },
          },
        },
      ],
      hasMore: false,
      completeness: {
        cloudPage: "pending",
        facets: "partial",
        localRows: "present",
        sort: "loaded-union",
      },
    } as const;
    const parsed = listTasksResponseSchema.parse(page);
    expect(parsed.completeness).toEqual(page.completeness);
    expect(parsed.tasks[0]).toEqual(page.tasks[0]);
  });

  it("accepts last-viewed sort in the canonical request schema", () => {
    const parsed = listTasksRequestSchema.parse({
      limit: 20,
      filters: null,
      sort: "last-viewed",
      extensionPhaseVersion: "1.0.0",
      extensionEpicVersion: "2.0.0",
    });
    expect(parsed.sort).toBe("last-viewed");
  });

  it("parses server-driven history filters, sort, and facets", () => {
    expect(
      listTasksRequestSchema.parse({
        limit: 20,
        filters: {
          query: "api",
          repoIdentifiers: [{ owner: "traycer", repo: "gui-app" }],
          repoMatchMode: "all",
          workspaceIdentifiers: [
            { hostId: "host-1", workspacePath: "/repo/gui-app" },
          ],
          workspaceMatchMode: "all",
          ownershipScopes: ["mine"],
        },
        sort: "relevance",
        extensionPhaseVersion: "1.0.0",
        extensionEpicVersion: "2.0.0",
      }),
    ).toMatchObject({
      filters: {
        query: "api",
        repoMatchMode: "all",
      },
      sort: "relevance",
    });

    expect(
      listTasksResponseSchema.parse({
        tasks: [],
        hasMore: false,
        facets: {
          repos: [
            {
              repoIdentifier: { owner: "traycer", repo: "gui-app" },
              count: 1,
            },
          ],
          workspaces: [
            {
              workspaceIdentifier: {
                hostId: "host-1",
                workspacePath: "/repo/gui-app",
              },
              count: 1,
            },
          ],
          ownershipScopes: [{ value: "mine", count: 1 }],
        },
      }),
    ).toMatchObject({
      facets: {
        workspaces: [
          {
            workspaceIdentifier: {
              hostId: "host-1",
              workspacePath: "/repo/gui-app",
            },
            count: 1,
          },
        ],
        ownershipScopes: [{ value: "mine", count: 1 }],
      },
    });
  });

  it("carries personal pin state on canonical list rows", () => {
    const parsed = listTasksResponseSchema.parse({
      tasks: [
        {
          epic: null,
          phase: null,
          pinned: true,
        },
      ],
      hasMore: false,
    });
    expect(parsed.tasks[0]?.pinned).toBe(true);
  });

  it("carries optional home marker on canonical list rows", () => {
    const parsed = listTasksResponseSchema.parse({
      tasks: [
        {
          epic: null,
          phase: null,
          pinned: false,
          home: "local",
        },
      ],
      hasMore: false,
    });
    expect(parsed.tasks[0]?.home).toBe("local");
  });

  it("carries the optional task home alongside the legacy home marker", () => {
    const taskHome = {
      taskId: "task-1",
      homeEnvironmentId: "env_00000000000000000000000001",
      homeRevision: "7",
    };
    const parsed = listTasksResponseSchema.parse({
      tasks: [
        {
          epic: null,
          phase: null,
          pinned: false,
          home: "local",
          taskHome,
        },
      ],
      hasMore: false,
    });
    expect(parsed.tasks[0]).toMatchObject({ home: "local", taskHome });
  });
});

describe("epic.setTaskKind", () => {
  it("is the one task-kind write the host serves", () => {
    expect(
      Object.keys(hostRpcRegistry).filter((method) =>
        method.startsWith("epic.setTask"),
      ),
    ).toEqual(["epic.setTaskKind"]);
  });

  it("carries a look as written, every key kept", () => {
    const request = {
      epicId: "epic-1",
      kind: "factory",
      appearance: {
        color: "a-colour-added-later",
        mascot: { kind: "mascot", shape: "a-shape-added-later" },
        pattern: { stripes: 3 },
      },
    };
    expect(setTaskKindRequestSchema.parse(request)).toEqual(request);
  });

  it("refuses a kind it does not know and a look past its bound", () => {
    expect(
      setTaskKindRequestSchema.safeParse({
        epicId: "epic-1",
        kind: "workshop",
        appearance: null,
      }).success,
    ).toBe(false);
    expect(
      setTaskKindRequestSchema.safeParse({
        epicId: "epic-1",
        kind: "factory",
        appearance: { note: "x".repeat(4096) },
      }).success,
    ).toBe(false);
  });
});
