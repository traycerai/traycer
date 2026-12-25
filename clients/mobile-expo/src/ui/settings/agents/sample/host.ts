import {
  createDefaultFallbackPolicy,
  type FallbackPolicy,
} from "@traycer/protocol/host/fallback-policy";
import { buildSeededFallbackTierGroups } from "@traycer/protocol/host/fallback-tier-seed";
import type {
  ProviderCliState,
  ProviderId,
} from "@traycer/protocol/host/provider-schemas";
import type { ProviderNativeCapabilities } from "@traycer/protocol/host/provider-native-schemas";
import {
  refuse,
  type SampleAnswers,
} from "../../../../live/sample/host/answers";
import {
  harnessIdOfProvider,
  providerIdOfHarness,
} from "@traycer/protocol/host/environment/item-identity";
import type { SampleArea } from "../../../../live/sample/host/areas";
import { sampleReviews } from "../../../review/sample";
import { account } from "./accounts";
import { hostsIn } from "./cloud";
import {
  startRecords,
  type EnvironmentRecords,
  type SampleRecords,
} from "./records";

const VERSION = "1.4.2";

const everywhere: ProviderNativeCapabilities["mcp"] = {
  transports: ["stdio", "http"],
  authTypes: ["none", "header", "oauth"],
  authActions: ["login", "logout"],
  actionScopes: {
    list: ["global"],
    add: ["global"],
    update: ["global"],
    remove: ["global"],
    toggleServer: ["global"],
    toggleTool: ["global"],
    discover: ["global"],
    auth: ["global"],
  },
  addServer: "cli",
  removeServer: "cli",
  updateServer: "patch",
  perToolBacking: "native",
  statusSource: "probe",
  toolsSource: "probe",
  schemasSource: "probe",
  instructionsSource: "probe",
  traycerSessionsOnlyEnforcement: false,
  stdioDegradeNotice: false,
  oauthDegradesToConfigOnly: false,
};

