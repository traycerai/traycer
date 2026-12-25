/// <reference types="node" />

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SETTINGS_SEARCH_FIXTURES } from "@/components/settings/__tests__/settings-search-fixture-registry";
import { LAYOUT_REGION_ENTRIES } from "@/components/layout-editor/layout-search.definitions";
import type {
  AnySettingsSectionCollection,
  SettingsDefinition,
  SettingsSearchEntry,
} from "@/lib/settings-search/settings-definitions";
import type { SettingsAvailabilityContext } from "@/lib/settings/settings-availability";
import {
  SETTINGS_SEARCH_COLLECTIONS,
  SETTINGS_SEARCH_ENTRIES,
} from "@/lib/settings-search/settings-search-entries";
import {
  searchSettings,
  settingsSearchResultKey,
} from "@/lib/settings-search/settings-search";
import {
  DEV_ONLY_SETTINGS_SECTION_IDS,
  SETTINGS_SECTIONS,
  type SettingsSectionGroupId,
  type SettingsSectionId,
} from "@/lib/settings-sections";

/**
 * The index is assembled from one collection per section, and each collection
 * is the value its panel renders from — so what can rot is no longer a label
 * copied between two files, but the assembly (a collection nobody lists), the
 * enumeration (a member that never became a definition), the folding (a
 * contributor whose words never reach an entry), and the shells the DOM
 * executor mounts (a gate no fixture ever turns on).
 *
 * What this cannot see is anything outside a definition: a bespoke `<div>`
 * that uses no primitive and writes no anchor is invisible to it, and the DOM
 * half lives in `components/settings/__tests__/settings-search-fixtures.test.tsx`.
 */
const SETTINGS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "components",
  "settings",
);

/**
 * Every `*.definitions.ts` module under `components/settings/`, evaluated. A
 * collection that exists but is never listed in the assembly is found here.
 */
const DEFINITION_MODULES = import.meta.glob<Record<string, unknown>>(
  "/src/components/settings/**/*.definitions.ts",
  { eager: true },
);

// The dev-only proof pages carry no collection: search runs in production
// builds too, where navigation does not offer them.
const SEARCHABLE_SECTION_IDS = SETTINGS_SECTIONS.map(
  (section) => section.id,
).filter((id) => !DEV_ONLY_SETTINGS_SECTION_IDS.has(id));

const indexedAnchors = SETTINGS_SEARCH_ENTRIES.flatMap((entry) =>
  entry.anchor === null ? [] : [entry.anchor],
);

const NO_BRIDGES: SettingsAvailabilityContext = {
  runnerHost: null,
  featureSettings: null,
  mobileApp: false,
  phoneLayout: false,
  soundtrackOffered: false,
  soundtrackRecordingOffered: false,
  soundtrackSetPiecesOffered: false,
  soundtrackOn: false,
  tracyOn: true,
};

describe("settings search index", () => {
  it("routes the former Data & migration wording to the Data tab", () => {
    const [first] = searchSettings("data & migration", NO_BRIDGES);

    expect(first.entry).toMatchObject({
      section: "host",
      label: "Data",
      anchor: "host-overview-tab-data",
    });
  });

  it("routes updates to the dedicated Updates tab anchor and omits the retired remote access keyword", () => {
    const updatesMatches = searchSettings("updates", NO_BRIDGES);
    expect(
      updatesMatches.some(
        (result) =>
          result.entry.section === "host" &&
          result.entry.label === "Updates" &&
          result.entry.anchor === "host-overview-tab-updates",
      ),
    ).toBe(true);

    const remoteAccessMatches = searchSettings("remote access", NO_BRIDGES);
    expect(
      remoteAccessMatches.some((result) => result.entry.section === "host"),
    ).toBe(false);
  });

  it("gives every entry a section that exists", () => {
    const sectionIds = new Set(SETTINGS_SECTIONS.map((section) => section.id));
    const unknown = SETTINGS_SEARCH_ENTRIES.filter(
      (entry) => !sectionIds.has(entry.section),
    ).map((entry) => `${entry.label} -> ${entry.section}`);
    expect(unknown).toEqual([]);
  });

  it("never reuses an anchor between two entries", () => {
    // Anchors are looked up with a bare attribute selector, with no section in
    // the query, so a duplicate would silently resolve to whichever of the two
    // the DOM happened to reach first.
    expect(duplicates(indexedAnchors)).toEqual([]);
  });

  it("never reuses a result key, anchorless entries included", () => {
    // The result list keys on section + (anchor ?? label); Providers' seven
    // region groups all have a `null` anchor and are told apart by label.
    expect(
      duplicates(SETTINGS_SEARCH_ENTRIES.map(settingsSearchResultKey)),
    ).toEqual([]);
  });

  it("keeps labels and keyword lists non-empty", () => {
    // A blank label renders a blank result row; a blank keyword list is legal
    // but is almost always a half-written entry, and the whole point of the
    // index is the vocabulary the label does not carry.
    const thin = SETTINGS_SEARCH_ENTRIES.filter(
      (entry) => entry.label.trim().length === 0 || entry.keywords.length === 0,
    ).map(settingsSearchResultKey);
    expect(thin).toEqual([]);
  });

  it("indexes an anchor on a host-scoped section only where the executor lands it with no usable host", () => {
    // Only an element outside `HostScopeGate` is a stable destination on a
    // host-scoped page (Permissions' tab bar and its app-scoped Modes row), and
    // the executor is what proves it: an anchored entry there is allowed only
    // when that section's registered fixture mounts it under a connecting host.
    // Personal and Account pages read through the window's own host and gate
    // on it just as Host pages do, so all three groups are held to this rule.
    const hostReadingGroups = new Set<SettingsSectionGroupId>([
      "personal",
      "account",
    ]);
    const hostSections = new Set(
      SETTINGS_SECTIONS.filter((section) =>
        hostReadingGroups.has(section.group),
      ).map((section) => section.id),
    );
    const provenWithoutAHost = new Set<SettingsSectionId>(
      SETTINGS_SEARCH_FIXTURES.filter(
        (fixture) => fixture.hostScope === "connecting",
      ).map((fixture) => fixture.section),
    );
    const unproven = SETTINGS_SEARCH_ENTRIES.filter(
      (entry) =>
        hostSections.has(entry.section) &&
        entry.anchor !== null &&
        !provenWithoutAHost.has(entry.section),
    ).map(settingsSearchResultKey);
    expect(unproven).toEqual([]);
  });

  it("writes no anchor in the common literal form", () => {
    // Hygiene, not proof: anchors are written by the primitive, or by a
    // bespoke region from `X.definitions.y.anchor`, and this catches the usual
    // way that slips — `anchor="…"` / `data-settings-anchor="…"`. It cannot
    // see `data-settings-anchor={"…"}` or a string held in a variable. Whether
    // a rendered anchor is indexed under its section is established by the
    // fixture executor's reverse membership, not here.
    const literals = [...tsxFilesUnder(SETTINGS_DIR)].flatMap((file) =>
      [
        ...readFileSync(file, "utf8").matchAll(
          /(?:data-settings-)?anchor="([a-z0-9-]+)"/g,
        ),
      ].map((match) => `${path.relative(SETTINGS_DIR, file)}: ${match[1]}`),
    );
    expect(literals).toEqual([]);
  });
});

