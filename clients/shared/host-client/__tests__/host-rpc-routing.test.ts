import { describe, expect, it, vi } from "vitest";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import { releasedMethodNames } from "@traycer/protocol/host/__tests__/__fixtures__/released-method-names";
import { releasedStreamMethodNames } from "@traycer/protocol/host/__tests__/__fixtures__/released-stream-method-names";
import {
  accountWideManifestFixtures,
  CURRENT_TEAM_COMPUTER_METHODS,
} from "../../test-fixtures/account-wide-manifest";
import { POOL_HOST_ID } from "../host-directory";
import type { HostDirectoryEntry } from "../host-directory";
import {
  HOST_STREAM_RPC_ROUTES,
  HOST_UNARY_RPC_ROUTES,
  NO_POOL_HOST_RPC_TIER_PLAN,
  NO_SERVING_PEER_DECISION,
  RETAINED_SKILL_CONFIGURATION_METHODS,
  ROUTES_THE_POOL_NEVER_SERVES,
  isMachineHostDirectoryEntry,
  createHostRpcTierPlan,
  decideHostRpcDispatch,
  decideHostStreamDispatch,
  accountWideAnswerer,
  hostRpcRouteOf,
  hostRpcServingTierHostId,
  type HostRpcRoute,
} from "../host-rpc-routing";
import {
  localEntry,
  personalRemoteEntry,
  personalSandboxEntry,
  poolEntry,
  teamSandboxEntry,
} from "./routing-entry-fixtures";

const POOL_PLAN = createHostRpcTierPlan(poolEntry);

const OWN = { kind: "user" as const, id: "viewer-1" };
const ownedLocalEntry: HostDirectoryEntry = { ...localEntry, owner: OWN };
const ownedRemoteEntry: HostDirectoryEntry = {
  ...personalRemoteEntry,
  owner: OWN,
};

it.each([poolEntry, personalRemoteEntry])(
  "sends Find to the peer serving the open chat ($hostId)",
  (peer) => {
    expect(
      decideHostRpcDispatch(
        "chat.find",
        HOST_UNARY_RPC_ROUTES["chat.find"],
        peer,
        null,
        POOL_PLAN,
        null,
        NO_SERVING_PEER_DECISION,
        null,
      ),
    ).toEqual({ kind: "dispatch", entry: peer });
  },
);

describe("ROUTES_THE_POOL_NEVER_SERVES", () => {
  // Every route, keyed so that a new route fails to compile until it is placed.
  const ROUTES: Record<HostRpcRoute, HostRpcRoute> = {
    "target-host": "target-host",
    "sender-host": "sender-host",
    "selected-host": "selected-host",
    "account-wide": "account-wide",
    "account-wide-stream": "account-wide-stream",
    "pool-only": "pool-only",
    "addressed-peer": "addressed-peer",
    "target-host-live-pool-at-rest": "target-host-live-pool-at-rest",
  };

  it.each(Object.values(ROUTES))(
    "%s reaches the pool, aimed at it while it serves, exactly when it is not in the set",
    (route) => {
      // `pool-only` routes streams alone; its dispatch reads the route only.
      const method = [
        ...Object.entries(HOST_UNARY_RPC_ROUTES),
        ...Object.entries(HOST_STREAM_RPC_ROUTES),
      ].find(([, methodRoute]) => methodRoute === route)?.[0];
      if (method === undefined) throw new Error(`no method routes ${route}`);
      for (const selectedHost of [null, personalRemoteEntry, poolEntry]) {
        const decision = decideHostRpcDispatch(
          method,
          route,
          poolEntry,
          null,
          POOL_PLAN,
          selectedHost,
          NO_SERVING_PEER_DECISION,
          null,
        );
        const reachesPool =
          decision.kind === "dispatch" &&
          decision.entry.hostId === POOL_HOST_ID;
        expect(reachesPool, `${route}, selected ${selectedHost?.hostId}`).toBe(
          !ROUTES_THE_POOL_NEVER_SERVES.has(route),
        );
      }
    },
  );
});

describe("stream-owned family negotiation", () => {
  const family = [
    "organization.command",
    "organization.read",
    "organization.refresh",
  ] as const;
  it("selects the stream peer while its unary handshake is pending", () => {
    const serving = {
      servingPeer: personalRemoteEntry,
      servingPeerMethods: null,
      servingPeerStreamMethods: new Map([
        ["organization.subscribe", { major: 1, minor: 1 }],
      ]),
      servingPeerEnvironmentId: null,
    };
    expect(
      hostRpcServingTierHostId(
        "organization.command",
        personalRemoteEntry.hostId,
        POOL_PLAN,
        null,
        serving,
        null,
      ),
    ).toBe(personalRemoteEntry.hostId);
    expect(
      decideHostStreamDispatch(
        "organization.subscribe",
        personalRemoteEntry,
        new Set(["organization.subscribe"]),
        POOL_PLAN,
        null,
        {
          ...serving,
          servingPeerMethods: new Set(["organization.subscribe"]),
          servingPeerUnaryMethods: null,
        },
      ),
    ).toEqual({ kind: "dispatch", entry: personalRemoteEntry });
  });
  it.each([null, ...family])(
    "routes the subscription and every operation together when missing %s",
    (missing) => {
      const unary = new Set(family.filter((method) => method !== missing));
      const stream = new Map([
        ["organization.subscribe", { major: 1, minor: 1 }],
      ]);
      const serving = {
        servingPeer: personalRemoteEntry,
        servingPeerMethods: unary,
        servingPeerStreamMethods: stream,
        servingPeerEnvironmentId: null,
      };
      const expected = missing === null ? personalRemoteEntry : poolEntry;
      expect(
        decideHostStreamDispatch(
          "organization.subscribe",
          personalRemoteEntry,
          new Set(["organization.subscribe"]),
          POOL_PLAN,
          null,
          { ...serving, servingPeerUnaryMethods: unary },
        ),
      ).toEqual({ kind: "dispatch", entry: expected });
      for (const method of family) {
        expect(
          hostRpcServingTierHostId(
            method,
            personalRemoteEntry.hostId,
            POOL_PLAN,
            null,
            serving,
            null,
          ),
        ).toBe(expected.hostId);
        expect(
          decideHostRpcDispatch(
            method,
            "account-wide-stream",
            personalRemoteEntry,
            unary,
            POOL_PLAN,
            null,
            serving,
            null,
          ),
        ).toEqual({ kind: "dispatch", entry: expected });
      }
    },
  );
  it("uses the pool when the stream is absent and preserves no-pool routing", () => {
    const unary = new Set<string>(family);
    const serving = {
      servingPeer: personalRemoteEntry,
      servingPeerMethods: unary,
      servingPeerStreamMethods: new Map(),
      servingPeerEnvironmentId: null,
    };
    expect(
      hostRpcServingTierHostId(
        "organization.command",
        personalRemoteEntry.hostId,
        POOL_PLAN,
        null,
        serving,
        null,
      ),
    ).toBe(poolEntry.hostId);
    expect(
      decideHostStreamDispatch(
        "organization.subscribe",
        personalRemoteEntry,
        null,
        NO_POOL_HOST_RPC_TIER_PLAN,
        null,
        serving,
      ),
    ).toEqual({ kind: "dispatch", entry: personalRemoteEntry });
  });
});

