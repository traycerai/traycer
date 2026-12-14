import type { DesktopStateAdmission } from "../../ipc-contracts/desktop-state-types";
import type { DesktopAuthSessionSnapshot } from "../../ipc-contracts/window-types";
import type { StagingCutoffs } from "@traycer-clients/shared/preference-field-edits";

/** The part of the main process's auth session admissions follow. */
export interface DesktopStateAdmissionSession {
  get(): DesktopAuthSessionSnapshot;
  on(
    event: "change",
    listener: (snapshot: DesktopAuthSessionSnapshot) => void,
  ): void;
  off(
    event: "change",
    listener: (snapshot: DesktopAuthSessionSnapshot) => void,
  ): void;
}

interface WindowBinding {
  readonly admissionId: number;
  readonly writeAdmissionId: number;
  readonly accountId: string;
  readonly windowLifetime: symbol;
}

/**
 * Which account's records each window may read and write.
 *
 * The main process's session starts signed out and learns the account when a
 * window publishes it or the offline restore installs the stored identity.
 * Every change of what an account write may touch is a new admission with a
 * new id: the session's account changes (to or from none included), a window
 * retires the current account, or a clear is accepted. A signing-in snapshot
 * changes none. Attempt-failed and an unclassified sign-out are presentation:
 * they are not committed onto this session, so they change none either. A
 * window is bound to an account by loading its records under the current
 * admission, and stays bound until it loads another's or closes.
 *
 * - A write is accepted only when it was made under the current admission,
 *   from a window bound under it to the session's account, so a copy from a
 *   previous admission writes nothing, even after its window binds again.
 * - A renderer's account delete takes the same binding as an edit. Main
 *   owns the record deletions for account retirement.
 * - Results for an account's records go to the windows bound to it under the
 *   current admission.
 */
export class DesktopStateAdmissions {
  private readonly session: DesktopStateAdmissionSession;
  private admission: DesktopStateAdmission;
  private readStagingCutoffs: (() => StagingCutoffs | null) | null = null;
  private readonly bindings = new Map<string, WindowBinding>();
  private readonly listeners = new Set<
    (admission: DesktopStateAdmission) => void
  >();
  private readonly onSessionChange: (
    snapshot: DesktopAuthSessionSnapshot,
  ) => void;

  constructor(session: DesktopStateAdmissionSession) {
    this.session = session;
    const initial = session.get();
    this.admission = {
      admissionId: 1,
      accountId: desktopLocalAccountId(initial),
    };
    this.onSessionChange = (snapshot) => {
      // As every window's binding does: only a retirement or another account
      // moves the admission.
      if (holdsAccount(snapshot)) return;
      const accountId = desktopLocalAccountId(snapshot);
      if (accountId === this.admission.accountId) return;
      this.advance({ accountId });
    };
    session.on("change", this.onSessionChange);
  }

  trackStagingCutoffs(readStagingCutoffs: () => StagingCutoffs | null): void {
    this.readStagingCutoffs = readStagingCutoffs;
  }

  /** Advance the current account's admission and keep its last clear revision. */
  renewCurrentAccount(): void {
    this.advance({ accountId: this.admission.accountId });
  }

  /** Refresh what windows may see without ending an admitted edit. */
  renewAccountView(): void {
    this.advance({
      accountId: this.admission.accountId,
      writeAdmissionId: this.writeAdmissionId(),
    });
  }

  /** A clear was accepted: the same account's records start again under a new admission. */
  renew(clearRevision: number): void {
    this.advance({ accountId: this.admission.accountId, clearRevision });
  }

  /**
   * A window retired `accountId`. A retirement of the current account starts
   * its records again under a new admission for the same account: no write
   * from before it lands, and its windows load the empty records and stay
   * writable. Only the session leaves the account. A retirement of any other
   * account changes nothing here.
   */
  retire(accountId: string): void {
    if (this.admission.accountId === accountId) this.renewCurrentAccount();
  }