describe("settings search assembly", () => {
  it("assembles exactly one collection per section", () => {
    const assembled = SETTINGS_SEARCH_COLLECTIONS.map(
      (collection) => collection.section,
    );
    expect(duplicates(assembled)).toEqual([]);
    expect([...assembled].sort()).toEqual([...SEARCHABLE_SECTION_IDS].sort());
  });

  it("assembles every collection a definitions module exports", () => {
    const exported = Object.entries(DEFINITION_MODULES).flatMap(
      ([file, module]) =>
        Object.entries(module).flatMap(([name, value]) =>
          isCollection(value) ? [{ label: `${file}#${name}`, value }] : [],
        ),
    );
    // The glob found the modules at all — an empty match would pass the
    // membership checks below vacuously.
    const bySection = new Map<string, string[]>();
    for (const { label, value } of exported) {
      bySection.set(value.section, [
        ...(bySection.get(value.section) ?? []),
        ...(SETTINGS_SEARCH_COLLECTIONS.includes(value) ? [label] : []),
      ]);
    }
    expect([...bySection.keys()].sort()).toEqual(
      [...SEARCHABLE_SECTION_IDS].sort(),
    );
    const misassembled = [...bySection]
      .filter(([, assembled]) => assembled.length !== 1)
      .map(([section, assembled]) => `${section}: ${assembled.join(", ")}`);
    expect(misassembled).toEqual([]);
  });

  it("is exactly its collections' entries, then the layout region results", () => {
    // Region results belong to no collection (there is no panel to render
    // them from); they are generated from the region registry, appended after
    // every section's.
    expect(SETTINGS_SEARCH_ENTRIES).toEqual([
      ...SETTINGS_SEARCH_COLLECTIONS.flatMap(
        (collection) => collection.entries,
      ),
      ...LAYOUT_REGION_ENTRIES,
    ]);
  });
});

