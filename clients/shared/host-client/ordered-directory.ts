import type {
  HostListItem,
  HostOwnerPrincipal,
} from "@traycer/protocol/host/host-status";
import {
  applyDirectoryRegistrations,
  applyHostKeyPinsGuarded,
  isHostKeyRowAdmitted,
  directoryRegistrationStore,
} from "./host-key-pin";
import {
  authorized,
  decideRegistration,
  newer,
  registration,
  registrationStatus,
  type Registration,
  type RegistrationOffer,
  type RegistrationRead,
  type RegistrationStore,
  type RegistryAuthority,
  type Settlement,
} from "./host-registration";

type Reason =
  | Exclude<Settlement["kind"], "accepted" | "unchanged" | "dirty">
  | "invalid"
  | "duplicate"
  | "excluded"
  | "unknown"
  | "pending"
  | "disputed";
type Display = Pick<HostListItem, "displayName" | "owner"> & {
  readonly observedAt: number;
};
export function isBlockingRefusal(reason: Reason): boolean {
  return (
    reason === "conflict" ||
    reason === "missing-key" ||
    reason === "save-failed"
  );
}

export type HostLookup =
  | {
      kind: "present";
      row: HostListItem;
      observedAt: number;
      /** Original permission for a served reply. New work also needs current status. */
      access(): boolean;
      status(): "current" | "first-k" | "stale";
    }
  | { kind: "withheld"; reason: Reason; display?: Display; cause?: unknown }
  | { kind: "withdrawn" | "absent" };

export type DirectoryGrant = Pick<HostOwnerPrincipal, "kind" | "id"> & {
  readonly joined: number;
};
export interface DirectoryMembership {
  readonly generation: number;
  readonly entries: readonly (readonly [string, DirectoryGrant])[];
}

interface Lookup {
  readonly membership: DirectoryMembership;
  /** Orders coverage across direct replies and live IPC deliveries. */
  readonly coverageRevision?: number;
  /** A covered list can still contain rows that cannot be opened. */
  readonly coverageLost?: AbortSignal;
  readonly ids: Iterable<string>;
  lookup(id: string): HostLookup;
}

export type DirectoryResult =
  | { kind: "failed"; cause: unknown }
  | { kind: "discarded" }
  | (Lookup & { kind: "partial" })
  | (Lookup & {
      kind: "complete";
      enumerate(): readonly HostListItem[] | null;
    });

export interface DirectoryRead extends RegistrationRead {
  coverageLost?(revision: number): void;
  /** Desktop can show an authorized refusal even with no admitted row. */
  listedRefusal?(row: HostListItem): void;
  /** Check in-flight desktop approvals before pin settlement can queue behind them.
   * Null means absent or invalid. Undefined means this read cannot decide. */
  checkReviews?(lookup: (id: string) => HostListItem | null | undefined): void;
  /** Live interest owns its own correction. A one-shot only spends a due check at issue. */
  readonly live?: {
    current(): boolean;
    bearer(): string;
    changed(
      view: Extract<DirectoryResult, { kind: "complete" | "partial" }>,
    ): void;
  };
}

interface Hint {
  revision: string;
  complete: boolean;
  valid(): boolean;
}
interface Caller {
  latest: number;
  spent: boolean;
  view: Map<string, Slot>;
  absent: Map<string, () => HostLookup>;
  hints: Map<string, Hint>;
  demand?: DirectoryRead;
}
interface Slot {
  access(): boolean;
  lookup(): HostLookup;
  display?: Display;
}
interface Membership {
  owner: HostOwnerPrincipal;
  suspended: boolean;
}

type Coverage = (id: string) => boolean;
const none: Coverage = () => false;
const withdrawn: Slot = {
  access: () => false,
  lookup: () => ({ kind: "withdrawn" }),
};

