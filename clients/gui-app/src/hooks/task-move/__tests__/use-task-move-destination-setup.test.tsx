import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook } from "@testing-library/react";
import type { SandboxSecretComputerRelease } from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  environmentState: "ready" as
    | "ready"
    | "loading"
    | "error"
    | "missing"
    | "viewer",
  ownership: "not-team" as "not-team" | "team",
  secretsState: "loading" as "loading" | "error" | "ok",
  secretRows: [] as ReadonlyArray<{
    readonly name: string;
    readonly variables: ReadonlyArray<string>;
    readonly revoked: boolean;
    readonly state: "active" | "removed";
    readonly kind: string;
    readonly computerRelease?: SandboxSecretComputerRelease;
  }>,
  capabilitiesState: "ok" as "loading" | "error" | "ok" | "signed-out",
  computersGetSecrets: false,
  servicesState: "loading" as "loading" | "error" | "denied" | "ok",
  serverState: "loading" as "loading" | "error" | "ok",
  refetchServices: vi.fn(),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatViewerId: () => "user-me",
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => {
    let data:
      | {
          readonly environments: ReadonlyArray<{
            readonly environmentId: string;
            readonly ownerKind: "organization" | "user";
            readonly kind: "team" | "personal";
            readonly effectiveRole: "viewer" | "admin" | "owner";
            readonly label: string;
          }>;
        }
      | undefined;
    if (
      harness.environmentState === "ready" ||
      harness.environmentState === "viewer"
    ) {
      data = {
        environments: [
          {
            environmentId: "env-acme",
            ownerKind: "organization",
            kind: "team",
            effectiveRole:
              harness.environmentState === "viewer" ? "viewer" : "admin",
            label: "Acme",
          },
          {
            environmentId: "user-me",
            ownerKind: "user",
            kind: "personal",
            effectiveRole: "owner",
            label: "Personal",
          },
        ],
      };
    } else if (harness.environmentState === "missing") {
      data = { environments: [] };
    }
    return {
      isPending: harness.environmentState === "loading",
      isError: harness.environmentState === "error",
      data,
    };
  },
}));
vi.mock("@/hooks/environment/use-window-host-is-team-computer", () => ({
  useWindowHostOwnership: () => harness.ownership,
}));
vi.mock("@/hooks/environment/use-environment-secrets-calls", () => ({
  useSecretsRead: () => ({
    data:
      harness.secretsState === "ok"
        ? { secrets: harness.secretRows }
        : undefined,
    isError: harness.secretsState === "error",
  }),
}));
vi.mock(
  "@/hooks/environment/team/use-environment-secret-access",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/team/use-environment-secret-access")
    >()),
    useSecretsCapabilitiesOf: () => ({
      canAsk: harness.capabilitiesState !== "signed-out",
      query: {
        data:
          harness.capabilitiesState === "ok"
            ? {
                answer: {
                  environmentSecretsReachComputers: harness.computersGetSecrets,
                },
              }
            : undefined,
        isError: harness.capabilitiesState === "error",
      },
    }),
  }),
);
vi.mock("@/hooks/environment/use-connector-services", () => ({
  useConnectorServices: () => ({
    data: harness.servicesState === "ok" ? { connectors: [] } : undefined,
    isError: harness.servicesState === "error",
    accessRefused: harness.servicesState === "denied",
    refetch: harness.refetchServices,
  }),
}));
vi.mock("@/hooks/environment/use-environment-cloud", () => ({
  environmentCloudQuery: () => ({ queryKey: ["environment-cloud"] }),
  useEnvironmentCloudOwnRead: () => ({
    data: harness.serverState === "ok" ? [] : undefined,
    isError: harness.serverState === "error",
  }),
}));
vi.mock(
  "@traycer-clients/shared/environment/configuration-settings",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/environment/configuration-settings")
    >()),
    listConfigurationMcpServers: () => Promise.resolve({ servers: [] }),
  }),
);

const { useTaskMoveDestinationSetup } =
  await import("../use-task-move-destination-setup");

function wrapper(props: { readonly children: ReactNode }): ReactNode {
  return (
    <QueryClientProvider client={new QueryClient()}>
      {props.children}
    </QueryClientProvider>
  );
}
function readSetup(enabled: boolean, destinationKind: "team" | "personal") {
  const environmentId = destinationKind === "team" ? "env-acme" : "user-me";
  return renderHook(
    () =>
      useTaskMoveDestinationSetup({ environmentId, destinationKind, enabled }),
    { wrapper },
  );
}

beforeEach(() => {
  harness.environmentState = "ready";
  harness.ownership = "not-team";
  harness.secretsState = "loading";
  harness.secretRows = [];
  harness.capabilitiesState = "ok";
  harness.computersGetSecrets = false;
  harness.servicesState = "loading";
  harness.serverState = "loading";
  harness.refetchServices.mockReset();
});
afterEach(cleanup);

