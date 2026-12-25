import { KEY, PUSH_SCHEMA } from "./bot-settings-dialog-channels-support";
import { fireEvent, screen, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import type { ConnectorBindingWrite } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { binding } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";

export const GITHUB_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "github",
  bindingSchema: PUSH_SCHEMA,
  installs: [
    { installKey: "G1", accountDisplayName: "acme-org" },
    { installKey: "G2", accountDisplayName: "octo-org" },
  ],
};

export const SENTRY_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "sentry",
  bindingSchema: {
    scopeKinds: ["project", "all"],
    triggers: [
      {
        kind: "issue.resolved",
        label: "Issue resolved",
        sender: "system",
        requiresExistingConversation: false,
        addressesBot: false,
        parameters: [],
      },
    ],
  },
  installs: [{ installKey: "S1", accountDisplayName: null }],
};

function githubBinding(id: string, installKey: string): ConnectorBindingWrite {
  return {
    ...binding(id, `repo:${installKey}`, [
      { kind: "push", parameters: { branch: "main" } },
    ]),
    ...KEY,
    provider: "github",
    installKey,
  };
}

/** A named Sentry install offering the event a new trigger starts with. */
export const SENTRY_NEW_ISSUE_DESCRIPTOR: ConnectorTriggerDescriptor = {
  ...SENTRY_DESCRIPTOR,
  bindingSchema: {
    ...SENTRY_DESCRIPTOR.bindingSchema,
    triggers: [
      {
        kind: "issue.created",
        label: "Issue created",
        sender: "system",
        requiresExistingConversation: false,
        addressesBot: false,
        parameters: [],
      },
    ],
  },
  installs: [{ installKey: "S1", accountDisplayName: "acme" }],
};

/** The open trigger form's own Save. */
export function formSaveButton(): HTMLElement {
  const form = screen.getByRole("group", {
    name: /^(New|Edit) .+ trigger$/,
  });
  return within(form).getByRole("button", { name: /^Save/ });
}

export const G1_ROW = githubBinding("g1", "G1");
export const G2_ROW = githubBinding("g2", "G2");

export async function chooseScope(
  user: UserEvent,
  scope: HTMLElement,
  optionName: string,
): Promise<void> {
  fireEvent.keyDown(scope, { key: "ArrowDown" });
  await user.click(await screen.findByRole("option", { name: optionName }));
}
