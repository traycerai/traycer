/**
 * Hands the page's report context to the native crash reporting
 * (`CrashReporting.swift`, `NativeCrashReporting.java`), so a native crash, a
 * freeze or a lost web view process says what the page was showing and what
 * the person did before it. The way `@sentry/capacitor` joins the two layers
 * (its `scopeSync.js`), through a small Capacitor plugin of ours,
 * `TraycerCrashContext`: the page's isolation and global scopes forward each
 * tag, context and trail entry they take, and the clearing of the trail.
 *
 * Only what the page itself keeps crosses. The trail entry forwarded is the
 * one the scope holds after `beforeBreadcrumb`, already cut and cleaned, and
 * the native allow-lists admit it by its shape. No user is forwarded (the page
 * sets none), and neither are the contexts each native SDK reports for itself
 * (`device`, `os`, `app`): the page's copy would overwrite native's own.
 *
 * Every call is fire and forget, as the package's are: never awaited and its
 * failure swallowed, so a missing or slow bridge can neither throw into the
 * page nor hold it up.
 */
import { registerPlugin } from "@capacitor/core";
import type { Breadcrumb, Scope } from "@sentry/browser";

type ContextValue = Readonly<Record<string, unknown>>;

interface ForwardedBreadcrumb {
  readonly timestamp: number | undefined;
  readonly type: string | undefined;
  readonly category: string | undefined;
  readonly level: string | undefined;
  readonly message: string | undefined;
  readonly data: ContextValue | undefined;
}

interface TraycerCrashContextPlugin {
  setTag(options: { key: string; value: string | null }): Promise<void>;
  setContext(options: {
    key: string;
    value: ContextValue | null;
  }): Promise<void>;
  addBreadcrumb(options: ForwardedBreadcrumb): Promise<void>;
  clearBreadcrumbs(): Promise<void>;
}

const TraycerCrashContext = registerPlugin<TraycerCrashContextPlugin>(
  "TraycerCrashContext",
);

const NATIVE_OWN_CONTEXTS: ReadonlySet<string> = new Set([
  "device",
  "os",
  "app",
]);

const forwardingScopes = new WeakSet<Scope>();

/** Patches `scope` once, so what it takes from here on also reaches native. */
export function forwardScopeToNative(scope: Scope): void {
  if (forwardingScopes.has(scope)) return;
  forwardingScopes.add(scope);

  const setTag = scope.setTag.bind(scope);
  scope.setTag = (key, value) => {
    forward(() => TraycerCrashContext.setTag({ key, value: tagValue(value) }));
    return setTag(key, value);
  };

  const setTags = scope.setTags.bind(scope);
  scope.setTags = (tags) => {
    for (const [key, value] of Object.entries(tags)) {
      forward(() =>
        TraycerCrashContext.setTag({ key, value: tagValue(value) }),
      );
    }
    return setTags(tags);
  };

  const setContext = scope.setContext.bind(scope);
  scope.setContext = (key, context) => {
    if (!NATIVE_OWN_CONTEXTS.has(key)) {
      forward(() => TraycerCrashContext.setContext({ key, value: context }));
    }
    return setContext(key, context);
  };

  const addBreadcrumb = scope.addBreadcrumb.bind(scope);
  scope.addBreadcrumb = (breadcrumb, maxBreadcrumbs) => {
    addBreadcrumb(breadcrumb, maxBreadcrumbs);
    // What the scope kept: the SDK passes it the entry `beforeBreadcrumb`
    // returned, so this is the cleaned entry, never the raw one.
    const kept = scope.getLastBreadcrumb();
    if (kept !== undefined) {
      forward(() =>
        TraycerCrashContext.addBreadcrumb(forwardedBreadcrumb(kept)),
      );
    }
    return scope;
  };

  const clearBreadcrumbs = scope.clearBreadcrumbs.bind(scope);
  scope.clearBreadcrumbs = () => {
    forward(() => TraycerCrashContext.clearBreadcrumbs());
    return clearBreadcrumbs();
  };
}

function forward(call: () => Promise<void>): void {
  try {
    void call().catch(() => undefined);
  } catch {
    // A bridge that throws before it even returns a promise is ignored the
    // same way: the page's own scope has the value either way.
  }
}

/** A removed or empty tag clears it on native; anything else as text. */
function tagValue(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === "string" ? value : String(value);
}

function forwardedBreadcrumb(breadcrumb: Breadcrumb): ForwardedBreadcrumb {
  return {
    timestamp: breadcrumb.timestamp,
    type: breadcrumb.type,
    category: breadcrumb.category,
    // The native SDKs know no `log` level, as the package converts it.
    level: breadcrumb.level === "log" ? "debug" : breadcrumb.level,
    message: breadcrumb.message,
    data: breadcrumb.data,
  };
}
