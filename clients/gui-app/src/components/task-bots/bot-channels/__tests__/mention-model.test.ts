import { describe, expect, it } from "vitest";
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import {
  mentionListing,
  mentionNamesFollow,
  mentionServices,
} from "../mention-model";
import { chatMention } from "./bot-channels-test-fixtures";

const INSTALL_A = "account-a";
const INSTALL_B = "account-b";

function descriptor(
  provider: ConnectorTriggerDescriptor["provider"],
  installs: ConnectorTriggerDescriptor["installs"],
): ConnectorTriggerDescriptor {
  return {
    provider,
    installs,
    bindingSchema: {
      triggers: [],
      scopeKinds: ["repo"],
      mentionScope: {
        key: "all",
        label: "All repositories",
        narrowKind: "repo",
      },
    },
  };
}

function githubChoice(
  names: NonNullable<ConnectorMentionChoice["names"]>,
): ConnectorMentionChoice {
  return { provider: "github", state: "everywhere", scopes: [], names };
}

function servicesOf(
  descriptors: ConnectorTriggerDescriptor[],
  mentions: readonly ConnectorMentionChoice[],
) {
  return mentionServices(
    { providers: descriptors },
    mentionListing({
      mentions,
      chatMentions: null,
      waitingNames: [],
      githubRemoved: false,
      canEdit: true,
    }),
  );
}

describe("mention workspace summaries", () => {
  const github = descriptor("github", [
    { installKey: INSTALL_A, accountDisplayName: "Alpha" },
    { installKey: INSTALL_B, accountDisplayName: "Beta" },
  ]);

  it("rejects a grouped answer that names only one account", () => {
    expect(
      servicesOf(
        [github],
        [
          githubChoice([
            {
              installKey: INSTALL_A,
              scopeKey: null,
              mentionName: "Reviewer 2",
              workspaceKey: "a".repeat(64),
              workspaceLabel: "Alpha",
              followsDisplayName: false,
            },
          ]),
        ],
      ),
    ).toBeNull();
  });

  it("accepts full grouped coverage and older display-only names", () => {
    const full = githubChoice([
      {
        installKey: INSTALL_A,
        scopeKey: null,
        mentionName: "Reviewer 2",
        workspaceKey: "a".repeat(64),
        workspaceLabel: "Alpha",
        followsDisplayName: false,
      },
      {
        installKey: INSTALL_B,
        scopeKey: null,
        mentionName: "Reviewer",
        workspaceKey: "b".repeat(64),
        workspaceLabel: "Beta",
        followsDisplayName: true,
      },
    ]);
    const legacy = githubChoice([
      {
        installKey: INSTALL_A,
        scopeKey: null,
        mentionName: "Reviewer",
      },
    ]);

    expect(servicesOf([github], [full])?.[0]?.workspaces).toHaveLength(2);
    expect(servicesOf([github], [legacy])?.[0]?.workspaces).toHaveLength(1);
  });
});

describe("Teams and Discord mentions", () => {
  it("lists a Teams connection with nowhere to narrow to, and no Discord one", () => {
    const services = mentionServices(
      { providers: [] },
      {
        mentions: [],
        chatMentions: [chatMention("discord"), chatMention("teams")],
        waitingNames: [],
        githubRemoved: false,
        canEdit: true,
      },
    );

    expect(services).toMatchObject([
      {
        provider: "teams",
        installs: [{ installKey: "teams-install" }],
        choice: { state: "everywhere", scopes: [] },
        workspaces: [{ mentionName: "Triage Bot" }],
        where: null,
      },
    ]);
    expect(services).toHaveLength(1);
  });

  it("holds a rename open until the Teams name follows it", () => {
    const teams = chatMention("teams");
    const listing = (mentionName: string) => ({
      mentions: [],
      chatMentions: [
        {
          ...teams,
          names: teams.names.map((name) => ({
            ...name,
            mentionName,
            followsDisplayName: true,
          })),
        },
      ],
      waitingNames: [],
      githubRemoved: false,
      canEdit: true,
    });

    expect(mentionNamesFollow(listing("Triage Bot"), "Night Triage")).toBe(
      false,
    );
    expect(mentionNamesFollow(listing("Night Triage"), "Night Triage")).toBe(
      true,
    );
  });
});