interface Population {
  sequence: number;
  ordinary: number;
  // Equivalent answers share one proof, including an empty answer.
  coverage: {
    ids?: ReadonlySet<string>;
    revision: number;
    lost: AbortController;
  };
  generation: number;
  joined: Map<string, number>;
  outstanding: Set<DirectoryIssue>;
  callers: WeakMap<object, Caller>;
  owners: Map<string, Membership>;
  correction: DirectoryIssue | null;
  disputed: Set<string>;
  outside: ReadonlySet<string> | null;
  contradictions: Set<string>;
}
const populations = new WeakMap<RegistryAuthority, Map<string, Population>>();

function populationFor(
  registry: string,
  authority: RegistryAuthority,
): Population {
  const scopes = populations.get(authority) ?? new Map<string, Population>();
  populations.set(authority, scopes);
  let scope = scopes.get(registry);
  if (!scope) {
    scope = {
      sequence: 0,
      ordinary: 0,
      generation: 0,
      coverage: { revision: 0, lost: new AbortController() },
      joined: new Map(),
      outstanding: new Set(),
      callers: new WeakMap(),
      owners: new Map(),
      correction: null,
      disputed: new Set(),
      outside: null,
      contradictions: new Set(),
    };
    scopes.set(registry, scope);
  }
  return scope;
}

function sameOwner(a: HostOwnerPrincipal, b: HostOwnerPrincipal) {
  return a.kind === b.kind && a.id === b.id;
}

/** Compare a window's session with this process's own directory. An
 * omission followed by a return creates a different membership even when
 * the owner, keys and registration all match. */
export function captureDirectorySession(
  authority: RegistryAuthority,
  registry: string,
  hostId: string,
  binding: Pick<
    HostListItem,
    "publicKey" | "pqPublicKey" | "registrationRevision"
  > & { owner: HostOwnerPrincipal | null },
): () => boolean {
  const scope = populations.get(authority)?.get(registry);
  const member = scope?.owners.get(hostId);
  const store = directoryRegistrationStore();
  if (
    !scope ||
    !member ||
    !store ||
    (binding.owner
      ? !sameOwner(member.owner, binding.owner)
      : binding.registrationRevision !== undefined)
  )
    return () => false;
  const original = authority.captureAccess?.();
  const row = { ...binding, hostId, owner: member.owner };
  return () =>
    scope.owners.get(hostId) === member &&
    !member.suspended &&
    store === directoryRegistrationStore() &&
    (original?.(hostId, member.owner) ?? true) &&
    registrationStatus(store, registry, authority, row) !== "stale";
}

function lookupView(
  scope: Population,
  slots: ReadonlyMap<string, Slot>,
  missing: (id: string) => HostLookup,
): Lookup {
  // Freeze active grants when the view is made. A retained view can be
  // projected again after a transfer, and a partial one may omit a member.
  const membership: DirectoryMembership = {
    generation: scope.generation,
    entries: Array.from(scope.owners, ([id, { owner }]) => {
      const joined = scope.joined.get(id);
      if (joined === undefined) throw new Error("Missing directory membership");
      return [id, { kind: owner.kind, id: owner.id, joined }];
    }),
  };
  return {
    membership,
    get ids() {
      return slots.keys();
    },
    lookup(id) {
      const slot = slots.get(id);
      return slot
        ? slot.access()
          ? slot.lookup()
          : { kind: "withdrawn" }
        : missing(id);
    },
  };
}

function directoryResult(
  view: Lookup,
  full: () => boolean,
  coverage: Population["coverage"],
  raw: ReadonlySet<string>,
): Extract<DirectoryResult, { kind: "complete" | "partial" }> {
  const enumerate = () => {
    if (coverage.lost.signal.aborted || !full()) return null;
    const rows: HostListItem[] = [];
    for (const id of view.ids) {
      const decision = view.lookup(id);
      if (decision.kind !== "present") return null;
      rows.push(decision.row);
    }
    return rows;
  };
  const result = Object.assign(view, { coverageRevision: coverage.revision });
  if (coverage.lost.signal.aborted || !full())
    return Object.assign(result, { kind: "partial" as const });
  coverage.ids = raw;
  if (enumerate() === null)
    return Object.assign(result, {
      kind: "partial" as const,
      coverageLost: coverage.lost.signal,
    });
  return Object.assign(result, {
    kind: "complete" as const,
    enumerate,
    coverageLost: coverage.lost.signal,
  });
}