const CONFIGURATION_ACCOUNT_WIDE = [
  "environment.configuration.a2aScreeningPolicy.get",
  "environment.configuration.a2aScreeningPolicy.put",
  "environment.configuration.items",
  "environment.configuration.items.delete",
  "environment.configuration.items.put",
  "environment.configuration.mcpServers.delete",
  "environment.configuration.mcpServers.list",
  "environment.configuration.mcpServers.put",
  "environment.configuration.mcpServers.setEnabled",
  "environment.configuration.policy.put",
  "environment.configuration.revision",
  "environment.configuration.skills.upload",
  "environment.history",
  "environment.host.list",
  "environment.members",
  "environment.members.invite",
  "environment.members.noticeSeen",
  "environment.members.remove",
  "environment.members.seats",
  "environment.members.setRole",
  "environment.plans.list",
  "environment.plans.unlink",
  "environment.plans.unlinkPreview",
  "environment.secrets.consent",
  "environment.secrets.create",
  "environment.secrets.destroy",
  "environment.secrets.list",
  "environment.secrets.replaceValue",
  "environment.secrets.rotation",
  "environment.secrets.undo",
  "environment.secrets.verify",
  "environment.secrets.versions",
];

const EXPECTED_RETAINED_SKILL_CONFIGURATION_METHODS = [
  "environment.configuration.skills.list",
  "environment.configuration.skills.remove",
  "environment.configuration.skills.setPolicy",
  "environment.configuration.skills.setProviders",
].sort();

const POOL_TASK_READ_UNARY = [
  "browser.catalog.read",
  "simulator.catalog.read",
  "epic.fetchArtifactAttachment",
  "epic.getArtifactShare",
  "epic.index.canExportSelection",
  "epic.index.read",
  "epic.listChatRecords",
  "epic.listCollaborators",
  "epic.listCommentThreads",
  "epic.readArtifactObject",
] as const;

const POOL_TASK_READ_STREAMS = [
  "host.catalog.subscribe",
  "artifact.subscribe",
  "epic.state.subscribe",
  "epic.status.subscribe",
] as const;

describe("host RPC routing table", () => {
  it("does not route retired team provider profile calls", () => {
    for (const method of [
      "environment.providers.list",
      "environment.providers.signOutProfile",
      "environment.providers.removeProfile",
      "environment.providers.renameProfile",
    ]) {
      expect(hostRpcRouteOf(method)).toBeNull();
    }
  });

  it("routes every client method and leaves exactly retained protocol methods unrouted", () => {
    const expectedUnrouted: readonly string[] = [
      ...RETAINED_SKILL_CONFIGURATION_METHODS,
    ].sort();
    expect(expectedUnrouted).toEqual(
      EXPECTED_RETAINED_SKILL_CONFIGURATION_METHODS,
    );
    const clientUnary = Object.keys(hostRpcRegistry)
      .filter((name) => !expectedUnrouted.includes(name))
      .sort();
    const names = new Set([
      ...releasedMethodNames,
      ...releasedStreamMethodNames,
      ...clientUnary,
      ...Object.keys(hostStreamRpcRegistry),
      ...expectedUnrouted,
    ]);
    const unrouted = [...names]
      .filter((name) => hostRpcRouteOf(name) === null)
      .sort();
    expect([...clientUnary, ...expectedUnrouted].sort()).toEqual(
      Object.keys(hostRpcRegistry).sort(),
    );
    expect(Object.keys(HOST_UNARY_RPC_ROUTES).sort()).toEqual(clientUnary);
    expect(unrouted).toEqual(expectedUnrouted);
    for (const method of expectedUnrouted) {
      expect(hostRpcRouteOf(method)).toBeNull();
    }
  });

  it("has no route for a name outside the registries", () => {
    const known = new Set<string>([
      ...Object.keys(hostRpcRegistry),
      ...Object.keys(hostStreamRpcRegistry),
    ]);
    const extra = [
      ...Object.keys(HOST_UNARY_RPC_ROUTES),
      ...Object.keys(HOST_STREAM_RPC_ROUTES),
    ].filter((name) => !known.has(name));
    expect(extra).toEqual([]);
    expect(hostRpcRouteOf("not.a.method")).toBeNull();
  });

  it("routes the five pool-only streams, the environment graph's pages, the team guide, a computer's drafts and cloud drafts' files to the pool", () => {
    const poolOnly = [
      ...Object.entries(HOST_UNARY_RPC_ROUTES),
      ...Object.entries(HOST_STREAM_RPC_ROUTES),
    ]
      .filter(([, route]) => route === "pool-only")
      .map(([name]) => name)
      .sort();
    expect(poolOnly).toEqual([
      "chat.serving.subscribe",
      "drafts.deleteForHost",
      "drafts.listForHost",
      "drafts.readFile",
      "drafts.saveForHost",
      "drafts.subscribeChanges",
      "environment.chats.subscribe",
      "environment.communicationGraph.readDetails",
      "environment.communicationGraph.readPage",
      "environment.communicationGraph.readPairPage",
      "environment.communicationGraph.subscribe",
      "environment.configuration.guide.get",
      "environment.configuration.guide.reset",
      "environment.configuration.guide.set",
      "environment.plainTerminals.subscribe",
    ]);
    expect(
      [
        ...Object.entries(HOST_UNARY_RPC_ROUTES),
        ...Object.entries(HOST_STREAM_RPC_ROUTES),
      ].filter(([, route]) => route === "account-wide"),
    ).toHaveLength(49);
  });

  it("reads the local History contribution from the host that holds it", () => {
    expect(hostRpcRouteOf("epic.localHistory.read")).toBe("target-host");
  });

  it("keeps environment.host.read on the target host for good", () => {
    expect(hostRpcRouteOf("environment.host.read")).toBe("target-host");
  });
});

