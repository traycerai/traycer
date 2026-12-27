import { placesPage } from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import { json, requestsTo } from "./environment-connectors-github-test-support";
import { MCP_SERVERS_PATH } from "./environment-connectors-support";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  answerWith,
  holdNext,
  settled,
  startedOAuthAuthnServer,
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
  GITLAB_CONNECTED,
  LINK_PATH,
  gitlabDeclaration,
  GitlabBotsClient,
  mountGitlab,
  openPageWithBots,
  projectsAnswer,
  type GitlabShape,
} from "./environment-connectors-gitlab-projects-support";
import { gitlabBot } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { gitlabTrigger } from "@/components/task-bots/bot-channels/gitlab/__tests__/gitlab-test-support";
import type { TeamPageHarness } from "./team-configuration-test-support";

const ENDED: GitlabShape = { tools: true, events: true, ended: true };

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
  openPageWithBots(harness, role, new GitlabBotsClient(bots));
  await screen.findByText("Projects");
  await settled(harness);
}

const row = () => connectorNamed("GitLab");

describe("GitLab's row", () => {
  it.each([
    { bots: 0, words: "0 bots" },
    { bots: 1, words: "1 bot" },
    { bots: 3, words: "3 bots" },
  ])(
    "counts $bots bots on a button, not in its line",
    async ({ bots, words }) => {
      await renderRow(
        mountGitlab(CONNECTED, projectsAnswer({})),
        "editor",
        bots,
      );

      expect(standingOf(row())).toBe("Connected · sam-acme");
      const count = within(row()).getByRole("button", { name: words });
      expect(count).toBeTruthy();
      if (bots === 0) {
        fireEvent.click(count);
        expect(within(row()).getByText("No bots yet")).toBeTruthy();
      }
      expect(
        within(row()).getByRole("button", { name: "Add a bot" }),
      ).toBeTruthy();
    },
  );

  it("offers Tools, the person's own Unlink and, apart from it, the Disconnect for the environment", async () => {
    const harness = mountGitlab(CONNECTED, projectsAnswer({}));
    linkAnswers(harness, "sam-gl");
    await renderRow(harness, "editor", 3);

    await waitForOffer(() =>
      expect(menuOf(row())).toContain("Unlink my account"),
    );
    fireEvent.keyDown(
      within(row()).getByRole("button", { name: "More for GitLab" }),
      { key: "Enter" },
    );

    const menu = screen.getByRole("menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((item) => item.textContent).slice(-2)).toEqual([
      "Unlink my account",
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

    await waitForOffer(() =>
      expect(menuOf(row())).toContain("Unlink my account"),
    );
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

    expect(standingOf(row())).toBe("Connected · sam-acme");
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
    expect(within(row()).getByRole("button", { name: "3 bots" })).toBeTruthy();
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

/** Opens the list of the one bot that `client` has on GitLab. */
async function openBots(
  shape: GitlabShape,
  client: GitlabBotsClient,
): Promise<HTMLElement> {
  const harness = mountGitlab(shape, projectsAnswer({}));
  openPageWithBots(harness, "editor", client);
  await screen.findByText("Projects");
  await settled(harness);
  fireEvent.click(within(row()).getByRole("button", { name: "1 bot" }));
  await settled(harness);
  const item = within(row()).getByText("Bot 0").closest("li");
  if (item === null) throw new Error("The bot has no row.");
  return item;
}

/** One bot on GitLab as `differs` has it. */
function oneBot(differs: Parameters<typeof gitlabBot>[0]): GitlabBotsClient {
  const client = new GitlabBotsClient(1);
  client.bot = gitlabBot(differs);
  return client;
}

describe("the bots GitLab's row opens", () => {
  it.each([
    { is: "on", differs: {}, line: "@reviewer-acme" },
    {
      is: "missing from a project",
      differs: {
        missing: [
          { projectId: "43", label: "acme/infra", reason: "role" as const },
        ],
      },
      line: "@reviewer-acme · not in acme/infra",
    },
    {
      is: "being added",
      differs: { state: "adding" as const, names: [], version: null },
      line: "Adding to GitLab",
    },
    {
      is: "refused",
      differs: {
        state: "failed" as const,
        names: [],
        version: null,
        failure: {
          reason: "limit" as const,
          groupLabel: "acme",
          url: "https://gitlab.com/acme",
        },
      },
      line: "acme has no room for another bot name",
    },
  ])("says how a bot that is $is stands", async ({ differs, line }) => {
    const bot = await openBots(CONNECTED, oneBot(differs));

    expect(within(bot).getByText(line)).toBeTruthy();
    expect(
      within(bot).getByRole("button", { name: "Edit Bot 0" }),
    ).toBeTruthy();
  });

  it("leaves an ended access to the row, and still names the bot", async () => {
    const client = oneBot({});
    client.connection = { ...GITLAB_CONNECTED, state: "ended" };

    const bot = await openBots(ENDED, client);

    expect(within(bot).getByText("@reviewer-acme")).toBeTruthy();
  });

  it("groups Pause with Copy and asks before removing the bot", async () => {
    const client = oneBot({});
    client.listening.places = placesPage({ paused: null });
    client.triggers = [
      {
        ...gitlabTrigger("t-1", "project:42", "pipeline.failed", false),
        origin: "manual",
      },
    ];
    const bot = await openBots(CONNECTED, client);

    fireEvent.keyDown(
      within(bot).getByRole("button", { name: "More for Bot 0" }),
      { key: "Enter" },
    );
    await screen.findByRole("menuitem", { name: "Remove from GitLab" });
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Pause in GitLab", "Copy @reviewer-acme", "Remove from GitLab"]);
    const asked = (): readonly string[] => client.sent.map(({ op }) => op);
    expect(asked()).toContain("gitlab.get");
    expect(asked()).not.toContain("bindings.list");
    expect(asked()).not.toContain("descriptors.list");
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Remove from GitLab" }),
    );
    const question = await screen.findByRole("dialog", {
      name: "Remove Bot 0 from GitLab?",
    });
    await waitFor(() =>
      expect(question.textContent).toContain(
        "Its trigger stops. @reviewer-acme stays in acme on GitLab",
      ),
    );
    expect(asked()).not.toContain("gitlab.remove");

    fireEvent.click(within(question).getByRole("button", { name: "Remove" }));

    await waitFor(() =>
      expect(within(row()).queryByRole("button", { name: "1 bot" })).toBeNull(),
    );
    expect(client.sent).toContainEqual({
      op: "gitlab.remove",
      bot: { taskId: "task-0", botOwnerKey: "owner", botChatId: "chat-0" },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps Pause and Copy but hides Remove when Channels refuses changes", async () => {
    const client = oneBot({});
    client.listening.places = placesPage({ paused: null });
    client.mayChange = false;
    const bot = await openBots(CONNECTED, client);
    fireEvent.keyDown(
      within(bot).getByRole("button", { name: "More for Bot 0" }),
      { key: "Enter" },
    );
    await waitFor(() =>
      expect(client.sent.some(({ op }) => op === "channels.list")).toBe(true),
    );
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Pause in GitLab", "Copy @reviewer-acme"]);
  });

  it("offers no Edit and no Remove for a bot the person may not change", async () => {
    const client = oneBot({});
    client.details = { canEdit: false };

    const bot = await openBots(CONNECTED, client);

    expect(
      within(bot).queryByRole("button", { name: "Edit Bot 0" }),
    ).toBeNull();
    fireEvent.keyDown(
      within(bot).getByRole("button", { name: "More for Bot 0" }),
      { key: "Enter" },
    );
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(["Copy @reviewer-acme"]);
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
  await waitForOffer(() =>
    expect(menuOf(row())).toContain("Unlink my account"),
  );
  choose(row(), "Unlink my account");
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
    expect(menuOf(row())).not.toContain("Unlink my account");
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
      text: "3 bots stop working with GitLab. Their accounts stay in acme on GitLab, so old answers keep their names.",
    },
    {
      bots: 1,
      text: "1 bot stops working with GitLab. Its account stays in acme on GitLab, so old answers keep its name.",
    },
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

    const question = within(await screen.findByRole("dialog"));
    expect(await question.findByText(text)).toBeTruthy();
    expect(
      question.queryAllByRole("listitem").map((item) => item.textContent),
    ).toEqual(Array.from({ length: bots ?? 0 }, (_, index) => `Bot ${index}`));
  });

  it("says nothing of bots where GitLab has none", async () => {
    await renderRow(
      mountGitlab(CONNECTED, projectsAnswer({ accountsIn: ["acme"] })),
      "editor",
      0,
    );

    choose(row(), "Disconnect for Acme");

    expect((await screen.findByRole("dialog")).textContent).toBe(
      "Disconnect GitLab?CancelDisconnect",
    );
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
        "3 bots stop working with GitLab. Their accounts stay in acme on GitLab, so old answers keep their names.",
      ),
    ).toBeTruthy();
  });
});
