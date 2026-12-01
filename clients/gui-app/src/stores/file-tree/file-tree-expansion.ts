import { isWithinDirectory } from "@/lib/workspace/workspace-file-list-tree";

/**
 * The expanded directories of one scope, edited by what this window
 * expanded, collapsed or pruned. The store applies these to its own copy and
 * main to the live record, so a sibling's expansion in the same scope stays.
 */
export type ExpandedPathsByScope = Readonly<
  Partial<Record<string, ReadonlyArray<string>>>
>;

export function normalizeExpandedPaths(
  expandedPaths: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return [...new Set(expandedPaths)].toSorted((left, right) =>
    left.localeCompare(right),
  );
}

function withScope(
  byScope: ExpandedPathsByScope,
  scopeKey: string,
  paths: ReadonlyArray<string>,
): ExpandedPathsByScope {
  const current = byScope[scopeKey] ?? [];
  if (
    current.length === paths.length &&
    current.every((path, index) => path === paths[index])
  ) {
    return byScope;
  }
  const next = { ...byScope };
  if (paths.length === 0) {
    delete next[scopeKey];
  } else {
    next[scopeKey] = paths;
  }
  return next;
}

export function changeExpansion(
  byScope: ExpandedPathsByScope,
  scopeKey: string,
  expand: ReadonlyArray<string>,
  collapse: ReadonlyArray<string>,
): ExpandedPathsByScope {
  const collapsed = new Set(collapse);
  const current = byScope[scopeKey] ?? [];
  return withScope(
    byScope,
    scopeKey,
    normalizeExpandedPaths(
      [...current, ...expand].filter((path) => !collapsed.has(path)),
    ),
  );
}

/** Drop each directory the host stopped serving, and everything under it. */
export function pruneExpansion(
  byScope: ExpandedPathsByScope,
  scopeKey: string,
  directories: ReadonlyArray<string>,
): ExpandedPathsByScope {
  const current = byScope[scopeKey] ?? [];
  return withScope(
    byScope,
    scopeKey,
    current.filter(
      (path) =>
        !directories.some((directory) => isWithinDirectory(path, directory)),
    ),
  );
}

export function parseExpandedPathsByScope(
  value: unknown,
): ExpandedPathsByScope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const next: Record<string, ReadonlyArray<string>> = {};
  for (const [scopeKey, paths] of Object.entries(value)) {
    if (!Array.isArray(paths)) continue;
    const strings = paths.filter(
      (path): path is string => typeof path === "string",
    );
    if (strings.length > 0) next[scopeKey] = normalizeExpandedPaths(strings);
  }
  return next;
}
