import type { SandboxRouteReadiness } from "@traycer/protocol/host/sandbox-control";
import {
  SANDBOX_ROUTE_UNREADY_CONNECTOR_OFFLINE,
  type SandboxGitHubAccess,
  type SandboxGrant,
  type SandboxGrantsSummary,
} from "@traycer/protocol/host/sandbox-secrets";
import { sandboxEgressRefusalCopyFor } from "@traycer/protocol/host/sandbox-egress-refusal-copy";
import {
  grantRotationLine,
  type SecretRotationLine,
} from "@/lib/sandboxes/secret-rotation-line";

/**
 * The sandbox card's secrets summary: each secret the sandbox may use, how it
 * holds it, and for a brokered one each destination with where that route
 * stands. Two reads joined by route id - the broker's grants summary (what is
 * granted) and the sandbox row's per-route readiness (what its host last
 * reported) - kept free of React so the join is read and tested in one place.
 */
export interface SandboxGrantRouteView {
  readonly route: string;
  /** "db.internal:5432", or the bare host when the broker names no port. */
  readonly address: string;
  /**
   * `null` when the sandbox has reported nothing for this route: asleep, a
   * server from before the field, a route bound since its last heartbeat, or
   * a host that no longer vouches for its reports (`sandboxHostVouches`).
   * Shown as no state at all, never as ready.
   */
  readonly readiness: "pending" | "ready" | "unavailable" | null;
  readonly readinessText: string | null;
}

export interface SandboxGrantView {
  readonly secretName: string;
  /** "postgres · brokered". */
  readonly modeLine: string;
  /** "through connector office-vpc", or `null`. */
  readonly via: string | null;
  /** Why this sandbox has it, or `null` for a source this build has no word for. */
  readonly source: string | null;
  readonly routes: readonly SandboxGrantRouteView[];
  /**
   * A replaced value's progress on this sandbox: "New value accepted, closing
   * old sessions.", then "New value enforced: postgres, 3 sessions closed."
   * `null` when the grant has no rotation.
   */
  readonly rotation: SecretRotationLine | null;
}

/**
 * The card's one clause about what an agent sees: for a brokered secret, a
 * stand-in, with the real value attached as a request leaves the sandbox.
 */
export const SANDBOX_STAND_IN_CLAUSE =
  "Agents here see a stand-in for each brokered secret; the real value is attached as a request leaves the sandbox.";

/**
 * Whether the card says the stand-in clause: any grant at all. Brokering is
 * the one way a sandbox holds a secret, so a grant is a brokered grant.
 */
export function sandboxHasBrokeredGrant(
  summary: SandboxGrantsSummary,
): boolean {
  return summary.grants.length > 0;
}

const SOURCE_WORDS: Readonly<Record<string, string>> = {
  default: "granted to every sandbox",
  inherited: "inherited from the sandbox that created this one",
  approved: "approved for this sandbox",
};

function addressOf(destination: string, port: number | null): string {
  return port === null ? destination : `${destination}:${port}`;
}

function unreadyText(grant: SandboxGrant, unready: string): string {
  if (unready !== SANDBOX_ROUTE_UNREADY_CONNECTOR_OFFLINE) return "unavailable";
  return grant.connectorName === null
    ? "connector offline"
    : `connector ${grant.connectorName} offline`;
}

function routeView(
  grant: SandboxGrant,
  route: SandboxGrant["routes"][number],
  readinessByRoute: ReadonlyMap<string, SandboxRouteReadiness>,
): SandboxGrantRouteView {
  const address = addressOf(route.destination, route.port);
  // What the broker knows comes first: a route it says cannot be used is not
  // ready, whatever the sandbox last reported for it.
  if (route.unready !== null) {
    return {
      route: route.route,
      address,
      readiness: "unavailable",
      readinessText: unreadyText(grant, route.unready),
    };
  }
  const reported = readinessByRoute.get(route.route) ?? null;
  if (reported === null) {
    return {
      route: route.route,
      address,
      readiness: null,
      readinessText: null,
    };
  }
  if (reported.state === "ready") {
    return {
      route: route.route,
      address,
      readiness: "ready",
      readinessText: "ready",
    };
  }
  if (reported.state === "pending") {
    return {
      route: route.route,
      address,
      readiness: "pending",
      readinessText: "not used yet",
    };
  }
  const copy =
    reported.code === null
      ? null
      : sandboxEgressRefusalCopyFor(reported.code, {
          secret: grant.secretName,
          host: route.destination,
          protocol: grant.protocol,
        });
  return {
    route: route.route,
    address,
    readiness: "unavailable",
    readinessText: copy === null ? "unavailable" : copy.headline,
  };
}

export function sandboxGrantViews(
  summary: SandboxGrantsSummary,
  routes: readonly SandboxRouteReadiness[] | null,
): readonly SandboxGrantView[] {
  const readinessByRoute = new Map(
    (routes ?? []).map((route) => [route.route, route]),
  );
  return summary.grants.map((grant) => ({
    secretName: grant.secretName,
    // The broker reports no mode: brokering is the only way a sandbox holds
    // a secret, so the line states it beside the protocol rather than
    // reading a field that can only hold one value.
    modeLine:
      grant.protocol.length === 0 ? "brokered" : `${grant.protocol} · brokered`,
    via:
      grant.connectorName === null
        ? null
        : `through connector ${grant.connectorName}`,
    source: Object.hasOwn(SOURCE_WORDS, grant.source)
      ? SOURCE_WORDS[grant.source]
      : null,
    routes: grant.routes.map((route) =>
      routeView(grant, route, readinessByRoute),
    ),
    rotation: grantRotationLine(grant.rotation),
  }));
}

/**
 * Each route's destination, so a typed egress event - which names a route id -
 * can say where it was headed.
 */
export function sandboxRouteAddresses(
  summary: SandboxGrantsSummary | null,
): ReadonlyMap<string, string> {
  const addresses = new Map<string, string>();
  if (summary === null) return addresses;
  for (const grant of summary.grants) {
    for (const route of grant.routes) {
      addresses.set(route.route, addressOf(route.destination, route.port));
    }
  }
  return addresses;
}

const GITHUB_REACH = {
  unknown: "Couldn't check GitHub access.",
  no_grant: "GitHub isn't connected to this sandbox.",
  empty: "No GitHub repositories are available.",
  partial: "Repository list unavailable",
  none: "No repositories",
  available: (accounts: string) => `GitHub: ${accounts}`,
} as const;

export function sandboxGitHubLine(github: SandboxGitHubAccess): string | null {
  if (github.reach === undefined) return null;
  if (github.reach !== "available") return GITHUB_REACH[github.reach];
  if (github.installations.length === 0) return GITHUB_REACH.empty;
  const accounts = github.installations.map(({ account, repositories }) => {
    if (!repositories) return `${account} · ${GITHUB_REACH.partial}`;
    return repositories.length
      ? repositories.join(", ")
      : `${account} · ${GITHUB_REACH.none}`;
  });
  return GITHUB_REACH.available(accounts.join(" · "));
}

export function sandboxGitHubReadLine(
  github: SandboxGitHubAccess | null,
  failed: boolean,
  paused: boolean,
): string | null {
  if (github?.reach === undefined || paused) return null;
  if (failed) return GITHUB_REACH.unknown;
  return sandboxGitHubLine(github);
}
