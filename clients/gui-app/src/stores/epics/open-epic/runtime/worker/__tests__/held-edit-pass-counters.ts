// What the held-edit pass tests count, kept apart from the harness so the
// mocks that feed it load before any production module does. Both the push
// test and the nightly measurement register these mocks.
import type * as YjsModule from "yjs";
import type * as CoverageModule from "../../body-update-coverage";

export interface Counts {
  mergeCalls: number;
  mergeInputs: number;
  mergeInBytes: number;
  snapshots: number;
  containment: number;
  /** Containment checks asked by `canReuse`: one per predecessor visit on a
   * native seed, two on a rebuilt one. */
  visits: number;
}

export const zero = (): Counts => ({
  mergeCalls: 0,
  mergeInputs: 0,
  mergeInBytes: 0,
  snapshots: 0,
  containment: 0,
  visits: 0,
});

const state = { counts: zero(), tracing: false };

/** Run `body` and return what it did. */
export function measure<T>(body: () => T): { value: T; counts: Counts } {
  state.counts = zero();
  state.tracing = true;
  try {
    const value = body();
    return { value, counts: { ...state.counts } };
  } finally {
    state.tracing = false;
  }
}

/** How far up the stack to look: the wrapper, the coverage module's own
 * frames, then `canReuse`. */
const callerDepth = 12;

/**
 * The first frame outside the coverage module and this one names who asked.
 * Call sites are read directly: formatting a stack for every check goes
 * through source maps and would cost more than the pass being counted.
 */
function askedByCanReuse(): boolean {
  const prepare = Object.getOwnPropertyDescriptor(Error, "prepareStackTrace");
  const limit = Error.stackTraceLimit;
  const sites: NodeJS.CallSite[] = [];
  Error.prepareStackTrace = (_error, frames) => {
    sites.push(...frames);
    return "";
  };
  Error.stackTraceLimit = callerDepth;
  try {
    void new Error().stack;
  } finally {
    if (prepare === undefined)
      Reflect.deleteProperty(Error, "prepareStackTrace");
    else Object.defineProperty(Error, "prepareStackTrace", prepare);
    Error.stackTraceLimit = limit;
  }
  const asker = sites.find((site) => {
    const file = site.getFileName() ?? "";
    return (
      !file.includes("body-update-coverage") &&
      !file.includes("held-edit-pass-counters")
    );
  });
  return asker?.getFunctionName() === "canReuse";
}

export function countingYjs(actual: typeof YjsModule): typeof YjsModule {
  return {
    ...actual,
    mergeUpdates: (updates: Uint8Array[]) => {
      if (state.tracing) {
        state.counts.mergeCalls += 1;
        state.counts.mergeInputs += updates.length;
        state.counts.mergeInBytes += updates.reduce(
          (n, u) => n + u.byteLength,
          0,
        );
      }
      return actual.mergeUpdates(updates);
    },
    snapshot: (doc: YjsModule.Doc) => {
      if (state.tracing) state.counts.snapshots += 1;
      return actual.snapshot(doc);
    },
  };
}

function containmentCheck(): void {
  if (!state.tracing) return;
  state.counts.containment += 1;
  if (askedByCanReuse()) state.counts.visits += 1;
}

export function countingCoverage(
  actual: typeof CoverageModule,
): typeof CoverageModule {
  return {
    ...actual,
    snapshotContainsSnapshot: (
      a: YjsModule.Snapshot,
      b: YjsModule.Snapshot,
    ) => {
      containmentCheck();
      return actual.snapshotContainsSnapshot(a, b);
    },
    snapshotContainsBodyProof: (
      ...args: Parameters<typeof actual.snapshotContainsBodyProof>
    ) => {
      containmentCheck();
      return actual.snapshotContainsBodyProof(...args);
    },
    snapshotHoldsHistory: (a: YjsModule.Snapshot, b: YjsModule.Snapshot) => {
      containmentCheck();
      return actual.snapshotHoldsHistory(a, b);
    },
    snapshotExtendsNatively: (
      ...args: Parameters<typeof actual.snapshotExtendsNatively>
    ) => {
      containmentCheck();
      return actual.snapshotExtendsNatively(...args);
    },
  };
}