describe("useTaskMoveDestinationSetup", () => {
  it("keeps connector service and custom-server failures independent", () => {
    harness.servicesState = "error";
    harness.serverState = "ok";
    const { result } = readSetup(true, "team");
    expect(result.current.connectors).toEqual({
      services: { status: "unavailable" },
      servers: { status: "ok", servers: [] },
    });
    cleanup();
    harness.servicesState = "ok";
    harness.serverState = "error";
    const second = readSetup(true, "team");
    expect(second.result.current.connectors).toEqual({
      services: { status: "ok", services: [] },
      servers: { status: "unavailable" },
    });
  });

  it("reports loading, unauthorized and unavailable states from the environment list", () => {
    harness.environmentState = "loading";
    expect(readSetup(true, "team").result.current.secrets.status).toBe(
      "loading",
    );
    cleanup();
    harness.environmentState = "missing";
    const missing = readSetup(true, "team").result.current;
    expect(missing.secrets.status).toBe("unauthorized");
    expect(missing.connectors.services.status).toBe("unauthorized");
    cleanup();
    harness.environmentState = "error";
    const failed = readSetup(true, "team").result.current;
    expect(failed.secrets.status).toBe("unavailable");
    expect(failed.connectors.servers.status).toBe("unavailable");
  });

  it("lists allowed secret names and excludes sign-in credentials and removed entries", () => {
    harness.secretsState = "ok";
    harness.secretRows = [
      {
        name: "VISIBLE",
        variables: ["VARIABLE"],
        revoked: false,
        state: "active",
        kind: "user",
      },
      {
        name: "HARNESS_TOKEN",
        variables: [],
        revoked: false,
        state: "active",
        kind: "harness",
      },
      {
        name: "MCP_TOKEN",
        variables: [],
        revoked: false,
        state: "active",
        kind: "mcp_credential",
      },
      {
        name: "REMOVED",
        variables: [],
        revoked: false,
        state: "removed",
        kind: "user",
      },
    ];
    expect(readSetup(true, "team").result.current.secrets).toEqual({
      status: "ok",
      names: new Set(["VISIBLE", "VARIABLE"]),
      onComputers: "none",
    });
  });

  it("reads what computers get from the list, and keeps another secret's variable from them", () => {
    harness.secretsState = "ok";
    harness.computersGetSecrets = true;
    const row = { revoked: false, state: "active", kind: "user" } as const;
    harness.secretRows = [
      {
        ...row,
        name: "READY",
        variables: ["READY", "ALIAS"],
        computerRelease: "released",
      },
      {
        ...row,
        name: "ORDERS_DB",
        variables: ["PGHOST"],
        computerRelease: "login_in_parts",
      },
      { ...row, name: "GITHUB_TOKEN", variables: ["GH_TOKEN"] },
    ];
    expect(readSetup(true, "team").result.current.secrets).toEqual({
      status: "ok",
      names: new Set([
        "READY",
        "ALIAS",
        "ORDERS_DB",
        "PGHOST",
        "GITHUB_TOKEN",
        "GH_TOKEN",
      ]),
      onComputers: new Map([
        ["READY", "released"],
        ["ALIAS", "withheld"],
        ["PGHOST", "login_in_parts"],
        ["ORDERS_DB", "login_in_parts"],
      ]),
    });
  });

  it.each([
    { state: "loading", onComputers: "loading" },
    { state: "error", onComputers: "none" },
    { state: "signed-out", onComputers: "none" },
  ] as const)(
    "says $onComputers for computers while the server's answer about them is $state",
    ({ state, onComputers }) => {
      harness.secretsState = "ok";
      harness.capabilitiesState = state;
      expect(readSetup(true, "team").result.current.secrets).toEqual({
        status: "ok",
        names: new Set(),
        onComputers,
      });
    },
  );

  it("returns destination edit access and transport read-only independently", () => {
    harness.environmentState = "viewer";
    expect(readSetup(true, "team").result.current.access).toEqual({
      canEdit: false,
      transportReadOnly: false,
    });
    cleanup();
    harness.environmentState = "ready";
    harness.ownership = "team";
    const { result } = readSetup(true, "personal");
    expect(result.current.access).toEqual({
      canEdit: false,
      transportReadOnly: true,
    });
  });

  it("returns unavailable secret status independently from authorized connector reads", () => {
    harness.secretsState = "error";
    harness.servicesState = "ok";
    harness.serverState = "ok";
    const { result } = readSetup(true, "team");
    expect(result.current.secrets.status).toBe("unavailable");
    expect(result.current.connectors).toEqual({
      services: { status: "ok", services: [] },
      servers: { status: "ok", servers: [] },
    });
  });
});
