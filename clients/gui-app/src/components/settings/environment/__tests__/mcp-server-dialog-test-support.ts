import "../../../../../__tests__/test-browser-apis";
import { cleanup } from "@testing-library/react";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, vi } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { mockRemoteHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { EnvironmentSecretV12 } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import type { HostRpcRegistry } from "@/lib/host";
import {
  negotiateMethods,
  reachableHost,
  teamEnvironments,
} from "./mcp-skills-test-support";
import {
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  requireViewingHostClient,
  resetTeamPageHarness,
  TEAM_TEST_VIEWER,
  windowHostScopeMock,
} from "./team-configuration-test-support";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => TEAM_TEST_VIEWER,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) => {
    if (hostId === null) return null;
    return hostId === mockRemoteHostEntry.hostId
      ? requireViewingHostClient()
      : requireTeamHostClient();
  },
}));

vi.mock(
  "@/components/settings/host-scope/use-host-scope",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/host-scope/use-host-scope")
    >()),
    usePersonalHostScope: () => windowHostScopeMock(),
  }),
);

const mutationCacheUnsubscribers: Array<() => void> = [];
const consoleSpyRestorers: Array<() => void> = [];

interface MutationObserverReference {
  readonly options: unknown;
}

function captureMutationObservers(
  queryClient: QueryClient,
): MutationObserverReference[] {
  const observers: MutationObserverReference[] = [];
  const unsubscribe = queryClient.getMutationCache().subscribe((event) => {
    if (event.type === "observerAdded") observers.push(event.observer);
  });
  mutationCacheUnsubscribers.push(unsubscribe);
  return observers;
}

function captureConsoleOutput(): unknown[][] {
  const output: unknown[][] = [];
  const debug = vi.spyOn(console, "debug").mockImplementation((...values) => {
    output.push(values);
  });
  const info = vi.spyOn(console, "info").mockImplementation((...values) => {
    output.push(values);
  });
  const log = vi.spyOn(console, "log").mockImplementation((...values) => {
    output.push(values);
  });
  const warn = vi.spyOn(console, "warn").mockImplementation((...values) => {
    output.push(values);
  });
  const error = vi.spyOn(console, "error").mockImplementation((...values) => {
    output.push(values);
  });
  consoleSpyRestorers.push(
    () => debug.mockRestore(),
    () => info.mockRestore(),
    () => log.mockRestore(),
    () => warn.mockRestore(),
    () => error.mockRestore(),
  );
  return output;
}

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  for (const unsubscribe of mutationCacheUnsubscribers.splice(0)) unsubscribe();
  for (const restore of consoleSpyRestorers.splice(0)) restore();
});

const PUT_1_1 = { major: 1, minor: 1 };

function negotiate(put: { major: number; minor: number }): void {
  negotiateMethods({
    "environment.configuration.mcpServers.list": { major: 1, minor: 0 },
    "environment.configuration.mcpServers.put": put,
    "environment.configuration.mcpServers.delete": { major: 1, minor: 0 },
    "environment.secrets.list": { major: 1, minor: 1 },
  });
}

function secret(
  secretId: string,
  overrides: Partial<EnvironmentSecretV12>,
): EnvironmentSecretV12 {
  return {
    ...RETIRED_SECRET_ROW_FIELDS,
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    secretId,
    name: secretId,
    kind: "api_key",
    protocol: null,
    destinations: ["api.acme.test:443"],
    currentVersionId: "v1",
    revoked: false,
    updatedAt: 1,
    variables: [],
    ...overrides,
  };
}

function handlers(options: {
  readonly servers: readonly EnvironmentMcpServerDeclaration[];
  readonly secrets: readonly EnvironmentSecretV12[];
  readonly answer: {
    readonly outcome: "saved" | "forbidden" | "refused";
    readonly reason: string | null;
  };
}): MockHandlerMap<HostRpcRegistry> {
  return {
    "environment.configuration.mcpServers.list": () => ({
      servers: [...options.servers],
    }),
    "environment.configuration.mcpServers.put": () => ({
      ...options.answer,
      serverId: null,
    }),
    "environment.secrets.list": () => ({
      secrets: options.secrets.filter((row) => !row.revoked),
      removed: [],
    }),
    "environment.host.list": () => ({ hosts: [reachableHost] }),
    "environment.list": () => teamEnvironments,
    "providers.list": () => ({ providers: [], native: null }),
  };
}

const FAKE_TEAM_MCP_PAT = "synthetic-team-mcp-pat";

function containsTeamPat(value: unknown): boolean {
  const seen = new WeakSet<object>();
  function contains(current: unknown): boolean {
    if (typeof current === "string") return current.includes(FAKE_TEAM_MCP_PAT);
    if (
      (typeof current !== "object" && typeof current !== "function") ||
      current === null
    ) {
      return false;
    }
    if (seen.has(current)) return false;
    seen.add(current);
    if (
      current instanceof Error &&
      (current.message.includes(FAKE_TEAM_MCP_PAT) || contains(current.cause))
    ) {
      return true;
    }
    return Object.values(current).some(contains);
  }
  return contains(value);
}

function mutationCacheContainsTeamPat(
  queryClient: QueryClient,
  observers: readonly MutationObserverReference[],
): boolean {
  return (
    queryClient
      .getMutationCache()
      .getAll()
      .some((mutation) =>
        containsTeamPat({
          variables: mutation.state.variables,
          context: mutation.state.context,
          data: mutation.state.data,
          error: mutation.state.error,
          meta: mutation.options.meta,
        }),
      ) || observers.some((observer) => containsTeamPat(observer.options))
  );
}

export {
  captureMutationObservers,
  captureConsoleOutput,
  PUT_1_1,
  negotiate,
  secret,
  handlers,
  FAKE_TEAM_MCP_PAT,
  containsTeamPat,
  mutationCacheContainsTeamPat,
};
