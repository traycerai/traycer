import type { UsageOwnerScope } from "@traycer/protocol/host/usage-analytics/schemas";
import type { SchemaVersion } from "@traycer/protocol/framework/index";
import { useRereadEnvironmentList } from "@/components/settings/environment/use-listed-team";
import {
  isOutsideTeam,
  useNamedTeam,
  type NamedTeam,
} from "@/components/settings/environment/use-named-team";
import { CREDITS_PAGE } from "@/components/settings/panels/credits-settings.definitions";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import type { EnvironmentPick } from "@/lib/settings-environment-pages";
import {
  USAGE_MY_OWNER,
  USAGE_NO_ENVIRONMENT_OWNER,
} from "@/lib/usage-analytics/usage-owner-scope";
import { negotiatedUsageTakesOwnerScope } from "@/lib/usage-plane-admission";

export type ResolvedEnvironmentPick = Exclude<
  EnvironmentPick,
  { readonly kind: "unresolved" }
>;

/** Whose usage Settings ▸ Usage shows: always the Environment picker's. */
export interface UsageAccount {
  readonly kind: ResolvedEnvironmentPick["kind"];
  /** `null` while it is being found, or when `problem` says why it can't be. */
  readonly owner: UsageOwnerScope | null;
  /** The one computer the figures are of; `null` for every computer. */
  readonly host: { readonly hostId: string; readonly name: string } | null;
  /**
   * What an exported image calls the account: its kind, never a team's or a
   * computer's own name, which a shared image would carry outside.
   */
  readonly exportName: string;
  /** What the figures leave out, where the picker's own name promises more. */
  readonly note: string | null;
  readonly problem: {
    readonly line: string;
    /** `null` when asking again can't help. */
    readonly onRetry: (() => void) | null;
  } | null;
}

/** The host the page reads through. */
interface UsageReader {
  readonly hostId: string | null;
  readonly name: string;
  /** Its `host.usage.summary` version. */
  readonly version: SchemaVersion | null | false;
  readonly cloudAuthorized: boolean;
}

/**
 * The account the picker is on. While a team is not in the environment list,
 * or the host can't tell one owner from another, the page says so: nobody
 * else's figures stand in for the ones the picker names.
 */
export function useUsageAccount(
  pick: ResolvedEnvironmentPick,
  reader: UsageReader,
): UsageAccount {
  const team = useNamedTeam(
    pick.kind === "team"
      ? { teamId: null, environmentId: pick.environmentId }
      : null,
    null,
  );
  const scope = personalScope(reader);
  const list = useEnvironmentListQuery(
    pick.kind === "personal" && scope === "environment",
  );
  const reread = useRereadEnvironmentList();
  const onRetry = (): void => void reread();

  if (pick.kind === "local") return localAccount(pick, reader);
  if (team !== null) return teamAccount(team, reader, onRetry);
  if (scope === "environment") {
    const environments = environmentReadData(list)?.environments;
    if (environments === undefined) {
      return {
        ...PERSONAL,
        problem: list.isFetching
          ? null
          : { line: "Couldn't read your usage.", onRetry },
      };
    }
    const own = environments.find((entry) => entry.ownerKind === "user");
    if (own !== undefined) {
      return {
        ...PERSONAL,
        owner: { kind: "environment", environmentId: own.environmentId },
        note: `Only your usage in Personal. Update ${reader.name} to see the rest.`,
      };
    }
  }
  if (scope === "mine") return { ...PERSONAL, owner: USAGE_MY_OWNER };
  return {
    ...PERSONAL,
    owner: USAGE_NO_ENVIRONMENT_OWNER,
    exportName: reader.cloudAuthorized ? "No environment" : ONE_COMPUTER,
    note: reader.cloudAuthorized
      ? `Only your usage outside any environment. Update ${reader.name} to see the rest.`
      : "Only your usage outside any environment.",
  };
}

/** What an image calls the records of one computer alone. */
const ONE_COMPUTER = "One computer, no environment";

const PERSONAL: UsageAccount = {
  kind: "personal",
  owner: null,
  host: null,
  exportName: "Personal",
  note: null,
  problem: null,
};

/**
 * How a host takes the person's own usage: all of it, their Personal
 * environment alone, or only what is under no environment. The last names no
 * environment, so it is also what a sign-in that is not confirmed can read.
 */
function personalScope(reader: UsageReader): "mine" | "environment" | "none" {
  const { version, cloudAuthorized } = reader;
  if (!cloudAuthorized || !negotiatedUsageTakesOwnerScope(version))
    return "none";
  return version && version.major >= 4 ? "mine" : "environment";
}

function localAccount(
  pick: Extract<EnvironmentPick, { readonly kind: "local" }>,
  reader: UsageReader,
): UsageAccount {
  const { hostId, hostName } = pick;
  // Without the cloud, a host has its own records alone.
  const readable = reader.cloudAuthorized || reader.hostId === hostId;
  return {
    kind: "local",
    owner: readable ? USAGE_NO_ENVIRONMENT_OWNER : null,
    host: { hostId, name: hostName },
    exportName: ONE_COMPUTER,
    note: `Only your usage on ${hostName}, outside any environment.`,
    problem: readable
      ? null
      : { line: `Couldn't read ${hostName}'s usage.`, onRetry: null },
  };
}

function teamAccount(
  team: NamedTeam,
  reader: UsageReader,
  onRetry: () => void,
): UsageAccount {
  const { listed } = team;
  const name = team.name ?? "this team";
  const account: UsageAccount = {
    kind: "team",
    owner: null,
    host: null,
    exportName: "Team",
    note: null,
    problem: null,
  };
  if (listed.state === "loading") return account;
  // Nothing reads the list again until the sign-in is confirmed.
  const retry = reader.cloudAuthorized ? onRetry : null;
  if (isOutsideTeam(team)) {
    const line =
      team.name === null
        ? CREDITS_PAGE.noAccess(name)
        : CREDITS_PAGE.leftTeam(name);
    return { ...account, problem: { line, onRetry: retry } };
  }
  // Without the cloud, a host has only its own share of a team's usage.
  if (listed.state !== "listed" || !reader.cloudAuthorized) {
    return {
      ...account,
      problem: { line: `Couldn't read ${name}'s usage.`, onRetry: retry },
    };
  }
  if (!negotiatedUsageTakesOwnerScope(reader.version)) {
    return {
      ...account,
      problem: {
        line: `Update ${reader.name} to see ${name}'s usage.`,
        onRetry: null,
      },
    };
  }
  return {
    ...account,
    owner: { kind: "environment", environmentId: listed.row.environmentId },
  };
}
