import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";
import { setTaskKindRequestSchema } from "@traycer/protocol/host/epic/task-kind";
import {
  listTasksRequestSchema,
  listTasksResponseSchema,
} from "@traycer/protocol/host/epic/unary-schemas";

/**
 * Hard invariant for the partial CloudData → protocol migration:
 *
 *   latest hostRpcRegistry["epic.listTasks"] contract
 *
 * must wire the canonical `listTasks*` schema instances exported from
 * `unary-schemas` - not merely equal shapes. Referential equality
 * (Object.is / `toBe`) catches an accidental future redefinition: if someone
 * re-declares `listTasksRequestSchema` locally, the structural test would
 * still pass, but this one will fail.
 *
 * The cloud-side (`cloudDataRpcRegistry["task.list"]`) reuse of these same
 * instances is guaranteed by construction - the cloud registry imports them
 * directly from `@traycer/protocol/host/epic/unary-schemas` - and is
 * covered on the consumer side, so protocol's own tests stay within the
 * protocol package.
 */
describe("epic.listTasks instance identity", () => {
  // The LATEST installed minor, which `@1.13` now is - bump alongside
  // `latestMinor` in the registry. The index is spelled rather than derived
  // because the invariant is about the canonical contract specifically; a
  // derived lookup would keep passing while silently pointing at whatever
  // happened to be last.
  const hostContract =
    hostRpcRegistry["epic.listTasks"][1].versions[13].contract;

  it("host request schema is the canonical listTasksRequestSchema instance", () => {
    expect(hostContract.requestSchema).toBe(listTasksRequestSchema);
  });

  it("host response schema is the canonical listTasksResponseSchema instance", () => {
    expect(hostContract.responseSchema).toBe(listTasksResponseSchema);
  });

  it("adds first-sync ids at @1.12 and leaves the frozen @1.11 response unchanged", () => {
    const line = hostRpcRegistry["epic.listTasks"][1];
    expect(line.latestMinor).toBe(13);
    expect(Object.keys(line.versions)).toEqual(["11", "12", "13"]);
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

  it("takes omitFacets from @1.13, and only as all", () => {
    const line = hostRpcRegistry["epic.listTasks"][1];
    const request = {
      limit: 20,
      filters: null,
      extensionPhaseVersion: "1.0.0",
      extensionEpicVersion: "2.0.0",
    };
    const asking = { ...request, omitFacets: "all" };

    expect(line.versions[13].upgradeFromPreviousVersion).not.toBeNull();
    expect(
      line.versions[12].contract.requestSchema.parse(asking),
    ).not.toHaveProperty("omitFacets");
    expect(
      line.versions[13].contract.requestSchema.parse(asking).omitFacets,
    ).toBe("all");
    expect(
      line.versions[13].contract.requestSchema.safeParse({
        ...request,
        omitFacets: "repos",
      }).success,
    ).toBe(false);
  });

  it("leaves omitFacets out of the newest organization.history request", () => {
    const line = hostRpcRegistry["organization.history"][1];
    const parsed = line.versions[line.latestMinor].contract.requestSchema.parse(
      {
        limit: 20,
        filters: null,
        extensionPhaseVersion: "1.0.0",
        extensionEpicVersion: "2.0.0",
        omitFacets: "all",
      },
    );

    expect(parsed).not.toHaveProperty("omitFacets");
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