describe("decideHostRpcDispatch", () => {
  it("sends a pool-only call to the pool whatever the target", () => {
    for (const target of [
      localEntry,
      personalRemoteEntry,
      teamSandboxEntry,
      poolEntry,
    ]) {
      expect(
        decideHostRpcDispatch(
          "test.method",
          "pool-only",
          target,
          null,
          POOL_PLAN,
          null,
          NO_SERVING_PEER_DECISION,
          null,
        ),
      ).toEqual({ kind: "dispatch", entry: poolEntry });
    }
  });

  it("uses each account-wide method's manifest and authority to choose its serving peer", () => {
    const {
      methods: accountWideMethods,
      released151,
      released154,
      current,
    } = accountWideManifestFixtures();
    const fixtures = [released151, released154, current];
    expect(fixtures.map((fixture) => fixture.size)).toEqual([14, 54, 19]);
    expect(accountWideMethods).toHaveLength(49);
    expect(
      fixtures.map(
        (fixture) =>
          accountWideMethods.filter((method) => fixture.has(method)).length,
      ),
    ).toEqual([6, 39, 11]);
    expect(
      fixtures.map((fixture) =>
        [...fixture].filter(
          (method) =>
            !accountWideMethods.includes(method) &&
            hostRpcRouteOf(method) !== "addressed-peer" &&
            hostRpcRouteOf(method) !== "account-wide-stream",
        ),
      ),
    ).toEqual([
      [],
      [
        "environment.configuration.guide.get",
        "environment.configuration.guide.reset",
        "environment.configuration.guide.set",
        ...EXPECTED_RETAINED_SKILL_CONFIGURATION_METHODS,
      ],
      [],
    ]);

    for (const method of accountWideMethods) {
      const route =
        HOST_UNARY_RPC_ROUTES[method as keyof typeof HOST_UNARY_RPC_ROUTES];
      if (route === undefined) continue;
      const teamScoped = method.startsWith("environment.configuration.skills.");
      for (const manifest of fixtures) {
        const servingOwn = {
          servingPeer: ownedRemoteEntry,
          servingPeerMethods: manifest,
          servingPeerEnvironmentId: null,
        };
        const ownResult = decideHostRpcDispatch(
          method,
          route,
          ownedLocalEntry,
          null,
          POOL_PLAN,
          null,
          servingOwn,
          null,
        );
        expect(ownResult).toEqual({
          kind: "dispatch",
          entry: manifest.has(method) ? ownedRemoteEntry : poolEntry,
        });

        const team = {
          ...ownedRemoteEntry,
          owner: { kind: "team" as const, id: "team-1", name: "Team" },
        };
        const servingTeam = {
          servingPeer: team,
          servingPeerMethods: new Set(accountWideMethods),
          servingPeerEnvironmentId: "env-1",
        };
        const matchingEnvironment = teamScoped;
        const teamResult = decideHostRpcDispatch(
          method,
          route,
          ownedLocalEntry,
          null,
          POOL_PLAN,
          null,
          servingTeam,
          matchingEnvironment ? "env-1" : null,
        );
        expect(teamResult).toEqual({
          kind: "dispatch",
          entry: matchingEnvironment ? team : poolEntry,
        });

        for (const servingPeer of [poolEntry, null]) {
          expect(
            decideHostRpcDispatch(
              method,
              route,
              ownedLocalEntry,
              null,
              POOL_PLAN,
              null,
              {
                servingPeer,
                servingPeerMethods:
                  servingPeer === null ? null : new Set(accountWideMethods),
                servingPeerEnvironmentId: null,
              },
              null,
            ),
          ).toEqual({ kind: "dispatch", entry: poolEntry });
        }
        expect(
          decideHostRpcDispatch(
            method,
            route,
            ownedLocalEntry,
            null,
            NO_POOL_HOST_RPC_TIER_PLAN,
            null,
            servingOwn,
            null,
          ),
        ).toEqual({ kind: "dispatch", entry: ownedLocalEntry });
      }
    }
  });

  it("dispatches every unary route for both build shapes and addressed peers", () => {
    const manifests = accountWideManifestFixtures();
    const servingCases = [
      ...[
        manifests.released151,
        manifests.released154,
        manifests.current,
      ].flatMap((methods) => [
        {
          peer: ownedRemoteEntry,
          methods,
          environmentId: null,
          callEnvironmentId: null,
        },
        {
          peer: ownedRemoteEntry,
          methods: new Set<string>(),
          environmentId: null,
          callEnvironmentId: null,
        },
      ]),
      {
        peer: teamSandboxEntry,
        methods: manifests.current,
        environmentId: "env-team",
        callEnvironmentId: "env-team",
      },
      {
        peer: teamSandboxEntry,
        methods: manifests.current,
        environmentId: "env-team",
        callEnvironmentId: "env-other",
      },
      {
        peer: poolEntry,
        methods: manifests.current,
        environmentId: null,
        callEnvironmentId: null,
      },
      {
        peer: null,
        methods: null,
        environmentId: null,
        callEnvironmentId: null,
      },
    ];
    for (const [method, route] of Object.entries(HOST_UNARY_RPC_ROUTES)) {
      for (const target of [
        ownedRemoteEntry,
        teamSandboxEntry,
        poolEntry,
        null,
      ]) {
        for (const targetMethods of [new Set([method]), new Set<string>()]) {
          for (const plan of [POOL_PLAN, NO_POOL_HOST_RPC_TIER_PLAN]) {
            for (const servingCase of servingCases) {
              const result = decideHostRpcDispatch(
                method,
                route,
                target,
                targetMethods,
                plan,
                ownedLocalEntry,
                {
                  servingPeer: servingCase.peer,
                  servingPeerMethods: servingCase.methods,
                  servingPeerStreamMethods: null,
                  servingPeerEnvironmentId: servingCase.environmentId,
                },
                servingCase.callEnvironmentId,
              );
              let expected: typeof result;
              switch (route) {
                case "account-wide-stream":
                case "pool-only":
                  expected =
                    plan.pool !== null
                      ? { kind: "dispatch", entry: plan.pool }
                      : target === null
                        ? {
                            kind: "refuse",
                            code: "RPC_ERROR",
                            message:
                              "Cannot call host RPC without an active host",
                          }
                        : { kind: "dispatch", entry: target };
                  break;
                case "account-wide":
                  if (plan.pool === null) {
                    if (target === null) {
                      expected = {
                        kind: "refuse",
                        code: "RPC_ERROR",
                        message: "Cannot call host RPC without an active host",
                      };
                    } else if (
                      method === "epic.getArtifactTitles" &&
                      target !== ownedRemoteEntry
                    ) {
                      expected = {
                        kind: "refuse",
                        code: "E_HOST_UNSUPPORTED",
                        message:
                          "Only a computer of your own is asked for this",
                      };
                    } else {
                      expected = { kind: "dispatch", entry: target };
                    }
                    break;
                  }
                  const peer = servingCase.peer;
                  const isComputer = peer !== null && peer !== poolEntry;
                  const methodNegotiated =
                    servingCase.methods?.has(method) === true;
                  const isTeamComputer = peer === teamSandboxEntry;
                  const teamCallAuthorized =
                    !isTeamComputer ||
                    (CURRENT_TEAM_COMPUTER_METHODS.has(method) &&
                      servingCase.callEnvironmentId ===
                        servingCase.environmentId);
                  const computerAnswers =
                    isComputer && methodNegotiated && teamCallAuthorized;
                  expected = computerAnswers
                    ? { kind: "dispatch", entry: peer }
                    : { kind: "dispatch", entry: poolEntry };
                  break;
                case "target-host":
                case "sender-host":
                  if (
                    target === poolEntry ||
                    (target === null &&
                      plan.pool !== null &&
                      servingCase.peer === poolEntry)
                  ) {
                    expected = {
                      kind: "refuse",
                      code: "E_COMPUTER_NEEDED",
                      message: "This needs one of your computers",
                    };
                  } else if (target === null) {
                    expected = {
                      kind: "refuse",
                      code: "RPC_ERROR",
                      message: "Cannot call host RPC without an active host",
                    };
                  } else {
                    expected = { kind: "dispatch", entry: target };
                  }
                  break;
                case "selected-host":
                  expected = { kind: "dispatch", entry: ownedLocalEntry };
                  break;
                case "addressed-peer":
                  expected =
                    target !== poolEntry ||
                    method === "host.status" ||
                    targetMethods.has(method)
                      ? target === null
                        ? {
                            kind: "refuse",
                            code: "RPC_ERROR",
                            message:
                              "Cannot call host RPC without an active host",
                          }
                        : { kind: "dispatch", entry: target }
                      : {
                          kind: "refuse",
                          code: "E_HOST_UNSUPPORTED",
                          message:
                            "The addressed peer does not serve this method",
                        };
                  break;
                case "target-host-live-pool-at-rest":
                  expected =
                    target === null
                      ? {
                          kind: "refuse",
                          code: "RPC_ERROR",
                          message:
                            "Cannot call host RPC without an active host",
                        }
                      : { kind: "dispatch", entry: target };
                  break;
              }
              expect(result).toEqual(expected);
            }
          }
        }
      }
    }
  });

  it("limits addressed-peer dispatch to the reviewed unary methods", () => {
    const addressed = Object.entries(HOST_UNARY_RPC_ROUTES)
      .filter(([, route]) => route === "addressed-peer")
      .map(([method]) => method);
    expect(addressed.sort()).toEqual([
      "agent.resolveReference",
      "browser.catalog.read",
      "drafts.delete",
      "drafts.list",
      "drafts.mutateWhole",
      "drafts.putBlob",
      "drafts.readBlob",
      "drafts.upsert",
      "epic.artifactVersions.getBlob",
      "epic.artifactVersions.list",
      "epic.artifactVersions.restore",
      "epic.batchDelete",
      "epic.batchUpdateRoles",
      "epic.createArtifact",
      "epic.createCommentThread",
      "epic.deleteArtifact",
      "epic.deleteComment",
      "epic.deleteCommentThread",
      "epic.deletedArtifacts.list",
      "epic.deletedArtifacts.read",
      "epic.deletedArtifacts.revive",
      "epic.editArtboard",
      "epic.editComment",
      "epic.fetchArtifactAttachment",
      "epic.finishArtifactImage",
      "epic.getArtifactShare",
      "epic.getTaskContexts",
      "epic.grantAccess",
      "epic.index.canExportSelection",
      "epic.index.deleteSubtree",
      "epic.index.firstOpenable",
      "epic.index.read",
      "epic.index.resolvePaths",
      "epic.index.searchTitles",
      "epic.index.summarizeSubtrees",
      "epic.listChatRecords",
      "epic.listCloudChats",
      "epic.listCollaborators",
      "epic.listCommentThreads",
      "epic.listFileArtifactVersions",
      "epic.listHtmlArtifactVersions",
      "epic.listTaskHosts",
      "epic.prepareArtifactImage",
      "epic.readArtifactObject",
      "epic.recordViewed",
      "epic.renameArtifact",
      "epic.reparentArtifact",
      "epic.replyToCommentThread",
      "epic.retryMigration",
      "epic.revokeCollaborator",
      "epic.setCommentThreadResolved",
      "epic.setPinned",
      "epic.updateArtifactShare",
      "epic.updateArtifactStatus",
      "epic.updateTitle",
      "host.communicationGraph.readDetails",
      "host.communicationGraph.readPage",
      "host.communicationGraph.readPairPage",
      "host.factory.dashboard.edit",
      "host.factory.dashboard.get",
      "host.factory.dashboard.request",
      "host.factory.dashboard.reset",
      "host.factory.dashboard.undo",
      "host.factory.metrics",
      "host.factory.metrics.custom",
      "host.notifications.cloudFeed.clear",
      "host.notifications.cloudFeed.clearAll",
      "host.notifications.cloudFeed.markAllRead",
      "host.notifications.cloudFeed.markRead",
      "host.notifications.cloudFeed.resolve",
      "host.status",
      "host.usage.sandboxResources",
      "host.usage.sandboxSummary",
      "host.usage.summary",
      "host.work.agents",
      "host.work.items.list",
      "host.work.items.read",
      "simulator.catalog.read",
    ]);
  });

  it.each([
    "epic.retryChatMigration",
    "epic.listChatsDuringMigration",
    "epic.chatChoices",
  ] as const)(
    "requires a computer for %s even when the pool advertises it",
    (method) => {
      expect(
        decideHostRpcDispatch(
          method,
          HOST_UNARY_RPC_ROUTES[method],
          poolEntry,
          new Set([method]),
          POOL_PLAN,
          null,
          NO_SERVING_PEER_DECISION,
          null,
        ),
      ).toMatchObject({ kind: "refuse", code: "E_COMPUTER_NEEDED" });
    },
  );

  it("routes every pool task reader by its addressed peer", () => {
    for (const method of POOL_TASK_READ_UNARY)
      expect(hostRpcRouteOf(method)).toBe("addressed-peer");
    for (const method of POOL_TASK_READ_STREAMS)
      expect(HOST_STREAM_RPC_ROUTES[method]).toBe("addressed-peer");
  });

  it("lets a cached-negative computer task reader reach the fresh handshake with or without a pool", () => {
    for (const plan of [POOL_PLAN, NO_POOL_HOST_RPC_TIER_PLAN]) {
      for (const method of POOL_TASK_READ_UNARY) {
        expect(
          decideHostRpcDispatch(
            method,
            "addressed-peer",
            personalRemoteEntry,
            new Set<string>(),
            plan,
            null,
            NO_SERVING_PEER_DECISION,
            null,
          ),
        ).toEqual({ kind: "dispatch", entry: personalRemoteEntry });
      }
      for (const method of POOL_TASK_READ_STREAMS) {
        expect(
          decideHostStreamDispatch(
            method,
            personalRemoteEntry,
            new Set<string>(),
            plan,
            null,
            NO_SERVING_PEER_DECISION,
          ),
        ).toEqual({ kind: "dispatch", entry: personalRemoteEntry });
      }
    }
  });

  it("refuses pool task readers when the addressed pool manifest says they are unavailable", () => {
    for (const method of POOL_TASK_READ_UNARY) {
      expect(
        decideHostRpcDispatch(
          method,
          "addressed-peer",
          poolEntry,
          new Set<string>(),
          POOL_PLAN,
          null,
          NO_SERVING_PEER_DECISION,
          null,
        ),
      ).toMatchObject({ kind: "refuse", code: "E_HOST_UNSUPPORTED" });
    }
    for (const method of POOL_TASK_READ_STREAMS) {
      expect(
        decideHostStreamDispatch(
          method,
          poolEntry,
          new Set<string>(),
          POOL_PLAN,
          null,
          NO_SERVING_PEER_DECISION,
        ),
      ).toMatchObject({ kind: "refuse", code: "E_HOST_UNSUPPORTED" });
    }
  });

  it("sends host.usage.summary to the computer that requests it, whatever serves the app", () => {
    expect(hostRpcRouteOf("host.usage.summary")).toBe("addressed-peer");
    for (const plan of [POOL_PLAN, NO_POOL_HOST_RPC_TIER_PLAN]) {
      expect(
        decideHostRpcDispatch(
          "host.usage.summary",
          "addressed-peer",
          personalRemoteEntry,
          new Set(["host.usage.summary"]),
          plan,
          null,
          {
            servingPeer: poolEntry,
            servingPeerMethods: new Set(["host.usage.summary"]),
            servingPeerEnvironmentId: null,
          },
          null,
        ),
      ).toEqual({ kind: "dispatch", entry: personalRemoteEntry });
    }
  });

  const SANDBOX_USAGE_METHODS = [
    "host.usage.sandboxResources",
    "host.usage.sandboxSummary",
  ] as const;
  const SANDBOX_USAGE_MANIFEST = new Set<string>(SANDBOX_USAGE_METHODS);

  it.each(SANDBOX_USAGE_METHODS)(
    "sends %s from a pool-bound client to the pool, not E_COMPUTER_NEEDED",
    (method) => {
      const route = hostRpcRouteOf(method);
      expect(route).toBe("addressed-peer");
      if (route === null) throw new Error(`${method} has no route`);
      expect(
        decideHostRpcDispatch(
          method,
          route,
          poolEntry,
          SANDBOX_USAGE_MANIFEST,
          POOL_PLAN,
          null,
          NO_SERVING_PEER_DECISION,
          null,
        ),
      ).toEqual({ kind: "dispatch", entry: poolEntry });
    },
  );

  it.each(SANDBOX_USAGE_METHODS)(
    "sends %s to the computer that requests it, whatever serves the app",
    (method) => {
      const route = hostRpcRouteOf(method);
      expect(route).toBe("addressed-peer");
      if (route === null) throw new Error(`${method} has no route`);
      for (const plan of [POOL_PLAN, NO_POOL_HOST_RPC_TIER_PLAN]) {
        expect(
          decideHostRpcDispatch(
            method,
            route,
            personalRemoteEntry,
            SANDBOX_USAGE_MANIFEST,
            plan,
            null,
            {
              servingPeer: poolEntry,
              servingPeerMethods: SANDBOX_USAGE_MANIFEST,
              servingPeerEnvironmentId: null,
            },
            null,
          ),
        ).toEqual({ kind: "dispatch", entry: personalRemoteEntry });
      }
    },
  );

  it.each(SANDBOX_USAGE_METHODS)(
    "sends %s from a sandbox-bound client to that sandbox",
    (method) => {
      const route = hostRpcRouteOf(method);
      expect(route).toBe("addressed-peer");
      if (route === null) throw new Error(`${method} has no route`);
      for (const entry of [personalSandboxEntry, teamSandboxEntry]) {
        expect(
          decideHostRpcDispatch(
            method,
            route,
            entry,
            SANDBOX_USAGE_MANIFEST,
            POOL_PLAN,
            null,
            NO_SERVING_PEER_DECISION,
            null,
          ),
        ).toEqual({ kind: "dispatch", entry });
      }
    },
  );

  const DASHBOARD_METHODS = [
    "host.factory.dashboard.edit",
    "host.factory.dashboard.get",
    "host.factory.dashboard.request",
    "host.factory.dashboard.reset",
    "host.factory.dashboard.undo",
    "host.factory.metrics",
    "host.factory.metrics.custom",
    "host.work.agents",
    "host.work.items.list",
    "host.work.items.read",
  ] as const;

  function askWhilePoolServes(
    method: (typeof DASHBOARD_METHODS)[number],
    target: HostDirectoryEntry | null,
    targetMethods: ReadonlySet<string>,
  ) {
    return decideHostRpcDispatch(
      method,
      HOST_UNARY_RPC_ROUTES[method],
      target,
      targetMethods,
      POOL_PLAN,
      personalRemoteEntry,
      {
        servingPeer: poolEntry,
        servingPeerMethods: new Set<string>(DASHBOARD_METHODS),
        servingPeerEnvironmentId: null,
      },
      null,
    );
  }

  it.each(DASHBOARD_METHODS)(
    "sends %s to the pool for a task the pool serves, once it has the method",
    (method) => {
      expect(askWhilePoolServes(method, poolEntry, new Set([method]))).toEqual({
        kind: "dispatch",
        entry: poolEntry,
      });
      expect(askWhilePoolServes(method, poolEntry, new Set())).toMatchObject({
        kind: "refuse",
        code: "E_HOST_UNSUPPORTED",
      });
    },
  );

  it.each(DASHBOARD_METHODS)(
    "never sends %s to the pool for a task a computer holds, even one without the method",
    (method) => {
      for (const entry of [
        localEntry,
        personalRemoteEntry,
        personalSandboxEntry,
        teamSandboxEntry,
      ]) {
        for (const methods of [new Set([method]), new Set<string>()]) {
          expect(askWhilePoolServes(method, entry, methods)).toEqual({
            kind: "dispatch",
            entry,
          });
        }
      }
      // A task whose session names no host yet.
      expect(askWhilePoolServes(method, null, new Set())).toMatchObject({
        kind: "refuse",
      });
    },
  );

  it("refuses host.usage.sandboxSummary from an older pool before dispatch", () => {
    const method = "host.usage.sandboxSummary";
    const route = hostRpcRouteOf(method);
    if (route === null) throw new Error(`${method} has no route`);
    expect(
      decideHostRpcDispatch(
        method,
        route,
        poolEntry,
        new Set(),
        POOL_PLAN,
        null,
        NO_SERVING_PEER_DECISION,
        null,
      ),
    ).toMatchObject({ kind: "refuse", code: "E_HOST_UNSUPPORTED" });
  });

  it.each([
    ["host.status", "pool build"],
    ["host.status", "no-pool build"],
  ] as const)(
    "dispatches %s to its addressed peer under a stale manifest (%s)",
    (method, build) => {
      const tierPlan =
        build === "pool build" ? POOL_PLAN : NO_POOL_HOST_RPC_TIER_PLAN;
      expect(
        decideHostRpcDispatch(
          method,
          "addressed-peer",
          personalRemoteEntry,
          new Set(),
          tierPlan,
          null,
          NO_SERVING_PEER_DECISION,
          null,
        ),
      ).toEqual({ kind: "dispatch", entry: personalRemoteEntry });
    },
  );

  it("dispatches every stream by its route and keeps account-wide stream keys on their answering peer", () => {
    for (const [method, route] of Object.entries(HOST_STREAM_RPC_ROUTES)) {
      const result = decideHostStreamDispatch(
        method as keyof typeof HOST_STREAM_RPC_ROUTES,
        localEntry,
        new Set([method]),
        POOL_PLAN,
        localEntry,
        NO_SERVING_PEER_DECISION,
      );
      const expected =
        route === "pool-only" || route === "account-wide"
          ? poolEntry
          : localEntry;
      expect(result).toEqual({ kind: "dispatch", entry: expected });
      if (route === "pool-only" || route === "account-wide") {
        expect(
          decideHostStreamDispatch(
            method as keyof typeof HOST_STREAM_RPC_ROUTES,
            localEntry,
            new Set([method]),
            NO_POOL_HOST_RPC_TIER_PLAN,
            localEntry,
            NO_SERVING_PEER_DECISION,
          ),
        ).toEqual({ kind: "dispatch", entry: localEntry });
      }
    }
    const cloudFeed = "host.notifications.cloudFeed.subscribe";
    const computerServing = {
      servingPeer: personalRemoteEntry,
      servingPeerMethods: new Set([cloudFeed]),
      servingPeerEnvironmentId: null,
    };
    expect(
      decideHostStreamDispatch(
        cloudFeed,
        personalRemoteEntry,
        new Set([cloudFeed]),
        POOL_PLAN,
        null,
        computerServing,
      ),
    ).toEqual({ kind: "dispatch", entry: personalRemoteEntry });
    expect(
      decideHostStreamDispatch(
        cloudFeed,
        personalRemoteEntry,
        new Set([cloudFeed]),
        POOL_PLAN,
        null,
        NO_SERVING_PEER_DECISION,
      ),
    ).toEqual({ kind: "dispatch", entry: poolEntry });
    expect(accountWideAnswerer(cloudFeed, null, computerServing)).toBe(
      "computer",
    );
  });

  it("keeps a pool-only call on the target when the build has no pool", () => {
    expect(
      decideHostRpcDispatch(
        "test.method",
        "pool-only",
        personalRemoteEntry,
        null,
        NO_POOL_HOST_RPC_TIER_PLAN,
        null,
        NO_SERVING_PEER_DECISION,
        null,
      ),
    ).toEqual({ kind: "dispatch", entry: personalRemoteEntry });
  });

  it.each(CONFIGURATION_ACCOUNT_WIDE)(
    "serves %s from the account-wide tier when the plan has one, else from the caller's host",
    (method) => {
      const route = hostRpcRouteOf(method);
      expect(route).toBe("account-wide");
      if (route === null) return;
      expect(
        decideHostRpcDispatch(
          method,
          route,
          personalRemoteEntry,
          null,
          POOL_PLAN,
          null,
          {
            servingPeer: null,
            servingPeerMethods: null,
            servingPeerEnvironmentId: null,
          },
          null,
        ),
      ).toEqual({ kind: "dispatch", entry: poolEntry });
      expect(
        decideHostRpcDispatch(
          method,
          route,
          personalRemoteEntry,
          null,
          NO_POOL_HOST_RPC_TIER_PLAN,
          null,
          NO_SERVING_PEER_DECISION,
          null,
        ),
      ).toEqual({ kind: "dispatch", entry: personalRemoteEntry });
    },
  );

  it.each(["target-host", "sender-host"] as const)(
    "refuses a %s call on the pool with E_COMPUTER_NEEDED",
    (route) => {
      const decision = decideHostRpcDispatch(
        "test.method",
        route,
        poolEntry,
        null,
        POOL_PLAN,
        null,
        NO_SERVING_PEER_DECISION,
        null,
      );
      expect(decision.kind).toBe("refuse");
      if (decision.kind === "refuse") {
        expect(decision.code).toBe("E_COMPUTER_NEEDED");
      }
      expect(
        decideHostRpcDispatch(
          "test.method",
          route,
          teamSandboxEntry,
          null,
          POOL_PLAN,
          null,
          NO_SERVING_PEER_DECISION,
          null,
        ),
      ).toEqual({ kind: "dispatch", entry: teamSandboxEntry });
    },
  );

  it("sends selected-host calls to a local, remote or sandbox selected host", () => {
    for (const selected of [
      localEntry,
      personalRemoteEntry,
      personalSandboxEntry,
      teamSandboxEntry,
    ]) {
      expect(
        decideHostRpcDispatch(
          "test.method",
          "selected-host",
          teamSandboxEntry,
          null,
          POOL_PLAN,
          selected,
          NO_SERVING_PEER_DECISION,
          null,
        ),
      ).toEqual({ kind: "dispatch", entry: selected });
    }
  });

  it("refuses selected-host calls when the selected host is the pool or absent", () => {
    for (const selected of [poolEntry, null]) {
      const decision = decideHostRpcDispatch(
        "test.method",
        "selected-host",
        localEntry,
        null,
        POOL_PLAN,
        selected,
        NO_SERVING_PEER_DECISION,
        null,
      );
      expect(decision.kind).toBe("refuse");
      if (decision.kind === "refuse") {
        expect(decision.code).toBe("E_HOST_UNSUPPORTED");
      }
    }
  });

  it.each(["epic.readChatAttachment", "epic.readChatFile"] as const)(
    "dispatches %s to the pool for a pool requester, and to a computer for a computer requester",
    (method) => {
      const route = hostRpcRouteOf(method);
      expect(route).toBe("target-host-live-pool-at-rest");
      if (route === null) throw new Error("expected a route");
      const serving = {
        servingPeer: null,
        servingPeerMethods: null,
        servingPeerEnvironmentId: null,
      };
      expect(
        decideHostRpcDispatch(
          method,
          route,
          poolEntry,
          new Set([method]),
          POOL_PLAN,
          null,
          serving,
          null,
        ),
      ).toEqual({ kind: "dispatch", entry: poolEntry });
      expect(
        decideHostRpcDispatch(
          method,
          route,
          personalRemoteEntry,
          new Set([method]),
          POOL_PLAN,
          null,
          serving,
          null,
        ),
      ).toEqual({ kind: "dispatch", entry: personalRemoteEntry });
    },
  );

  it.each(["addressed-peer", "target-host-live-pool-at-rest"] as const)(
    "accepts the pool for %s",
    (route) => {
      expect(
        decideHostRpcDispatch(
          "test.method",
          route,
          poolEntry,
          null,
          POOL_PLAN,
          null,
          NO_SERVING_PEER_DECISION,
          null,
        ),
      ).toEqual({
        kind: "dispatch",
        entry: poolEntry,
      });
    },
  );
});

