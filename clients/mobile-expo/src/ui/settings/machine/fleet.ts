import {
  fetchEnvironmentInvitations,
  acceptEnvironmentInvitation,
} from "@traycer-clients/shared/auth/environment-invitations";
import { keepsPersonalLocalRow } from "@/components/settings/environment/hosts-running-configuration-model";
import {
  readConfigurationHostSummaries,
  type EnvironmentHostSummary,
} from "@traycer-clients/shared/environment/configuration-hosts";
import {
  readSettingsEnvironmentList,
  type SettingsEnvironment,
} from "@traycer-clients/shared/environment/environment-list";
import {
  readHostOverridesSummary,
  type HostOverrideSummaryHostRead,
} from "@traycer-clients/shared/environment/host-overrides";
import { fetchRegisteredHostsViaHttpWithSignal } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  listSandboxesViaHttpWithSignal,
  type SandboxControlFailure,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import type {
  EnvironmentInvitation,
  EnvironmentInvitationsAcceptResponse,
} from "@traycer/protocol/host/environment/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { ComputerClient } from "../../../client";
import { AccountError } from "../../../live/account-error";
import type { AccountReads } from "../accountReads";
import { rpc, type Remote } from "../controls";
import { Cell, Cells, Held } from "./cell";
import { sampleFleet } from "./sample";

/** The reference polls the account's lists this often while they are shown. */
const LIST_POLL_MS = 60_000;

/** A sandbox call the server refused, for the reference's own failure copy. */
export class SandboxRefused extends Error {
  constructor(readonly failure: SandboxControlFailure) {
    super("The sandbox service refused this request.");
  }
}

export interface PlacementStatus {
  readonly status: EnvironmentStatusResponseV11 | null;
  /** This computer could not be asked. */
  readonly failed: boolean;
}

export interface OwnPlacement {
  readonly status: EnvironmentStatusResponseV11;
  /** The environment the computer serves; meaningless while it is Local. */
  readonly environmentId: string;
}

/** What every page about computers and environments reads, once each. */
export interface Fleet {
  readonly hosts: Cell<readonly HostListItem[]>;
  readonly sandboxes: Cell<readonly SandboxSummary[]>;
  readonly environments: Cell<readonly SettingsEnvironment[]>;
  readonly invitations: Cell<readonly EnvironmentInvitation[]>;
  /** Where the settings of each computer Personal does not claim are kept. */
  readonly placements: Cell<ReadonlyMap<string, PlacementStatus>>;
  /** The hosts of one environment, by its id. */
  readonly summaries: Cells<readonly EnvironmentHostSummary[]>;
  /** The hosts of one environment that differ from it, by its id. */
  readonly overrides: Cells<readonly HostOverrideSummaryHostRead[]>;
  readonly connections: Connections;
  /** What the connected computer runs. */
  readonly own: Cell<OwnPlacement>;
  /** The environment id or host id picked in Settings; null follows `own`. */
  readonly picked: Held<string | null>;
  /** The host the sections about one host show; null is the connected one. */
  readonly viewed: Held<string | null>;
  /**
   * The hosts Save and next steps through, as a hosts list narrowed by a
   * search or Differs shows them; empty for a list that is not.
   */
  readonly queue: Held<readonly QueuedHost[]>;
  accept(environmentId: string): Promise<EnvironmentInvitationsAcceptResponse>;
}

export interface QueuedHost {
  readonly hostId: string;
  readonly name: string;
}

export type Connection =
  | { readonly phase: "connecting" }
  | {
      readonly phase: "ready";
      readonly remote: Remote;
      readonly computer: ComputerClient;
    }
  | {
      readonly phase: "failed";
      readonly message: string;
      /** Traycer there is too old for this app to talk to. */
      readonly tooOld: boolean;
    };

function failedConnection(error: unknown): Connection {
  return {
    phase: "failed",
    message:
      error instanceof Error ? error.message : "Couldn’t reach this computer.",
    tooOld: error instanceof AccountError && error.code === "host-too-old",
  };
}