/** Membership is ordered at issue. Exclusions outlive the reservation that
 * created them, so a late answer cannot reopen a settled disappearance. */
export class DirectoryIssue {
  private readonly scope: Population;
  private readonly caller: Caller;
  private readonly prior: ReadonlyMap<string, Slot>;
  private readonly stamp: number;
  private readonly overlap: boolean;
  private readonly originalAccess:
    | ((id: string, owner: HostOwnerPrincipal) => boolean)
    | undefined;
  private readonly heldDisputes: Set<string>;
  private readonly unreserved: ReadonlySet<string> | null;
  private readonly heldOutside: ReadonlySet<string> | null;
  private succeeded = false;
  private transport: AbortSignal | null = null;

  useTransport(signal: AbortSignal): void {
    this.transport = signal;
  }
  // These marks die with the outstanding request. An authorized omission
  // covers even IDs which no listener has looked up yet.
  private readonly losses: Coverage[] = [];
  private readonly established: Coverage;
  private readonly intervening = new Set<string>();
  // Only answers from later issues can contradict a pending first sighting.
  // Keep the raw IDs too so an omission covers even an unseen computer.
  private readonly later: {
    raw: ReadonlySet<string>;
    owners: ReadonlyMap<string, HostOwnerPrincipal>;
  }[] = [];
  private readonly exclusions: Coverage[] = [];
  private readonly reserved: Coverage;
  private readonly store = directoryRegistrationStore();
  readonly corrective: boolean;
  private finished = false;

  constructor(
    readonly registry: string,
    readonly read: DirectoryRead,
    correction: boolean,
  ) {
    const { authority } = read;
    const scope = populationFor(registry, authority);
    this.scope = scope;
    const generation = scope.generation;
    this.established = (id) =>
      scope.owners.has(id) && (scope.joined.get(id) ?? Infinity) <= generation;
    const key = read.caller ?? authority;
    const caller: Caller = scope.callers.get(key) ?? {
      latest: 0,
      spent: false,
      view: new Map<string, Slot>(),
      absent: new Map(),
      hints: new Map<string, Hint>(),
    };
    this.caller = caller;
    this.prior = new Map(caller.view);
    scope.callers.set(key, caller);
    this.originalAccess = authority.captureAccess?.();
    this.stamp = ++scope.sequence;
    this.overlap = Array.from(scope.outstanding).some(
      (other) =>
        other.stamp === scope.ordinary &&
        (other.caller !== caller || other === scope.correction) &&
        other.current(),
    );
    this.corrective =
      !scope.correction &&
      (correction ||
        scope.disputed.size > 0 ||
        scope.outside !== null ||
        scope.contradictions.size > 0 ||
        this.unmet());
    this.unreserved = scope.correction?.heldOutside ?? null;
    this.heldDisputes = this.corrective ? scope.disputed : new Set();
    this.heldOutside = this.corrective ? scope.outside : null;
    if (this.corrective) {
      const disputed = this.heldDisputes;
      const outside = this.heldOutside;
      this.reserved = (id) =>
        disputed.has(id) || (outside !== null && !outside.has(id));
      scope.disputed = new Set();
      scope.outside = null;
      scope.contradictions.clear();

      caller.hints.clear();
      if (outside || disputed.size)
        for (const active of scope.outstanding)
          active.exclusions.push(this.reserved);
      scope.correction = this;
    } else {
      this.reserved = none;
      if (
        scope.correction &&
        (scope.correction.heldOutside || scope.correction.heldDisputes.size)
      )
        this.exclusions.push(scope.correction.reserved);
    }
    caller.spent = this.corrective || !!scope.correction;
    scope.ordinary = this.stamp;
    if (!correction) {
      caller.latest = this.stamp;
      caller.demand = read;
    }
    scope.outstanding.add(this);
  }

