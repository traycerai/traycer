import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import {
  PROVIDER_PROFILE_ACCENT_COLORS,
  type ProviderCliState,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { legacyProfile } from "@/components/providers/__tests__/profile-pin-fixtures";
import {
  AddProviderProfileDialog,
  PendingAddProviderProfileDialog,
} from "@/components/settings/panels/add-provider-profile-dialog";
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
 * the sign-in start, and `end-sign-in` ends it as its `detail` says:
 * "signed-in", "not-finished", "not-named" or "code-rejected". It never takes a
 * sent code, and never saves the profile's color, so a signed-in dialog stays
 * open. With `unanswered`, the dialog opens before the computer has said how it
 * signs in; at `computer-answers` it turns out to show a code. With `names`,
 * the computer names the profile a sign-in ended in.
 */
const HOST_ID = "add-profile-host";
const PROFILE_ID = "new-profile";
const ENVIRONMENT_ID = "add-profile-environment";
const query = new URLSearchParams(window.location.search);
const codex = query.get("provider") === "codex";
const unanswered = query.has("unanswered");
const names = query.has("names");
const showsCode = codex || unanswered;

/** Already there, in the first color. */
const work: ProviderProfile = {
  ...legacyProfile({
    profileId: "work-profile",
    label: "Work",
    kind: "managed",
    enabled: true,
    authStatus: "authenticated",
  }),
  accentColor: PROVIDER_PROFILE_ACCENT_COLORS[0],
};

const provider: ProviderCliState = {
  ...providerState(codex ? "codex" : "claude-code", null),
  profiles: [work],
  loginCapability: {
    oauthArgs: ["login"],
    token: null,
    codePaste: showsCode ? null : {},
    terminalLogin: null,
    remoteSafe: showsCode ? {} : null,
    selfOpensBrowser: {},
  },
};

const signedIn = legacyProfile({
  profileId: PROFILE_ID,
  label: "The shared account of the research and platform teams in Berlin",
  kind: "managed",
  enabled: true,
  authStatus: "authenticated",
});

const started = Promise.withResolvers<null>();
let ended = Promise.withResolvers<unknown>();
window.addEventListener("start-sign-in", () => started.resolve(null));
window.addEventListener("end-sign-in", (event) => {
  ended.resolve(event instanceof CustomEvent ? event.detail : null);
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

function namedOutcome(end: unknown) {
  if (end === "signed-in")
    return {
      kind: "signed-in" as const,
      profileId: PROFILE_ID,
    };
  return end === "not-named" ? { kind: "waiting-for-profile" as const } : null;
}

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
        userCode: showsCode ? "7CH1-OXNVU" : null,
        failure: null,
        pending: null,
        pack: null,
        acceptsCode: null,
      };
    },
    "providers.setEnabled": () => new Promise(() => undefined),
    "providers.submitLoginCode": () =>
      Promise.reject(new Error("The computer did not take the code.")),
    "providers.awaitLogin": async () => {
      const end = await ended.promise;
      ended = Promise.withResolvers();
      return {
        state:
          end === "signed-in"
            ? { ...provider, profiles: [work, signedIn] }
            : null,
        existingProfileId: null,
        codeRejected: end === "code-rejected",
        refusal: null,
        installation: null,
        profileOutcome: names ? namedOutcome(end) : null,
        ...(names ? { profileOutcomeEnvironmentId: ENVIRONMENT_ID } : {}),
      };
    },
  },
});

const shared = {
  client,
  isLocalHost: true,
  open: true,
  target: null,
  targetResult: null,
  validatedOutcomes: names
    ? {
        offersSignIns: true,
        reader: {
          listedProfiles: () => ({
            profiles: [work, signedIn],
            removedProfiles: [],
            readFailed: false,
            profileRecordsEnvironmentId: ENVIRONMENT_ID,
          }),
          rereadList: () => Promise.resolve(),
        },
      }
    : undefined,
  onOpenChange: () => undefined,
  onFailedAttempt: () => undefined,
  onProfileCreated: () => undefined,
} as const;

function dialog(answer: ProviderCliState | null): ReactNode {
  if (!unanswered)
    return <AddProviderProfileDialog {...shared} state={provider} />;
  return (
    <PendingAddProviderProfileDialog
      {...shared}
      providerId={provider.providerId}
      profiles={provider.profiles}
      state={answer}
      checking={answer === null}
      blocked={null}
    />
  );
}

const container = document.getElementById("root");
if (container === null) throw new Error("no root element");
const root = createRoot(container);
const queryClient = createPageQueryClient();
// The runtime starts over when one of these changes, and the dialog with it.
const messenger = new MockHostMessenger<HostRpcRegistry>({
  registry: hostRpcRegistry,
  requestId: () => "add-profile",
  handlers: {},
});
const messengerFactory = () => messenger;
const remoteFetcher = () =>
  Promise.resolve({ kind: "hosts" as const, entries: [] });

function show(answer: ProviderCliState | null): void {
  root.render(
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeProvider
          registry={hostRpcRegistry}
          messengerFactory={messengerFactory}
          invalidator={null}
          requestId={null}
          remoteFetcher={remoteFetcher}
          fallback={null}
        >
          <TooltipProvider>{dialog(answer)}</TooltipProvider>
        </HostRuntimeProvider>
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
}

show(null);
window.addEventListener("computer-answers", () => show(provider));
