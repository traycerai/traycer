import type { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { GuiAgentModelOption } from "@traycer/protocol/host/agent/gui/unary-schemas";
import { ALL_PERMISSION_MODES } from "@traycer/protocol/persistence/epic/foundation";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { createAppQueryClient } from "@/lib/query-client";

export function routingModel(
  slug: string,
  label: string,
  efforts: readonly string[],
  defaultReasoningEffort: string | null,
): GuiAgentModelOption {
  return {
    harnessId: "claude",
    slug,
    label,
    description: null,
    contextWindow: null,
    maxOutputTokens: null,
    defaultReasoningEffort,
    supportedReasoningEfforts: efforts.map((id) => ({
      id,
      label: id,
      description: null,
    })),
    defaultServiceTier: null,
    supportedServiceTiers: [],
    metadata: {},
  };
}

export const ROUTING_MODELS: readonly GuiAgentModelOption[] = [
  routingModel("default", "Default", [], null),
  routingModel("sonnet", "Sonnet", ["low", "high"], "low"),
  // What only a later account has arrives merged into the same list.
  routingModel("opus-max", "Opus Max", ["high", "max"], "max"),
  routingModel("opus", "Opus", ["low", "high"], "high"),
  routingModel("haiku", "Haiku", ["low", "medium", "high"], "medium"),
];

interface RoutingTestComputer {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly calls: string[];
  accountsPending: number;
  /** The account the walk answers with, as the computer names it. */
  walkAccount: string | null;
  /** Providers whose local sign-in's list fails. */
  readonly unreadable: Set<string>;
}

/**
 * A computer that lists Claude and Codex and answers the merged model read, for
 * a test that drives the real picker. The caller binds `client` for the app's
 * host runtime and clears `queryClients` afterwards.
 */
export function routingComputer(input: {
  readonly merges: boolean;
  readonly accountsPending: number;
}): RoutingTestComputer {
  const queryClient = createAppQueryClient();
  const calls: string[] = [];
  const state = {
    accountsPending: input.accountsPending,
    walkAccount: null as string | null,
    unreadable: new Set<string>(),
  };
  let requestCounter = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) =>
      hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => {
        requestCounter += 1;
        return `req-${String(requestCounter)}`;
      },
      handlers: {
        "agent.gui.listHarnesses": () => ({
          harnesses: (["claude", "codex"] as const).map((id) => ({
            id,
            label: id === "claude" ? "Claude" : "Codex",
            enabled: true,
            available: true,
            error: null,
            modes: ["gui" as const],
            requiresApiKey: false,
            supportedPermissionModes: [...ALL_PERMISSION_MODES],
            nativeAutoJudge: false,
            availabilityPending: false,
          })),
        }),
        "agent.gui.listProviderModels": (params) => {
          calls.push("listProviderModels");
          return {
            harnessId: params.harnessId,
            models: [...ROUTING_MODELS],
            accountsPending: state.accountsPending,
            error: null,
          };
        },
        "agent.gui.listModels": (params) => {
          calls.push("listModels");
          if (state.unreadable.has(params.harnessId))
            throw new Error("Couldn't list models.");
          return { harnessId: params.harnessId, models: [...ROUTING_MODELS] };
        },
        "providers.fallbackPolicy.previewTierGroups": (params) => {
          calls.push("previewTierGroups");
          return {
            candidates: params.groups.flatMap((group) =>
              group.candidates.map((candidate, candidateIndex) => ({
                groupId: group.id,
                candidateIndex,
                harnessId: candidate.harnessId,
                modelFamily: candidate.modelFamily,
                reasoningEffort: candidate.reasoningEffort,
                resolvedModel: candidate.modelFamily,
                profileId: null,
                skipReason: null,
                skipLabel: null,
                warnings: [],
                matches: [
                  {
                    model: candidate.modelFamily,
                    profileId: state.walkAccount,
                    skipReason: null,
                    skipLabel: null,
                  },
                ],
              })),
            ),
          };
        },
        "agent.gui.listCommands": (params) => {
          calls.push("listCommands");
          return { harnessId: params.harnessId, commands: [] };
        },
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "providers.fallbackPolicy.previewTierGroups": { major: 1, minor: 1 },
    ...(input.merges
      ? { "agent.gui.listProviderModels": { major: 1, minor: 0 } }
      : { "agent.gui.listModels": { major: 1, minor: 0 } }),
  });
  const client = spine.createRequester(mockLocalHostEntry);
  return Object.assign(state, { client, calls, queryClient });
}
