import { create } from "zustand";
import { createJSONStorage } from "zustand/middleware";
import { persistRouted } from "@/lib/persist/routed-persist";
import { accountPreferenceStorage } from "@/lib/persist/preference-storage";

import type {
  GithubMentionSection,
  GithubMentionRepository,
} from "@traycer/protocol/host/mention-schemas";

import {
  defaultGithubMentionFilter,
  githubRepositoryIdentityKey,
  isDefaultGithubMentionFilter,
  withGithubMentionRepository,
  withGithubMentionSectionShape,
  type GithubMentionFilter,
} from "@/lib/composer/mentions/github-mention-rows";
import { basePersistOptions, githubMentionFiltersKey } from "@/lib/persist";

/**
 * The composer's PR/Issue mention filters, sticky per (task, section).
 *
 * Persist view preferences locally per task because repository choices
 * depend on the task. They never go to the host.
 */

interface GithubMentionFilterStore {
  readonly filtersByKey: Readonly<Record<string, GithubMentionFilter>>;
  readonly setFilter: (input: {
    /** Null is the landing composer - adjustable, but never persisted. */
    readonly epicId: string | null;
    readonly section: GithubMentionSection;
    readonly filter: GithubMentionFilter;
  }) => void;
  readonly resetForTests: () => void;
}

/** Taskless composers share adjustable filters per section for this session. */
const LANDING_SCOPE = "\x00landing";

function storeKey(
  epicId: string | null,
  section: GithubMentionSection,
): string {
  return `${epicId ?? LANDING_SCOPE}\x1f${section}`;
}

function isLandingKey(key: string): boolean {
  return key.startsWith(`${LANDING_SCOPE}\x1f`);
}

export const useGithubMentionFilterStore = create<GithubMentionFilterStore>()(
  persistRouted(
    (set) => ({
      filtersByKey: {},
      setFilter: ({ epicId, section, filter }) => {
        set((state) => {
          const key = storeKey(epicId, section);
          // Back to defaults is a DELETE, not a stored default: the funnel's
          // dot is "a filter is active", and a persisted row that happens to
          // equal the default would be indistinguishable from a real one the
          // next time the shape of "default" changes.
          if (isDefaultGithubMentionFilter(section, filter)) {
            if (!Object.hasOwn(state.filtersByKey, key)) return state;
            const next = { ...state.filtersByKey };
            delete next[key];
            return { filtersByKey: next };
          }
          return {
            filtersByKey: { ...state.filtersByKey, [key]: filter },
          };
        });
      },
      resetForTests: () => {
        set({ filtersByKey: {} });
      },
    }),
    {
      // Anonymous bucket until the account preference edge retargets to the
      // signed-in identity; see `account-preference-edge.ts`.
      ...basePersistOptions(githubMentionFiltersKey(null)),
      storage: createJSONStorage(() => accountPreferenceStorage),
      partialize: (state) => ({
        filtersByKey: Object.fromEntries(
          Object.entries(state.filtersByKey).filter(
            ([key]) => !isLandingKey(key),
          ),
        ),
      }),
    },
  ),
);

export function selectGithubMentionFilter(
  state: GithubMentionFilterStore,
  epicId: string | null,
  section: GithubMentionSection,
): GithubMentionFilter {
  const key = storeKey(epicId, section);
  if (!Object.hasOwn(state.filtersByKey, key)) {
    return defaultGithubMentionFilter(section);
  }
  // Coerced on the way out, not trusted as stored. This bucket is persisted,
  // so its contents outlive the build that wrote them: a `state` or
  // `involvement` value that a later version renames or drops would otherwise
  // reach `filterGithubMentionRows` as an unrecognized qualifier and quietly
  // narrow the list to nothing. The coercions rebuild per section and carry
  // `repository` across by reference, so a live selection survives untouched.
  return withGithubMentionSectionShape(section, state.filtersByKey[key]);
}

/**
 * A stored repository selection that is no longer in scope (the folder was
 * detached, or the cache has not warmed yet) must not silently hide every row.
 * The filter falls back to "all repositories" for as long as the selection is
 * unrepresented, without forgetting it.
 */
export function reconcileRepositorySelection(
  section: GithubMentionSection,
  filter: GithubMentionFilter,
  repositories: ReadonlyArray<GithubMentionRepository>,
): GithubMentionFilter {
  const selected = filter.repository;
  if (selected === null) return filter;
  // Case-insensitive, because the two sides have different provenance: the
  // scope's entries are parsed from the folder's configured remote, while a
  // persisted selection may predate a remote being re-spelled. Matched
  // case-insensitively but kept VERBATIM as the scope's own entry, so every
  // downstream identity comparison (the popover's radio, the row filter's
  // key) sees one spelling.
  const selectedKey = githubRepositoryIdentityKey(selected);
  const present = repositories.find(
    (repository) => githubRepositoryIdentityKey(repository) === selectedKey,
  );
  if (present !== undefined) {
    // A selection that IS the whole scope filters nothing, and the popover
    // only renders the Repository group for a multi-repository scope - so a
    // scope shrinking onto the selected repository would otherwise leave the
    // funnel dot lit with no control able to clear it, and the stored
    // selection lying in wait to exclude the next repository attached.
    if (repositories.length === 1) {
      return withGithubMentionRepository(section, filter, null);
    }
    if (present === selected) return filter;
    return withGithubMentionRepository(section, filter, present);
  }
  return withGithubMentionRepository(section, filter, null);
}

/**
 * For edits outside Repository, restore out-of-scope choices hidden by
 * reconcileRepositorySelection so unrelated edits cannot erase them.
 * Represented choices keep normalized casing or the whole-scope null.
 * Direct Repository edits bypass this helper so "All repositories" can
 * explicitly clear even a hidden selection.
 */
export function restoreUnrepresentedRepositorySelection(
  section: GithubMentionSection,
  next: GithubMentionFilter,
  stored: GithubMentionRepository | null,
  repositories: ReadonlyArray<GithubMentionRepository>,
): GithubMentionFilter {
  if (stored === null) return next;
  const storedKey = githubRepositoryIdentityKey(stored);
  const represented = repositories.some(
    (repository) => githubRepositoryIdentityKey(repository) === storedKey,
  );
  if (represented) return next;
  return withGithubMentionRepository(section, next, stored);
}
