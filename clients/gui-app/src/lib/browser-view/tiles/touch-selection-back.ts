/**
 * The phone's Back dismisses a remote page's text selection before it does
 * anything else but close a sheet (`use-system-back.ts`), as the phone's own
 * browser does. A browser tile showing a selection claims Back here with its
 * dismissal; the most recent claim answers.
 */
const claims: (() => void)[] = [];

/** Claims Back until the returned release runs. */
export function claimBackForTouchSelection(dismiss: () => void): () => void {
  claims.push(dismiss);
  return () => {
    const index = claims.lastIndexOf(dismiss);
    if (index >= 0) claims.splice(index, 1);
  };
}

/** Dismisses the most recent claimed selection; false when none is up. */
export function dismissTouchSelectionForBack(): boolean {
  const dismiss = claims.at(-1);
  if (dismiss === undefined) return false;
  dismiss();
  return true;
}
