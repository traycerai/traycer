import { describe, expect, it } from "vitest";
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { mentionNamesFollow, mentionServices } from "../mention-model";
import { chatMention } from "./bot-channels-test-fixtures";

const INSTALL_A = "account-a";
const INSTALL_B = "account-b";
const INSTALL_GITLAB = "gitlab-install";

function descriptor(
  provider: ConnectorTriggerDescriptor["provider"],
  installs: ConnectorTriggerDescriptor["installs"],
  narrowKind: "repo" | "project",
): ConnectorTriggerDescriptor {
  return {
    provider,
    installs,
    bindingSchema: {
      triggers: [],
      scopeKinds: [narrowKind],
      mentionScope: {
        key: "all",
        label:
          narrowKind === "repo" ? "All repositories" : "All connected projects",
        narrowKind,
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
  return mentionServices(descriptors, {
    mentions,
    gitlabProjects: null,
    chatMentions: null,
    gitlabConnected: null,
    githubRemoved: false,
    canEdit: true,
  });
}

describe("mention workspace summaries", () => {
  const github = descriptor(
    "github",
    [
      { installKey: INSTALL_A, accountDisplayName: "Alpha" },
      { installKey: INSTALL_B, accountDisplayName: "Beta" },
    ],
    "repo",
  );

  it("rejects a grouped non-GitLab answer that names only one account", () => {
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

  it("keeps a GitLab install with no covered projects as an empty workspace list", () => {
    const gitlab = descriptor(
      "gitlab",
      [{ installKey: INSTALL_GITLAB, accountDisplayName: "Acme" }],
      "project",
    );
    const choice: ConnectorMentionChoice = {
      provider: "gitlab",
      state: "narrowed",
      scopes: [],
      names: [],
    };

    expect(servicesOf([gitlab], [choice])?.[0]?.workspaces).toEqual([]);
  });
});

describe("Discord and Teams mentions", () => {
  it("lists each connection as a service with nowhere to narrow to", () => {
    const services = mentionServices([], {
      mentions: [],
      gitlabProjects: null,
      chatMentions: [chatMention("discord"), chatMention("teams")],
      gitlabConnected: null,
      githubRemoved: false,
      canEdit: true,
    });

    expect(services).toMatchObject([
      {
        provider: "discord",
        installs: [{ installKey: "discord-install" }],
        choice: { state: "everywhere", scopes: [] },
        workspaces: [{ mentionName: "Triage Bot" }],
        where: null,
      },
      {
        provider: "teams",
        installs: [{ installKey: "teams-install" }],
        choice: { state: "everywhere", scopes: [] },
        workspaces: [{ mentionName: "Triage Bot" }],
        where: null,
      },
    ]);
  });

  it("holds a rename open until the Discord name follows it", () => {
    const discord = chatMention("discord");
    const listing = (mentionName: string) => ({
      mentions: [],
      gitlabProjects: null,
      chatMentions: [
        {
          ...discord,
          names: discord.names.map((name) => ({
            ...name,
            mentionName,
            followsDisplayName: true,
          })),
        },
      ],
      gitlabConnected: null,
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