  current(): boolean {
    return (
      !this.finished &&
      !this.read.authority.signal.aborted &&
      this.read.current() &&
      (this.scope.correction === this || this.caller.latest === this.stamp)
    );
  }

  private access(row: HostListItem): boolean {
    return (
      !this.losses.some((lost) => lost(row.hostId)) &&
      !!row.owner &&
      authorized(this.read.authority, row) &&
      (this.originalAccess?.(row.hostId, row.owner) ?? true)
    );
  }

  private excluded(id: string): boolean {
    return this.exclusions.some((exclusion) => exclusion(id));
  }

  private rights(capture: boolean) {
    const { scope, stamp, reserved, overlap, established } = this;
    const at = capture ? scope.ordinary : undefined;
    const exclusions = capture ? [...this.exclusions] : this.exclusions;
    const losses = capture ? [...this.losses] : this.losses;
    const intervening = capture ? new Set(this.intervening) : this.intervening;
    const later = capture ? [...this.later] : this.later;
    return (id: string, owner: HostOwnerPrincipal | void) => {
      if (exclusions.some((test) => test(id))) return "excluded";
      if (losses.some((test) => test(id))) return "lost";
      if (intervening.has(id)) return "positive";
      if (reserved(id)) return "member";
      if ((at ?? scope.ordinary) === stamp)
        return overlap ? "contested" : "member";
      if (established(id)) return "positive";
      let matching = false;
      for (const answer of later) {
        if (!answer.raw.has(id)) return "disputed";
        const decided = answer.owners.get(id);
        if (!decided) continue;
        if (owner && !sameOwner(decided, owner)) return "disputed";
        matching = true;
      }
      return overlap && !matching ? "contested" : "positive";
    };
  }

  private rememberOutside(raw: ReadonlySet<string>) {
    const { scope } = this;
    scope.outside = scope.outside
      ? new Set([...scope.outside].filter((id) => raw.has(id)))
      : raw;
  }

  private hint(
    id: string,
    owner: HostOwnerPrincipal,
    value: Registration,
  ): void {
    const { registrationRevision: revision, pqPublicKey } = value;
    if (revision === undefined) return;
    const hints = this.caller.hints;
    const old = hints.get(id);
    if (
      old?.valid() &&
      (newer(old.revision, revision) ||
        (old.revision === revision && old.complete))
    )
      return;
    const { authority } = this.read;
    const access = this.originalAccess;
    const scope = this.scope;
    const member = scope.owners.get(id);
    if (member && !sameOwner(member.owner, owner)) return;
    hints.set(id, {
      revision,
      complete: pqPublicKey !== null,
      valid: () =>
        !authority.signal.aborted &&
        (!member || scope.owners.get(id) === member) &&
        authority.canAccess(id, owner) &&
        (access?.(id, owner) ?? true),
    });
  }

  private unmet(): boolean {
    let due = false;
    for (const [id, hint] of this.caller.hints) {
      const state = this.store?.get(this.registry, id);
      const floor = (state?.pending ?? state?.accepted)?.registrationRevision;
      const slot = this.caller.view.get(id);
      const seen = slot?.access() ? slot.lookup() : null;
      if (
        !hint.valid() ||
        newer(floor, hint.revision) ||
        (seen?.kind === "present" &&
          !newer(hint.revision, seen.row.registrationRevision) &&
          !(hint.complete && seen.row.pqPublicKey === null)) ||
        (hint.revision === floor && !hint.complete && state?.pending)
      ) {
        this.caller.hints.delete(id);
      } else due = true;
    }
    return due;
  }