describe("hostRpcServingTierHostId", () => {
  it("names the pool for a pool-only method whatever the caller's host, null included", () => {
    for (const caller of ["host-a", teamSandboxEntry.hostId, null]) {
      expect(
        hostRpcServingTierHostId(
          "environment.list",
          caller,
          POOL_PLAN,
          null,
          NO_SERVING_PEER_DECISION,
          null,
        ),
      ).toBe(POOL_HOST_ID);
    }
  });

  it("names the pool for a person's drafts for a computer and their files, also when the caller's computer is another one", () => {
    for (const method of [
      "drafts.listForHost",
      "drafts.saveForHost",
      "drafts.deleteForHost",
      "drafts.readFile",
    ]) {
      expect(
        hostRpcServingTierHostId(
          method,
          teamSandboxEntry.hostId,
          POOL_PLAN,
          null,
          NO_SERVING_PEER_DECISION,
          null,
        ),
      ).toBe(POOL_HOST_ID);
    }
  });

  it("names the caller's host for a pool-only method when the build has no pool", () => {
    expect(
      hostRpcServingTierHostId(
        "environment.list",
        "host-a",
        NO_POOL_HOST_RPC_TIER_PLAN,
        null,
        NO_SERVING_PEER_DECISION,
        null,
      ),
    ).toBe("host-a");
  });

  it("names the selected host for a selected-host method when known, else the caller's", () => {
    expect(
      hostRpcServingTierHostId(
        "speech.getModelStatus",
        "sb",
        POOL_PLAN,
        "mac",
        NO_SERVING_PEER_DECISION,
        null,
      ),
    ).toBe("mac");
    expect(
      hostRpcServingTierHostId(
        "speech.getModelStatus",
        "sb",
        POOL_PLAN,
        null,
        NO_SERVING_PEER_DECISION,
        null,
      ),
    ).toBe("sb");
  });

  it("names the caller's host for a target-host method", () => {
    expect(
      hostRpcServingTierHostId(
        "agent.list",
        "sb",
        POOL_PLAN,
        "mac",
        NO_SERVING_PEER_DECISION,
        null,
      ),
    ).toBe("sb");
  });
});

