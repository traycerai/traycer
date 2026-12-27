import { ALL_METHODS, handlers } from "./environment-mcp-servers-test-support";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, vi } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  DISCORD_ACCOUNT_USER_PATH,
  DISCORD_ADMIN_LINK_USER_PATH,
} from "@traycer/protocol/environment/connector-discord-pages";
import type { EnvironmentConnectorSummary } from "@traycer/protocol/environment/connector-installs";
import { ConnectorListDiscord } from "@/__tests__/browser/connector-list-discord";
import {
  BotConnectorSettingsClientContext,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";
import { EnvironmentMcpServersPage } from "@/components/settings/environment/environment-mcp-servers";
import type { Server } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  discordPage,
  resetDiscordPage,
} from "@/components/task-bots/bot-channels/__tests__/discord-page-mock";
import { useBotSettingsDialogStore } from "@/components/task-bots/bot-settings-dialog-store";
import {
  CONNECTOR_SERVICES_PATH,
  EMPTY_ACTION_SNAPSHOT,
} from "./environment-connectors-support";
import { settled } from "./environment-connectors-plain-row-support";
import {
  connectorsNamed,
  isTile,
  standingOf,
} from "./connector-list-test-support";
import { negotiateMethods } from "./mcp-skills-test-support";
import {
  TEAM_TEST_VIEWER,
  mountSignedInTeamPage,
  poolSource,
} from "./team-configuration-test-support";

vi.mock(
  "@/hooks/bot-connectors/use-discord-page",
  () =>
    import("@/components/task-bots/bot-channels/__tests__/discord-page-mock"),
);
const newTask = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock(
  "@/components/task-bots/new-conversation-actions",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/new-conversation-actions")
    >()),
    startNewTask: newTask.start,
  }),
);

export { newTask };

export const ACME = "Acme HQ";
const SIGN_IN: BotConnectorSignIn = {
  identity: TEAM_TEST_VIEWER,
  session: 1,
  credential: 1,
};

type DiscordWrite = Extract<
  BotConnectorSettingsRequest,
  { op: "discord.add" | "discord.remove" | "discord.disconnect" }
>;

export class DiscordClient implements BotConnectorSettingsClient {
  readonly writes: DiscordWrite[] = [];
  /** The server's picture routes. Null: a server without them. */
  pictures: Server | null = null;
  private held: {
    readonly op: BotConnectorSettingsRequest["op"];
    readonly released: Promise<void>;
  } | null = null;

  constructor(private readonly discord: ConnectorListDiscord) {}

  signIn(): BotConnectorSignIn {
    return SIGN_IN;
  }

  subscribe(): () => void {
    return () => undefined;
  }

  /** While something is held, the page's reads never all settle. */
  get holds(): boolean {
    return this.held !== null;
  }

  /** Leaves every `op` unanswered until the returned release. */
  hold(op: BotConnectorSettingsRequest["op"]): () => void {
    const { promise, resolve } = Promise.withResolvers<void>();
    this.held = { op, released: promise };
    return () => {
      this.held = null;
      resolve();
    };
  }

  async send(
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    if (
      request.op === "discord.add" ||
      request.op === "discord.remove" ||
      request.op === "discord.disconnect"
    )
      this.writes.push(request);
    if (this.held?.op === request.op) await this.held.released;
    if (this.pictures !== null && request.op.startsWith("picture.")) {
      // That server's client takes only its own stamp of the sign-in.
      const own = this.pictures.client.signIn();
      if (own !== null) return this.pictures.client.send(request, own);
    }
    return this.discord.answer(request, "env-a") ?? { kind: "not_found" };
  }
}

export let discord: ConnectorListDiscord;
export let client: DiscordClient;
/** The unlinks that were sent, by the environment each one names. */
export let unlinks: (string | null)[];

export const discordCloud: {
  /** What answers an unlink in place of `discord`. */
  unlinkAnswer: EnvironmentTransportAnswer | null;
  /** What the page's read of all services says about Discord. */
  summary: Pick<
    EnvironmentConnectorSummary,
    "events" | "actionSnapshot"
  > | null;
  failTeamsConnection: boolean;
} = {
  unlinkAnswer: null,
  summary: null,
  failTeamsConnection: false,
};

beforeEach(() => {
  discordCloud.summary = {
    events: { status: "disconnected", installs: [] },
    actionSnapshot: EMPTY_ACTION_SNAPSHOT,
  };
  discordCloud.failTeamsConnection = false;
  discordCloud.unlinkAnswer = null;
  resetDiscordPage();
  unlinks = [];
  useBotSettingsDialogStore.setState({ target: null, pendingUsage: null });
  newTask.start.mockReset();
  discord = new ConnectorListDiscord();
  discord.served = true;
  client = new DiscordClient(discord);
});

/** What Traycer has a person send to a server's admin. */
export const ADMIN_MESSAGE =
  "Please let Checkout Reviewer into our Discord: https://platform.example/discord/admin#token";

