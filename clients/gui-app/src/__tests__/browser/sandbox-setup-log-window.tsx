import { useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { SandboxSetupBuildCalls } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { SandboxSetupLogDialog } from "@/components/sandbox-setup/sandbox-setup-log-dialog";
import { Button } from "@/components/ui/button";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

const user = createAuthenticatedUserFixture(undefined);
const token = "fixture-token";
let rejectedMiddlePage = false;
let rejectFreshTail = false;
let newestPiece = 17;
document.addEventListener(
  "fixture:append-build-log-piece",
  () => {
    newestPiece += 1;
    rejectFreshTail = true;
  },
  { once: true },
);

class FixtureRunnerHost extends MockRunnerHost {
  override readSandboxSetupBuildLog: SandboxSetupBuildCalls["readSandboxSetupBuildLog"] =
    (_bearer, _environment, _build, before) => {
      if (before === null && rejectFreshTail) {
        rejectFreshTail = false;
        return Promise.resolve({ kind: "unavailable" });
      }
      const newest = before === null ? newestPiece : Number(before) - 1;
      if (newest === 11 && !rejectedMiddlePage) {
        rejectedMiddlePage = true;
        return Promise.resolve({ kind: "unavailable" });
      }
      const oldest = Math.max(0, newest - 1);
      const lines = Array.from({ length: newest - oldest + 1 }, (_, index) => {
        const piece = oldest + index;
        return [
          piece === 0 ? "First byte of the log" : "",
          `Piece ${piece}`,
          ...Array.from({ length: 40 }, (_, line) => `Build ${piece}.${line}`),
        ].join("\n");
      });
      return Promise.resolve({
        kind: "ok",
        value: {
          text: lines.join("\n") + "\n",
          before: oldest === 0 ? null : String(oldest),
          detail: null,
        },
      });
    };
  override validateAuthTokenIdentity() {
    return Promise.resolve({ kind: "valid" as const, user });
  }
}

const runnerHost = new FixtureRunnerHost({
  signInUrl: "http://127.0.0.1:9",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: "fixture-host",
    websocketUrl: "ws://127.0.0.1:9/fixture",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "Fixture host",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const queryClient = createPageQueryClient();
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) =>
  new MockHostMessenger({
    registry,
    requestId: () => "fixture-request",
    handlers: {},
  });

export function Fixture() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        Open log
      </Button>
      {open ? (
        <SandboxSetupLogDialog
          environmentId="env"
          buildId="build"
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

const rootRoute = createRootRoute({
  component: () => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
          fallback={null}
        >
          <Fixture />
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>
  ),
});
const router = createRouter({
  routeTree: rootRoute,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});
const container = document.getElementById("root");
if (container === null) throw new Error("Fixture root is missing");
await runnerHost.tokenStore.signIn(
  { token, refreshToken: "fixture-refresh" },
  credentialsIdentityFromAuthenticatedUser(user),
);
createRoot(container).render(<RouterProvider router={router} />);
