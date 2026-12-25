import { json, requestsTo } from "./environment-connectors-github-test-support";
import { MCP_SERVERS_PATH } from "./environment-connectors-support";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { ConnectorUsageResponse } from "@traycer/protocol/environment/connector-bindings";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import {
  answerWith,
  holdNext,
  settled,
  startedOAuthAuthnServer,
  SLACK_INSTALL_KEY,
  SLACK_OWNERSHIP_GENERATION,
} from "./environment-connectors-plain-row-support";
import {
  mountConnectorReturns,
  wireRefusal,
} from "./connector-return-runtime-test-support";
import {
  choose,
  connectorNamed,
  menuOf,
  offeredBy,
  standingOf,
  waitForOffer,
} from "./connector-list-test-support";
import {
  CONNECTED,
  LINK_PATH,
  gitlabDeclaration,
  mountGitlab,
  projectsAnswer,
  type GitlabShape,
} from "./environment-connectors-gitlab-projects-support";
import {
  poolSource,
  TEAM_TEST_VIEWER,
  type TeamPageHarness,
} from "./team-configuration-test-support";

const ENDED: GitlabShape = { tools: true, events: true, ended: true };

/** Answers `count` bots for GitLab's install, or nothing while it is null. */
class UsageClient implements BotConnectorSettingsClient {
  private readonly signInValue: BotConnectorSignIn = {
    identity: TEAM_TEST_VIEWER,
    session: 1,
    credential: 1,
  };

  private readonly count: number | null;

  constructor(count: number | null) {
    this.count = count;
  }

  signIn(): BotConnectorSignIn {
    return this.signInValue;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (request.op !== "usage.list" || this.count === null)
      return Promise.resolve({ kind: "not_found" });
    const bots = Array.from({ length: this.count }, (_, index) => ({
      taskId: `task-${index}`,
      botOwnerKey: "owner",
      botChatId: `chat-${index}`,
      title: `Bot ${index}`,
    }));
    const usage: ConnectorUsageResponse = {
      environmentId: "env-a",
      installs: [
        {
          provider: "gitlab",
          installKey: SLACK_INSTALL_KEY,
          ownershipGeneration: SLACK_OWNERSHIP_GENERATION,
          complete: true,
          total: this.count,
          bots,
        },
      ],
    };
    return Promise.resolve({
      kind: "ok",
      answer: { op: "usage.list", usage },
    });
  }
}

/** The person's own link as the server answers it. */
function linkAnswers(harness: TeamPageHarness, username: string | null) {
  harness.cloudResponses.set(`GET ${LINK_PATH}`, () =>
    json(200, { linked: true, username }),
  );
}

async function renderRow(
  harness: TeamPageHarness,
  role: "editor" | "viewer",
  bots: number | null,
) {
  render(
    <BotConnectorSettingsClientContext value={new UsageClient(bots)}>
      <ConfigurationSourceContext.Provider value={poolSource(role)}>
        <EnvironmentMcpServersPage />
      </ConfigurationSourceContext.Provider>
    </BotConnectorSettingsClientContext>,
    { wrapper: harness.Wrapper },
  );
  await screen.findByText("Projects");
  await settled(harness);
}

const row = () => connectorNamed("GitLab");

describe("GitLab's row", () => {
  it.each([
    { bots: null, line: "Connected · sam-acme" },
    { bots: 0, line: "Connected · sam-acme" },
    { bots: 1, line: "Connected · sam-acme · 1 bot" },
    { bots: 3, line: "Connected · sam-acme · 3 bots" },
  ])(
    "reads '$line' with $bots bots, and has no button listing them",
    async ({ bots, line }) => {
      await renderRow(
        mountGitlab(CONNECTED, projectsAnswer({})),
        "editor",
        bots,
      );

      expect(standingOf(row())).toBe(line);
      expect(within(row()).queryByRole("button", { name: /bot/u })).toBeNull();
    },
  );

  it("offers Tools, the person's own Unlink and, apart from it, the Disconnect for the environment", async () => {
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    linkAnswers(harness, "sam-gl");
    await renderRow(harness, "editor", 3);

    await waitForOffer(() => expect(menuOf(row())).toContain("Unlink sam-gl"));
    fireEvent.keyDown(
      within(row()).getByRole("button", { name: "More for GitLab" }),
      { key: "Enter" },
    );

    const menu = screen.getByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent).slice(-2)).toEqual([
      "Unlink sam-gl",
      "Disconnect for Acme",
    ]);
    expect(items[0].textContent).toBe("Tools");
    expect(
      within(menu).getByRole("separator").nextElementSibling?.textContent,
    ).toBe("Disconnect for Acme");
  });

  it("names GitLab in the Unlink of a link that has no username", async () => {
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    linkAnswers(harness, null);
    await renderRow(harness, "editor", 0);

    await waitForOffer(() => expect(menuOf(row())).toContain("Unlink GitLab"));
  });

  it.each([
    { server: "has no such read", answer: json(404, {}) },
    {
      server: "says they linked none",
      answer: json(200, { linked: false, username: null }),
    },
  ])("offers no Unlink where the server $server", async ({ answer }) => {
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    harness.cloudResponses.set(`GET ${LINK_PATH}`, () => answer);
    await renderRow(harness, "editor", 0);
    expect(requestsTo(harness, "GET", LINK_PATH)).toHaveLength(1);

    expect(menuOf(row()).filter((item) => item.startsWith("Unlink"))).toEqual(
      [],
    );
  });

  it("offers a viewer neither Unlink nor Disconnect", async () => {
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    linkAnswers(harness, "sam-gl");
    await renderRow(harness, "viewer", 3);

    expect(standingOf(row())).toBe("Connected · sam-acme · 3 bots");
    expect(
      offeredBy(row()).filter((item) => /Unlink|Disconnect/u.test(item)),
    ).toEqual([]);
    expect(
      within(row()).queryByRole("button", { name: "Change: GitLab projects" }),
    ).toBeNull();
  });

  it("says GitLab ended the access, and offers Reconnect", async () => {
    await renderRow(mountGitlab(ENDED, projectsAnswer({})), "editor", 3);

    expect(standingOf(row())).toBe("GitLab ended the access · sam-acme");
    expect(offeredBy(row())).toContain("Reconnect");
    expect(
      within(row()).queryByRole("button", { name: "Change: GitLab projects" }),
    ).toBeNull();
  });

  it("starts GitLab's own sign-in again on the Reconnect of ended access", async () => {
    const harness = mountGitlab(ENDED, projectsAnswer({}));
    const { wire } = await mountConnectorReturns(harness, {
      prepare: () => wireRefusal(409, "revision_conflict", null),
    });
    await renderRow(harness, "editor", 0);

    choose(row(), "Reconnect");

    await waitFor(() =>
      expect(wire.prepares().map((call) => call.body)).toMatchObject([
        { selection: { catalogueId: "gitlab", part: "events" } },
      ]),
    );
  });
});

