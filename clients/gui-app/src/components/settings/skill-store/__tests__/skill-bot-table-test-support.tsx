import { act, screen } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { BotSkillsField } from "@/components/task-bots/bot-skills-field";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { RELEASE_BOT, RELEASE_TASK_ID } from "./skill-list-world";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  SkillStoreShell,
  mountSkillsPageBesideChat,
  taskBotRow,
  type PlaceEnvironment,
  type PlaceRow,
} from "./skill-store-test-support";

/** The Release bot as the server's search finds it, in `environment`. */
export function releaseBotRow(environment: PlaceEnvironment): PlaceRow {
  return taskBotRow({
    taskId: RELEASE_TASK_ID,
    taskName: "Release 2.1",
    chatId: RELEASE_BOT.chatId,
    name: "Release bot",
    appearance: null,
    environment,
  });
}

/**
 * The page on the team's whole list, with the Release bot's settings beside it:
 * pressing Browse there opens the bot's table.
 */
export function mountBesideReleaseBot(
  shell: SkillStoreShell,
  role: "admin" | "editor",
): UserEvent {
  mountSkillsPageBesideChat(
    shell,
    role,
    <BotSkillsField
      taskId={RELEASE_TASK_ID}
      chatId={RELEASE_BOT.chatId}
      hostId={mockLocalHostEntry.hostId}
    />,
  );
  act(() => {
    useSettingsEnvironmentPickStore
      .getState()
      .setPick({ kind: "team", environmentId: ENVIRONMENT_ID });
  });
  return userEvent.setup();
}

/** A shell whose search finds the Release bot in the team's environment. */
export function shellWithReleaseBot(): SkillStoreShell {
  const shell = new SkillStoreShell();
  shell.places = [releaseBotRow(ACME_PLACE)];
  return shell;
}

/** The way back to the whole list, over a bot's table only. */
export function wholeListLink(environmentName: string): HTMLElement | null {
  return screen.queryByRole("button", {
    name: `Skills in ${environmentName}`,
  });
}

export async function browseReleaseBot(
  user: UserEvent,
  environmentName: string,
): Promise<void> {
  await user.click(screen.getByRole("button", { name: "Browse" }));
  await screen.findByRole("button", { name: `Skills in ${environmentName}` });
}