  /** The checking demand is separate. No original request waits for its GET. */
  finish(): DirectoryRead | null {
    const { scope, caller } = this;
    this.finished = true;
    scope.outstanding.delete(this);
    if (scope.correction === this) {
      if (!this.succeeded) {
        for (const id of this.heldDisputes) scope.disputed.add(id);
        if (this.heldOutside) this.rememberOutside(this.heldOutside);
      }
      scope.correction = null;
      return null;
    }
    const demand = caller.demand;
    if (
      caller.spent ||
      !demand?.live?.current() ||
      demand.authority.signal.aborted ||
      scope.correction ||
      Array.from(scope.outstanding).some(
        (active) => active.caller === caller && active.current(),
      )
    )
      return null;
    if (!scope.contradictions.size && !scope.disputed.size && !this.unmet())
      return null;
    return demand;
  }

  private held(
    id: string,
    reason: Reason,
    failure: Extract<Settlement, { kind: "save-failed" }> | void,
  ): Slot {
    const previous = reason === "excluded" ? undefined : this.prior.get(id);
    const retained = previous?.access() ? previous : undefined;
    const display = retained?.display;
    const { authority } = this.read;
    const access = retained?.access ?? (() => !authority.signal.aborted);
    return {
      access,
      display,
      lookup: () => ({
        kind: "withheld",
        reason,
        ...(display ? { display } : {}),
        ...(failure ? { cause: failure.cause } : {}),
      }),
    };
  }

  private admit(
    row: HostListItem,
    member: Membership,
    store: RegistrationStore | undefined,
    observedAt: number,
  ): Slot {
    const { hostId, displayName, owner } = row;
    const { authority } = this.read;
    const scope = this.scope;
    const registry = this.registry;
    const original = this.originalAccess;
    let revoked = false;
    const access = () => {
      if (
        !revoked &&
        scope.owners.get(hostId) === member &&
        owner &&
        authorized(authority, row) &&
        (original?.(hostId, owner) ?? true)
      )
        return true;
      revoked = true;
      return false;
    };
    const status = () =>
      !access() || member.suspended || store !== directoryRegistrationStore()
        ? "stale"
        : store
          ? registrationStatus(store, registry, authority, row)
          : isHostKeyRowAdmitted(hostId, row.publicKey, row.pqPublicKey ?? null)
            ? "current"
            : "stale";
    const display = { displayName, owner, observedAt };
    return {
      access,
      display,
      lookup: () =>
        status() === "current"
          ? { kind: "present", row, observedAt, access, status }
          : { kind: "withheld", reason: "stale", display },
    };
  }

