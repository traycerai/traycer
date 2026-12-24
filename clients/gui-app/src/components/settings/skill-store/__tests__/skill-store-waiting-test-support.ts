import { act, screen } from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { skillStoreQueryKeys } from "@/lib/query-keys";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  SIGNED_IN_USER,
  SkillStoreShell,
  botRow,
  environmentRow,
  findListRow,
  listedSkill,
  minutesAgo,
  mountSkillsPage,
  openMoreMenu,
  waitingChange,
  type ListedSkill,
} from "./skill-store-test-support";

export function aChangeWaiting(): ListedSkill["waiting"] {
  return [waitingChange({ version: "notes-w1", name: "notes" })];
}

/** An ordinary skill of the team, shared and in use at `version`, with `fields` overriding what a case is about. */
export function notes(
  version: string,
  fields: Partial<ListedSkill>,
): ListedSkill {
  return listedSkill({
    skillId: "notes",
    shared: version,
    inUse: {
      version,
      name: "notes",
      description: null,
      places: [{ kind: "environment" }],
      changedAt: minutesAgo(10),
    },
    ...fields,
  });
}

/** The server holding `skill`, with the versions of its History and a bot to narrow it to. */
export function shellOf(skill: ListedSkill): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.skills = [skill];
  shell.places = [
    environmentRow(ACME_PLACE),
    botRow("task-release", "chat-release", "Release bot", ACME_PLACE),
  ];
  for (const version of ["v1", "v2", "v3", "v4"])
    shell.addVersion(
      version,
      { "SKILL.md": `# ${version}\n` },
      { name: "notes", gone: version === "v2" },
    );
  return shell;
}

export async function openNotes(user: UserEvent): Promise<HTMLElement> {
  await user.click(await findListRow("notes"));
  return screen.findByRole("dialog", { name: "notes" });
}

/** A server moves on to `skill` and the open page reads it. */
export async function serverMovesOnTo(
  shell: SkillStoreShell,
  harness: TeamPageHarness,
  skill: ListedSkill,
): Promise<void> {
  shell.skills = [skill];
  await act(async () => {
    await harness.queryClient.invalidateQueries({
      queryKey: skillStoreQueryKeys.list(SIGNED_IN_USER, ENVIRONMENT_ID),
    });
  });
}

export async function openMenuOnWaitingNotes(user: UserEvent): Promise<{
  readonly shell: SkillStoreShell;
  readonly harness: TeamPageHarness;
  readonly menu: HTMLElement;
}> {
  const shell = shellOf(notes("v2", { waiting: aChangeWaiting() }));
  const { harness } = mountSkillsPage(shell, "team", "admin");
  const dialog = await openNotes(user);
  return { shell, harness, menu: await openMoreMenu(user, dialog) };
}