/** The computers this person has open, the connected one always among them. */
export class Connections {
  private held: ReadonlyMap<string, Connection>;
  private readonly listeners = new Set<() => void>();
  private readonly opening = new Map<string, Promise<Remote>>();

  constructor(private readonly computer: ComputerClient) {
    const { remote } = computer;
    this.held = new Map(
      remote === null
        ? []
        : [[remote.hostId, { phase: "ready", remote, computer }]],
    );
  }

  readonly getSnapshot = () => this.held;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  open(hostId: string): Promise<Remote> {
    const held = this.held.get(hostId);
    if (held?.phase === "ready" && !held.remote.signal.aborted)
      return Promise.resolve(held.remote);
    const running = this.opening.get(hostId);
    if (running !== undefined) return running;
    this.put(hostId, { phase: "connecting" });
    const pending = this.dial(hostId).then(
      ({ remote, computer }) => {
        this.opening.delete(hostId);
        this.put(hostId, { phase: "ready", remote, computer });
        this.dropWhenLost(hostId, remote);
        return remote;
      },
      (error: unknown) => {
        this.opening.delete(hostId);
        this.put(hostId, failedConnection(error));
        throw error;
      },
    );
    this.opening.set(hostId, pending);
    return pending;
  }

  private async dial(hostId: string) {
    const computer = await this.computer.peer?.(hostId);
    if (!computer?.remote) throw new Error("Couldn’t reach this computer.");
    return { remote: computer.remote, computer };
  }

  /** A lost connection never comes back, so the next opening dials anew. */
  private dropWhenLost(hostId: string, { connection }: Remote) {
    const look = () => {
      const { state, refusal } = connection.get();
      if (state !== "lost") return;
      stop();
      this.put(hostId, {
        phase: "failed",
        message: refusal?.reason ?? "Couldn’t reach this computer.",
        tooOld: refusal?.kind === "host-too-old",
      });
    };
    const stop = connection.subscribe(look);
    look();
  }

  private put(hostId: string, connection: Connection) {
    this.held = new Map(this.held).set(hostId, connection);
    for (const listener of this.listeners) listener();
  }
}

/** The sign-in and proxy step every sandbox call takes first. */
export async function sandboxAccess(account: AccountReads): Promise<{
  readonly baseUrl: string;
  readonly bearer: string;
  readonly proxy: string | null;
}> {
  const bearer = account.bearer();
  if (bearer === null) throw new Error("Sign in again.");
  const proxy = await account.server.proxyToken();
  return { baseUrl: account.server.baseUrl, bearer, proxy };
}

function requireBearer(account: AccountReads): string {
  const bearer = account.bearer();
  if (bearer === null) throw new Error("Sign in again.");
  return bearer;
}

const fleets = new WeakMap<ComputerClient, Fleet>();

export function fleetOf(computer: ComputerClient): Fleet {
  const held = fleets.get(computer);
  if (held !== undefined) return held;
  const connections = new Connections(computer);
  const { accountReads, remote } = computer;
  const fleet =
    accountReads === undefined || remote === null
      ? sampleFleet(connections)
      : liveFleet(accountReads, remote, connections);
  fleets.set(computer, fleet);
  return fleet;
}

async function readEnvironments(
  account: AccountReads,
  remote: Remote,
): Promise<readonly SettingsEnvironment[]> {
  const { environments } = await rpc(remote, "environment.list", {});
  const teams = environments.flatMap((row) =>
    row.providerHandle === null
      ? []
      : [{ id: row.ownerId, slug: row.providerHandle }],
  );
  // The account service adds current roles and counts to the computer's list.
  return readSettingsEnvironmentList(
    account.cloud,
    environments,
    teams,
    () => undefined,
  ).catch(() => environments);
}

