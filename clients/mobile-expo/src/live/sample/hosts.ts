import type { SettingsEnvironment } from "@traycer-clients/shared/environment/environment-list";
import type {
  HostListItem,
  HostOwnerPrincipal,
} from "@traycer/protocol/host/host-status";
import { sampleUserId } from "./records";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** The computer the sample opens on. */
export const sampleHostId = "sample";

/** The ids of the sample's environments, in the form real ones have. */
export const sampleEnvironmentIds = {
  personal: "env_0000000000000000000PERS0NA",
  design: "env_00000000000000000000DES1GN",
  support: "env_0000000000000000000SVPP0RT",
} as const;

const person: HostOwnerPrincipal = { kind: "user", id: sampleUserId };
const design: HostOwnerPrincipal = {
  kind: "team",
  id: "design",
  name: "Design team",
};

interface Shape {
  readonly hostId: string;
  readonly name: string;
  readonly platform: string;
  readonly owner: HostOwnerPrincipal;
  readonly sandbox: "awake" | "suspended" | null;
  /** Null while it is connected. */
  readonly lastSeenAgo: number | null;
}

const shapes: readonly Shape[] = [
  {
    hostId: sampleHostId,
    name: "Sample Mac",
    platform: "darwin-arm64",
    owner: person,
    sandbox: null,
    lastSeenAgo: null,
  },
  {
    hostId: "studio",
    name: "Studio Mac",
    platform: "darwin-arm64",
    owner: person,
    sandbox: null,
    lastSeenAgo: null,
  },
  {
    hostId: "travel",
    name: "Travel laptop",
    platform: "win32-x64",
    owner: person,
    sandbox: null,
    lastSeenAgo: 3 * DAY,
  },
  {
    hostId: "design-mini",
    name: "Design Mac mini",
    platform: "darwin-arm64",
    owner: design,
    sandbox: null,
    lastSeenAgo: null,
  },
  {
    hostId: "build",
    name: "build-box",
    platform: "linux-x64",
    owner: person,
    sandbox: "awake",
    lastSeenAgo: null,
  },
  {
    hostId: "nightly",
    name: "nightly-tests",
    platform: "linux-x64",
    owner: person,
    sandbox: "suspended",
    lastSeenAgo: 40 * MINUTE,
  },
];

function row(shape: Shape): HostListItem {
  const now = Date.now();
  return {
    hostId: shape.hostId,
    displayName: shape.name,
    platform: shape.platform,
    kind: shape.sandbox === null ? "personal" : "sandbox",
    publicKey: "",
    createdAt: new Date(now - 30 * DAY).toISOString(),
    sandboxState: shape.sandbox,
    owner: shape.owner,
    updatePolicy: "auto",
    status: {
      connectivity: shape.lastSeenAgo === null ? "connectable" : "offline",
      viewerReachability: "ok",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.4.2",
      lastSeenAt: new Date(now - (shape.lastSeenAgo ?? 0)).toISOString(),
    },
  };
}

/** Every computer the sample's person can see, as the account service lists them. */
export function sampleHosts(): readonly HostListItem[] {
  return shapes.map(row);
}

/** The sample's environments. `studio` has never moved into one. */
export const sampleEnvironments: readonly SettingsEnvironment[] = [
  {
    environmentId: sampleEnvironmentIds.personal,
    ownerKind: "user",
    ownerId: sampleUserId,
    roomId: sampleEnvironmentIds.personal,
    label: "Personal",
    kind: "personal",
    effectiveRole: "owner",
    hostCount: 4,
    memberCount: null,
    providerHandle: null,
  },
  {
    environmentId: sampleEnvironmentIds.design,
    ownerKind: "organization",
    ownerId: "design",
    roomId: sampleEnvironmentIds.design,
    label: "Design team",
    kind: "team",
    effectiveRole: "admin",
    hostCount: 1,
    memberCount: 3,
    providerHandle: "design",
  },
  {
    environmentId: sampleEnvironmentIds.support,
    ownerKind: "organization",
    ownerId: "support",
    roomId: sampleEnvironmentIds.support,
    label: "Support team",
    kind: "team",
    effectiveRole: "viewer",
    hostCount: 0,
    memberCount: 5,
    providerHandle: "support",
  },
];