describe("settings section collections", () => {
  it("gives every member exactly one search placement", () => {
    // Read from the plain input, not from what the factory made of it: a
    // `search` with both `anchor` and `contributesTo` satisfies each arm of
    // the placement union, and the factory would both fold it into its target
    // and emit its own entry. The compiler rejects it; this does not rely on
    // the compiler having seen it.
    const offenders = SETTINGS_SEARCH_COLLECTIONS.flatMap((collection) =>
      Object.entries(collection.input).flatMap(([key, member]) => {
        if (!("kind" in member)) return [];
        const placements = [
          "anchor" in member.search,
          "contributesTo" in member.search,
        ].filter(Boolean).length;
        return placements === 1 ? [] : [`${collection.section}:${key}`];
      }),
    );
    expect(offenders).toEqual([]);
  });

  for (const collection of SETTINGS_SEARCH_COLLECTIONS) {
    describe(collection.section, () => {
      it("defines every member of its input, and nothing else", () => {
        const inputKeys = Object.keys(collection.input).filter(
          (key) => key !== "page",
        );
        expect(Object.keys(collection.definitions).sort()).toEqual(
          [...inputKeys].sort(),
        );
        for (const definition of Object.values(collection.definitions)) {
          expect(definition.section).toBe(collection.section);
          expect(definition.label).toBe(
            memberLabel(collection, definition.key),
          );
        }
      });

      it("emits the page and one entry per entry-owning member", () => {
        const owners = Object.values(collection.definitions).filter(
          (definition) => "anchor" in definition.search,
        );
        expect(collection.entries.map(entryShape)).toEqual([
          `section:${collection.page.label}`,
          ...owners.map(
            (definition) =>
              `${definition.kind === "row" ? "setting" : "group"}:${definition.label}`,
          ),
        ]);
      });

      it("points every contribution at an entry-owning member or the page", () => {
        // `contributesTo` is typed to entry-owning keys; this is the same rule
        // for a value that got past the compiler.
        const bad = Object.values(collection.definitions).flatMap(
          (definition) => {
            if (!("contributesTo" in definition.search)) return [];
            const target = definition.search.contributesTo;
            if (target === "page") return [];
            const owner = definitionsByKey(collection).get(target);
            if (owner === undefined) {
              return [`${definition.key} -> ${target}: dangling`];
            }
            if (owner.key === definition.key) {
              return [`${definition.key}: targets itself`];
            }
            if (!("anchor" in owner.search)) {
              return [`${definition.key} -> ${target}: a contributor`];
            }
            return [];
          },
        );
        expect(bad).toEqual([]);
      });

      it("folds every contributor's label and keywords into its target's document", () => {
        const missing = Object.values(collection.definitions).flatMap(
          (definition) => {
            if (!("contributesTo" in definition.search)) return [];
            const entry = targetEntry(
              collection,
              definition.search.contributesTo,
            );
            if (entry === null) {
              return [`${definition.key}: no entry for its target`];
            }
            const document = new Set(
              [entry.label, ...entry.keywords].map((word) =>
                word.toLowerCase(),
              ),
            );
            return [definition.label, ...definition.keywords]
              .filter((word) => !document.has(word.toLowerCase()))
              .map((word) => `${definition.key}: "${word}"`);
          },
        );
        expect(missing).toEqual([]);
      });
    });
  }
});

describe("settings search fixture registry", () => {
  it("registers every section with an anchored entry, each with a shell", () => {
    const anchoredSections = new Set(
      SETTINGS_SEARCH_ENTRIES.filter((entry) => entry.anchor !== null).map(
        (entry) => entry.section,
      ),
    );
    const registered = SETTINGS_SEARCH_FIXTURES.filter(
      (fixture) => fixture.shells.length > 0,
    ).map((fixture) => fixture.section);
    expect(duplicates(registered)).toEqual([]);
    expect([...registered].sort()).toEqual([...anchoredSections].sort());
  });

  it("turns every anchored entry's gate on in at least one registered shell", () => {
    // Otherwise the executor only ever asserts the entry ABSENT, which a row
    // that never renders passes too.
    const neverAvailable = SETTINGS_SEARCH_ENTRIES.filter(
      (entry) =>
        entry.anchor !== null &&
        !SETTINGS_SEARCH_FIXTURES.some(
          (fixture) =>
            fixture.section === entry.section &&
            fixture.shells.some((shell) => entry.availableWhen(shell.context)),
        ),
    ).map(settingsSearchResultKey);
    expect(neverAvailable).toEqual([]);
  });
});

function duplicates(values: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  return values.filter((value) => {
    if (seen.has(value)) return true;
    seen.add(value);
    return false;
  });
}

function isCollection(value: unknown): value is AnySettingsSectionCollection {
  return (
    typeof value === "object" &&
    value !== null &&
    "section" in value &&
    "definitions" in value &&
    "entries" in value
  );
}

function memberLabel(
  collection: AnySettingsSectionCollection,
  key: string,
): string | null {
  const member = collection.input[key];
  return "kind" in member ? member.label : null;
}

function entryShape(entry: SettingsSearchEntry): string {
  return `${entry.kind}:${entry.label}`;
}

function targetEntry(
  collection: AnySettingsSectionCollection,
  target: string,
): SettingsSearchEntry | null {
  if (target === "page") return collection.entries.at(0) ?? null;
  const owner = definitionsByKey(collection).get(target);
  if (owner === undefined || !("anchor" in owner.search)) return null;
  return (
    collection.entries.find(
      (entry) => entry.label === owner.label && entry.anchor === owner.anchor,
    ) ?? null
  );
}

function definitionsByKey(
  collection: AnySettingsSectionCollection,
): ReadonlyMap<string, SettingsDefinition> {
  return new Map(Object.entries(collection.definitions));
}

function tsxFilesUnder(dir: string): ReadonlyArray<string> {
  const files: Array<string> = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      // `__tests__` is skipped deliberately: a fixture writing an anchor is
      // not a settings surface.
      if (name === "__tests__") continue;
      files.push(...tsxFilesUnder(full));
      continue;
    }
    if (name.endsWith(".tsx")) files.push(full);
  }
  return files;
}