/** The reference's rule for a computer whose own settings may still be local. */
export function mayKeepOwnSettings(
  host: HostListItem,
  personal: readonly EnvironmentHostSummary[],
): boolean {
  if (host.kind !== "personal" || host.owner?.kind === "team") return false;
  const row = personal.find((candidate) => candidate.hostId === host.hostId);
  return row === undefined || keepsPersonalLocalRow(row);
}

function liveFleet(
  account: AccountReads,
  remote: Remote,
  connections: Connections,
): Fleet {
  const { authnBaseUrl, cloud, signal } = account;
  const hosts = new Cell<readonly HostListItem[]>(async () => {
    const result = await fetchRegisteredHostsViaHttpWithSignal(
      authnBaseUrl,
      requireBearer(account),
      signal,
    );
    if (result.kind !== "ok") throw new Error("Couldn’t load your computers.");
    return result.response.hosts;
  }, LIST_POLL_MS);
  const environments = new Cell(
    () => readEnvironments(account, remote),
    LIST_POLL_MS,
  );
  const summaries = new Cells<readonly EnvironmentHostSummary[]>(
    async (environmentId: string) =>
      (await readConfigurationHostSummaries(cloud, environmentId, "left-out"))
        .hosts,
    LIST_POLL_MS,
  );
  const invitations = new Cell<readonly EnvironmentInvitation[]>(
    async () =>
      (
        await fetchEnvironmentInvitations(
          authnBaseUrl,
          requireBearer(account),
          signal,
        )
      ).invitations,
    null,
  );
  // Only a computer Personal does not claim is asked, so opening a page does
  // not dial every computer the person owns.
  const placements = new Cell<ReadonlyMap<string, PlacementStatus>>(
    async () => {
      const [registered, listed] = await Promise.all([
        hosts.value(),
        environments.value(),
      ]);
      const personal = listed.find((row) => row.kind === "personal");
      const claimed =
        personal === undefined
          ? []
          : await summaries.of(personal.environmentId).value();
      const candidates = registered.filter(
        (host) =>
          host.hostId === remote.hostId ||
          (host.status.connectivity === "connectable" &&
            mayKeepOwnSettings(host, claimed)),
      );
      const answers = await Promise.all(
        candidates.map(
          async ({ hostId }): Promise<[string, PlacementStatus]> => {
            try {
              const target = await connections.open(hostId);
              const status = await rpc(target, "environment.status", {});
              return [hostId, { status, failed: false }];
            } catch {
              return [hostId, { status: null, failed: true }];
            }
          },
        ),
      );
      return new Map(answers);
    },
    null,
  );
  const own = new Cell<OwnPlacement>(async () => {
    const [status, host] = await Promise.all([
      rpc(remote, "environment.status", {}),
      rpc(remote, "environment.host.read", {}),
    ]);
    return { status, environmentId: host.environment.environmentId };
  }, null);
  return {
    hosts,
    own,
    picked: new Held<string | null>(null),
    viewed: new Held<string | null>(null),
    queue: new Held<readonly QueuedHost[]>([]),
    environments,
    invitations,
    placements,
    summaries,
    connections,
    sandboxes: new Cell<readonly SandboxSummary[]>(async () => {
      const { baseUrl, bearer, proxy } = await sandboxAccess(account);
      const result = await listSandboxesViaHttpWithSignal(
        baseUrl,
        bearer,
        proxy,
        signal,
      );
      if (result.kind !== "ok") throw new SandboxRefused(result);
      return result.response.sandboxes;
    }, LIST_POLL_MS),
    overrides: new Cells(
      (environmentId: string) => readHostOverridesSummary(cloud, environmentId),
      LIST_POLL_MS,
    ),
    async accept(environmentId) {
      const answer = await acceptEnvironmentInvitation(
        authnBaseUrl,
        requireBearer(account),
        environmentId,
      );
      await Promise.all([
        invitations.reread(),
        environments.reread(),
        hosts.reread(),
      ]);
      return answer;
    },
  };
}
