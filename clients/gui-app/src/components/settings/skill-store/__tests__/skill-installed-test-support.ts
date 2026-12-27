import { QueryClient } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { ProviderNativeAccountSelector } from "@traycer/protocol/host/provider-native-schemas";
import type {
  ProviderCliState,
  ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import { providerState } from "@/components/providers/__tests__/profile-pin-fixtures";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type {
  HostScope,
  HostScopeSelection,
} from "@/components/settings/host-scope/use-host-scope";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";

/** The computers the app knows, the first of them the one that serves it. */
export const computers: {
  list: { host: HostScopeOption; scope: Partial<HostScope> }[];
} = { list: [] };

/** Stands in for `useHostScopeFor`: a test file that lists computers mocks the hook with it. */
export function useHostScopeForComputers(
  selection: HostScopeSelection,
): HostScope {
  const { list } = computers;
  const shown =
    list.find(({ host }) => host.hostId === selection.scopedHostId) ??
    list.at(0);
  return hostScopeFixture({
    hosts: list.map(({ host }) => host),
    host: shown?.host ?? null,
    setHostId: selection.setScopedHostId,
    // As the app's own: the pick is dropped, and the first computer shows.
    returnToActive: () => selection.setScopedHostId(null),
    ...shown?.scope,
  });
}

/** What a provider reads, by its folders; how that fails; or that the computer can't tell where it would read. */
export type Folders = Partial<
  Record<ProviderId, readonly string[] | Error | "unsupported_scope">
>;

export const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

export function on(
  providerId: ProviderId,
  profiles: ProviderCliState["profiles"],
): ProviderCliState {
  const state = providerState({
    providerId,
    authStatus: "authenticated",
    profiles,
  });
  return {
    ...state,
    nativeCapabilities: {
      ...state.nativeCapabilities,
      skills: {
        actionScopes: {
          list: ["global"],
          add: [],
          create: [],
          import: [],
          remove: [],
        },
      },
    },
  };
}

/**
 * A computer whose providers list the skill folders in `folders`, or fail to.
 * A path's last part is the skill's name.
 */
export function computer(
  hostId: string,
  name: string,
  input: {
    /** Or what gives them, each time the computer is asked. */
    readonly providers:
      | readonly ProviderCliState[]
      | (() => readonly ProviderCliState[]);
    readonly foldersOf: (
      account: ProviderNativeAccountSelector | null,
      providerId: ProviderId,
    ) => Folders | Promise<Folders>;
  },
): MockHostMessenger<HostRpcRegistry> {
  const entry: HostDirectoryEntry = { ...mockLocalHostEntry, hostId };
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "req-installed",
    handlers: {
      "providers.list": async ({ native }) => {
        if (native === null) {
          const { providers } = input;
          return {
            providers: [
              ...(typeof providers === "function" ? providers() : providers),
            ],
            native,
          };
        }
        if (native.kind !== "skills") throw new Error("asked for no skills");
        const folders = await input.foldersOf(
          native.account ?? null,
          native.providerId,
        );
        const paths = folders[native.providerId] ?? [];
        if (paths instanceof Error) throw paths;
        if (paths === "unsupported_scope")
          return {
            providers: [],
            native: { ok: false, code: paths, detail: null },
          };
        return {
          providers: [],
          native: {
            ok: true,
            kind: "skills",
            skills: paths.map((path) => ({
              name: path.split(/[\\/]/).at(-1) ?? path,
              description: null,
              path,
              source: "provider",
            })),
          },
        };
      },
    },
  });
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (id) => (id === hostId ? entry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  computers.list.push({
    host: hostScopeOptionFixture({
      hostId,
      name,
      isLocalMachine: computers.list.length === 0,
      isActive: computers.list.length === 0,
    }),
    scope: { client: spine.createRequester(entry) },
  });
  return messenger;
}

export const HOME = "/Users/ada";
export const SHARED_FOLDER = `${HOME}/.agents/skills`;

/** Claude Code and Codex share one folder and have one each of their own, and Cursor has none. */
export function laptop(): MockHostMessenger<HostRpcRegistry> {
  return computer("laptop", "Laptop", {
    providers: [on("claude-code", []), on("codex", []), on("cursor", [])],
    foldersOf: () => ({
      "claude-code": [
        `${SHARED_FOLDER}/release-notes`,
        `${HOME}/.claude/skills/changelog`,
        "/srv/traycer/.skill-views/env-1/claude-code/skills/team-skill",
      ],
      codex: [`${SHARED_FOLDER}/release-notes`, `${HOME}/.codex/skills/deploy`],
    }),
  });
}
