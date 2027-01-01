import { sameSignInSession } from "@traycer-clients/shared/auth/jwt-exp";
import { isHostKeyRowAdmitted } from "@traycer-clients/shared/host-client/host-key-pin";
import {
  memoryRegistrations,
  registrationStatus,
} from "@traycer-clients/shared/host-client/host-registration";
import type {
  DirectoryResult,
  HostLookup,
} from "@traycer-clients/shared/host-client/ordered-directory";
import { hostRegistryUrl } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { NativeHostListings } from "@traycer-clients/shared/platform/runner-host";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import type {
  DesktopDirectory,
  RegisteredHostsPush,
} from "../ipc-contracts/host-types";
import type { DesktopAuthSessionSnapshot } from "../ipc-contracts/window-types";

type Owner = { kind: string; id: string; since: number };
type View = Extract<DirectoryResult, { kind: "partial" | "complete" }>;

export class DesktopListings implements NativeHostListings {
  private readonly views = new WeakMap<HostListResponse, View>();
  private readonly stages = new Set<() => (() => void) | null>();
  private latest: {
    read: number;
    response: HostListResponse;
    identity: string;
  } | null = null;
  // Changing or withdrawing an owner retires captured access permanently.
  private readonly owners = new Map<string, Owner>();
  private coverageRevision = 0;
  private coverage = new AbortController();
  private serial = 0;
  private login = new AbortController();
  private token: string | null = null;
  private user: string | null = null;

  constructor(private readonly service: string) {}

  started() {
    return this.serial;
  }
  begin(bearer: string) {
    this.token ??= bearer;
    ++this.serial;
    return this.login.signal;
  }
  change(session: DesktopAuthSessionSnapshot) {
    if (
      session.status !== "signed-in" ||
      ("verified" in session && session.verified === false) ||
      !session.token ||
      (this.user && session.profile?.userId !== this.user) ||
      (this.token && !sameSignInSession(this.token, session.token))
    )
      this.clear();
    this.user = session.profile?.userId ?? null;
    this.token = session.token;
  }
  revoke(token: string) {
    if (this.token !== null && this.token !== token) return false;
    this.clear();
    return true;
  }
  clear() {
    this.owners.clear();
    this.coverageRevision = 0;
    this.coverage.abort();
    this.coverage = new AbortController();
    this.login.abort();
    this.login = new AbortController();
    this.latest = null;
    this.token = null;
    this.user = null;
  }
  directoryFor(response: HostListResponse) {
    return this.views.get(response);
  }
  current(identity: string, bearer: string) {
    if (
      !this.latest ||
      identity !== this.latest.identity ||
      (this.token && this.token !== bearer)
    )
      return null;
    return { read: this.latest.read, response: this.latest.response };
  }
  subscribe(stage: () => (() => void) | null) {
    this.stages.add(stage);
    stage()?.();
    return () => {
      this.stages.delete(stage);
    };
  }

  private advanceCoverage(revision: number) {
    if (revision <= this.coverageRevision) return;
    this.coverageRevision = revision;
    const old = this.coverage;
    this.coverage = new AbortController();
    old.abort();
  }

  publish(push: RegisteredHostsPush) {
    if (!push.identityKey || (this.user && this.user !== push.identityKey))
      return;
    if ("coverageLost" in push) {
      this.advanceCoverage(push.coverageLost);
      return;
    }
    this.user = push.identityKey;
    const response = { ...push.response };
    if (push.directory)
      this.attach(response, push.directory, this.login.signal);
    this.latest = { read: ++this.serial, response, identity: push.identityKey };
    const releases = Array.from(this.stages, (stage) => stage());
    for (const release of releases) release?.();
    return response;
  }

  attach(
    response: HostListResponse,
    directory: DesktopDirectory,
    signal: AbortSignal,
  ) {
    const revision = directory.coverageRevision ?? 0;
    this.advanceCoverage(revision);
    const current = revision === this.coverageRevision;
    const coverageLost = current ? this.coverage.signal : AbortSignal.abort();
    const registry = hostRegistryUrl(this.service);
    const rows = new Map(response.hosts.map((row) => [row.hostId, row]));
    const decisions = new Map(directory.decisions);
    const captured = new Map<string, Owner>();
    if (current && directory.complete) {
      for (const id of this.owners.keys())
        if (!decisions.has(id)) this.owners.delete(id);
    }
    for (const [id, decision] of decisions) {
      if (decision.kind === "withdrawn" || decision.kind === "absent") {
        if (current) this.owners.delete(id);
        continue;
      }
      const prior = this.owners.get(id);
      const owner =
        decision.kind === "present" ? rows.get(id)?.owner : undefined;
      if (owner) {
        const matches = prior?.kind === owner.kind && prior.id === owner.id;
        // A delayed delivery may retain a continuous neighbour, but it
        // cannot install a removed owner or borrow a later grant.
        if (!current && (!matches || prior.since > revision)) {
          decisions.set(id, { kind: "withdrawn" });
          continue;
        }
        if (!matches)
          this.owners.set(id, {
            kind: owner.kind,
            id: owner.id,
            since: revision,
          });
      }
      const member = this.owners.get(id);
      if (member) captured.set(id, member);
    }
    const lookup = (id: string): HostLookup => {
      const member = captured.get(id);
      const access = () =>
        !signal.aborted && (!member || this.owners.get(id) === member);
      if (!access()) return { kind: "withdrawn" };
      const decision = decisions.get(id);
      if (!decision || decision.kind === "absent")
        return directory.complete && !coverageLost.aborted
          ? { kind: "absent" }
          : { kind: "withheld", reason: "unknown" };
      if (decision.kind !== "present") return decision;
      const row = rows.get(id);
      if (!row?.owner) return { kind: "withheld", reason: "invalid" };
      const authority = { signal, userId: row.owner.id, canAccess: access };
      const status = () => {
        if (!access()) return "stale";
        if (
          row.registrationRevision !== undefined ||
          memoryRegistrations.get(registry, id) ||
          memoryRegistrations.legacy(registry, id)
        )
          return registrationStatus(
            memoryRegistrations,
            registry,
            authority,
            row,
          );
        return isHostKeyRowAdmitted(id, row.publicKey, row.pqPublicKey ?? null)
          ? "current"
          : "stale";
      };
      const { observedAt } = decision;
      return status() === "current"
        ? { kind: "present", row, observedAt, access, status }
        : {
            kind: "withheld",
            reason: "stale",
            display: {
              displayName: row.displayName,
              owner: row.owner,
              observedAt,
            },
          };
    };
    const ids = [...decisions.keys()];
    this.views.set(
      response,
      directory.complete
        ? {
            kind: "complete",
            coverageLost,
            lookup,
            ids,
            enumerate: () =>
              !signal.aborted &&
              !coverageLost.aborted &&
              ids.every((id) => lookup(id).kind === "present")
                ? response.hosts
                : null,
          }
        : { kind: "partial", lookup, ids },
    );
  }
}