describe("account-wide calls and whose computer it is", () => {
  const teamRemoteEntry: HostDirectoryEntry = {
    ...personalRemoteEntry,
    owner: { kind: "team", id: "team-1", name: "Team" },
  };

  function servedBy(peer: HostDirectoryEntry, method: string) {
    return {
      servingPeer: peer,
      servingPeerMethods: new Set([method]),
      servingPeerEnvironmentId: null,
    };
  }

  function dispatch(
    method: "epic.getArtifactTitles" | "epic.getChatTitle",
    plan: typeof POOL_PLAN,
    computer: HostDirectoryEntry,
  ) {
    return decideHostRpcDispatch(
      method,
      HOST_UNARY_RPC_ROUTES[method],
      computer,
      null,
      plan,
      null,
      servedBy(computer, method),
      null,
    );
  }

  function servingHostId(
    method: "epic.getArtifactTitles" | "epic.getChatTitle",
    computer: HostDirectoryEntry,
  ): string | null {
    return hostRpcServingTierHostId(
      method,
      computer.hostId,
      POOL_PLAN,
      null,
      servedBy(computer, method),
      null,
    );
  }

  it.each([
    { owner: "not known yet", computer: personalRemoteEntry },
    { owner: "a team", computer: teamRemoteEntry },
  ])(
    "never asks a computer for artifact titles while its owner is $owner",
    ({ computer }) => {
      expect(dispatch("epic.getArtifactTitles", POOL_PLAN, computer)).toEqual({
        kind: "dispatch",
        entry: poolEntry,
      });
      expect(servingHostId("epic.getArtifactTitles", computer)).toBe(
        POOL_HOST_ID,
      );
      expect(
        dispatch(
          "epic.getArtifactTitles",
          NO_POOL_HOST_RPC_TIER_PLAN,
          computer,
        ),
      ).toMatchObject({ kind: "refuse", code: "E_HOST_UNSUPPORTED" });
    },
  );

  it("asks the person's own computer for artifact titles, with a pool or without", () => {
    for (const plan of [POOL_PLAN, NO_POOL_HOST_RPC_TIER_PLAN]) {
      expect(
        dispatch("epic.getArtifactTitles", plan, ownedRemoteEntry),
      ).toEqual({ kind: "dispatch", entry: ownedRemoteEntry });
    }
    expect(servingHostId("epic.getArtifactTitles", ownedRemoteEntry)).toBe(
      ownedRemoteEntry.hostId,
    );
  });

  it("still asks a computer whose owner is not known yet for another account-wide method", () => {
    for (const plan of [POOL_PLAN, NO_POOL_HOST_RPC_TIER_PLAN]) {
      expect(dispatch("epic.getChatTitle", plan, personalRemoteEntry)).toEqual({
        kind: "dispatch",
        entry: personalRemoteEntry,
      });
    }
    expect(servingHostId("epic.getChatTitle", personalRemoteEntry)).toBe(
      personalRemoteEntry.hostId,
    );
  });
});