/** The row of a person with a link, and their press on its Unlink. */
async function askUnlink() {
  const harness = mountGitlab(CONNECTED, projectsAnswer({}));
  linkAnswers(harness, "sam-gl");
  harness.cloudResponses.set(`DELETE ${LINK_PATH}`, () =>
    json(200, { linked: false, username: null }),
  );
  await renderRow(harness, "editor", 0);
  await waitForOffer(() => expect(menuOf(row())).toContain("Unlink sam-gl"));
  choose(row(), "Unlink sam-gl");
  const question = await screen.findByRole("dialog", {
    name: "Unlink GitLab?",
  });
  const confirm = within(question).getByRole("button", { name: "Unlink" });
  return { harness, question, confirm };
}

describe("unlinking one's own GitLab account", () => {
  it("asks first, and takes the item away once the link is removed", async () => {
    const { harness, question, confirm } = await askUnlink();
    expect(
      within(question).getByText(
        "Bots in this environment will no longer recognize you on GitLab.",
      ),
    ).toBeTruthy();
    expect(requestsTo(harness, "DELETE", LINK_PATH)).toEqual([]);

    fireEvent.click(confirm);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await settled(harness);
    expect(requestsTo(harness, "DELETE", LINK_PATH)).toHaveLength(1);
    expect(menuOf(row())).not.toContain("Unlink sam-gl");
  });

  it("takes no second press while the first is on its way", async () => {
    const { harness, confirm } = await askUnlink();
    const held = holdNext(harness, `DELETE ${LINK_PATH}`);

    fireEvent.click(confirm);
    await held.asked();
    fireEvent.click(confirm);
    held.release(null);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await settled(harness);
    expect(requestsTo(harness, "DELETE", LINK_PATH)).toHaveLength(1);
  });

  it("keeps the question open and says so when it fails", async () => {
    const { harness, question, confirm } = await askUnlink();
    answerWith(
      harness,
      `DELETE ${LINK_PATH}`,
      json(500, { code: "server_error" }),
    );

    fireEvent.click(confirm);

    expect(
      await within(question).findByText("Couldn't unlink. Try again."),
    ).toBeTruthy();
  });
});

describe("GitLab's Disconnect question", () => {
  const REACH = "Bots in Acme stop working with GitLab.";

  it.each([
    {
      bots: 3,
      text: "3 bots in Acme stop working with GitLab. Their accounts stay in acme on GitLab, so old answers keep their names.",
    },
    {
      bots: 1,
      text: "1 bot in Acme stops working with GitLab. Its account stays in acme on GitLab, so old answers keep its name.",
    },
    { bots: 0, text: REACH },
    {
      bots: null,
      text: `${REACH} Their accounts stay in acme on GitLab, so old answers keep their names.`,
    },
  ])("says what stays there with $bots bots", async ({ bots, text }) => {
    await renderRow(
      mountGitlab(CONNECTED, projectsAnswer({ accountsIn: ["acme"] })),
      "editor",
      bots,
    );

    choose(row(), "Disconnect for Acme");

    expect(
      await within(await screen.findByRole("dialog")).findByText(text),
    ).toBeTruthy();
  });

  it("says what stays there also where the tools hold a pasted credential", async () => {
    const harness = mountGitlab(
      CONNECTED,
      projectsAnswer({ accountsIn: ["acme"] }),
    );
    const started = startedOAuthAuthnServer(gitlabDeclaration());
    harness.cloudResponses.set(`GET ${MCP_SERVERS_PATH}`, () =>
      json(200, {
        servers: [
          {
            ...started,
            status: "CONNECTED",
            authType: "PAT",
            credentials: {
              ...started.credentials,
              pat: { present: true, secretId: null },
            },
          },
        ],
      }),
    );
    await renderRow(harness, "editor", 3);

    choose(row(), "Disconnect for Acme");

    expect(
      await within(await screen.findByRole("dialog")).findByText(
        "3 bots in Acme stop working with GitLab. Their accounts stay in acme on GitLab, so old answers keep their names.",
      ),
    ).toBeTruthy();
  });
});
