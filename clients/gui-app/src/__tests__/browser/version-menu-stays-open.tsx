import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import type {
  ProviderCliState,
  ProviderPackVersion,
} from "@traycer/protocol/host/provider-schemas";
import { providerState } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { ProviderCliCandidatesSection } from "@/components/settings/panels/provider-cli-candidates-section";
import { PROVIDER_PACK_VERSION_MANAGER_CAPABILITY_METHODS } from "@/components/settings/panels/provider-pack-version-manager-capability";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * A PROVIDER'S VERSION MENU IN A MODAL DIALOG, OVER A HOST THAT ANSWERS ON CUE.
 *
 * The real `Dialog` around the real `ProviderCliCandidatesSection`, whose
 * version button opens the real popover into the dialog with the real version
 * manager in it. Its writes reach a `MockHostMessenger` that holds each one
 * until `window.__versionMenu.answer()`.
 */
interface VersionMenuProbe {
  /** Answers every request the host is holding. */
  readonly answer: () => void;
  /** How many `method` requests have reached the host. */
  readonly requests: (method: string) => number;
}

declare global {
  interface Window {
    __versionMenu?: VersionMenuProbe;
  }
}

const heldAnswers: Array<() => void> = [];

function answeredOnCue<Answer>(answer: Answer): Promise<Answer> {
  return new Promise((resolve) => {
    heldAnswers.push(() => resolve(answer));
  });
}

const bulkMode = new URLSearchParams(window.location.search).has("bulk");
let removeCalls = 0;
let requestCounter = 0;
const messenger = new MockHostMessenger<HostRpcRegistry>({
  registry: hostRpcRegistry,
  requestId: () => `version-menu-${String((requestCounter += 1))}`,
  handlers: {
    "providers.list": () =>
      Promise.resolve({ providers: [PROVIDER], native: null }),
    "providers.removePackVersion": () => {
      removeCalls += 1;
      return answeredOnCue({
        result:
          removeCalls === 1
            ? { ok: false, code: "deferred-locked", detail: null }
            : { ok: false, code: "holder-reserved", detail: null },
      });
    },
    "providers.refreshPackDiscovery": () =>
      answeredOnCue({ result: { ok: true, outcome: "unchanged" } }),
    "providers.installPackVersion": () =>
      answeredOnCue({
        result: { ok: true, installState: { status: "installed" } },
      }),
    "providers.usePackVersion": () =>
      answeredOnCue({ result: { ok: true, pinnedVersion: "1.1.0" } }),
    "providers.setPackPolicy": () => answeredOnCue({ autoDownload: true }),
  },
});

const queryClient = createPageQueryClient();
const spine = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  schedulingPolicy: hostRpcSchedulingPolicy,
  invalidator: createHostQueryInvalidator(queryClient),
  findHostById: (hostId) =>
    hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
  messenger,
});
spine.setRequestContext(
  createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
);
// All the section reads of a host runtime: a client pinned to its host.
const binding = Object.assign(Object.create(null), {
  hostClient: spine.createRequester(mockLocalHostEntry),
  hostId: mockLocalHostEntry.hostId,
}) as HostRuntimeBinding<HostRpcRegistry>;

recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
  ...PROVIDER_PACK_VERSION_MANAGER_CAPABILITY_METHODS,
  "providers.refreshPackDiscovery",
]);

function packVersion(
  version: string,
  status: "installed" | "absent",
  current: boolean,
): ProviderPackVersion {
  return {
    version,
    sizeBytes: 1,
    certification: "eligible",
    recommended: false,
    current,
    installState: { status },
  };
}

// One row to download, the current one, and one to use.
const PROVIDER: ProviderCliState = {
  ...providerState("claude-code", null),
  packId: bulkMode ? "claude" : "claude-pack",
  candidates: [
    {
      kind: "bundled",
      path: "",
      version: "1.2.0",
      available: true,
      versionPending: false,
    },
  ],
  managedVersions: {
    autoDownload: false,
    pinnedVersion: null,
    updateAvailable: bulkMode ? { version: "1.3.0" } : null,
    sharedWithProviders: [],
    totalSizeBytes: null,
    available: bulkMode
      ? [
          packVersion("1.3.0", "absent", false),
          packVersion("1.2.4", "installed", false),
          packVersion("1.2.3", "installed", false),
          packVersion("1.2.2", "installed", false),
          packVersion("1.2.1", "installed", false),
          packVersion("1.2.0", "installed", true),
          packVersion("1.1.0", "installed", false),
          packVersion("1.0.9", "installed", false),
          packVersion("1.0.8", "installed", false),
          packVersion("1.0.7", "installed", false),
          packVersion("1.0.6", "installed", false),
        ]
      : [
          packVersion("1.3.0", "absent", false),
          packVersion("1.2.0", "installed", true),
          packVersion("1.1.0", "installed", false),
        ],
  },
};

window.__versionMenu = {
  answer: () => {
    for (const answer of heldAnswers.splice(0)) answer();
  },
  requests: (method) =>
    messenger.calls.filter((call) => call.method === method).length,
};

export function Fixture(): ReactElement {
  return (
    <QueryClientProvider client={queryClient}>
      <HostRuntimeContext.Provider value={binding}>
        <TooltipProvider>
          <Dialog open>
            {/* Tall like Settings: the menu is held inside the dialog's box. */}
            <DialogContent className="h-[80vh] content-start sm:max-w-3xl">
              <DialogTitle>Settings</DialogTitle>
              <DialogDescription>Providers</DialogDescription>
              <Button type="button">Another control</Button>
              <ProviderCliCandidatesSection
                state={PROVIDER}
                providers={[PROVIDER]}
                hostId={mockLocalHostEntry.hostId}
              />
            </DialogContent>
          </Dialog>
        </TooltipProvider>
      </HostRuntimeContext.Provider>
    </QueryClientProvider>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("no root element");
createRoot(root).render(<Fixture />);