  private advance(fields: Omit<DesktopStateAdmission, "admissionId">): void {
    this.admission = {
      ...(this.admission.clearRevision === undefined
        ? {}
        : { clearRevision: this.admission.clearRevision }),
      ...fields,
      admissionId: this.admission.admissionId + 1,
    };
    const admission = this.current();
    for (const listener of [...this.listeners]) listener(admission);
  }

  current(): DesktopStateAdmission {
    if (this.readStagingCutoffs === null) return this.admission;
    const cutoffs = this.readStagingCutoffs();
    return cutoffs !== null &&
      cutoffs.global === 0 &&
      Object.keys(cutoffs.accounts).length === 0 &&
      cutoffs.pendingAccounts === undefined
      ? this.admission
      : { ...this.admission, stagingCutoffs: cutoffs };
  }

  private writeAdmissionId(): number {
    return this.admission.writeAdmissionId ?? this.admission.admissionId;
  }

  /** Bind only after the window has applied the Clear this admission follows. */
  bind(
    windowId: string,
    admissionId: number,
    accountId: string,
    appliedClearRevision: number,
  ): boolean {
    if (
      appliedClearRevision !== (this.admission.clearRevision ?? 0) ||
      !this.isCurrent(admissionId, accountId)
    )
      return false;
    const previous = this.bindings.get(windowId);
    const writeAdmissionId = this.writeAdmissionId();
    this.bindings.set(windowId, {
      admissionId,
      accountId,
      writeAdmissionId,
      windowLifetime:
        previous?.accountId === accountId &&
        previous.writeAdmissionId === writeAdmissionId
          ? previous.windowLifetime
          : Symbol(),
    });
    return true;
  }

  isCurrent(admissionId: number, accountId: string): boolean {
    return (
      admissionId === this.admission.admissionId &&
      accountId === this.admission.accountId
    );
  }

  windowLifetime(windowId: string): symbol | undefined {
    return this.bindings.get(windowId)?.windowLifetime;
  }

  isVerified(accountId: string): boolean {
    const session = this.session.get();
    return (
      session.status === "signed-in" &&
      session.profile?.userId === accountId &&
      "verified" in session &&
      session.verified === true
    );
  }

  /** Whether a write `windowId` made under `admissionId` may change `accountId`'s records. */
  canWrite(windowId: string, accountId: string, admissionId: number): boolean {
    const binding = this.bindings.get(windowId);
    return (
      binding !== undefined &&
      binding.accountId === accountId &&
      this.admission.accountId === accountId &&
      binding.writeAdmissionId === this.writeAdmissionId() &&
      admissionId >= binding.writeAdmissionId &&
      admissionId <= binding.admissionId
    );
  }

  windowsBoundTo(accountId: string): readonly string[] {
    const windows: string[] = [];
    for (const [windowId, binding] of this.bindings) {
      if (
        binding.accountId === accountId &&
        this.isCurrent(binding.admissionId, accountId)
      ) {
        windows.push(windowId);
      }
    }
    return windows;
  }

  boundWindows(): readonly string[] {
    return [...this.bindings.keys()];
  }

  forgetWindow(windowId: string): void {
    this.bindings.delete(windowId);
  }

  /** Hear every new admission; answers the unsubscribe. */
  onAdmission(
    listener: (admission: DesktopStateAdmission) => void,
  ): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.session.off("change", this.onSessionChange);
    this.listeners.clear();
  }
}

/** A signing-in snapshot is not an account change. Presentation never commits one. */
function holdsAccount(snapshot: DesktopAuthSessionSnapshot): boolean {
  return snapshot.status === "signing-in";
}

/** The account a session holds: signed in, or the stored identity admitted for local data. */
export function desktopLocalAccountId(
  snapshot: DesktopAuthSessionSnapshot,
): string | null {
  if (snapshot.status !== "signed-in" && snapshot.status !== "unverified") {
    return null;
  }
  const userId = snapshot.profile?.userId ?? null;
  return userId === null || userId.length === 0 ? null : userId;
}
