import { sameSignInSession } from "@traycer-clients/shared/auth/jwt-exp";
import {
  directoryRegistrationStore,
  sameHostStaticKey,
} from "@traycer-clients/shared/host-client/host-key-pin";
import {
  authorized,
  registrationStatus,
  type RegistryAuthority,
} from "@traycer-clients/shared/host-client/host-registration";
import type {
  DirectoryResult,
  HostLookup,
} from "@traycer-clients/shared/host-client/ordered-directory";
import { hostRegistryUrl } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { RemoteRegistration } from "@traycer-clients/shared/host-transport/remote/remote-registration";
import type {
  HostListItem,
  HostListResponse,
} from "@traycer/protocol/host/host-status";
import { isBlockingRefusal } from "./ordered-directory";
import type { BlockedHost } from "./remote-fetcher";
export interface SavedHosts {
  read(identity: string): readonly HostListItem[] | null;
  /** Nothing live has been seen of this computer since a release saved it. */
  unobserved(row: HostListItem): boolean;
  save(
    identity: string,
    hosts: readonly HostListItem[],
    current: () => boolean,
  ): void;
}

export type PhoneView = Extract<
  DirectoryResult,
  { kind: "partial" | "complete" }
>;
type Admission = Extract<HostLookup, { kind: "present" }>;

/** The keys a caller took from a listing, checked against the live one. */
export interface ListedHostKey {
  readonly publicKey: string;
  readonly pqPublicKey: string | null;
  readonly registrationRevision?: string;
}

interface Login {
  readonly userId: string;
  /** `null` while only the saved list has been read for this account. */
  bearer: string | null;
  readonly lifetime: AbortController;
  /** One for the whole sign-in, so every connection of it shares a session. */
  readonly authority: RegistryAuthority;
  readonly seeds: Map<string, Seed>;
}

/** A computer from the saved list, dialed before the registry answers. */
interface Seed {
  readonly admission: Admission;
  settle(decision: HostLookup): void;
}

/**
 * What the phone, or a browser tab, may connect to: its listings, and the
 * saved list until the first of them answers.
 */
export class PhoneListings {
  private readonly views = new WeakMap<HostListResponse, PhoneView>();
  private newest: PhoneView | null = null;
  private login: Login | null = null;

  constructor(
    private readonly service: string,
    /** `null` in a browser tab, which keeps nothing between loads. */
    private readonly savedHosts: SavedHosts | null,
    private readonly blocked: { readonly staging: boolean } | null,
  ) {}

  /** The authority every read of this sign-in shares. */
  begin(userId: string, bearer: string | null): RegistryAuthority {
    const held = this.login;
    if (
      held?.userId === userId &&
      (held.bearer === null ||
        bearer === null ||
        sameSignInSession(held.bearer, bearer))
    ) {
      held.bearer = bearer ?? held.bearer;
      return held.authority;
    }
    this.end();
    const lifetime = new AbortController();
    const authority: RegistryAuthority = {
      userId,
      // The list endpoints answer from one directory snapshot.
      coverage: "coherent",
      signal: lifetime.signal,
      canAccess: (_id, owner) => owner.kind === "team" || owner.id === userId,
    };
    this.login = {
      userId,
      bearer,
      lifetime,
      authority,
      seeds: new Map(),
    };
    return authority;
  }

  /** The stored sign-in changed. A refreshed credential keeps its access. */
  follow(
    stored: { readonly userId: string; readonly bearer: string } | null,
  ): void {
    if (stored === null) this.end();
    else if (this.login !== null) this.begin(stored.userId, stored.bearer);
  }

  private end(): void {
    const ended = this.login;
    this.login = null;
    this.newest = null;
    ended?.lifetime.abort();
  }

  saved(userId: string): readonly HostListItem[] | null {
    const rows = this.savedHosts?.read(userId);
    if (!rows) return null;
    const authority = this.begin(userId, null);
    const login = this.login;
    if (login === null) return null;
    return rows.filter((row) => {
      if (!authorized(authority, row)) return false;
      if (!login.seeds.has(row.hostId))
        login.seeds.set(row.hostId, this.seed(authority, row));
      return true;
    });
  }

