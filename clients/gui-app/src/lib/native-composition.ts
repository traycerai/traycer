/**
 * The native shell's way to end the keyboard's open composition, installed by
 * the Capacitor entry point before the first render - the same setter pattern
 * as `setNativeKeyboardState`. Browser-safe: nothing here imports Capacitor.
 * Only the iOS shell installs one, because there a focus move between two
 * fields leaves the keyboard's marked text in place; in a browser tab, on
 * desktop and on Android, asking is a no-op.
 */
let endComposition: (() => void) | null = null;

/** Fed exclusively by the native shell. */
export function setNativeCompositionEnd(end: () => void): void {
  endComposition = end;
}

export function endNativeComposition(): void {
  endComposition?.();
}
