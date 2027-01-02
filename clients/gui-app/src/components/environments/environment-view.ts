import type { Capabilities } from "@traycer/protocol/environment/multi-environment";

/** Only a complete owner count can establish that the Default suffix is redundant. */
export interface EnvironmentName {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly ownerCount: number | null;
}

export function environmentLabel(home: EnvironmentName): string {
  return home.isDefault && home.ownerCount === 1
    ? home.owner
    : `${home.owner} / ${home.name}`;
}

export interface JoinedEnvironment extends EnvironmentName {
  readonly role: "Editor" | "Viewer";
  readonly ownerId: string;
  readonly personal: boolean;
  readonly everyone: boolean;
  readonly generation: string;
  readonly capabilities: Capabilities;
}
