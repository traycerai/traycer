import { createRoot } from "react-dom/client";
import { createPageQueryClient } from "./page-query-client";
import { QueryClientProvider } from "@tanstack/react-query";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { HostRuntimeContext } from "@/lib/host/runtime";
import type { HostRpcRegistry } from "@/lib/host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { setMobileApp } from "@/lib/mobile-app";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ItemUndoProvider } from "@/components/settings/environment/item-undo";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { useItemContext } from "@/components/settings/environment/scoped-items";
import { ScopedSecrets } from "@/components/settings/secrets/scoped-secrets";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import {
  settingPreviewRequestSchema,
  settingCommitRequestSchema,
} from "@traycer/protocol/environment/settings-codecs";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import "@/lib/theme-applier";
import "@/index.css";

const search = new URLSearchParams(location.search);
setMobileApp(search.has("phone"));
const first = directory.authorized[0];
const second = "env_00000000000000000000000002";
// The fixture grants sharing only. Creating or replacing a secret is a separate permission.
const capabilities = ["read", "readSettings", "shareFrom", "shareInto"];
const entry = { ...first, capabilities, role: "editor" };
const page = directoryPageSchema.parse({
  ...directory,
  authorized: [
    entry,
    {
      ...entry,
      environmentId: second,
      name: "Staging",
      isDefault: false,
      orderKey: "b",
    },
  ],
});
const methods = [
  "scoped.item.list",
  "scoped.item.preview",
  "scoped.item.commit",
  "scoped.item.status",
];
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: {
    userId: "person",
    username: "Meera",
    directory: page,
    scopedMethods: new Map(methods.map((m) => [m, { major: 1, minor: 0 }])),
  },
  shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
});
const key = "WEATHER_TOKEN";
const here = { kind: "here", environmentId: entry.environmentId };
const fixed = { kind: "fixed", environmentIds: [entry.environmentId, second] };
const address = { kind: "secret", key, os: "any" };
const origin = {
  kind: "secret",
  sourceId: "source",
  version: "1",
  scopeGeneration: "1",
};
let receipt: string | null = null;
let writes = 0;
function destination(target: typeof firstTarget, enabled: boolean) {
  const original = target.environmentId === entry.environmentId;
  return {
    target,
    capabilities,
    key,
    os: "any",
    state: original || enabled ? "following" : "absent",
    itemRevision: String(writes + 1),
    sourceRevision: "1",
    environmentRevision: "2",
    secretVersion: "1",
    grantRevision: "1",
    policyRevision: "1",
    rotationId: null,
    denyFloor: "0",
    computers: [original ? "studio" : "linux"],
    domains: [],
    sandboxes: [],
  };
}
const firstTarget = {
  owner: first.owner,
  environmentId: first.environmentId,
  generation: first.generation,
  directoryRevision: first.directoryRevision,
  accessRevision: first.accessRevision,
  audienceRevision: first.audienceRevision,
  rosterRevision: first.rosterRevision,
};
function destinations(enabled: boolean) {
  return [
    destination(firstTarget, true),
    destination({ ...firstTarget, environmentId: second }, enabled),
  ];
}
function reply(path: string, body: unknown) {
  const source = { ...origin, scope: writes === 1 ? fixed : here };
  if (path.endsWith("/settings"))
    return {
      items: [
        {
          ...address,
          itemRevision: String(writes + 1),
          state: "following",
          source: writes ? source : null,
        },
      ],
    };
  if (path.endsWith("/preview")) {
    const { operation, scope, inverseOf } =
      settingPreviewRequestSchema.parse(body);
    return {
      previewRef: operation.operationId,
      preview: {
        operation,
        source,
        previousScope: writes ? source.scope : null,
        capabilities,
        before: destinations(writes === 1),
        after: destinations(scope.kind === "fixed"),
        conflicts: [],
        inverseOf: inverseOf ?? null,
      },
    };
  }
  return commit(body);
}
function commit(body: unknown) {
  const change = settingCommitRequestSchema.parse(body);
  const operationId = change.operation.operationId;
  if (
    change.previewRef !== operationId ||
    change.action !== "share" ||
    (change.inverseOf ?? null) !== receipt ||
    (receipt !== null &&
      (operationId === receipt ||
        change.scope.kind !== "here" ||
        change.itemRevision !== "2"))
  )
    throw Error("Mismatched review");
  if (receipt && search.has("stale"))
    return { kind: "stalePreview", operationId, changed: ["itemRevision"] };
  writes++;
  receipt = operationId;
  document.documentElement.dataset.commits = String(writes);
  return {
    kind: "applied",
    operationId,
    receiptId: "accepted",
    effectIds: ["source"],
  };
}
const cloud: EnvironmentCloud = {
  authnBaseUrl: "https://authn.invalid",
  bearer: { kind: "cloud", getBearerToken: () => "fixture" },
  onOriginSignIn: () => true,
  transport: (request) =>
    Promise.resolve({
      status: 200,
      text: JSON.stringify(reply(new URL(request.url).pathname, request.body)),
    }),
};
const binding = Object.assign(Object.create(null), {
  auth: { environmentCloud: () => cloud },
  directory: {
    findById: (id: string) => ({
      label: id === "studio" ? "Studio Mac" : "Linux laptop",
    }),
  },
}) as HostRuntimeBinding<HostRpcRegistry>;

export function Settings() {
  const ctx = useItemContext();
  if (!ctx || ctx === "blocked") throw Error("Settings unavailable");
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-6">
      <ScopedSecrets ctx={ctx} />
    </main>
  );
}
const root = document.getElementById("root");
if (!root) throw Error("missing root");
createRoot(root).render(
  <HostRuntimeContext.Provider value={binding}>
    <QueryClientProvider client={createPageQueryClient()}>
      <TooltipProvider>
        <ConfigurationSourceContext.Provider
          value={{
            kind: "pool",
            configuration: "team",
            environmentId: entry.environmentId,
            roomId: null,
            providerHandle: null,
            effectiveRole: "editor",
          }}
        >
          <ItemUndoProvider>
            <Settings />
          </ItemUndoProvider>
          <Toaster />
        </ConfigurationSourceContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  </HostRuntimeContext.Provider>,
);