function provider(
  providerId: ProviderId,
  more: Partial<ProviderCliState>,
): ProviderCliState {
  return {
    providerId,
    enabled: true,
    disabledBy: null,
    nativeCapabilities: {
      supportedTabs: ["general", "env", "usage", "mcp"],
      mcp: everywhere,
      plugins: null,
      skills: null,
      modelProviders: null,
    },
    selected: { kind: "bundled" },
    candidates: [
      {
        kind: "bundled",
        path: `/Applications/Traycer.app/${providerId}`,
        version: "2.1.4",
        available: true,
        versionPending: false,
      },
    ],
    auth: {
      status: "authenticated",
      badgeText: null,
      label: "Signed in",
      detail: null,
    },
    authPending: false,
    checkedAt: Date.now(),
    apiKey: { supported: true, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    profiles: [],
    ...more,
  };
}

function providersOf(): readonly ProviderCliState[] {
  const own = account("ambient", "ambient", "This computer", {});
  return [
    provider("claude-code", {
      profiles: [own, account("work", "managed", "Work", {})],
      autoJudge: "traycer",
      nativeSubagents: true,
      nativeMemory: true,
      nativeMemorySupported: true,
    }),
    provider("codex", {
      profiles: [own],
      envOverrides: [
        { key: "HTTP_PROXY", value: "http://proxy.example.com:8080" },
      ],
    }),
    provider("cursor", {
      auth: {
        status: "unauthenticated",
        badgeText: null,
        label: "Not signed in",
        detail: null,
      },
    }),
    provider("opencode", { enabled: false }),
    provider("traycer", { candidates: [] }),
  ];
}

/** One computer's own settings, for as long as the sample is open. */
class Computer {
  providers = providersOf();
  launch = { nativeMemory: true, leanSkills: false };
  artifacts = true;
  routing: FallbackPolicy;

  constructor() {
    const tierGroups = buildSeededFallbackTierGroups();
    this.routing = {
      ...createDefaultFallbackPolicy(),
      tierGroups,
      defaultTierGroupId: tierGroups[0]?.id ?? null,
    };
  }

  change(
    id: ProviderId,
    next: (row: ProviderCliState) => Partial<ProviderCliState>,
  ): ProviderCliState {
    const known = this.providers.find((row) => row.providerId === id);
    if (known === undefined) return refuse("NOT_FOUND", "No such provider.");
    const changed = { ...known, ...next(known) };
    this.providers = this.providers.map((row) =>
      row === known ? changed : row,
    );
    return changed;
  }
}

function status(held: EnvironmentRecords | null) {
  const at = held?.revision ?? null;
  const plane = held === null ? ("local" as const) : ("moved" as const);
  return {
    principal:
      held === null
        ? null
        : held.environment.kind === "team"
          ? { kind: "team" as const, teamName: held.environment.label }
          : { kind: "personal" as const },
    reachability: "connected",
    bindingGeneration: held === null ? null : 1,
    desiredRevision: at,
    receivedRevision: at,
    appliedRevision: at,
    receiptAgeMs: held === null ? null : 1000,
    items: [],
    pendingUploads: [],
    setup: null,
    remoteAccess: "on" as const,
    consent: null,
    planes: { records: plane, broker: plane, room: plane },
    returnedFromTeam: null,
    stoppedAt: null,
    acceptedUploads: [],
    move: null,
    stopResults: null,
    sharingGeneration: held === null ? null : 1,
    moveDestination: null,
  };
}

function providerOf(harnessId: string): ProviderId {
  return (
    providerIdOfHarness(harnessId) ?? refuse("NOT_FOUND", "No such provider.")
  );
}

/** The environment whose settings a computer uses, null while it keeps its own. */
function homeOf(
  records: SampleRecords,
  hostId: string,
): EnvironmentRecords | null {
  return (
    [...records.environments.values()].find((held) =>
      hostsIn(held).some((host) => host.hostId === hostId),
    ) ?? null
  );
}

/** A computer's providers, switched as its environment says. */
function switched(
  rows: readonly ProviderCliState[],
  home: EnvironmentRecords | null,
): ProviderCliState[] {
  return rows.map((row) => {
    const item = home?.items.find(
      ({ kind, key }) =>
        kind === "provider_enabled" &&
        key === harnessIdOfProvider(row.providerId),
    );
    const { value } = item ?? {};
    return typeof value === "object" &&
      value !== null &&
      "enabled" in value &&
      typeof value.enabled === "boolean"
      ? { ...row, enabled: value.enabled }
      : row;
  });
}

/** What the sample's computers answer for Providers, Connectors, Message review and Model routing. */
export const settingsArea: SampleArea = (world) => {
  const records = startRecords(world);
  const computers = new Map<string, Computer>();
  const on = (hostId: string) => {
    const known = computers.get(hostId) ?? new Computer();
    computers.set(hostId, known);
    return known;
  };
  const answers: SampleAnswers = {
    ...sampleReviews(world),
    "host.status": () => ({
      ready: true,
      hostVersion: VERSION,
      protocolVersion: { major: 1, minor: 0 },
      busy: false,
      busySessionCount: 0,
      updateProgress: null,
      busyBreakdown: null,
      updateOperation: null,
      updateTransaction: null,
      storeFormats: null,
      install: null,
      processMemory: null,
      crossHostMessaging: null,
      sessions: null,
      updatesExternallyManaged: null,
      previousExit: null,
      recordsHub: false,
    }),
    "environment.status": (_, { hostId }) => status(homeOf(records, hostId)),
    "providers.list": ({ native }, { hostId }) => ({
      providers: switched(on(hostId).providers, homeOf(records, hostId)),
      native:
        native === undefined || native === null
          ? null
          : { ok: false, code: "unsupported_action", detail: null },
    }),
    "providers.setEnabled": ({ providerId, enabled }, { hostId }) => ({
      state: on(hostId).change(providerId, () => ({ enabled })),
    }),
    "providers.setProfileEnabled": (
      { providerId, profileId, enabled },
      { hostId },
    ) => {
      on(hostId).change(providerId, ({ profiles }) => ({
        profiles: profiles.map((row) =>
          row.profileId === profileId ? { ...row, enabled } : row,
        ),
      }));
      return { profileId, enabled };
    },
    "providers.setEnvOverride": ({ providerId, key, value }, { hostId }) => ({
      state: on(hostId).change(providerId, ({ envOverrides }) => ({
        envOverrides: [
          ...envOverrides.filter((row) => row.key !== key),
          { key, value },
        ],
      })),
    }),
    "providers.deleteEnvOverride": ({ providerId, key }, { hostId }) => ({
      state: on(hostId).change(providerId, ({ envOverrides }) => ({
        envOverrides: envOverrides.filter((row) => row.key !== key),
      })),
    }),
    "providers.setApiKey": ({ providerId }, { hostId }) => ({
      state: on(hostId).change(providerId, () => ({
        apiKey: { supported: true, configured: true, source: "stored" },
      })),
    }),
    "providers.clearApiKey": ({ providerId }, { hostId }) => ({
      state: on(hostId).change(providerId, () => ({
        apiKey: { supported: true, configured: false, source: null },
      })),
    }),
    "providers.setAutoJudge": ({ harnessId, autoJudge }, { hostId }) => {
      on(hostId).change(providerOf(harnessId), () => ({ autoJudge }));
      return { autoJudge };
    },
    "providers.setNativeSubagents": (
      { harnessId, nativeSubagents },
      { hostId },
    ) => {
      on(hostId).change(providerOf(harnessId), () => ({ nativeSubagents }));
      return { nativeSubagents };
    },
    "providers.setNativeMemory": ({ harnessId, nativeMemory }, { hostId }) => {
      on(hostId).change(providerOf(harnessId), () => ({ nativeMemory }));
      return { nativeMemory };
    },
    "providers.settingsFile.status": () => ({
      unreadable: false,
      unreadableProviderIds: [],
    }),
    "providers.claudeAgentLaunch.get": (_, { hostId }) => on(hostId).launch,
    "providers.claudeAgentLaunch.set": ({ preference, value }, { hostId }) => {
      const computer = on(hostId);
      computer.launch = { ...computer.launch, [preference]: value };
      return computer.launch;
    },
    "providers.claudeArtifacts.get": (_, { hostId }) => ({
      allowed: on(hostId).artifacts,
    }),
    "providers.claudeArtifacts.set": ({ allowed }, { hostId }) => {
      on(hostId).artifacts = allowed;
      return { allowed };
    },
    "providers.fallbackPolicy.get": (_, { hostId }) => ({
      policy: on(hostId).routing,
      storedPolicyUnreadable: false,
      inFlightCount: 0,
      source: "own",
    }),
    "providers.fallbackPolicy.set": ({ policy }, { hostId }) => {
      const computer = on(hostId);
      computer.routing = {
        ...policy,
        defaultTierGroupId: policy.defaultTierGroupId ?? null,
      };
      return { policy: computer.routing };
    },
  };
  return { answers, streams: {} };
};
