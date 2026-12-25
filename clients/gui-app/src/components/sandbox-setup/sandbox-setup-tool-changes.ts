import { plural } from "@/lib/task-move/task-move-dependencies";

/**
 * What a proposal says it installs. A host leaves out what it could not tell:
 * `onSandbox`, the version its sandbox has without any setup (`null` for
 * none), and `systemPackages`.
 */
export interface SandboxSetupToolsCard {
  readonly installed: readonly {
    readonly tool: string;
    readonly version: string;
    readonly onSandbox?: string | null | undefined;
  }[];
  readonly systemPackages?: readonly string[] | undefined;
}

/** What saving a proposal does to the tools of a running sandbox. */
export type SandboxSetupRunningChanges =
  | {
      readonly kind: "replaces";
      readonly tools: readonly {
        readonly tool: string;
        readonly from: string;
        readonly to: string;
      }[];
    }
  /** Only adds: every version it has now stays. */
  | { readonly kind: "adds"; readonly count: number }
  | { readonly kind: "unknown" };

/**
 * `inUse` is the setup running sandboxes have now: `null` when there is none,
 * `undefined` when it is not known. Its tools go before `onSandbox`, which
 * leaves them out. One edited in Settings lists none, whatever it installs.
 */
export function sandboxSetupRunningChanges(
  proposed: SandboxSetupToolsCard,
  inUse: SandboxSetupToolsCard | null | undefined,
): SandboxSetupRunningChanges {
  if (inUse === undefined || inUse?.installed.length === 0)
    return { kind: "unknown" };
  const before = proposed.installed.map(({ tool, version, onSandbox }) => {
    const of = (card: SandboxSetupToolsCard | null) =>
      (card?.installed ?? [])
        .filter((installed) => installed.tool === tool)
        .map((installed) => installed.version);
    const held = of(inUse);
    if (held.length === 0 && onSandbox === undefined)
      return { tool, to: version, from: undefined };
    const had = held.length === 0 ? [onSandbox ?? null] : held;
    // A tool can come in two versions, so one that stays is not replaced.
    const from = had.includes(version)
      ? version
      : (had.find((earlier) => !of(proposed).some((to) => to === earlier)) ??
        null);
    return { tool, to: version, from };
  });
  const replaced = before.flatMap(({ tool, from, to }) =>
    typeof from === "string" && from !== to ? [{ tool, from, to }] : [],
  );
  if (replaced.length > 0) return { kind: "replaces", tools: replaced };
  const removes = (inUse?.installed ?? []).some(
    ({ tool, version }) =>
      !proposed.installed.some(
        (next) => next.tool === tool && next.version === version,
      ),
  );
  if (removes || before.some(({ from }) => from === undefined))
    return { kind: "unknown" };
  return {
    kind: "adds",
    count: before.filter(({ from }) => from === null).length,
  };
}

/** What running sandboxes do, or `null` when they keep the tools they have. */
export function sandboxSetupRunningWords(
  changes: SandboxSetupRunningChanges,
): string | null {
  switch (changes.kind) {
    case "replaces":
      return "switch tools";
    case "adds":
      return changes.count === 0 ? null : "get more tools";
    // Says no more than is known: they may have these very tools.
    case "unknown":
      return "use this setup's tools";
  }
}

export function sandboxSetupHasPackages(card: SandboxSetupToolsCard): boolean {
  return (card.systemPackages ?? []).length > 0;
}

/** `node 26.14.0 → 24.20.0, 6 tools added`; empty when no tool changed. */
export function sandboxSetupSwitchWords(
  changes: readonly {
    readonly tool: string;
    readonly previous: string | null;
    readonly current: string | null;
  }[],
  card: SandboxSetupToolsCard | null,
): string {
  const moved = changes.map(({ tool, previous, current }) => ({
    tool,
    current,
    // A tool no setup held before can still have been on the sandbox.
    previous:
      previous ??
      card?.installed.find((installed) => installed.tool === tool)?.onSandbox ??
      null,
  }));
  const added = moved.filter(({ previous }) => previous === null).length;
  const removed = moved.filter(({ current }) => current === null).length;
  return [
    ...moved.flatMap(({ tool, previous, current }) =>
      previous === null || current === null || previous === current
        ? []
        : [`${tool} ${previous} → ${current}`],
    ),
    ...(added > 0 ? [`${plural(added, "tool", "tools")} added`] : []),
    ...(removed > 0 ? [`${plural(removed, "tool", "tools")} removed`] : []),
  ].join(", ");
}
