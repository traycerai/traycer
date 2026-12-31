import type {
  HostListItem,
  HostOwnerPrincipal,
} from "@traycer/protocol/host/host-status";
import {
  applyDirectoryRegistrations,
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

interface Lookup {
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

function lookupView(
  slots: ReadonlyMap<string, Slot>,
  missing: (id: string) => HostLookup,
): Lookup {
  return {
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
): Extract<DirectoryResult, { kind: "complete" | "partial" }> {
  const enumerate = () => {
    if (!full()) return null;
    const rows: HostListItem[] = [];
    for (const id of view.ids) {
      const decision = view.lookup(id);
      if (decision.kind !== "present") return null;
      rows.push(decision.row);
    }
    return rows;
  };
  return enumerate() === null
    ? Object.assign(view, { kind: "partial" as const })
    : Object.assign(view, { kind: "complete" as const, enumerate });
}

/** Membership is ordered at issue. Exclusions outlive the reservation that
 * created them, so a late answer cannot reopen a settled disappearance. */
export class DirectoryIssue {
  private readonly scope: Population;
  private readonly caller: Caller;
  private readonly stamp: number;
  private readonly overlap: boolean;
  private readonly originalAccess:
    | ((id: string, owner: HostOwnerPrincipal) => boolean)
    | undefined;
  private readonly heldDisputes: Set<string>;
  private readonly heldOutside: ReadonlySet<string> | null;
  private succeeded = false;
  private transport: AbortSignal | null = null;

  useTransport(signal: AbortSignal): void {
    this.transport = signal;
  }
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
    const key = read.caller ?? authority;
    const caller: Caller = scope.callers.get(key) ?? {
      latest: 0,
      spent: false,
      view: new Map<string, Slot>(),
      hints: new Map<string, Hint>(),
    };
    this.caller = caller;
    scope.callers.set(key, caller);
    this.originalAccess = authority.captureAccess?.();
    this.stamp = ++scope.sequence;
    this.overlap = Array.from(scope.outstanding).some(
      (other) => other.stamp === scope.ordinary && other.current(),
    );
    this.corrective =
      !scope.correction &&
      (correction ||
        scope.disputed.size > 0 ||
        scope.outside !== null ||
        scope.contradictions.size > 0 ||
        this.unmet());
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
      !!row.owner &&
      authorized(this.read.authority, row) &&
      (this.originalAccess?.(row.hostId, row.owner) ?? true)
    );
  }

  private excluded(id: string): boolean {
    return this.exclusions.some((exclusion) => exclusion(id));
  }

  private decides(id: string): boolean {
    return (
      !this.excluded(id) &&
      (this.reserved(id) || this.stamp === this.scope.ordinary)
    );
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
    hints.set(id, {
      revision,
      complete: pqPublicKey !== null,
      valid: () =>
        !authority.signal.aborted &&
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
        if (this.heldOutside) scope.outside = this.heldOutside;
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
    const previous =
      reason === "excluded" ? undefined : this.caller.view.get(id);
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
    store: RegistrationStore,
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
        : registrationStatus(store, registry, authority, row);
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
    const offers: RegistrationOffer[] = [];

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
      if (!store) {
        slots.set(id, this.held(id, "unavailable"));
        continue;
      }
      const member = scope.owners.get(id);
      const different = member && !sameOwner(member.owner, row.owner);
      if (
        !this.reserved(id) &&
        (scope.disputed.has(id) ||
          (different && (this.overlap || !this.decides(id))))
      ) {
        const known = store.get(registry, id);
        const compared = decideRegistration(known, value);
        if (typeof compared === "string" || compared.pending) {
          slots.set(
            id,
            this.held(
              id,
              typeof compared === "string" ? compared : "missing-key",
            ),
          );
          continue;
        }
        if (member) member.suspended = true;
        scope.disputed.add(id);
        slots.set(id, this.held(id, "disputed"));
        continue;
      }
      if (different && this.decides(id)) {
        const compared = decideRegistration(store.get(registry, id), value);
        if (typeof compared !== "string" && !compared.pending)
          member.suspended = true;
      }

      offers.push({
        hostId: id,
        value,
        minimum: null,
        current: () => eligible() && !this.excluded(id) && this.access(row),
      });
    }
    if (superseded || !eligible()) return { kind: "discarded" };
    const coherent = read.authority.coverage === "coherent";
    const uncertain = this.overlap && !this.corrective;
    const raw = new Set(groups.keys());
    if (uncertain && scope.ordinary === this.stamp) {
      if (coherent) scope.outside = raw;
      for (const other of scope.outstanding)
        if (other !== this && other !== scope.correction)
          other.exclusions.push((id) => !raw.has(id));
    }
    const missing = (id: string): HostLookup => {
      if (read.authority.signal.aborted) return { kind: "withdrawn" };
      if (this.excluded(id)) return { kind: "withheld", reason: "excluded" };
      if (!coherent || !this.decides(id) || (uncertain && !this.reserved(id)))
        return { kind: "withheld", reason: "unknown" };
      return { kind: "absent" };
    };
    for (const [id, member] of scope.owners) {
      if (raw.has(id) || !this.decides(id)) continue;

      if (missing(id).kind === "absent") {
        scope.owners.delete(id);
        caller.view.delete(id);
      } else {
        member.suspended = true;
        if (coherent) scope.disputed.add(id);
        slots.set(id, this.held(id, "unknown"));
      }
    }
    const full = () =>
      coherent &&
      !uncertain &&
      this.exclusions.length === 0 &&
      !read.authority.signal.aborted &&
      (scope.ordinary === this.stamp || scope.correction === this);
    const publish = (complete: () => boolean) => {
      if (!eligible()) return;
      for (const [id, slot] of slots) {
        if (!this.decides(id)) continue;
        if (slot.access()) caller.view.set(id, slot);
        else if (caller.view.get(id)?.access() === false)
          caller.view.delete(id);
      }
      if (
        read.live?.current() &&
        eligible() &&
        (this.stamp === scope.ordinary ||
          this.heldOutside ||
          this.heldDisputes.size)
      )
        read.live.changed(
          directoryResult(lookupView(caller.view, missing), complete),
        );
    };
    if (store && offers.length) {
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
              registrationStatus(store, registry, read.authority, row) !==
              "current"
            ) {
              slots.set(id, this.held(id, "stale"));
              continue;
            }
            let member = scope.owners.get(id);
            if (!member || !sameOwner(member.owner, row.owner)) {
              if (!this.decides(id) && member) {
                slots.set(id, this.held(id, "disputed"));
                continue;
              }
              member = { owner: row.owner, suspended: false };
              scope.owners.set(id, member);
            } else if (this.decides(id)) member.suspended = false;
            slots.set(id, this.admit(row, member, store, observedAt));
          } else {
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
    publish(full);
    if (!eligible()) return { kind: "discarded" };
    return directoryResult(lookupView(slots, missing), full);
  }
}
