import { sameSignInSession } from "@traycer-clients/shared/auth/jwt-exp";
import {
  heldHostPqKey,
  isHostKeyRowAdmitted,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  memoryRegistrations,
  registrationStatus,
  type RegistryAuthority,
} from "@traycer-clients/shared/host-client/host-registration";
import type {
  DirectoryGrant,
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
  private owners = new Map<string, DirectoryGrant>();
  private generation = -1;
  private coverageRevision = 0;
  private coverage = new AbortController();
  private serial = 0;
  private login = new AbortController();
  private token: string | null = null;
  private user: string | null = null;
  /** One for the whole login, so every connection of it shares a session. */
  private authority: RegistryAuthority | null = null;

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
    this.generation = -1;
    this.coverageRevision = 0;
    this.coverage.abort();
    this.coverage = new AbortController();
    this.login.abort();
    this.login = new AbortController();
    this.latest = null;
    this.token = null;
    this.user = null;
    this.authority = null;
  }
  directoryFor(response: HostListResponse) {
    return this.views.get(response);
  }
  registrationOf(view: DirectoryResult | null, hostId: string) {
    const admission = view && "lookup" in view ? view.lookup(hostId) : null;
    if (admission?.kind !== "present" || this.user === null) return null;
    this.authority ??= {
      userId: this.user,
      signal: this.login.signal,
      canAccess: (id, owner) => {
        const grant = this.owners.get(id);
        return grant?.kind === owner.kind && grant.id === owner.id;
      },
    };
    return {
      registry: hostRegistryUrl(this.service),
      authority: this.authority,
      admission,
    };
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
    const coverageLost =
      revision === this.coverageRevision
        ? this.coverage.signal
        : AbortSignal.abort();
    const registry = hostRegistryUrl(this.service);
    const rows = new Map(response.hosts.map((row) => [row.hostId, row]));
    const decisions = new Map(directory.decisions);
    const { generation, entries } = directory.membership;
    const captured = new Map(entries);
    if (generation > this.generation) {
      this.generation = generation;
      this.owners = captured;
    }
    const lookup = (id: string): HostLookup => {
      const member = captured.get(id);
      const decision = decisions.get(id);
      // A retained display belongs to the original grant too. Rejoining
      // under the same owner never makes an earlier capture current.
      const access = () => {
        if (signal.aborted) return false;
        if (!member) return true;
        const current = this.owners.get(id);
        return (
          current?.joined === member.joined &&
          current.kind === member.kind &&
          current.id === member.id
        );
      };
      if (!access()) return { kind: "withdrawn" };
      if (!decision || decision.kind === "absent")
        return directory.complete && !coverageLost.aborted
          ? { kind: "absent" }
          : { kind: "withheld", reason: "unknown" };
      const row = rows.get(id);
      const owner =
        decision.kind === "withheld" ? decision.display?.owner : row?.owner;
      if (owner && (owner.kind !== member?.kind || owner.id !== member.id))
        return { kind: "withdrawn" };
      if (decision.kind !== "present") return decision;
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
        const offered = row.pqPublicKey ?? null;
        if (isHostKeyRowAdmitted(id, row.publicKey, offered)) return "current";
        const held = offered === null ? heldHostPqKey(id, row.publicKey) : null;
        return held !== null && isHostKeyRowAdmitted(id, row.publicKey, held)
          ? "first-k"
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
      directory.complete &&
        ids.every((id) => decisions.get(id)?.kind === "present")
        ? {
            kind: "complete",
            membership: directory.membership,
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
        : {
            kind: "partial",
            membership: directory.membership,
            lookup,
            ids,
            ...(directory.complete && { coverageLost }),
          },
    );
  }
}
