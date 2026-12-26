import { screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import {
  binding,
  GITLAB_CONNECTION,
  GITLAB_INSTALL,
  type GitlabBot,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

function event(
  kind: string,
  label: string,
  addressesBot: boolean,
): ConnectorTriggerDescriptor["bindingSchema"]["triggers"][number] {
  return {
    kind,
    label,
    sender: "either",
    parameters: [],
    addressesBot,
    requiresExistingConversation: false,
  };
}

/** GitLab as a service that starts bots, with the events of its triggers. */
export const GITLAB_EVENTS: ConnectorTriggerDescriptor = {
  provider: "gitlab",
  installs: [{ installKey: GITLAB_INSTALL, accountDisplayName: "Acme" }],
  bindingSchema: {
    scopeKinds: ["project"],
    triggers: [
      event("merge_request.opened", "New merge requests", false),
      event("pipeline.failed", "Failed pipelines", false),
      event("mention", "Mentions", true),
    ],
  },
};

/** A bot on a connected GitLab. */
export function onGitlab(bot: GitlabBot): GitlabBotResponse {
  return { connection: GITLAB_CONNECTION, bot };
}

/** A stored GitLab trigger of the fixtures' bot. */
export function gitlabTrigger(
  id: string,
  scopeKey: string,
  kind: string,
  paused: boolean,
) {
  return {
    ...binding(id, scopeKey, [{ kind, parameters: {} }]),
    provider: "gitlab" as const,
    installKey: GITLAB_INSTALL,
    paused,
  };
}

/** The line under GitLab's name in the Channels list. */
export function rowLine(): string | null {
  const region = screen.getByRole("region", { name: "Channels" });
  return within(region).getByRole("status").textContent;
}

export async function openRowMenu(user: UserEvent): Promise<HTMLElement> {
  await user.click(
    await screen.findByRole("button", { name: "More for GitLab" }),
  );
  return screen.findByRole("menu");
}
