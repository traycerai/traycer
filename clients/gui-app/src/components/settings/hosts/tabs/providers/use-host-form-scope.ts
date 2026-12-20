import { useCallback, useLayoutEffect, useRef, useState } from "react";

export interface HostFormScope {
  /** True on the render whose host or provider differs from the one drawn. */
  readonly switched: boolean;
  /** The scope this render draws. The lock reads this, not the ref. */
  readonly scopeKey: string;
  /** The scope at the moment of the call. Capture it before the first await. */
  readonly capture: () => string;
  /** Whether `captured` is still the scope on screen. */
  readonly matches: (captured: string) => boolean;
}

/**
 * Drafts belong to one host, or one host and provider. A switch adjusts
 * `shown` during render so the previous drafts reset in that same render.
 * An in-flight save reads the scope from a ref published in a layout effect,
 * which runs before its continuation and is not a ref write during render.
 */
export function useHostFormScope(scopeKey: string): HostFormScope {
  const [shown, setShown] = useState(scopeKey);
  const current = useRef(scopeKey);
  const switched = shown !== scopeKey;
  if (switched) setShown(scopeKey);
  useLayoutEffect(() => {
    current.current = scopeKey;
  }, [scopeKey]);
  const capture = useCallback(() => current.current, []);
  const matches = useCallback(
    (captured: string) => current.current === captured,
    [],
  );
  return { switched, scopeKey, capture, matches };
}

/** Drops the previous host's drafts on the render that switched scope. */
export function resetHostFormOnSwitch(
  scope: HostFormScope,
  reset: () => void,
): void {
  if (scope.switched) reset();
}

/** A write started on another host or provider does not lock this form. */
export function writeLocksScope(
  scope: HostFormScope,
  pending: boolean,
  startedAs: string | null,
): boolean {
  if (!pending) return false;
  // The ref still names the previous scope until the layout effect, and this
  // render is the one that enables Add after a switch.
  return startedAs === null || startedAs === scope.scopeKey;
}

/** A late close applies only to the form that opened it. */
export function closeIfSameScope(
  scope: HostFormScope,
  openedAs: string,
  close: () => void,
): void {
  if (scope.matches(openedAs)) close();
}
