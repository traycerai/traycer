import type { DesktopStateAdmission } from "../../ipc-contracts/desktop-state-types";
import type { DesktopAuthSessionSnapshot } from "../../ipc-contracts/window-types";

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
  readonly accountId: string;
}

/**
 * Which account's records each window may read and write.
 *
 * The main process's session starts signed out and learns the account when a
 * window publishes it or the offline restore installs the stored identity.
 * Every change of the session's account, to or from none included, is a new
 * admission with a new id. A window is bound to an account by loading its
 * records under the current admission, and stays bound until it loads
 * another's or closes.
 *
 * - A write is accepted only when it was made under the current admission,
 *   from a window bound under it to the session's account, so a copy from a
 *   previous admission writes nothing, even after its window binds again.
 * - A delete needs no binding at all: it can only remove data, and a
 *   sign-out's delete reaches the main process after the session has left.
 * - Results for an account's records go to the windows bound to it under the
 *   current admission.
 */
export class DesktopStateAdmissions {
  private readonly session: DesktopStateAdmissionSession;
  private admission: DesktopStateAdmission;
  private email: string | null;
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
    this.admission = { admissionId: 1, accountId: accountOf(initial) };
    this.email = emailOf(initial);
    this.onSessionChange = (snapshot) => {
      const accountId = accountOf(snapshot);
      this.email = emailOf(snapshot);
      if (accountId === this.admission.accountId) return;
      this.admission = {
        admissionId: this.admission.admissionId + 1,
        accountId,
      };
      const admission = this.admission;
      for (const listener of [...this.listeners]) listener(admission);
    };
    session.on("change", this.onSessionChange);
  }

  current(): DesktopStateAdmission {
    return this.admission;
  }

  /** The session account's email, for adopting its old email-named buckets. */
  currentEmail(): string | null {
    return this.admission.accountId === null ? null : this.email;
  }

  /** Bind `windowId` to the current admission's account; `false` when `admissionId` is not current or names another account. */
  bind(windowId: string, admissionId: number, accountId: string): boolean {
    if (!this.isCurrent(admissionId, accountId)) return false;
    this.bindings.set(windowId, { admissionId, accountId });
    return true;
  }

  isCurrent(admissionId: number, accountId: string): boolean {
    return (
      admissionId === this.admission.admissionId &&
      accountId === this.admission.accountId
    );
  }

  /** Whether a write `windowId` made under `admissionId` may change `accountId`'s records. */
  canWrite(windowId: string, accountId: string, admissionId: number): boolean {
    const binding = this.bindings.get(windowId);
    return (
      binding !== undefined &&
      binding.accountId === accountId &&
      binding.admissionId === admissionId &&
      this.isCurrent(admissionId, accountId)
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

/** The account a session holds: signed in, or the stored identity admitted for local data. */
function accountOf(snapshot: DesktopAuthSessionSnapshot): string | null {
  if (snapshot.status !== "signed-in" && snapshot.status !== "unverified") {
    return null;
  }
  const userId = snapshot.profile?.userId ?? null;
  return userId === null || userId.length === 0 ? null : userId;
}

function emailOf(snapshot: DesktopAuthSessionSnapshot): string | null {
  const email = snapshot.profile?.email ?? null;
  return email === null || email.length === 0 ? null : email;
}
