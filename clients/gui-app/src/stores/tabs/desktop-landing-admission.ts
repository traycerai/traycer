/**
 * Whose saved tabs this window shows. A file of its own, without imports: the
 * start gate reads it, and the tabs store beside it brings most of the app.
 */
export interface DesktopLandingAdmission {
  /** Main keeps this window's tabs per account. */
  readonly accountScoped: boolean;
  /** The admission whose tabs are shown, or `null` while there is none. */
  readonly applied: number | null;
}

const UNOBSERVED: DesktopLandingAdmission = {
  accountScoped: false,
  applied: null,
};

let admission = UNOBSERVED;
const listeners = new Set<() => void>();

export function desktopLandingAdmission(): DesktopLandingAdmission {
  return admission;
}

export function setDesktopLandingAdmission(
  next: DesktopLandingAdmission,
): void {
  admission = next;
  for (const listener of listeners) listener();
}

export function clearDesktopLandingAdmission(): void {
  setDesktopLandingAdmission(UNOBSERVED);
}

export function subscribeDesktopLandingAdmission(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The window's tabs belong to an account, and none of its saves is shown. */
export function desktopSavedTabsPending(): boolean {
  return admission.accountScoped && admission.applied === null;
}