export async function mountPage(
  role: "editor" | "viewer",
): Promise<DiscordClient> {
  negotiateMethods(ALL_METHODS);
  const harness = mountSignedInTeamPage(
    poolSource(role),
    handlers({ servers: () => [], hostServers: [] }),
  );
  harness.cloudResponses.set(`GET ${CONNECTOR_SERVICES_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({
      connectors:
        discordCloud.summary === null
          ? []
          : [
              {
                catalogueId: "discord",
                tools: null,
                ...discordCloud.summary,
              },
            ],
    }),
  }));
  if (discordCloud.failTeamsConnection)
    harness.cloudResponses.set(
      "GET /api/v3/environments/env-a/connector-installs/teams/connection",
      () => ({ status: 500, text: "{}" }),
    );
  harness.cloudResponses.set(`POST ${DISCORD_ADMIN_LINK_USER_PATH}`, () => ({
    status: 200,
    text: JSON.stringify({
      url: "https://platform.example/discord/admin#token",
      message: ADMIN_MESSAGE,
      expiresAtMs: Date.now() + 86_400_000,
    }),
  }));
  const account = (request: EnvironmentTransportRequest) => {
    const answer = discord.respond(request);
    if (answer === null) throw new Error("Discord answers for the account");
    return answer;
  };
  harness.cloudResponses.set(`GET ${DISCORD_ACCOUNT_USER_PATH}`, account);
  harness.cloudResponses.set(
    `DELETE ${DISCORD_ACCOUNT_USER_PATH}`,
    (request) => {
      unlinks.push(new URL(request.url).searchParams.get("environmentId"));
      return discordCloud.unlinkAnswer ?? account(request);
    },
  );
  // Else a failed read is tried again in real time.
  harness.queryClient.setQueryDefaults(["bot-connector-settings"], {
    retryDelay: 0,
  });
  render(
    <BotConnectorSettingsClientContext value={client}>
      <EnvironmentMcpServersPage />
    </BotConnectorSettingsClientContext>,
    { wrapper: harness.Wrapper },
  );
  await screen.findByRole("region", { name: "Connectors" });
  if (!client.holds) await settled(harness);
  return client;
}

/** A trip to Discord's page that didn't go through. */
export function failedTrip(
  about: Partial<
    Pick<ReturnView, "discord" | "discordInstall" | "bots" | "ownReturn">
  >,
): ReturnView {
  return {
    github: false,
    askers: [],
    key: "discord",
    name: "Discord",
    catalogueId: "discord",
    phase: 1,
    state: { kind: "failed" },
    busy: false,
    doing: null,
    failure: { code: "cancelled", reason: null, approvalUrl: null },
    browserFailed: false,
    approvedPlace: null,
    second: false,
    cancelling: false,
    exhausted: false,
    copyLimit: false,
    line: null,
    workspace: null,
    bots: [],
    discord: null,
    teamsApproval: null,
    discordInstall: null,
    ...about,
  };
}

export async function opened(name: string): Promise<HTMLElement> {
  return screen.findByRole("dialog", { name });
}

/** The lines of Discord's rows, in order. None while it is only a tile. */
export function standings(): string[] {
  return connectorsNamed("Discord")
    .filter((item) => !isTile(item))
    .map(standingOf);
}

/** A server's bot count lives in its separate count button. */
export function botCountOf(row: HTMLElement): string {
  return row.querySelector("[data-connector-count]")?.textContent ?? "";
}

export async function rowSaying(line: string): Promise<HTMLElement> {
  const match = /^(.*) · (\d+ bots?)$/u.exec(line);
  const status = match?.[1] ?? line;
  const count = match?.[2];
  const rows = (): HTMLElement[] =>
    connectorsNamed("Discord").filter((item) => !isTile(item));
  await waitFor(() =>
    expect(
      rows().some(
        (item) =>
          standingOf(item) === status &&
          (count === undefined || botCountOf(item) === count),
      ),
    ).toBe(true),
  );
  const row = rows().find(
    (item) =>
      standingOf(item) === status &&
      (count === undefined || botCountOf(item) === count),
  );
  if (row === undefined) throw new Error(`no row says ${line}`);
  return row;
}

export async function pickBot(title: string): Promise<void> {
  const dialog = await screen.findByRole("dialog", {
    name: "Which bot should be in Discord?",
  });
  await within(dialog).findByRole("button", { name: "New bot" });
  const choices = within(dialog)
    .getAllByRole("button")
    .filter((button) => !["Cancel", "Close"].includes(button.textContent));
  expect(choices[0].textContent).toBe("New bot");
  await userEvent.click(
    await within(dialog).findByRole("button", { name: new RegExp(title, "u") }),
  );
}

/** Discord's page has put Traycer into `server`, and the person is back. */
export async function finishPage(server: string): Promise<void> {
  await waitFor(() => expect(discordPage.starts).toHaveLength(1));
  discord.finish(server);
  act(() => discordPage.starts[0].onEnd("connected"));
}
