import { NAMELESS_MEMBER } from "@traycer-clients/shared/environment/configuration-members";
import { displayPersonName } from "@/lib/identity/person-name";
import {
  useEnvironmentMembersList,
  type EnvironmentMembersListResult,
} from "@/hooks/environment/use-environment-members-list";
import {
  mayChangeConfiguration,
  useConfigurationSource,
} from "@/components/settings/environment/configuration-source";

/** Offered only after the complete roster has answered. */
export function canChangeNames(
  result: EnvironmentMembersListResult,
): readonly string[] {
  if (result.isPending || result.isError) return [];
  return result.members.flatMap((member) =>
    mayChangeConfiguration(member.effectiveRole) &&
    member.inviteState !== "pending" &&
    member.displayName !== null
      ? [member.displayName]
      : [],
  );
}

export function canChangeSentence(
  names: readonly string[],
  what: string,
): string {
  return names.length === 0
    ? `Editors and admins can change ${what}.`
    : `${names.join(", ")} can change ${what}.`;
}

/**
 * One or two people to ask, by names that say who they are ("Dana Reed or Sam
 * Rivera"). Null when nobody can be named, or too many can. An account's name
 * can be its email address, which isn't shown.
 */
export function peopleToAsk(names: readonly string[]): string | null {
  const people = names.flatMap((name) => {
    const shown = displayPersonName(name);
    return shown === null || shown === NAMELESS_MEMBER ? [] : [shown];
  });
  return people.length === 0 || people.length > 2 ? null : people.join(" or ");
}

/** Whom to ask for a connector. */
export function askToAddSentence(names: readonly string[]): string {
  const people = peopleToAsk(names);
  return people === null
    ? "Ask an admin to add one"
    : `Ask ${people} to add one`;
}

export function useConfigurationCanChangeNames(): readonly string[] {
  const source = useConfigurationSource();
  return canChangeNames(
    useEnvironmentMembersList(
      source.kind === "pool" ? source.environmentId : null,
      source.kind === "pool",
    ),
  );
}
