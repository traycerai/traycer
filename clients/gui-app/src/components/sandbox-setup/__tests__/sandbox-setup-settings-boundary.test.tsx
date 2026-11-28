import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import { sandboxSetupQueryKeys } from "@/lib/query-keys/sandbox-setup-query-keys";
import { SandboxSetupSettingsSection } from "../sandbox-setup-settings";

const state = vi.hoisted(() => ({
  auth: null as unknown,
  accountResponses: new Map<string, { readonly status: number; readonly body: unknown }>(),
  offline: false,
  accountCalls: [] as string[],
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: state.auth }),
}));

vi.mock("@/stores/auth/auth-store", () => ({
  useAuthStore: Object.assign(
    (selector: (value: { contextMetadata: { userId: string }; status: string }) => unknown) =>
      selector({ contextMetadata: { userId: "setup-user" }, status: "signed-in" }),
    {
      getState: () => ({ contextMetadata: { userId: "setup-user" }, status: "signed-in" }),
      subscribe: () => () => undefined,
    },
  ),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/host/use-host-query", () => ({
  useHostMutation: () => ({ mutateAsync: async () => null }),
}));

const environmentId = "setup-environment";
const versionId = "11111111-1111-4111-8111-111111111111";
const settings = {
  setup: { enabled: true, turnOnCount: 4 },
  canEdit: true,
  waiting: [
    {
      versionId,
      author: { userId: "22222222-2222-4222-8222-222222222222", displayName: "Owner" },
      repositories: [{ owner: "org", repo: "private-project" }],
      sentAt: "2026-11-28T00:00:00.000Z",
    },
  ],
  approved: null,
  running: null,
  history: [],
};

function makeCloud(): EnvironmentCloud {
  return {
    authnBaseUrl: "https://auth.example.test",
    bearer: { kind: "cloud", getBearerToken: () => "sandbox-setup-test-token" },
    onOriginSignIn: () => true,
    transport: async (request) => {
      const operation = new URL(request.url).pathname.split("/").at(-1) ?? "";
      state.accountCalls.push(operation);
      if (state.offline) throw new Error("network disconnected");
      const response = state.accountResponses.get(operation) ?? null;
      const windowsTarget =
        typeof request.body === "object" &&
        request.body !== null &&
        "os" in request.body &&
        request.body.os === "windows";
      const missingWindowsRoute = operation === "settings" && windowsTarget && response === null;
      const body =
        operation === "settings" && response === null
          ? missingWindowsRoute
            ? {
                statusCode: 404,
                error: "Not Found",
                message: "Route POST:/api/v3/sandbox-setup/settings not found",
              }
            : settings
          : response?.body ?? { code: "setup_version_unavailable", privateDetail: "private setup script" };
      return {
        status:
          operation === "version" && response === null
            ? 404
            : missingWindowsRoute
              ? 404
              : response?.status ?? 200,
        text: JSON.stringify(body),
      };
    },
  };
}

function makeAuth(cloud: EnvironmentCloud) {
  return {
    environmentCloud: () => cloud,
    listSandboxSetupBuilds: async () => ({
      kind: "ok" as const,
      value: { builds: [] },
    }),
    rebuildSandboxSetup: async () => ({ kind: "route-missing" as const }),
    selectSandboxSetupBuild: async () => ({ kind: "route-missing" as const }),
  };
}

function queryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: Number.POSITIVE_INFINITY } },
  });
}

function renderSettings(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <SandboxSetupSettingsSection
        environmentId={environmentId}
        payerName="You"
        onNewTask={{ linux: null, windows: null }}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.accountResponses.clear();
  state.offline = false;
  state.accountCalls.length = 0;
  state.auth = makeAuth(makeCloud());
});

afterEach(() => cleanup());

describe("sandbox setup Settings boundary", () => {
  it("hides an uncoded old Settings route 404", async () => {
    state.accountResponses.set("settings", {
      status: 404,
      body: {
        statusCode: 404,
        error: "Not Found",
        message: "Route POST:/api/v3/sandbox-setup/settings not found",
      },
    });
    const client = queryClient();
    renderSettings(client);

    await client.refetchQueries({
      queryKey: sandboxSetupQueryKeys.environment("setup-user", environmentId),
      type: "active",
    });

    expect(screen.queryByRole("heading", { name: "Setup" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["500", { status: 500, body: { statusCode: 500 } }],
    ["offline", null],
  ] as const)("shows a Settings service error for %s", async (_label, response) => {
    if (response !== null) state.accountResponses.set("settings", response);
    state.offline = response === null;
    renderSettings(queryClient());

    expect(await screen.findByText("Could not load setup.")).toBeTruthy();
  });

  it("keeps an uncoded Settings route 404 hidden when a disabled setup has a cached build error", async () => {
    const auth = makeAuth(makeCloud());
    state.auth = auth;
    const client = queryClient();
    const settingsDisabled = { ...settings, setup: { enabled: false, turnOnCount: 4 } };
    for (const os of ["linux", "windows"] as const) {
      client.setQueryData(
        sandboxSetupQueryKeys.settings(auth, "setup-user", { environmentId, os }),
        settingsDisabled,
      );
    }
    await expect(
      client.fetchQuery({
        queryKey: sandboxSetupQueryKeys.builds(auth, "setup-user", environmentId),
        queryFn: async () => {
          throw new Error("cached build request failure");
        },
      }),
    ).rejects.toThrow("cached build request failure");

    renderSettings(client);

    expect(screen.queryByRole("heading", { name: "Setup" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a coded version 404 private in the Review dialog", async () => {
    state.accountResponses.set("version", {
      status: 404,
      body: {
        code: "setup_version_unavailable",
        privateDetail: "private setup script",
      },
    });
    const client = queryClient();
    renderSettings(client);
    fireEvent.click(await screen.findByRole("button", { name: "Review" }));

    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.queryByText("private setup script")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
