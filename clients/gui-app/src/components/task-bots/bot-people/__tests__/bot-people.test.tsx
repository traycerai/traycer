import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ConnectorBotPeopleResponse } from "@traycer/protocol/environment/connector-bot-people";
import {
  BOT,
  LATER,
  STAMP,
  createServer,
  opsOf,
  type Server,
} from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import { setupBotChannelsHooks } from "@/components/task-bots/bot-channels/__tests__/bot-channels-support";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { BotKnownPeople } from "@/components/task-bots/bot-people/bot-known-people";
import { BotServiceAudience } from "@/components/task-bots/bot-people/bot-service-audience";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import {
  EpicSessionContext,
  __getOpenEpicRegistryForTests,
} from "@/lib/registries/epic-session-registry";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

setupBotChannelsHooks();

const ANYONE = "Anyone, the bot decides";
const APPROVED = "Only people you said yes to";
const BOT_ACCESS = "People with access to this bot";
const ENVIRONMENT = "Everyone in the environment";
const OLD_ANYONE = "Anyone who can comment or post";

const DAN: ConnectorBotPeopleResponse["people"][number] = {
  person: "person-dan",
  displayName: "Dan Kim",
  username: "dan",
  answer: "yes",
  answeredAt: STAMP,
  version: "version-dan",
};
const LEE: ConnectorBotPeopleResponse["people"][number] = {
  person: "person-lee",
  displayName: null,
  username: null,
  answer: "no",
  answeredAt: null,
  version: "version-lee",
};

/** Both parts as a service's panel places them, in the bot's open task. */
function mountPeople(server: Server): void {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
  warmEpic(BOT.taskId, [chatProjection(BOT.botChatId, { hostId: "host-1" })]);
  onTestFinished(coolAllEpics);
  render(
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={server.client}>
        <EpicSessionContext
          value={__getOpenEpicRegistryForTests().peek(BOT.taskId)}
        >
          <BotServiceAudience bot={BOT} provider="gitlab" locked={false} />
          <BotKnownPeople bot={BOT} provider="gitlab" locked={false} />
        </EpicSessionContext>
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>,
  );
}

function control(): HTMLElement {
  return screen.getByRole("combobox", { name: "Who can message" });
}

async function pick(user: UserEvent, name: string): Promise<void> {
  await user.click(control());
  await user.click(await screen.findByRole("option", { name }));
}

/** The choices offered, once the read has answered. */
async function choices(user: UserEvent): Promise<ReadonlyArray<string | null>> {
  await user.click(
    await screen.findByRole("combobox", { name: "Who can message" }),
  );
  const offered = (await screen.findAllByRole("option")).map(
    (option) => option.textContent,
  );
  await user.keyboard("{Escape}");
  return offered;
}

async function settledOn(name: string): Promise<void> {
  await waitFor(() => {
    expect(control().getAttribute("aria-busy")).toBe("false");
    expect(control().textContent).toBe(name);
  });
}

describe("who can message the bot in one service", () => {
  it("saves the pressed choice for that service, once however often it is pressed", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      serviceAudience: { audience: "anyone", updatedAt: STAMP },
      audienceUpdateGate: gate.promise,
    });
    const user = userEvent.setup();
    mountPeople(server);
    expect(await choices(user)).toEqual([ANYONE, APPROVED]);
    expect(control().textContent).toBe(ANYONE);

    await pick(user, APPROVED);
    expect(control().textContent).toBe(APPROVED);
    await user.click(control());
    expect(screen.queryByRole("option")).toBeNull();
    act(() => gate.resolve());

    await settledOn(APPROVED);
    expect(opsOf(server, "service-audience.update")).toEqual([
      {
        op: "service-audience.update",
        write: {
          ...BOT,
          provider: "gitlab",
          audience: "approved",
          updatedAt: STAMP,
        },
      },
    ]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("saves nothing for a letter typed on the closed control", async () => {
    const server = createServer({
      serviceAudience: { audience: "approved", updatedAt: STAMP },
    });
    const user = userEvent.setup();
    mountPeople(server);
    await screen.findByRole("combobox", { name: "Who can message" });

    control().focus();
    await user.keyboard("a");

    expect(control().textContent).toBe(APPROVED);
    expect(opsOf(server, "service-audience.update")).toEqual([]);
  });

  it("puts the old choice back when the save fails, and says so until one lands", async () => {
    const server = createServer({
      audienceUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mountPeople(server);
    await screen.findByRole("combobox", { name: "Who can message" });

    await pick(user, APPROVED);

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn’t save. Try again.",
    );
    expect(control().textContent).toBe(ANYONE);

    server.state.audienceUpdateFailure = null;
    await pick(user, APPROVED);

    await settledOn(APPROVED);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads again on Retry after an outage, and draws nothing for a person refused it", async () => {
    const server = createServer({ audienceFailure: { kind: "unavailable" } });
    const user = userEvent.setup();
    mountPeople(server);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn’t load who can message.",
    );

    server.state.audienceFailure = { kind: "forbidden" };
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(document.body.textContent).toBe(""));
  });
});

