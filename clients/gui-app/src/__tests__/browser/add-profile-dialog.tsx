import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import type { ProviderCliState } from "@traycer/protocol/host/provider-schemas";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { legacyProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import { AddProviderProfileDialog } from "@/components/settings/panels/add-provider-profile-dialog";
import { providerState } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * The real Add a profile dialog and sign-in flow over a mock computer.
 * `provider=claude-code` takes a pasted code; `provider=codex` shows one.
 * The computer holds each answer until the page is told: `start-sign-in` lets
 * the sign-in start, and `end-sign-in` ends it, signed in when its `detail` is
 * true. The profile's color is never saved, so a signed-in dialog stays open.
 */
const HOST_ID = "add-profile-host";
const PROFILE_ID = "new-profile";
const codex =
  new URLSearchParams(window.location.search).get("provider") === "codex";

const provider: ProviderCliState = {
  ...providerState(codex ? "codex" : "claude-code", null),
  loginCapability: {
    oauthArgs: ["login"],
    token: null,
    codePaste: codex ? null : {},
    terminalLogin: null,
    remoteSafe: codex ? {} : null,
    selfOpensBrowser: {},
  },
};

const signedIn = legacyProfile({
  profileId: PROFILE_ID,
  label: "New profile",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
});

const started = Promise.withResolvers<null>();
const ended = Promise.withResolvers<boolean>();
window.addEventListener("start-sign-in", () => started.resolve(null));
window.addEventListener("end-sign-in", (event) => {
  ended.resolve(event instanceof CustomEvent && event.detail === true);
});

recordNegotiatedHostManifest(
  HOST_ID,
  buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
);

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/add-profile",
    version: "2.0.0",
    pid: 1,
    systemHostName: "studio.local",
    displayName: "Studio",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const { client } = buildEnvironmentClient({
  hostId: HOST_ID,
  handlers: {
    "providers.list": () => ({ providers: [provider], native: null }),
    "providers.startLogin": async () => {
      await started.promise;
      return {
        url: "https://example.com/sign-in",
        started: true,
        profileId: PROFILE_ID,
        userCode: codex ? "7CH1-OXNVU" : null,
        failure: null,
        pending: null,
        pack: null,
        acceptsCode: null,
      };
    },
    "providers.setEnabled": () => new Promise(() => undefined),
    "providers.awaitLogin": async () => {
      const works = await ended.promise;
      return {
        state: works ? { ...provider, profiles: [signedIn] } : null,
        existingProfileId: null,
        codeRejected: false,
        refusal: null,
      };
    },
  },
});

const container = document.getElementById("root");
if (container === null) throw new Error("no root element");
createRoot(container).render(
  <QueryClientProvider client={createPageQueryClient()}>
    <RunnerHostProvider runnerHost={runnerHost}>
      <HostRuntimeProvider
        registry={hostRpcRegistry}
        messengerFactory={({ registry }) =>
          new MockHostMessenger<HostRpcRegistry>({
            registry,
            requestId: () => "add-profile",
            handlers: {},
          })
        }
        invalidator={null}
        requestId={null}
        remoteFetcher={() => Promise.resolve({ kind: "hosts", entries: [] })}
        fallback={null}
      >
        <TooltipProvider>
          <AddProviderProfileDialog
            state={provider}
            client={client}
            isLocalHost
            open
            target={null}
            targetResult={null}
            onOpenChange={() => undefined}
            onFailedAttempt={() => undefined}
            onProfileCreated={() => undefined}
          />
        </TooltipProvider>
      </HostRuntimeProvider>
    </RunnerHostProvider>
  </QueryClientProvider>,
);
