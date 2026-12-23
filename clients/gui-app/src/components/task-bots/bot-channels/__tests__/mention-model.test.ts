import { describe, expect, it } from "vitest";
import type { ConnectorMentionChoice } from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import { mentionServices } from "../mention-model";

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
  return mentionServices(descriptors, { mentions, gitlabProjects: null });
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