describe("settleProcessHostRpcTierPlan", () => {
  it("is decided by the first call; a later call with a different pool gets the first plan", async () => {
    vi.resetModules();
    const routing = await import("../host-rpc-routing");
    expect(routing.readProcessHostRpcTierPlan().pool).toBeNull();
    const first = routing.settleProcessHostRpcTierPlan(null);
    expect(first.pool).toBeNull();
    const second = routing.settleProcessHostRpcTierPlan(poolEntry);
    expect(second).toBe(first);
    expect(routing.readProcessHostRpcTierPlan()).toBe(first);
  });

  it("keeps a first plan that carries the pool", async () => {
    vi.resetModules();
    const routing = await import("../host-rpc-routing");
    const first = routing.settleProcessHostRpcTierPlan(poolEntry);
    expect(first.pool?.hostId).toBe(POOL_HOST_ID);
    expect(routing.settleProcessHostRpcTierPlan(null)).toBe(first);
  });
});

describe("isMachineHostDirectoryEntry", () => {
  it("is a local or remote host that is not a sandbox, and never the pool", () => {
    expect(isMachineHostDirectoryEntry(localEntry)).toBe(true);
    expect(isMachineHostDirectoryEntry(personalRemoteEntry)).toBe(true);
    expect(isMachineHostDirectoryEntry(personalSandboxEntry)).toBe(false);
    expect(isMachineHostDirectoryEntry(teamSandboxEntry)).toBe(false);
    expect(isMachineHostDirectoryEntry(poolEntry)).toBe(false);
  });
});

