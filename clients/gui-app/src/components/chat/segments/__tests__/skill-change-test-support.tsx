import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect } from "vitest";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type { ToolCallSkillChange } from "@traycer/protocol/persistence/epic/content-blocks";
import {
  mountTeamPage,
  poolSource,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  signInAsPerson,
  type SkillStoreShell,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { useSettingsOpenIntentStore } from "@/stores/tabs/settings-open-intent-store";

/**
 * What the suites of a changed skill's card and of the bot view's line share:
 * a change's stamp, and a chat mounted beside the store that says where each
 * change stands.
 */

export const TEAM_ENVIRONMENT = "env-a";
export const PERSONAL_ENVIRONMENT = "env-personal";

const ENVIRONMENTS: readonly EnvironmentDescriptorV11[] = [
  {
    environmentId: TEAM_ENVIRONMENT,
    ownerKind: "organization",
    ownerId: "team-a",
    roomId: "room-a",
    label: "Acme",
    effectiveRole: "admin",
    kind: "team",
    hostCount: 1,
    providerHandle: "handle-a",
  },
  {
    environmentId: PERSONAL_ENVIRONMENT,
    ownerKind: "user",
    ownerId: "user-me",
    roomId: "room-personal",
    label: "Personal",
    effectiveRole: "owner",
    kind: "personal",
    hostCount: 1,
    providerHandle: null,
  },
];

export function change(
  fields: Partial<ToolCallSkillChange> & { readonly skillId: string },
): ToolCallSkillChange {
  return {
    operation: "update",
    environmentId: TEAM_ENVIRONMENT,
    version: `${fields.skillId}-v2`,
    name: fields.skillId,
    waiting: false,
    ...fields,
  };
}

/** The page's harness, signed in with `shell` as the store, with nothing rendered yet. */
export function prepareHarness(shell: SkillStoreShell): TeamPageHarness {
  const harness = mountTeamPage(poolSource("admin"), {
    "environment.list": () => ({ environments: [...ENVIRONMENTS] }),
  });
  signInAsPerson(harness, shell);
  return harness;
}

export function mountInChat(
  shell: SkillStoreShell,
  chat: ReactNode,
): TeamPageHarness {
  const harness = prepareHarness(shell);
  render(<harness.Wrapper>{chat}</harness.Wrapper>);
  return harness;
}

export function region(label: string): HTMLElement {
  return screen.getByRole("region", { name: label });
}

/** What the line in `container` says, its Review included, as it is drawn. */
export function saidBy(container: HTMLElement): string {
  const words = container.querySelector("p");
  if (words === null) throw new Error("no line is drawn");
  return Array.from(words.children, (part) => part.textContent)
    .filter((part) => part !== "")
    .join(" ");
}

/** What the last press asked the Skills page of `environmentId` to open. */
export function expectAsked(
  environmentId: string,
  skillId: string,
  opens: { readonly kind: string; readonly version?: string },
): void {
  expect(useSettingsOpenIntentStore.getState().intent).toMatchObject({
    section: "skills",
    review: { environmentId, skillId, opens },
  });
}
