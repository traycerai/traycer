/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
import { notifyManager, useQueries } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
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
  SIGNED_IN_USER,
  type ListedSkill,
  type SkillStoreShell,
} from "@/components/settings/skill-store/__tests__/skill-store-test-support";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import {
  skillListQueryOptions,
  useSkillStoreViewer,
} from "@/hooks/skill-store/use-skill-store-reads";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import { skillListSchema } from "@/lib/skill-store/skill-store-answers";
import { useSettingsOpenIntentStore } from "@/stores/tabs/settings-open-intent-store";

/**
 * What the suites of a changed skill's card and of the bot view's line share:
 * a change's stamp, and a chat mounted beside the store that says where each
 * change stands.
 */

export const TEAM_ENVIRONMENT = "env-a";
export const PERSONAL_ENVIRONMENT = "env-personal";
/** Another person's Personal, which a shared task can show a change made in. */
export const OTHER_PERSONS_ENVIRONMENT = "env-elsewhere";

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

/**
 * Draws its children once the person's environments are read: by the time a
 * card shows in a chat the bell has read them, so the card finds them at its
 * first render.
 */
function AfterEnvironmentsRead(props: {
  readonly children: ReactNode;
}): ReactNode {
  const environments = environmentReadData(useEnvironmentListQuery(true));
  return environments === undefined ? null : props.children;
}

/**
 * The bell's hold on the lists it has read: its observers keep them in the
 * cache, where nothing else would (the test client drops an unobserved query
 * at once).
 */
export function BellKeepingLists(props: {
  readonly environmentIds: readonly string[];
}): ReactNode {
  const { auth, userId } = useSkillStoreViewer();
  useQueries({
    queries: props.environmentIds.map((environmentId) => ({
      ...skillListQueryOptions(auth, userId, environmentId),
      enabled: false,
    })),
  });
  return null;
}

/**
 * Renders `chat` once the person's environments are read, with the lists
 * the bell has read of them already in the cache.
 */
export function renderAfterEnvironmentsRead(
  harness: TeamPageHarness,
  chat: ReactNode,
  listsReadByBell: Readonly<Record<string, readonly ListedSkill[]>>,
): void {
  for (const [environmentId, skills] of Object.entries(listsReadByBell)) {
    harness.queryClient.setQueryData(
      skillStoreQueryKeys.list(SIGNED_IN_USER, environmentId),
      skillListSchema.parse({ newSkillsMode: "self_evolving", skills }),
    );
  }
  render(
    <harness.Wrapper>
      <BellKeepingLists environmentIds={Object.keys(listsReadByBell)} />
      <AfterEnvironmentsRead>{chat}</AfterEnvironmentsRead>
    </harness.Wrapper>,
  );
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

/**
 * Waits until what History answers is drawn. A row can say the same words for
 * a moment before that, so waiting for the words alone may pass too soon.
 */
export async function whenHistoryDrawn(
  shell: SkillStoreShell,
  harness: TeamPageHarness,
): Promise<void> {
  await waitFor(() => expect(shell.callsTo("history")).not.toHaveLength(0));
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
  await act(() => new Promise<void>((drawn) => notifyManager.schedule(drawn)));
}
