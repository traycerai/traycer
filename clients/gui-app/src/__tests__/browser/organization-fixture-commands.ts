import type { OrganizationCommandAction } from "@/hooks/organization/organization-context";

const sentCommands: OrganizationCommandAction[] = [];

/** Records a command the fixture's account was sent. */
export function recordOrganizationCommand(
  action: OrganizationCommandAction,
): void {
  sentCommands.push(action);
}

/** The commands the fixture's account has been sent, in order. */
export function fixtureOrganizationCommands(): readonly OrganizationCommandAction[] {
  return [...sentCommands];
}
