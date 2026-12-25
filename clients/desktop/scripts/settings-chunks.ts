import { basename, extname } from "node:path";

/** What the rule asks of the bundler's module graph. */
export interface ModuleGraph {
  readonly getModuleInfo: (id: string) => {
    readonly importedIds: readonly string[];
    readonly dynamicallyImportedIds: readonly string[];
  } | null;
}

/** Module ids and folders as the bundler writes them, with forward slashes. */
export interface SettingsPlace {
  /** The page the build starts from. */
  readonly entry: string;
  /** The folder of Settings' own components. */
  readonly settings: string;
  /** The folder of the app's routes, Settings' among them. */
  readonly routes: string;
  /** What every window loads beside the entry's own static imports. */
  readonly start: readonly string[];
  /** The only modules outside Settings that may load part of it later. */
  readonly doors: readonly string[];
  /** The text editor. Neither it nor its library is in a window's start. */
  readonly editor: string;
}

/** Around every page, so it also takes what no smaller file fits. */
const FRAME = "settings-frame";
const FRAME_MODULES = ["settings-modal-content.tsx", "settings-surface.tsx"];

/**
 * What only these share is large enough for a file of its own. In the frame
 * every page would load it.
 */
const SHARED_PARTS: Readonly<Record<string, readonly string[]>> = {
  "settings-computer-tabs": [
    "hosts/hosts-page.tsx",
    "panels/providers-settings-panel.tsx",
    "panels/shell-settings-panel.tsx",
  ],
  "settings-mcp-servers": [
    "environment/connector-settings-visit.tsx",
    "environment/environment-mcp-servers.tsx",
  ],
  "settings-provider-entries": [
    "panels/provider-mcp-tab.tsx",
    "panels/provider-skills-tab.tsx",
  ],
  "settings-skills": [
    "skill-store/add-skill-dialog.tsx",
    "skill-store/skills-settings-page.tsx",
  ],
};

/**
 * Names the build's file for each module that only Settings loads, and `null`
 * for every other module. Fails the build if a page or a part of Settings would
 * load without being opened. A module goes in the smallest file whose openings
 * include all that need it, so a first opening loads the frame, its page and at
 * most a part it shares, side by side.
 *
 * Left to itself the bundler gives every set of pages that share something a
 * file of its own. General came in 18 files, some found only after others had
 * arrived, and opened slower than a page with twice its code in 4.
 */
export function settingsChunks(
  place: SettingsPlace,
): (id: string, graph: ModuleGraph) => string | null {
  // The graph is complete before the first call and the same for all of them.
  let names: ReadonlyMap<string, string> | null = null;
  return (id, graph) => {
    names ??= settingsModuleNames(place, graph);
    return names.get(id) ?? null;
  };
}

/** How Settings names a page and its large parts, each loaded when opened. */
const DRAWN_ONCE_OPENED = /-(page|panel|sidebar|tab)\.tsx$/;

/**
 * Throws if a start would hold the editor, or a page or large part of Settings:
 * a static import of one below its door takes all it imports into the start,
 * and no lazy import shows it. The start does hold Settings' definitions,
 * stores and the hooks and dialogs other surfaces use.
 */
function checkStart(place: SettingsPlace, graph: ModuleGraph): void {
  const seen = new Set<string>();
  const waiting = [place.entry, ...place.start];
  for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    waiting.push(...(graph.getModuleInfo(id)?.importedIds ?? []));
  }
  const extra = [...seen].filter(
    (id) =>
      (id.startsWith(`${place.settings}/`) && DRAWN_ONCE_OPENED.test(id)) ||
      id === place.editor ||
      // The package store's path holds this too.
      id.includes("/node_modules/@codemirror/"),
  );
  if (extra.length > 0)
    throw new Error(
      `In every window's start, by a static import: ${extra.toSorted().join(", ")}`,
    );
}

function settingsModuleNames(
  place: SettingsPlace,
  graph: ModuleGraph,
): ReadonlyMap<string, string> {
  checkStart(place, graph);
  const { entry, settings, routes, doors } = place;
  const importsOf = (id: string) => graph.getModuleInfo(id)?.importedIds ?? [];
  const laterOf = (id: string) =>
    graph.getModuleInfo(id)?.dynamicallyImportedIds ?? [];

  // All the app can load without opening Settings. It stays out of Settings'
  // files, which would otherwise come along with it. Settings' routes lead
  // here too: each draws a page, and `/when-you-quit` a part of General.
  const elsewhere = new Set<string>();
  // The frame, the pages, and the parts loaded later: each a dynamic import.
  const openings = new Set<string>();
  const waiting = [entry];
  for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
    if (elsewhere.has(id)) continue;
    elsewhere.add(id);
    waiting.push(...importsOf(id));
    for (const later of laterOf(id)) {
      if (later.startsWith(`${settings}/`)) {
        if (!id.startsWith(`${settings}/`) && !doors.includes(id))
          throw new Error(
            `Only Settings' doors may load it: ${id} imports ${later}`,
          );
        openings.add(later);
      } else if (
        !later.startsWith(`${routes}/settings`) &&
        !later.startsWith(`${routes}/when-you-quit`)
      )
        waiting.push(later);
    }
  }

  // For each module only Settings loads, the openings that load it.
  const neededBy = new Map<string, Set<string>>();
  for (const opening of openings) {
    const reached = [opening];
    for (let id = reached.pop(); id !== undefined; id = reached.pop()) {
      if (elsewhere.has(id)) continue;
      const needs = neededBy.get(id) ?? new Set();
      if (needs.has(opening)) continue;
      neededBy.set(id, needs.add(opening));
      reached.push(...importsOf(id));
      laterOf(id).forEach((later) => openings.add(later));
    }
  }

  const early = [...openings].filter((opening) => elsewhere.has(opening));
  if (early.length > 0)
    throw new Error(
      `Loaded before Settings is opened, by an import outside it: ${early.join(", ")}`,
    );

  const frame = new Set(FRAME_MODULES.map((path) => `${settings}/${path}`));
  const files = [
    ...[...openings]
      .filter((opening) => !frame.has(opening))
      .map((opening) => ({
        name: basename(opening, extname(opening)),
        // A page that imports another page loads that page's file.
        loadedBy: neededBy.get(opening) ?? new Set<string>(),
      })),
    ...Object.entries(SHARED_PARTS).map(([name, paths]) => ({
      name,
      loadedBy: new Set(paths.map((path) => `${settings}/${path}`)),
    })),
  ].sort((a, b) => a.loadedBy.size - b.loadedBy.size);
  return new Map(
    [...neededBy].map(([id, needs]) => [
      id,
      files.find(({ loadedBy }) => [...needs].every((o) => loadedBy.has(o)))
        ?.name ?? FRAME,
    ]),
  );
}
