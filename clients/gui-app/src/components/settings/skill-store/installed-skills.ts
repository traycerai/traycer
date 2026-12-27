import type { ProviderSkill } from "@traycer/protocol/host/provider-native-schemas";
import {
  isProfileEnabled,
  type ProviderCliState,
  type ProviderId,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { accountSelectorForProfile } from "@/components/settings/panels/antigravity-account-selection";
import { parentDir } from "@/components/settings/panels/provider-skill-composer-model";
import type { GlobalSkillsAsk } from "@/hooks/providers/use-global-skills-queries";
import {
  ORDERED_PROVIDERS,
  providerDisplayName,
} from "@/lib/provider-ordering";
import { formatNaturalList } from "@/lib/skill-store/skill-store-words";
import type { RowColumn } from "./use-table-rows";

/** A skill in a folder on a computer, with every provider that reads it there. */
export interface InstalledSkill {
  readonly path: string;
  readonly name: string;
  readonly foundBy: readonly ProviderId[];
}

/** What one provider answered. */
interface FoundSkills {
  readonly providerId: ProviderId;
  readonly skills: readonly ProviderSkill[];
}

/**
 * The providers of a computer to ask for their skills: those that are on and
 * can list them, in the app's order. Antigravity keeps its skills by account,
 * so it is asked once for each that is on and has a folder there, and not at all
 * by an older computer that cannot answer for one (`listsAccounts`).
 */
export function skillsAsks(
  providers: readonly ProviderCliState[],
  listsAccounts: boolean,
): readonly GlobalSkillsAsk[] {
  return ORDERED_PROVIDERS.flatMap(({ providerId }): GlobalSkillsAsk[] => {
    const provider = providers.find((state) => state.providerId === providerId);
    if (
      provider === undefined ||
      !provider.enabled ||
      provider.nativeCapabilities.skills?.actionScopes.list.includes(
        "global",
      ) !== true
    )
      return [];
    if (providerId !== "antigravity") return [{ providerId, account: null }];
    if (!listsAccounts) return [];
    return provider.profiles
      .filter((profile) => isProfileEnabled(profile) && hasFolder(profile))
      .map((profile) => ({
        providerId,
        account: accountSelectorForProfile(profile),
      }));
  });
}

/**
 * Whether the computer keeps a folder for an account. It lists every account of
 * its environment, and refuses for good to read one that has none there. One
 * that was only signed out there has "no-home" too, but still names its folder.
 */
function hasFolder({
  kind,
  presence,
  credentialHome,
}: ProviderProfile): boolean {
  return (
    kind === "ambient" ||
    credentialHome !== undefined ||
    (presence?.kind !== "no-home" && presence?.kind !== "placeholder-only")
  );
}

/**
 * Where a computer keeps the links through which its providers read Traycer's
 * own skills. A provider lists those too, and they are in Shared.
 */
const TRAYCERS_OWN = /[\\/]\.skill-views[\\/]/;

/** A row for each folder, by name: one that several providers read is one row. */
export function installedSkills(
  found: readonly FoundSkills[],
): readonly InstalledSkill[] {
  const byPath = new Map<string, InstalledSkill>();
  for (const { providerId, skills } of found)
    for (const { path, name } of skills) {
      if (TRAYCERS_OWN.test(path)) continue;
      const skill = byPath.get(path) ?? { path, name, foundBy: [] };
      if (!skill.foundBy.includes(providerId))
        byPath.set(path, {
          ...skill,
          foundBy: [...skill.foundBy, providerId],
        });
    }
  return [...byPath.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path),
  );
}

/**
 * Which of the providers that answered read none of the `skills`. One with an
 * account that could not be read may have some there, so it is not among them.
 */
export function providersWithout(
  found: readonly FoundSkills[],
  skills: readonly InstalledSkill[],
  failed: readonly ProviderId[],
): readonly ProviderId[] {
  const finds = new Set(skills.flatMap(({ foundBy }) => foundBy));
  const answered = new Set(found.map(({ providerId }) => providerId));
  return [...answered].filter(
    (providerId) => !finds.has(providerId) && !failed.includes(providerId),
  );
}

const HOME =
  /^(?:\/(?:Users|home)\/[^/]+|\/root|[A-Za-z]:\\Users\\[^\\]+)(?=[\\/]|$)/;

/** A path with the home folder it is in as "~". */
export function shortPath(path: string): string {
  return path.replace(HOME, "~");
}

const PROVIDER: RowColumn<InstalledSkill> = {
  id: "provider",
  label: "Provider",
  valuesOf: ({ foundBy }) =>
    foundBy.map((providerId) => ({
      key: providerId,
      label: providerDisplayName(providerId),
      mark: { kind: "providers", providerIds: [providerId] },
    })),
  inOrder: (a, b) => placeInApp(a) - placeInApp(b),
};

export const BY_PROVIDERS = "providers";

/**
 * All that read a skill as one value, so that it stands under one heading.
 * What fewer of them read comes first.
 */
const PROVIDERS: RowColumn<InstalledSkill> = {
  id: BY_PROVIDERS,
  label: "Provider",
  valuesOf: ({ foundBy }) => [
    {
      key: foundBy.join(" "),
      label: formatNaturalList(foundBy.map(providerDisplayName)),
      mark: { kind: "providers", providerIds: foundBy },
    },
  ],
  inOrder: (a, b) => {
    const [left, right] = [a.split(" "), b.split(" ")];
    const apart = left.findIndex((providerId, at) => providerId !== right[at]);
    return (
      left.length - right.length ||
      placeInApp(left[apart]) - placeInApp(right[apart])
    );
  },
};

function placeInApp(provider: string): number {
  return ORDERED_PROVIDERS.findIndex(
    ({ providerId }) => providerId === provider,
  );
}

/** The folder that holds the skill's own, which several skills share. */
const FOLDER: RowColumn<InstalledSkill> = {
  id: "folder",
  label: "Folder",
  valuesOf: ({ path }) => {
    const folder = parentDir(path) ?? path;
    return [{ key: folder, label: shortPath(folder), mark: null }];
  },
  inOrder: (a, b) => a.localeCompare(b),
};

export const INSTALLED_FILTERS = [PROVIDER, FOLDER];
export const INSTALLED_GROUPINGS = [PROVIDERS, FOLDER];

export function namesOf(providers: readonly ProviderId[]): string {
  return providers.map(providerDisplayName).join(", ");
}

/** What the search looks in. */
export function installedWords({
  name,
  path,
  foundBy,
}: InstalledSkill): string {
  return `${name} ${shortPath(path)} ${namesOf(foundBy)}`;
}