  async accept(rows: readonly HostListItem[]): Promise<DirectoryResult> {
    const { scope, caller, store, registry, read } = this;
    const transport = this.transport;
    const eligible = () => !transport?.aborted && this.current();
    const groups = Map.groupBy(rows, (row) => row.hostId);
    if (groups.has("")) return { kind: "failed", cause: "invalid-id" };
    const slots = new Map<string, Slot>();
    const observedAt = Date.now();
    const permission = this.rights(false);
    const offers: RegistrationOffer[] = [];
    const earlier = [...scope.outstanding].filter(
      (other) => other.stamp < this.stamp,
    );
    const owners = new Map<string, HostOwnerPrincipal>();

    const valid = new Map<string, { value: Registration; row: HostListItem }>();
    for (const [id, group] of groups) {
      if (this.excluded(id)) {
        slots.set(id, this.held(id, "excluded"));
        continue;
      }
      const row = group[0];
      if (group.length !== 1) slots.set(id, this.held(id, "duplicate"));
      else if (
        !row.owner ||
        (row.owner.kind === "user" && row.owner.id !== read.authority.userId)
      )
        slots.set(id, this.held(id, "invalid"));
      else if (!this.access(row)) slots.set(id, withdrawn);
      else {
        const value = registration(row);
        if (value) valid.set(id, { value, row });
        else slots.set(id, this.held(id, "invalid"));
      }
    }
    const superseded = !eligible();
    for (const [id, { value, row }] of valid) {
      if (!this.access(row) || !row.owner) {
        slots.set(id, withdrawn);
        continue;
      }
      if (superseded || this.excluded(id)) {
        if (
          !this.finished &&
          !transport?.aborted &&
          read.current() &&
          !this.excluded(id)
        )
          this.hint(id, row.owner, value);
        slots.set(id, this.held(id, "excluded"));
        continue;
      }
      if (
        !store &&
        (!read.listedRefusal || value.registrationRevision !== undefined)
      ) {
        slots.set(id, this.held(id, "unavailable"));
        continue;
      }
      const member = scope.owners.get(id);
      const different = member && !sameOwner(member.owner, row.owner);
      const right = permission(id, row.owner);
      const disputed =
        right === "disputed" || (different && right === "positive");
      if (different || earlier.length) {
        const compared = decideRegistration(
          store?.get(registry, id) ?? null,
          value,
        );
        // A pending registration raises the floor for this computer across
        // owners. Only a complete pair can establish the new membership.
        if (typeof compared !== "string" && !compared.pending) {
          if (!disputed) owners.set(id, row.owner);
        } else if (
          different &&
          (typeof compared === "string" || right !== "member")
        ) {
          const reason =
            typeof compared === "string" ? compared : "missing-key";
          if (right === "member" && isBlockingRefusal(reason))
            read.listedRefusal?.(row);
          slots.set(id, this.held(id, reason));
          continue;
        }
      }
      if (disputed) {
        slots.set(id, this.held(id, "disputed"));
        continue;
      }
      if (different) {
        member.suspended = true;
        if (right !== "member") {
          scope.disputed.add(id);
          slots.set(id, this.held(id, "disputed"));
          continue;
        }
      }
      offers.push({
        hostId: id,
        value,
        minimum: null,
        latestListing: () => scope.ordinary === this.stamp,
        current: () => {
          if (!eligible() || !this.access(row)) return false;
          const right = permission(id, row.owner ?? undefined);
          if (right === "member") return true;
          if (right !== "positive" && right !== "contested") return false;
          const now = scope.owners.get(id);
          return !now || (!!row.owner && sameOwner(now.owner, row.owner));
        },
      });
    }
    if (superseded || !eligible()) return { kind: "discarded" };
    const coherent = read.authority.coverage === "coherent";
    const raw = new Set(groups.keys());
    for (const other of earlier) other.later.push({ raw, owners });
    const ordinary = scope.ordinary === this.stamp;
    const initial = this.rights(true);
    const clean = ordinary && !this.overlap;
    // Capture proof now. Later evidence can revoke it but cannot turn
    // an excluded or unknown ID into an actionable absence.
    const proves = (id: string) =>
      coherent && !raw.has(id) && initial(id) === "member";
    if (coherent && ordinary && this.overlap) {
      // When another read owns the complement, only its finite remainder
      // can be disputed here. An excluded omission creates no new demand.
      if (this.unreserved) {
        for (const id of this.unreserved)
          if (!raw.has(id) && initial(id) === "contested")
            scope.disputed.add(id);
      } else this.rememberOutside(raw);
    }
    if (coherent && (clean || this.heldOutside || this.heldDisputes.size)) {
      for (const other of scope.outstanding) {
        if (other !== this) other.losses.push(proves);
      }
    }
    // A raw sighting can contradict a prior absence even if its key never
    // settles. An excluded or overtaken answer has no such right.
    const prior = scope.coverage;
    const priorIds = prior.ids;
    const contradicts = (id: string) => {
      if (priorIds?.has(id)) return scope.owners.get(id)?.suspended === true;
      const right = initial(id);
      return (
        right === "member" || right === "contested" || right === "positive"
      );
    };
    if (
      priorIds &&
      (Array.from(raw).some(contradicts) || Array.from(priorIds).some(proves))
    ) {
      const revision = prior.revision + 1;
      scope.coverage = { revision, lost: new AbortController() };
      prior.lost.abort();
      read.coverageLost?.(revision);
      if (!eligible() || scope.coverage.revision !== revision)
        return { kind: "discarded" };
    }
    read.checkReviews?.((id) => {
      if (!raw.has(id)) return proves(id) ? null : undefined;
      const row = valid.get(id)?.row;
      const right = initial(id, row?.owner ?? undefined);
      if (right === "excluded" || right === "lost" || right === "disputed")
        return undefined;
      return row ?? null;
    });
    const coverage = scope.coverage;
    const generation = scope.generation;
    const authority = read.authority;
    const stillAbsent = (id: string): boolean =>
      !coverage.lost.signal.aborted &&
      (scope.joined.get(id) ?? 0) <= generation &&
      !scope.owners.has(id) &&
      !scope.disputed.has(id);
    const missing = (id: string): HostLookup => {
      if (authority.signal.aborted) return { kind: "withdrawn" };
      if (initial(id) === "excluded")
        return { kind: "withheld", reason: "excluded" };
      if (!proves(id) || !stillAbsent(id))
        return { kind: "withheld", reason: "unknown" };
      return { kind: "absent" };
    };
    const remove = (id: string) => {
      caller.view.delete(id);
      const absence: HostLookup = { kind: "absent" };
      caller.absent.set(id, () => {
        if (authority.signal.aborted) return { kind: "withdrawn" };
        return stillAbsent(id)
          ? absence
          : { kind: "withheld", reason: "unknown" };
      });
    };
    for (const [id, member] of scope.owners) {
      if (raw.has(id)) continue;
      if (proves(id)) {
        scope.owners.delete(id);
        scope.generation++;
        remove(id);
      } else if (
        initial(id) === "contested" ||
        (!coherent && initial(id) === "member")
      ) {
        member.suspended = true;
        if (coherent) scope.disputed.add(id);
        slots.set(id, this.held(id, "unknown"));
      }
    }
    // Another caller may already have removed the shared member. Apply
    // this read's own proof to its view independently of that membership.
    for (const id of caller.view.keys()) {
      if (proves(id)) remove(id);
    }
    const finality = () => {
      const version = scope.generation;
      const complete =
        coherent &&
        clean &&
        !this.exclusions.length &&
        !this.losses.length &&
        scope.ordinary === this.stamp &&
        !this.intervening.size;
      return () =>
        complete && !authority.signal.aborted && version === scope.generation;
    };
    const published = new Map<string, Slot>();
    const publish = (complete: () => boolean) => {
      if (!eligible()) return;
      let updated = false;
      for (const [id, slot] of slots) {
        if (published.get(id) === slot) continue;
        published.set(id, slot);
        const right = permission(id);
        if (right === "excluded" || right === "lost" || right === "disputed")
          continue;
        if (right === "positive") {
          const previous = caller.view.get(id);
          if (
            caller.latest > this.stamp ||
            slot.lookup().kind !== "present" ||
            (previous?.access() && previous.lookup().kind === "present")
          )
            continue;
        }
        if (slot.access()) {
          caller.view.set(id, slot);
          caller.absent.delete(id);
          updated = true;
        } else if (caller.view.get(id)?.access() === false)
          caller.view.delete(id);
      }
      if (
        !read.live?.current() ||
        !eligible() ||
        !(
          updated ||
          scope.ordinary === this.stamp ||
          this.heldOutside ||
          this.heldDisputes.size
        )
      )
        return;
      const snapshot = new Map(caller.view);
      const absent = new Map(caller.absent);
      const intact =
        slots.size === snapshot.size &&
        [...slots].every(([id, slot]) => snapshot.get(id) === slot);
      const view = directoryResult(
        lookupView(scope, snapshot, (id) => {
          const prior = absent.get(id)?.();
          return prior?.kind === "absent" || prior?.kind === "withdrawn"
            ? prior
            : missing(id);
        }),
        () => intact && complete(),
        coverage,
        raw,
      );
      try {
        read.live.changed(view);
      } catch {
        console.error("[host-directory] listener failed");
      }
    };
    if (offers.length) {
      // A strict write may finish after other offers. Earlier receipts are
      // final for those IDs, even if the rest of the batch later fails.
      let settled: Set<string> | undefined;
      const merge = (
        receipts: ReadonlyMap<string, Settlement>,
        final: boolean,
      ) => {
        for (const { hostId: id } of offers) {
          const row = groups.get(id)?.[0];
          if (!row) continue;
          const receipt = receipts.get(id);
          if (this.excluded(id)) slots.set(id, this.held(id, "excluded"));
          else if (!this.access(row) || !row.owner) slots.set(id, withdrawn);
          else if (permission(id, row.owner) === "disputed")
            slots.set(id, this.held(id, "disputed"));
          else if (settled?.has(id)) continue;
          else if (!receipt) {
            slots.set(id, this.held(id, final ? "unavailable" : "pending"));
            continue;
          } else if (
            receipt.kind === "accepted" ||
            receipt.kind === "unchanged" ||
            receipt.kind === "dirty"
          ) {
            if (
              store &&
              registrationStatus(store, registry, read.authority, row) !==
                "current"
            ) {
              slots.set(id, this.held(id, "stale"));
              continue;
            }
            let member = scope.owners.get(id);
            if (!member || !sameOwner(member.owner, row.owner)) {
              if (member && permission(id) !== "member") {
                slots.set(id, this.held(id, "disputed"));
                continue;
              }
              if (member) {
                for (const other of scope.outstanding)
                  if (other !== this)
                    other.losses.push((candidate) => candidate === id);
              }
              scope.joined.set(id, ++scope.generation);
              member = { owner: row.owner, suspended: false };
              scope.owners.set(id, member);
            } else {
              // A matching authorized positive can earn an admission even
              // after losing ordinary rights. It cannot change the owner.
              member.suspended = false;
            }
            // A reaffirmation of existing membership can veto an in-flight
            // transfer. A new member cannot veto a later answer.
            for (const other of scope.outstanding)
              if (other !== this && other.established(id))
                other.intervening.add(id);
            slots.set(id, this.admit(row, member, store, observedAt));
          } else {
            if (isBlockingRefusal(receipt.kind)) read.listedRefusal?.(row);
            if (
              receipt.kind === "conflict" &&
              !this.corrective &&
              row.registrationRevision !== undefined
            )
              scope.contradictions.add(id);
            slots.set(
              id,
              this.held(
                id,
                receipt.kind,
                receipt.kind === "save-failed" ? receipt : undefined,
              ),
            );
          }
        }
      };
      let receipts: ReadonlyMap<string, Settlement>;
      try {
        if (!store) {
          // Validate the entire answer and reserve membership before touching
          // legacy pins. A refusal from an ordered store never enters here.
          const legacy = new Map<string, Settlement>();
          for (const offer of offers) {
            const row = valid.get(offer.hostId)?.row;
            const current = () =>
              !directoryRegistrationStore() && offer.current();
            if (!row || !current()) continue;
            try {
              const pinned = await applyHostKeyPinsGuarded([row], current);
              if (!current()) continue;
              pinned.notify();
              if (!current()) continue;
              if (pinned.hosts.length)
                legacy.set(row.hostId, { kind: "unchanged" });
              else legacy.set(row.hostId, { kind: "conflict" });
            } catch (cause) {
              legacy.set(row.hostId, { kind: "save-failed", cause });
            }
          }
          receipts = legacy;
        } else
          receipts = await applyDirectoryRegistrations(
            store,
            registry,
            offers,
            read.info,
            (ready) => {
              if (!eligible() || store !== directoryRegistrationStore()) return;
              merge(ready, false);
              for (const id of ready.keys()) (settled ??= new Set()).add(id);
              publish(() => false);
            },
          );
      } catch (cause) {
        receipts = new Map(
          offers.map(({ hostId }) => [
            hostId,
            { kind: "save-failed" as const, cause },
          ]),
        );
      }
      if (!eligible()) return { kind: "discarded" };
      merge(receipts, true);
    }
    if (!eligible()) return { kind: "discarded" };
    this.succeeded = true;
    const full = finality();
    publish(full);
    if (!eligible()) return { kind: "discarded" };
    return directoryResult(
      lookupView(scope, slots, missing),
      full,
      coverage,
      raw,
    );
  }
}