describe.each(["epic.listCloudChats", "epic.retryMigration"] as const)(
  "%s addressed to a peer",
  (method) => {
    const dispatch = (
      route: HostRpcRoute,
      target: HostDirectoryEntry,
      targetMethods: ReadonlySet<string> | null,
      plan: typeof POOL_PLAN,
    ) =>
      decideHostRpcDispatch(
        method,
        route,
        target,
        targetMethods,
        plan,
        null,
        NO_SERVING_PEER_DECISION,
        null,
      );

    it("goes to a computer target exactly as target-host did, stale manifest or none, with or without a pool", () => {
      for (const plan of [POOL_PLAN, NO_POOL_HOST_RPC_TIER_PLAN]) {
        for (const target of [localEntry, personalRemoteEntry]) {
          for (const targetMethods of [
            null,
            new Set<string>(),
            new Set([method]),
          ]) {
            expect(
              dispatch(
                HOST_UNARY_RPC_ROUTES[method],
                target,
                targetMethods,
                plan,
              ),
            ).toEqual(dispatch("target-host", target, targetMethods, plan));
          }
        }
      }
    });

    it("dispatches to an explicitly addressed pool only when its manifest allows the method", () => {
      expect(
        dispatch(
          HOST_UNARY_RPC_ROUTES[method],
          poolEntry,
          new Set([method]),
          POOL_PLAN,
        ),
      ).toEqual({ kind: "dispatch", entry: poolEntry });
      expect(
        dispatch(
          HOST_UNARY_RPC_ROUTES[method],
          poolEntry,
          new Set(),
          POOL_PLAN,
        ),
      ).toMatchObject({ kind: "refuse", code: "E_HOST_UNSUPPORTED" });
    });
  },
);