  private seed(authority: RegistryAuthority, row: HostListItem): Seed {
    const registry = hostRegistryUrl(this.service);
    let ended = false;
    let withheld = false;
    let confirmed: Admission | null = null;
    const access = (): boolean =>
      !ended && !authority.signal.aborted && (confirmed?.access() ?? true);
    return {
      admission: {
        kind: "present",
        row,
        observedAt: 0,
        access,
        status: () => {
          if (!access()) return "stale";
          // A computer the listing turns away is hidden, so nothing more goes
          // out under its saved entry either.
          if (confirmed ? confirmed.status() === "stale" : withheld)
            return "stale";
          if (this.savedHosts?.unobserved(row)) return "current";
          const store = directoryRegistrationStore();
          if (!store) return "stale";
          return registrationStatus(store, registry, authority, row);
        },
      },
      settle(decision) {
        if (ended || confirmed) return;
        if (decision.kind === "present") {
          const { owner } = decision.row;
          if (owner?.kind === row.owner?.kind && owner?.id === row.owner?.id)
            confirmed = decision;
          else ended = true;
        } else if (
          decision.kind !== "withheld" ||
          decision.reason === "invalid"
        )
          ended = true;
        else withheld = true;
      },
    };
  }

  /** {@link bind}, as the newest listing of this sign-in. */
  adopt(view: PhoneView): HostListResponse {
    const response = this.bind(view);
    for (const [id, seed] of this.login?.seeds ?? [])
      seed.settle(view.lookup(id));
    this.newest = view;
    return response;
  }

  /**
   * Binds the rows a read admitted to its live decisions. The phone shows no
   * name for a computer it turns away.
   */
  bind(view: PhoneView): HostListResponse {
    const { lookup } = view;
    if (!this.blocked)
      Object.assign(view, {
        lookup(id: string): HostLookup {
          const decision = lookup(id);
          return decision.kind === "withheld" && decision.display
            ? { ...decision, display: undefined }
            : decision;
        },
      });
    const hosts: HostListItem[] = [];
    const blockedHosts: BlockedHost[] = [];
    for (const id of view.ids) {
      const decision = view.lookup(id);
      if (decision.kind === "present") hosts.push(decision.row);
      else if (
        this.blocked &&
        decision.kind === "withheld" &&
        isBlockingRefusal(decision.reason)
      )
        blockedHosts.push({
          hostId: id,
          displayName: decision.display?.displayName ?? null,
          canVerify: false,
          staging: this.blocked.staging,
        });
    }
    const response = {
      hosts,
      ...(blockedHosts.length ? { blockedHosts } : {}),
    };
    this.views.set(response, view);
    return response;
  }

  /** The listing without the rows turned away since; itself when none was. */
  admitted(response: HostListResponse): HostListResponse {
    const view = this.views.get(response);
    if (!view) return response;
    const hosts = response.hosts.filter(
      ({ hostId }) => view.lookup(hostId).kind === "present",
    );
    if (hosts.length === response.hosts.length) return response;
    const current = { ...response, hosts };
    this.views.set(current, view);
    return current;
  }

  viewOf(response: HostListResponse): PhoneView | undefined {
    return this.views.get(response);
  }

  /** Whether the newest listing still admits a computer under these keys. */
  admits(hostId: string, key: ListedHostKey): boolean {
    const decision = this.newest?.lookup(hostId);
    return (
      decision?.kind === "present" &&
      decision.row.registrationRevision === key.registrationRevision &&
      decision.row.pqPublicKey === key.pqPublicKey &&
      sameHostStaticKey(hostId, decision.row.publicKey, key.publicKey)
    );
  }

  registrationOf(
    view: DirectoryResult | null,
    hostId: string,
  ): RemoteRegistration | null {
    const { login } = this;
    if (login === null) return null;
    const shown = view ?? this.newest;
    // Until a listing answers, a saved computer stands for itself.
    const admission =
      shown === null
        ? login.seeds.get(hostId)?.admission
        : "lookup" in shown
          ? shown.lookup(hostId)
          : undefined;
    return admission?.kind === "present"
      ? {
          registry: hostRegistryUrl(this.service),
          authority: login.authority,
          admission,
        }
      : null;
  }

  save(userId: string, view: DirectoryResult): void {
    const { login } = this;
    if (!this.savedHosts || login?.userId !== userId || !("lookup" in view))
      return;
    const admitted: Admission[] = [];
    for (const id of view.ids) {
      const decision = view.lookup(id);
      if (decision.kind === "present") admitted.push(decision);
    }
    this.savedHosts.save(
      userId,
      admitted.map(({ row }) => row),
      () =>
        !login.lifetime.signal.aborted &&
        admitted.every((admission) => admission.access()),
    );
  }
}
