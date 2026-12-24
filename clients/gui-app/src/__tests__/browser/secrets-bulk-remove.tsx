import { useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, domAnimation } from "motion/react";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import {
  createFakeEnvironmentCloudTransport,
  jsonEnvironmentAnswer,
} from "../../../__tests__/create-fake-runner-host";
import { SettingsSurface } from "@/components/settings/settings-surface";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * Settings > Secrets for Personal, the real `SettingsSurface` over fake server
 * answers. Query parameters: `count`, how many keys there are (default
 * 60), and `theme=dark|light` (default dark). A bulk Remove takes the keys it
 * names off the list.
 */
const PARAMS = new URLSearchParams(window.location.search);
const COUNT = Number(PARAMS.get("count") ?? "60");
useSettingsStore.setState({
  theme: PARAMS.get("theme") === "light" ? "light" : "dark",
});

const USER = createAuthenticatedUserFixture(undefined);
const PERSONAL: EnvironmentDescriptorV11 = {
  environmentId: "env-a",
  ownerKind: "user",
  ownerId: USER.user.id,
  roomId: "room-a",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 0,
  providerHandle: null,
};
const SECRETS_PATH = `/api/v3/environments/${PERSONAL.environmentId}/secrets`;
const SAVED_AT = Date.UTC(2026, 9, 24, 9, 30);

function idOf(group: string, index: number): string {
  return `${group}0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

let rows = Array.from({ length: COUNT }, (_, index) => ({
  id: idOf("3", index),
  name: `SERVICE_KEY_${String(index + 1).padStart(2, "0")}`,
  kind: "api_key",
  protocol: "https",
  hosts: [],
  port: null,
  connector: null,
  identity: null,
  database: null,
  variables: [],
  sandboxesByDefault: true,
  plaintextConsent: false,
  currentVersionId: idOf("4", index),
  heldBy: [],
  defaultGrantedBy: null,
  createdAt: SAVED_AT,
  updatedAt: SAVED_AT,
  accessMode: "environment",
  destinationPatterns: [],
  accessRevision: 1,
}));

function namedIn(body: unknown): readonly string[] {
  return rows
    .map(({ id }) => id)
    .filter((id) => JSON.stringify(body).includes(id));
}

function onRequest(
  request: EnvironmentTransportRequest,
): EnvironmentTransportAnswer | null {
  const { pathname } = new URL(request.url);
  if (request.method === "POST" && pathname === `${SECRETS_PATH}/remove`) {
    const removed = namedIn(request.body);
    rows = rows.filter(({ id }) => !removed.includes(id));
    return jsonEnvironmentAnswer({
      results: removed.map((secretId) => ({ secretId, outcome: "revoked" })),
    });
  }
  if (request.method !== "GET") return null;
  if (pathname === `${SECRETS_PATH}/capabilities`) {
    return jsonEnvironmentAnswer({
      environmentSecretsWrite: true,
      environmentSecretsEnabled: true,
      networkPolicy: null,
      bulkRemove: { max: 100 },
    });
  }
  return pathname === SECRETS_PATH
    ? jsonEnvironmentAnswer({ secrets: rows, removed: [] })
    : null;
}

const queryClient = createPageQueryClient();

class FixtureRunner extends MockRunnerHost {
  override readonly environmentTransport = createFakeEnvironmentCloudTransport({
    environments: () => [PERSONAL],
    onRequest,
  });
  override listEnvironments(
    _token: string,
  ): Promise<EnvironmentDirectoryResult> {
    return Promise.resolve({ kind: "ok", list: { environments: [PERSONAL] } });
  }
  override validateAuthTokenIdentity(
    _token: string,
  ): Promise<AuthIdentityValidationResult> {
    return Promise.resolve({ kind: "valid", user: USER });
  }
}

const runner = new FixtureRunner({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: null,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const session = runner.tokenStore.signIn(
  { token: "fixture-token", refreshToken: "fixture-refresh" },
  credentialsIdentityFromAuthenticatedUser(USER),
);
useAuthStore.getState().setSignedIn(
  {
    userId: USER.user.id,
    userName: "Fixture",
    email: "fixture@example.invalid",
  },
  { userId: USER.user.id, username: "Fixture" },
  [],
);
useSettingsEnvironmentPickStore.setState({
  pick: { kind: "personal" },
});

const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => "fixture-request",
    handlers: {},
  });

export function Fixture(): ReactNode {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let active = true;
    void session.then(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, []);
  if (!ready) return null;
  return (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runner}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={null}
        >
          <LazyMotion features={domAnimation}>
            <TooltipProvider>
              <div className="flex h-safe-dvh bg-background text-foreground">
                <SettingsSurface lastPath={null} />
              </div>
            </TooltipProvider>
          </LazyMotion>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
}

const rootRoute = createRootRoute({ component: Fixture });
const router = createRouter({
  routeTree: rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "$",
      component: () => null,
    }),
  ]),
  history: createMemoryHistory({ initialEntries: ["/settings/secrets"] }),
});

const root = document.getElementById("root");
if (root === null) throw new Error("fixture root missing");
createRoot(root).render(<RouterProvider router={router} />);
