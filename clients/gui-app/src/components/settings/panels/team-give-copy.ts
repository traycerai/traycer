export function givingComputerLine(teamLabel: string): string {
  return `Giving this computer to ${teamLabel}`;
}

export function giveNotFinishedLine(teamLabel: string): string {
  return `Giving this computer to ${teamLabel} was not finished.`;
}

export const TEAM_CAN_CLAIM =
  "Any Admin or Editor of the team can claim it as their own.";

export const GIVE_RESTARTS_ONCE = "Traycer restarts once on this computer.";

export const TEAM_TRANSFER_NOT_CONFIRMED =
  "The team transfer could not be confirmed. Check this computer's Overview before trying again.";