describe("who can message the bot on an older server", () => {
  it.each([
    ["a person's own bot", null, [BOT_ACCESS, ENVIRONMENT]],
    [
      "a team's bot",
      { id: "team-a", name: "Alpha" },
      [BOT_ACCESS, ENVIRONMENT, OLD_ANYONE],
    ],
  ] as const)(
    "shows and saves the whole bot's choice, as it did, for %s",
    async (_name, team, offered) => {
      installHostDirectoryRows([sandboxHostEntry("host-1", team)]);
      onTestFinished(resetHostDirectoryRows);
      const server = createServer({
        serviceAudience: null,
        audience: {
          audience: "bot_access",
          whoCanMessage: "bot_access",
          updatedAt: STAMP,
        },
      });
      const user = userEvent.setup();
      mountPeople(server);
      expect(await choices(user)).toEqual(offered);

      await pick(user, ENVIRONMENT);

      await settledOn(ENVIRONMENT);
      expect(opsOf(server, "audience.update")).toEqual([
        {
          op: "audience.update",
          write: { ...BOT, audience: "environment", updatedAt: STAMP },
        },
      ]);
      expect(opsOf(server, "service-audience.update")).toEqual([]);
    },
  );

  it("saves the choice though the bot's picture was saved since it was read", async () => {
    const server = createServer({ serviceAudience: null });
    const user = userEvent.setup();
    mountPeople(server);
    await screen.findByRole("combobox", { name: "Who can message" });
    // That server keeps both under one version.
    server.state.audience = { ...server.state.audience, updatedAt: LATER };

    await pick(user, ENVIRONMENT);

    await settledOn(ENVIRONMENT);
    expect(server.state.audience.audience).toBe("environment");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows a choice someone else saved since, instead of replacing it", async () => {
    const server = createServer({
      serviceAudience: null,
      audience: {
        audience: "bot_access",
        whoCanMessage: "bot_access",
        updatedAt: STAMP,
      },
    });
    const user = userEvent.setup();
    mountPeople(server);
    await screen.findByRole("combobox", { name: "Who can message" });
    const theirs = {
      audience: "environment",
      whoCanMessage: "anyone",
      updatedAt: LATER,
    } as const;
    server.state.audience = theirs;

    await pick(user, ENVIRONMENT);

    await settledOn(OLD_ANYONE);
    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn’t save. Try again.",
    );
    expect(server.state.audience).toEqual(theirs);
  });
});

describe("the people the bot's team answered about", () => {
  async function rows(): Promise<ReadonlyArray<HTMLElement>> {
    const list = await screen.findByRole("region", {
      name: "People you answered about",
    });
    return within(list).getAllByRole("listitem");
  }

  it("lists each with their answer, and drops one on Remove, once however often it is pressed", async () => {
    const gate = Promise.withResolvers<void>();
    const server = createServer({
      people: [DAN, LEE],
      removeGate: gate.promise,
    });
    const user = userEvent.setup();
    mountPeople(server);
    const [dan, lee] = await rows();
    expect(dan.textContent).toMatch(/^Dan Kim @dan · Yes, .*12/u);
    expect(lee.textContent).toMatch(/^GitLab account No/u);

    await user.dblClick(screen.getByRole("button", { name: "Remove Dan Kim" }));
    act(() => gate.resolve());

    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect(opsOf(server, "people.remove")).toEqual([
      {
        op: "people.remove",
        query: {
          ...BOT,
          provider: "gitlab",
          person: "person-dan",
          version: "version-dan",
        },
      },
    ]);

    await user.click(
      screen.getByRole("button", { name: "Remove GitLab account" }),
    );
    await waitFor(() => {
      expect(screen.queryByText("People you answered about")).toBeNull();
    });
  });

  it("names someone whose name is empty or blank by their username, then by the service", async () => {
    mountPeople(
      createServer({
        people: [
          { ...DAN, displayName: " " },
          { ...LEE, displayName: "", username: " " },
        ],
      }),
    );

    const [dan, lee] = await rows();

    expect(dan.textContent).toMatch(/^@dan Yes, /u);
    expect(lee.textContent).toMatch(/^GitLab account No/u);
    screen.getByRole("button", { name: "Remove @dan" });
    screen.getByRole("button", { name: "Remove GitLab account" });
  });

  it("shows an answer given since the list was read, instead of removing it", async () => {
    const server = createServer({ people: [DAN] });
    const user = userEvent.setup();
    mountPeople(server);
    await rows();
    const newer = { ...DAN, answer: "no", version: "version-newer" } as const;
    server.state.people = [newer];

    await user.click(screen.getByRole("button", { name: "Remove Dan Kim" }));

    await waitFor(async () => {
      expect((await rows())[0]?.textContent).toMatch(/· No, /u);
    });
    expect(server.state.people).toEqual([newer]);
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Remove Dan Kim" }));

    await waitFor(() => {
      expect(screen.queryByText("People you answered about")).toBeNull();
    });
    expect(server.state.people).toEqual([]);
  });

  it("keeps a person whose Remove failed, and says so", async () => {
    const server = createServer({
      people: [DAN],
      personRemoveFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mountPeople(server);
    await rows();

    await user.click(screen.getByRole("button", { name: "Remove Dan Kim" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn’t remove Dan Kim. Try again.",
    );
    expect(await rows()).toHaveLength(1);
  });

  it.each([
    ["nobody was answered about", []],
    ["the server has no such list", null],
  ])("draws nothing when %s", async (_name, people) => {
    const server = createServer({ people });
    mountPeople(server);

    await screen.findByRole("combobox", { name: "Who can message" });
    await waitFor(() => expect(opsOf(server, "people.list")).toHaveLength(1));
    await act(async () => Promise.resolve());

    expect(screen.queryByText("People you answered about")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads again on Retry after an outage", async () => {
    const server = createServer({
      people: [DAN],
      peopleFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mountPeople(server);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn’t load the people you answered about.",
    );

    server.state.peopleFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await rows()).toHaveLength(1);
  });
});
