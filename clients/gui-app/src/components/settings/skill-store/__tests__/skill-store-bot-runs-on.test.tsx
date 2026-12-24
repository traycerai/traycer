import "../../../../../__tests__/test-browser-apis";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  GetTaskContextsResponse,
  PermissionDto,
} from "@traycer/protocol/host/epic/unary-schemas";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { requireTeamHostBinding } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { BotSkillsField } from "@/components/task-bots/bot-skills-field";
import {
  directHistoryGrant,
  organizationHistoryGrant,
  poolListedTaskAt16,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import { hostQueryKeys } from "@/lib/query-keys";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import { resetSettingsOpenIntentForTests } from "@/stores/tabs/settings-open-intent-store";
import {
  browseReleaseBot,
  releaseBotRow,
} from "./skill-bot-table-test-support";
import { RELEASE_BOT, RELEASE_TASK_ID } from "./skill-list-world";
import {
  ACME_PLACE,
  ENVIRONMENT_ID,
  PERSONAL_ENVIRONMENT_ID,
  PERSONAL_PLACE,
  SIGNED_IN_USER,
  SkillStoreShell,
  mountSkillsPageBesideChat,
  unmountSkillsPage,
  type PlaceEnvironment,
} from "./skill-store-test-support";

const OWN_COMPUTER = mockLocalHostEntry.hostId;
const OWN_SANDBOX = sandboxHostEntry("host-sandbox", null);

const ON_COMPUTER = "Runs on your computer, with your Personal skills.";
const ON_SANDBOX = "Runs on your sandbox, with your Personal skills.";

/** What the server says of the Release bot's task: the person's grant on it, and the environment that owns it. */
interface TaskAnswer {
  readonly grant: PermissionDto;
  readonly ownerEnvironmentId: string | null;
}

/** A member who is no admin has an editor's role on a team's task. */
const TEAMS_TASK: TaskAnswer = {
  grant: organizationHistoryGrant("editor", "team-a", SIGNED_IN_USER),
  ownerEnvironmentId: null,
};
const TASK_OF_TEAMS_COMPUTER: TaskAnswer = {
  grant: directHistoryGrant("editor", SIGNED_IN_USER),
  ownerEnvironmentId: ENVIRONMENT_ID,
};
const PERSONAL_TASK: TaskAnswer = {
  grant: directHistoryGrant("owner", SIGNED_IN_USER),
  ownerEnvironmentId: PERSONAL_ENVIRONMENT_ID,
};

afterEach(() => {
  unmountSkillsPage();
  resetSettingsOpenIntentForTests();
});

/**
 * A member's Skills page beside the settings of the Release bot, which runs in
 * `environment` on the computer `hostId`. Returns how its task's answer comes.
 */
function mountBesideBot(
  environment: PlaceEnvironment,
  hostId: string,
): (answer: TaskAnswer) => void {
  const shell = new SkillStoreShell();
  shell.places = [releaseBotRow(environment)];
  const { harness } = mountSkillsPageBesideChat(
    shell,
    "editor",
    <BotSkillsField
      taskId={RELEASE_TASK_ID}
      chatId={RELEASE_BOT.chatId}
      hostId={hostId}
    />,
  );
  const { directory } = requireTeamHostBinding();
  const findById = directory.findById.bind(directory);
  vi.spyOn(directory, "findById").mockImplementation((id) =>
    id === OWN_SANDBOX.hostId ? OWN_SANDBOX : findById(id),
  );
  const contextsKey = [
    ...hostQueryKeys.method(OWN_COMPUTER, "epic.getTaskContexts", {
      taskIds: [RELEASE_TASK_ID],
    }),
    SIGNED_IN_USER,
  ];
  // The page's client drops an answer nothing reads as a query.
  harness.queryClient.setQueryDefaults(contextsKey, { gcTime: Infinity });
  return ({ grant, ownerEnvironmentId }) =>
    act(() => {
      harness.queryClient.setQueryData<GetTaskContextsResponse>(contextsKey, {
        tasks: {
          [RELEASE_TASK_ID]: {
            status: "found",
            task: poolListedTaskAt16({
              id: RELEASE_TASK_ID,
              title: "Release 2.1",
              grant,
              pinned: false,
              updatedAt: 1,
            }),
          },
        },
        ownerEnvironmentIdByTaskId:
          ownerEnvironmentId === null
            ? {}
            : { [RELEASE_TASK_ID]: ownerEnvironmentId },
      });
    });
}

describe("where a bot runs, over its table", () => {
  it.each([
    ["on one's own computer", TEAMS_TASK, OWN_COMPUTER, ON_COMPUTER],
    ["on one's own sandbox", TEAMS_TASK, OWN_SANDBOX.hostId, ON_SANDBOX],
    [
      "in a task a team's computer made",
      TASK_OF_TEAMS_COMPUTER,
      OWN_COMPUTER,
      ON_COMPUTER,
    ],
  ])(
    "is said of one's own bot in a team's task: %s",
    async (_, task, hostId, line) => {
      const answerTask = mountBesideBot(PERSONAL_PLACE, hostId);
      await browseReleaseBot(userEvent.setup(), "Personal");
      expect(screen.queryByText(/^Runs on your/)).toBeNull();

      answerTask(task);

      expect((await screen.findByText(/^Runs on your/)).textContent).toBe(line);
    },
  );

  it.each([
    ["in a personal task", PERSONAL_TASK, PERSONAL_PLACE, OWN_COMPUTER],
    ["on the team's computer", TEAMS_TASK, ACME_PLACE, OWN_COMPUTER],
    [
      "on a computer that is no longer the person's",
      TEAMS_TASK,
      PERSONAL_PLACE,
      "host-gone",
    ],
  ])("is not said of a bot %s", async (_, task, environment, hostId) => {
    const answerTask = mountBesideBot(environment, hostId);
    answerTask(task);

    await browseReleaseBot(userEvent.setup(), environment.name);

    expect(screen.queryByText(/^Runs on your/)).toBeNull();
  });
});
