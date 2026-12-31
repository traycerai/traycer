import type { OrganizationCommandAction } from "@/hooks/organization/organization-context";

const sentCommands: OrganizationCommandAction[] = [];

export function recordOrganizationCommand(
  action: OrganizationCommandAction,
): void {
  sentCommands.push(action);
}

export function fixtureOrganizationCommands(): readonly OrganizationCommandAction[] {
  return [...sentCommands];
}
