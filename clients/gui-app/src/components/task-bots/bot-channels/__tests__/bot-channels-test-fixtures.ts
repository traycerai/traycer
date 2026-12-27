import {
  act,
  render,
  screen,
  type MatcherFunction,
} from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { createElement, Fragment, type ReactNode } from "react";
import type { ChannelService } from "@/components/task-bots/bot-channels/channel-row";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
  ListedMentionChoice,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type {
  ConnectorBotAudienceResponse,
  ConnectorBotAudienceWrite,
  ConnectorServiceAudienceResponse,
} from "@traycer/protocol/environment/connector-bot-audience";
import type { GitlabBotResponse } from "@traycer/protocol/environment/gitlab-bots";
import type {
  ConnectorBotPeopleResponse,
  ConnectorBotPersonRemoveQuery,
} from "@traycer/protocol/environment/connector-bot-people";
import type { ConnectorTriggerDescriptor } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { ConnectorServiceName } from "@traycer/protocol/environment/connector-service-name";
import {
  connectorChatMentionProviderSchema,
  connectorMentionProviderSchema,
  type ConnectorChatMention,
  type ConnectorMentionChoice,
  type ConnectorMentionNameResponse,
  type ConnectorMentionUpdate,
} from "@traycer/protocol/environment/connector-mentions";
import type { ConnectorBotPictureResponse } from "@traycer/protocol/environment/connector-bot-picture";
import type { SlackAppState } from "@traycer/protocol/environment/connector-slack-app";
import type { Reply as LinearAppReply } from "@traycer/protocol/environment/connector-linear-app";
import type {
  TeamsAppChoices,
  TeamsAppState,
} from "@traycer/protocol/environment/connector-teams-app";
import type {
  TelegramChannelResponse,
  TelegramState,
  TelegramTicketResponse,
} from "@traycer/protocol/environment/connector-telegram";
import type {
  ChatService,
  ChatServiceWrite,
} from "@traycer/protocol/environment/connector-chat-services";
import type {
  BotChannelWrite,
  ConnectorBindingDetails,
  ConnectorBindingStateWrite,
  ConnectorBindingWrite,
  ConnectorBotKey,
  BotChannel,
  SlackConnectedChannel,
  ConnectedBotChannel,
} from "@traycer/protocol/environment/connector-bot-settings";
import {
  NO_PLACES,
  answerPlaces,
  isPlacesRequest,
  placesGateFor,
  type PlacesState,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import { MarkTask } from "@/components/task-bots/__tests__/mark-task";
import { HarnessTree } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-harness";
import {
  answerWebhookRequest,
  webhookServer,
  type WebhookServer,
} from "@/components/task-bots/bot-triggers/webhook/__tests__/webhook-server";
import {
  sameSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

export const BOT = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-1",
} as const;
export const STAMP = "2026-12-12T08:30:00.000Z";
export const LATER = "2026-12-12T10:00:00.000Z";

/**
 * A mention service nothing has connected. The app reads a bot's mentions,
 * Discord and Teams among them, only when the server lists such a service.
 */
export const UNCONNECTED_GITHUB: ConnectorTriggerDescriptor = {
  provider: "github",
  installs: [],
  bindingSchema: {
    triggers: [],
    scopeKinds: ["repo"],
    mentionScope: { key: "all", label: "All repositories", narrowKind: "repo" },
  },
};

export const GITLAB_INSTALL = "gitlab-install";

export const GITLAB_DESCRIPTOR: ConnectorTriggerDescriptor = {
  provider: "gitlab",
  bindingSchema: {
    triggers: [],
    scopeKinds: ["project"],
    mentionScope: {
      key: "all",
      label: "All connected projects",
      narrowKind: "project",
    },
  },
  installs: [{ installKey: GITLAB_INSTALL, accountDisplayName: "Acme" }],
};

export type GitlabConnection = NonNullable<GitlabBotResponse["connection"]>;
export type GitlabBot = NonNullable<GitlabBotResponse["bot"]>;

export const GITLAB_CONNECTION: GitlabConnection = {
  installKey: "00000000-0000-4000-8000-000000000071",
  state: "connected",
  account: "sam",
  projects: {
    all: false,
    count: 2,
    connected: [
      { id: "42", label: "acme/web" },
      { id: "43", label: "acme/infra" },
    ],
  },
};

export const GITLAB_NAME: GitlabBot["names"][number] = {
  username: "reviewer-acme",
  scope: "group",
  scopeId: "7",
  scopeLabel: "acme",
  url: "https://gitlab.com/acme",
};

/** A bot on GitLab, under one name and hearing every project. */
export function gitlabBot(differs: Partial<GitlabBot>): GitlabBot {
  return {
    state: "on",
    base: "reviewer",
    ending: "-acme",
    version: "00000000-0000-4000-8000-000000000072",
    names: [GITLAB_NAME],
    mentions: "all",
    missing: [],
    failure: null,
    ...differs,
  };
}

/** A Discord or Teams connection the bot answers in, as the mentions read lists it. */
export function chatMention(
  provider: ConnectorChatMention["provider"],
): ConnectorChatMention {
  const installKey = `${provider}-install`;
  return {
    provider,
    installKey,
    state: "everywhere",
    names: [
      {
        installKey,
        scopeKey: null,
        mentionName: "Triage Bot",
        workspaceKey: "c".repeat(64),
        workspaceLabel: "Traycer",
        followsDisplayName: false,
      },
    ],
  };
}

export const DISABLED_SLACK: SlackConnectedChannel = {
  provider: "slack",
  state: "connected",
  installKey: "T1",
  enabled: false,
  handle: null,
  groupId: null,
  refusal: null,
};
export const ENABLED_SLACK: SlackConnectedChannel = {
  ...DISABLED_SLACK,
  enabled: true,
  handle: "triage-bot",
  groupId: "S1",
};
export const ENABLED_TELEGRAM = {
  provider: "telegram",
  state: "connected",
  installKey: "TG1",
  enabled: true,
  handle: "triage_bot",
} as const satisfies BotChannel;
export const NOT_CONNECTED_SLACK: BotChannel = {
  provider: "slack",
  state: "not_connected",
};

export function binding(
  id: string,
  scopeKey: string,
  triggers: ConnectorBindingWrite["triggers"],
): ConnectorBindingWrite {
  return {
    id,
    provider: "slack",
    installKey: "T1",
    ...BOT,
    scopeKey,
    triggers,
    createdByUserId: "user-1",
    createdAt: STAMP,
    updatedAt: STAMP,
  };
}

export const MENTION_ONLY = binding("b1", "channel:C1", [
  { kind: "thread_reply", parameters: {} },
  { kind: "mention", parameters: {} },
]);
/** A channel the install's list does not name, with a kind this build does not know. */
export const BUSY = binding("b2", "channel:C9", [
  { kind: "thread_reply", parameters: {} },
  { kind: "every_message", parameters: {} },
  { kind: "reaction", parameters: { emoji: "eyes" } },
  { kind: "future_kind", parameters: { depth: 3 } },
]);

/** Whom the bot's team said yes to. */
export const DAN: ConnectorBotPeopleResponse["people"][number] = {
  person: "person-dan",
  displayName: "Dan Kim",
  username: "dan",
  answer: "yes",
  answeredAt: STAMP,
  version: "version-dan",
};
/** Whom it said no to, with nothing to call them by. */
export const LEE: ConnectorBotPeopleResponse["people"][number] = {
  person: "person-lee",
  displayName: null,
  username: null,
  answer: "no",
  answeredAt: null,
  version: "version-lee",
};

/** A picture the bot's settings already name, drawn from the saved look `source` names. */
export function storedPicture(
  source: string | null,
): ConnectorBotPictureResponse {
  return {
    pictureId: "picture-stored",
    pictureUrl: "https://pictures.example.test/picture-stored",
    source,
    updatedAt: STAMP,
  };
}

interface ServerState extends PlacesState {
  descriptorsFailed?: ConnectorTriggerDescriptor["provider"][];
  mentionsFailed?: string[];
  channelsFailed?: string[];
  chatServicesFailed?: string[];
  chatServicesFailure?: BotConnectorSettingsFailure;
  channels: BotChannel[];
  /** Undefined is a server that doesn't say. */
  mayChange: boolean | undefined;
  bindings: Array<
    ConnectorBindingWrite &
      Partial<
        Pick<
          ConnectorBindingDetails,
          "paused" | "origin" | "receiverChatId" | "scopeName"
        >
      >
  >;
  supportsPause: boolean;
  options: Array<{ key: string; label: string }>;
  /** Provider-specific option pages for multi-provider Save behavior. */
  optionsByProvider: Record<
    string,
    Record<string, Array<{ key: string; label: string }>>
  > | null;
  /** Provider scopes keyed by install when GitHub accounts offer distinct repositories. */
  optionsByInstall: Record<
    string,
    Array<{ key: string; label: string }>
  > | null;
  /** The one audience an older server holds for the whole bot. */
  audience: ConnectorBotAudienceResponse;
  /** Each service's own audience; null is an older server, without one. */
  serviceAudience: ConnectorServiceAudienceResponse | null;
  /** Whom the bot's team answered about; null is a server without the list. */
  people: ConnectorBotPeopleResponse["people"] | null;
  peopleFailure: BotConnectorSettingsFailure | null;
  personRemoveFailure: BotConnectorSettingsFailure | null;
  channelsFailure: BotConnectorSettingsFailure | null;
  channelUpdateFailure: BotConnectorSettingsFailure | null;
  bindingsFailure: BotConnectorSettingsFailure | null;
  bindingUpdateFailure: BotConnectorSettingsFailure | null;
  bindingCreateFailure: BotConnectorSettingsFailure | null;
  /** Fails each bindings.state with this, storing nothing. */
  bindingStateFailure: BotConnectorSettingsFailure | null;
  /** The first created rule lands, but its answer is lost. */
  bindingCreateAnswerLost: boolean;
  audienceFailure: BotConnectorSettingsFailure | null;
  audienceUpdateFailure: BotConnectorSettingsFailure | null;
  /** Holds the channels read until it settles. */
  channelsGate: Promise<void> | null;
  /** Holds the bindings read until it settles. */
  bindingsGate: Promise<void> | null;
  /** Options that differ by the scope kind asked for. */
  optionsByScopeKind: Record<
    string,
    Array<{ key: string; label: string }>
  > | null;
  /** Holds each options read until it settles. */
  optionsGate: Promise<void> | null;
  /** Installs whose options read answers not connected. */
  optionsClosed: readonly string[];
  /** When set, the options list has a second page holding these. */
  moreOptions: Array<{ key: string; label: string }> | null;
  /** Teams options keyed by the cursor the server received; null cursor is "root". */
  optionsByCursor: Record<string, Array<{ key: string; label: string }>> | null;
  /** Selected destinations returned on a scoped option page. */
  optionsSelectedScopeKeyByCursor: Record<string, string | null> | null;
  /** Failures keyed by cursor, so one Teams team can fail without its siblings. */
  optionsFailureByCursor: Record<
    string,
    BotConnectorSettingsFailure | undefined
  > | null;
  /** What the claim dialog reads for a ticket; fails as the Telegram read does. */
  telegramTicket: TelegramTicketResponse;
  /** Whether the server offers Telegram; without it the read is not found. */
  telegramOffered: boolean;
  /** What the Telegram read answers; a claim and the writes move it. */
  telegram: TelegramChannelResponse;
  telegramReadFailure: BotConnectorSettingsFailure | null;
  telegramClaimFailure: BotConnectorSettingsFailure | null;
  /** Fails every Telegram write but the claim, and stores nothing. */
  telegramWriteFailure: BotConnectorSettingsFailure | null;
  /** How long a claimed code and its setup last. */
  telegramCodeLifeMs: number;
  telegramSetupLifeMs: number;
  /** This computer's clock is ahead: a claim's ends look that much sooner. */
  telegramClockAheadMs: number;
  /** Holds each Telegram claim answer until it settles. */
  telegramClaimGate: Promise<void> | null;
  /** Holds each other Telegram write until it settles. */
  telegramWriteGate: Promise<void> | null;
  /** Holds each Telegram read until it settles. */
  telegramReadGate: Promise<void> | null;
  /** Holds each channels.update until it settles. */
  channelUpdateGate: Promise<void> | null;
  /** Holds each bindings.update until its answer is released. */
  bindingUpdateGate: Promise<void> | null;
  /** Holds each bindings.create until it settles. */
  bindingCreateGate: Promise<void> | null;
  /** Holds each bindings.state until it settles. */
  bindingStateGate: Promise<void> | null;
  /** Holds each audience save until it settles. */
  audienceUpdateGate: Promise<void> | null;
  /** When set, the bindings read lists only the rows of this install. */
  listedInstall: string | null;
  /** Runs just before a binding update is answered with its failure. */
  onBindingUpdateFailure: (() => void) | null;
  /** Holds each removal until it settles. */
  removeGate: Promise<void> | null;
  /** Holds each read of a mention name for editing until the test releases it. */
  nameReadGate: Promise<void> | null;
  /** Holds each check of a mention name until the test releases it. */
  nameCheckGate: Promise<void> | null;
  /** How many requests had been received when a removal was answered. */
  removalAnsweredAt: number | null;
  descriptors: ConnectorTriggerDescriptor[];
  descriptorsFailure: BotConnectorSettingsFailure | null;
  descriptorsGate: Promise<void> | null;
  mentions: ListedMentionChoice[];
  /** Discord and Teams; null is a server that cannot answer them. */
  chatMentions: ConnectorChatMention[] | null;
  /** The services where the bot's name is still being registered. */
  waitingNames: string[];
  /** Holds each mentions read until the test releases it. */
  mentionsGate: Promise<void> | null;
  githubRemoved: boolean;
  /** False for a bot's owner who may not change what it is connected to. */
  canEditMentions: boolean;
  /** The bot on GitLab; null is a server from before it, which answers not found. */
  gitlab: GitlabBotResponse | null;
  /** Fails each gitlab.get with this. */
  gitlabReadFailure: BotConnectorSettingsFailure | null;
  /** Fails each GitLab write with this, storing nothing. */
  gitlabWriteFailure: BotConnectorSettingsFailure | null;
  /** Holds each GitLab write until it settles. */
  gitlabWriteGate: Promise<void> | null;
  mentionsFailure: BotConnectorSettingsFailure | null;
  mentionsUpdateFailure: BotConnectorSettingsFailure | null;
  /** Holds each mentions.update until it settles. */
  mentionsUpdateGate: Promise<void> | null;
  /** Service names keyed by provider and install key. */
  serviceNameByInstall: Partial<Record<string, ConnectorServiceName>>;
  serviceNameReadFailure: BotConnectorSettingsFailure | null;
  serviceNameUpdateFailure: BotConnectorSettingsFailure | null;
  onServiceNameUpdateFailure: (() => void) | null;
  githubRemoveFailure: BotConnectorSettingsFailure | null;
  /** Fails the check of a name in one account. */
  mentionNameCheckFailureByInstall: Partial<
    Record<string, BotConnectorSettingsFailure>
  >;
  mentionName: ConnectorMentionNameResponse;
  mentionNameFailure: BotConnectorSettingsFailure | null;
  mentionNameUpdateFailure: BotConnectorSettingsFailure | null;
  mentionNameByInstall: Partial<Record<string, ConnectorMentionNameResponse>>;
  mentionNameFailureByInstall: Partial<
    Record<string, BotConnectorSettingsFailure>
  >;
  /** The bot's webhooks, and how their calls are answered. */
  webhooks: WebhookServer;
  /** The picture the bot's settings name; `updatedAt` is the settings version. */
  picture: ConnectorBotPictureResponse;
  /** Fails each picture.get with this. */
  pictureFailure: BotConnectorSettingsFailure | null;
  /** Holds the next picture reads, one gate each, in turn. */
  pictureGates: Array<Promise<void>>;
  /** Runs just after a picture.get is answered. */
  onPictureRead: (() => void) | null;
  /** Holds each picture.stage's answer until it settles; it answers what it was asked. */
  pictureStageGate: Promise<void> | null;
  /** Fails each picture.stage with this. */
  pictureStageFailure: BotConnectorSettingsFailure | null;
  /** Holds each picture.update until it settles; it then lands or is refused. */
  pictureUpdateGate: Promise<void> | null;
  /** Fails each picture.update with this, storing nothing. */
  pictureUpdateFailure: BotConnectorSettingsFailure | null;
  /** Runs just after a picture.stage is answered. */
  onPictureStaged: (() => void) | null;
  slackApp: SlackAppState;
  slackAppFailure: BotConnectorSettingsFailure | null;
  slackAppGetGate: Promise<void> | null;
  slackAppConnectGate: Promise<void> | null;
  slackAppDisconnectGate: Promise<void> | null;
  onSlackAppConnect: (() => SlackAppState | BotConnectorSettingsResult) | null;
  onSlackAppDisconnect:
    | ((installKey: string) => SlackAppState | BotConnectorSettingsResult)
    | null;
  /** The bot's own Linear app; the service and naming approval live elsewhere. */
  linearApp: LinearAppReply;
  linearAppFailure: BotConnectorSettingsFailure | null;
  /** Holds each Linear read or write after its answer is captured. */
  linearAppGates: Array<Promise<void>>;
  onLinearApp: (
    request: Extract<
      BotConnectorSettingsRequest,
      { op: "linear-app.connect" | "linear-app.change" }
    >,
  ) => LinearAppReply | BotConnectorSettingsFailure;
  /** Answers the requests about a bot in Jira; null leaves one to the rest. */
  jiraApp: (
    request: BotConnectorSettingsRequest,
  ) => Promise<BotConnectorSettingsResult> | null;
  /** Answers every `discord.*` request. Null: a server without those routes. */
  onDiscord:
    | ((request: DiscordRequest) => Promise<BotConnectorSettingsResult>)
    | null;
  teamsApp: TeamsAppState;
  /** The environment the answer carries; null only for `unavailable`. */
  teamsEnvironmentId: string;
  teamsBotAddress: string | null;
  teamsAppFailure: BotConnectorSettingsFailure | null;
  teamsChoices: TeamsAppChoices;
  teamsChoicesFailure: BotConnectorSettingsFailure | null;
  teamsAppGetGate: Promise<void> | null;
  /** Holds each write about the bot's Teams app until it settles. */
  teamsWriteGate: Promise<void> | null;
  /** The state a write leaves, or its failure. Unset, a write changes nothing. */
  onTeamsWrite:
    | ((
        request: TeamsWriteRequest,
      ) => TeamsAppState | BotConnectorSettingsResult)
    | null;
  /** What `chat-services.list` answers. Null: a server without the route. */
  chatServices: readonly ChatService[] | null;
  chatServicesGate: Promise<void> | null;
  /** Fails each chat-services.update with this. */
  chatServiceUpdateFailure: BotConnectorSettingsFailure | null;
  /** Runs for each chat-services.update and names the page to open, if any. */
  onChatServiceUpdate: ((write: ChatServiceWrite) => string | null) | null;
}

export type TeamsWriteRequest = Extract<
  BotConnectorSettingsRequest,
  { op: "teams-app.teams" | "teams-app.submit" | "teams-app.disconnect" }
>;

/**
 * The sign-in the fake clients answer for: the session moves on every change
 * of who is signed in, so the same person signing out and in is a new one.
 */
let signInSession = 0;
let liveIdentity: string | null = null;

/** Every client's listeners: any of them may be asked about a moved sign-in. */
const signInListeners = new Set<() => void>();

function notifySignInMoved(): void {
  for (const listener of [...signInListeners]) listener();
}

function moveIdentity(next: string | null): void {
  if (liveIdentity === next) return;
  liveIdentity = next;
  signInSession += 1;
  notifySignInMoved();
}

/**
 * A class instance, as the session's client is: the app keys a query by an
 * instance's identity, where a plain object would be hashed by its fields.
 * It refuses a write whose sign-in is no longer the live one, as the app's
 * client does.
 */
class FakeClient implements BotConnectorSettingsClient {
  readonly #respond: (
    request: BotConnectorSettingsRequest,
  ) => Promise<BotConnectorSettingsResult>;
  #credential = 0;
  #identityOverride: string | null = null;

  /** The token the client holds; a new one is the same sign-in, refreshed. */
  get credential(): number {
    return this.#credential;
  }

  set credential(next: number) {
    this.#credential = next;
    notifySignInMoved();
  }

  /** The identity the client lives under, when it is not the store's. */
  get identityOverride(): string | null {
    return this.#identityOverride;
  }

  set identityOverride(next: string | null) {
    this.#identityOverride = next;
    notifySignInMoved();
  }

  subscribe(listener: () => void): () => void {
    signInListeners.add(listener);
    return () => {
      signInListeners.delete(listener);
    };
  }

  constructor(
    respond: (
      request: BotConnectorSettingsRequest,
    ) => Promise<BotConnectorSettingsResult>,
  ) {
    this.#respond = respond;
  }

  signIn(): BotConnectorSignIn | null {
    const { status, contextMetadata } = useAuthStore.getState();
    const identity = this.identityOverride ?? contextMetadata?.userId ?? null;
    if (status !== "signed-in" || identity === null) return null;
    return { identity, session: signInSession, credential: this.credential };
  }

  send(
    request: BotConnectorSettingsRequest,
    origin: BotConnectorSignIn,
  ): Promise<BotConnectorSettingsResult> {
    if (!sameSignIn(this.signIn(), origin)) {
      return Promise.resolve({ kind: "unauthorized" });
    }
    return this.#respond(request);
  }
}

export interface Server {
  readonly state: ServerState;
  readonly requests: BotConnectorSettingsRequest[];
  readonly client: BotConnectorSettingsClient;
  /** Another client instance for this same server, as a replaced session has. */
  readonly newClient: () => BotConnectorSettingsClient;
  /** Moves `client`'s live sign-in to another account ahead of the auth store. */
  readonly moveClientIdentity: (identity: string | null) => void;
}

export const TELEGRAM_SETUP_ID = "22222222-2222-4222-8222-222222222222";
export const TELEGRAM_INSTALL_KEY = "33333333-3333-4333-8333-333333333333";
export const TELEGRAM_CONNECTION_ID = "55555555-5555-4555-8555-555555555555";
export const TELEGRAM_OPEN_LINK = "https://t.me/triage_bot";
/** The link attaching a ticket's bot answers with. */
export const TELEGRAM_ATTACH_LINK = "https://t.me/traycer_bot?start=attach";

/** The link the `count`th claim of a server answers with. */
export function telegramCodeUrl(count: number): string {
  return `https://t.me/newbot/traycer_bot/code${String(count)}`;
}

/** A bot that is in Telegram, with nothing to fix. */
export function telegramConnected(
  overrides: Partial<Extract<TelegramState, { kind: "connected" }>>,
): TelegramState {
  return {
    kind: "connected",
    installKey: TELEGRAM_INSTALL_KEY,
    connectionId: TELEGRAM_CONNECTION_ID,
    username: "triage_bot",
    enabled: true,
    openLink: TELEGRAM_OPEN_LINK,
    groups: [],
    ...overrides,
  };
}

/** What a person who can edit reads for a bot in `state`. */
export function telegramRead(state: TelegramState): TelegramChannelResponse {
  return { canEdit: true, state, notices: [] };
}

/** Offered when the test names it, by its state or in the channel list. */
function offersTelegram(init: Partial<ServerState>): boolean {
  return (
    init.telegram !== undefined ||
    init.channels?.some((channel) => channel.provider === "telegram") === true
  );
}

/** Telegram as the channel list has it, where a test names only the list. */
function telegramStateOf(
  channels: readonly BotChannel[] | undefined,
): TelegramState {
  const listed = channels?.find((channel) => channel.provider === "telegram");
  if (listed?.state !== "connected") return { kind: "none" };
  return telegramConnected({
    installKey: listed.installKey,
    enabled: listed.enabled,
    username: "triage_bot",
  });
}

type TelegramRequest = Extract<
  BotConnectorSettingsRequest,
  { op: `telegram.${string}` }
>;

function isTelegramRequest(
  request: BotConnectorSettingsRequest,
): request is TelegramRequest {
  return request.op.startsWith("telegram.");
}

/** The bot's Telegram, or what a ticket offers; both fail alike. */
function answerTelegramRead(
  state: ServerState,
  op: "telegram.get" | "telegram.ticket",
): BotConnectorSettingsResult {
  if (state.telegramReadFailure !== null) return state.telegramReadFailure;
  if (op === "telegram.ticket")
    return { kind: "ok", answer: { op, choice: state.telegramTicket } };
  return state.telegramOffered
    ? { kind: "ok", answer: { op, telegram: state.telegram } }
    : { kind: "not_found" };
}

/** Takes out the connection the request names, and no other. */
function answerTelegramRemove(
  state: ServerState,
  request: Extract<TelegramRequest, { op: "telegram.remove" }>,
  move: (next: TelegramState) => TelegramState,
): BotConnectorSettingsResult {
  const current = state.telegram.state;
  if (
    current.kind === "connected" &&
    current.connectionId !== request.write.connectionId
  )
    return { kind: "stale" };
  return {
    kind: "ok",
    answer: { op: request.op, state: move({ kind: "none" }) },
  };
}

/** The claim and the writes, each moving the state the read answers. */
function telegramAnswers(
  state: ServerState,
): (request: TelegramRequest) => BotConnectorSettingsResult {
  let claims = 0;
  let setups = 0;
  /** When the last person code of each setup claimed here ends. */
  const codeEnds = new Map<string, number>();
  const newSetupId = (before: TelegramState): string => {
    setups += 1;
    const id =
      setups === 1
        ? TELEGRAM_SETUP_ID
        : `44444444-4444-4444-8444-${String(setups).padStart(12, "0")}`;
    return before.kind === "ran_out" && before.setupId === id
      ? newSetupId(before)
      : id;
  };
  /** A waiting setup runs out once every code made for a person has ended. */
  const expire = (): void => {
    const current = state.telegram.state;
    if (current.kind !== "waiting") return;
    const ends = codeEnds.get(current.setupId);
    if (ends === undefined || Date.now() < ends) return;
    state.telegram = {
      ...state.telegram,
      state: { kind: "ran_out", setupId: current.setupId },
    };
  };
  const move = (next: TelegramState): TelegramState => {
    state.telegram = { ...state.telegram, state: next, notices: [] };
    return next;
  };
  return (request) => {
    const { op } = request;
    expire();
    if (op === "telegram.get" || op === "telegram.ticket")
      return answerTelegramRead(state, op);
    if (op === "telegram.claim") {
      if (state.telegramClaimFailure !== null) {
        return state.telegramClaimFailure;
      }
      claims += 1;
      const current = state.telegram.state;
      const setupId =
        current.kind === "waiting" ? current.setupId : newSetupId(current);
      const setupEndsAt = Date.now() + state.telegramSetupLifeMs;
      const codeEndsAt = Date.now() + state.telegramCodeLifeMs;
      if (request.write.kind === "person") codeEnds.set(setupId, codeEndsAt);
      move({
        kind: "waiting",
        setupId,
        endsAt: setupEndsAt,
        startedByMe: true,
        startedByName: "Sam",
      });
      return {
        kind: "ok",
        answer: {
          op,
          code: {
            url: telegramCodeUrl(claims),
            setupId,
            codeEndsAt: codeEndsAt - state.telegramClockAheadMs,
            setupEndsAt: setupEndsAt - state.telegramClockAheadMs,
          },
        },
      };
    }
    if (state.telegramWriteFailure !== null) return state.telegramWriteFailure;
    switch (op) {
      case "telegram.cancel":
      case "telegram.dismiss":
        // Neither takes a bot that connected meanwhile out of Telegram.
        if (state.telegram.state.kind === "connected")
          return {
            kind: "ok",
            answer: { op, state: state.telegram.state },
          };
        return { kind: "ok", answer: { op, state: move({ kind: "none" }) } };
      case "telegram.remove":
        return answerTelegramRemove(state, request, move);
      case "telegram.attach":
        return { kind: "ok", answer: { op, url: TELEGRAM_ATTACH_LINK } };
      case "telegram.finish":
        return {
          kind: "ok",
          answer: { op, state: move(telegramConnected({})) },
        };
      case "telegram.enable-groups":
        return {
          kind: "ok",
          answer: { op, state: move(state.telegram.state), notices: [] },
        };
    }
  };
}

/** Slack holds (or retires) the handle the write names, unless told to fail. */
function answerChannelUpdate(
  state: ServerState,
  write: BotChannelWrite,
): BotConnectorSettingsResult {
  if (state.channelUpdateFailure !== null) return state.channelUpdateFailure;
  let channel: ConnectedBotChannel;
  if (write.provider === "slack") {
    channel = {
      provider: "slack",
      state: "connected",
      installKey: write.installKey,
      enabled: write.enabled,
      handle: write.handle,
      groupId: write.enabled ? "S1" : null,
      refusal: null,
    };
  } else if (write.provider === "telegram") {
    const telegram = state.telegram.state;
    if (telegram.kind === "connected") {
      state.telegram = {
        ...state.telegram,
        state: { ...telegram, enabled: write.enabled },
      };
    }
    channel = {
      provider: "telegram",
      state: "connected",
      installKey: write.installKey,
      enabled: write.enabled,
      handle: "triage_bot",
    };
  } else {
    channel = {
      provider: write.provider,
      state: "connected",
      installKey: write.installKey,
      enabled: write.enabled,
    };
  }
  state.channels = state.channels.map((current) =>
    current.provider === channel.provider ? channel : current,
  );
  return { kind: "ok", answer: { op: "channels.update", channel } };
}

/** The first page, which points at a second while `moreOptions` holds one. */
function answerOptions(
  state: ServerState,
  request: Extract<BotConnectorSettingsRequest, { op: "options.list" }>,
): BotConnectorSettingsResult {
  const secondPage = request.query.cursor !== undefined;
  let options = state.options;
  const installOptions = state.optionsByInstall?.[request.query.installKey];
  const providerPages = state.optionsByProvider?.[request.query.provider];
  const kindOptions = state.optionsByScopeKind?.[request.query.scopeKind];
  if (kindOptions !== undefined) {
    options = kindOptions;
  } else if (installOptions !== undefined) {
    options = installOptions;
  } else if (providerPages !== undefined) {
    options = providerPages[request.query.cursor ?? "root"] ?? [];
  } else if (state.optionsByCursor !== null) {
    options = state.optionsByCursor[request.query.cursor ?? "root"] ?? [];
  } else if (secondPage) {
    options = state.moreOptions ?? [];
  }
  const cursor = request.query.cursor ?? "root";
  const selectedScope = selectedScopeField(
    state.optionsSelectedScopeKeyByCursor?.[cursor],
  );
  return {
    kind: "ok",
    answer: {
      op: "options.list",
      page: {
        options,
        nextCursor: nextOptionsCursor(state, secondPage),
        ...selectedScope,
      },
    },
  };
}

function selectedScopeField(selectedScopeKey: string | null | undefined): {
  selectedScopeKey?: string;
} {
  if (selectedScopeKey === null || selectedScopeKey === undefined) return {};
  return { selectedScopeKey };
}

function nextOptionsCursor(
  state: ServerState,
  secondPage: boolean,
): string | null {
  return state.optionsByCursor === null &&
    !secondPage &&
    state.moreOptions !== null
    ? "page-2"
    : null;
}

/** What the bindings read lists: every row, or one install's. */
function listedBindings(
  state: ServerState,
  bot: ConnectorBotKey,
): ReadonlyArray<ConnectorBindingDetails> {
  const install = state.listedInstall;
  return state.bindings
    .filter(
      (row) =>
        row.taskId === bot.taskId &&
        row.botOwnerKey === bot.botOwnerKey &&
        row.botChatId === bot.botChatId &&
        (install === null || row.installKey === install),
    )
    .map((row) => ({
      ...row,
      paused: row.paused ?? false,
      origin: row.origin ?? "manual",
    }));
}

/** Stores the row at a newer version, unless told to fail. */
function answerBindingUpdate(
  state: ServerState,
  binding: ConnectorBindingWrite,
): BotConnectorSettingsResult {
  if (state.bindingUpdateFailure !== null) {
    if (state.onBindingUpdateFailure !== null) state.onBindingUpdateFailure();
    return state.bindingUpdateFailure;
  }
  const current = state.bindings.find((stored) => stored.id === binding.id);
  const updated: ConnectorBindingDetails = {
    ...binding,
    paused: current?.paused ?? false,
    origin: current?.origin ?? "manual",
    updatedAt: LATER,
  };
  state.bindings = state.bindings.map((stored) =>
    stored.id === updated.id ? updated : stored,
  );
  return { kind: "ok", answer: { op: "bindings.update", binding: updated } };
}

function answerBindingState(
  state: ServerState,
  write: ConnectorBindingStateWrite,
): BotConnectorSettingsResult {
  if (state.bindingStateFailure !== null) return state.bindingStateFailure;
  const current = state.bindings.find((row) => row.id === write.bindingId);
  if (current === undefined) return { kind: "not_found" };
  if (current.updatedAt !== write.updatedAt) return { kind: "stale" };
  const updated: ConnectorBindingDetails = {
    ...current,
    paused: write.paused,
    origin: current.origin ?? "manual",
    updatedAt: LATER,
  };
  state.bindings = state.bindings.map((row) =>
    row.id === updated.id ? updated : row,
  );
  return { kind: "ok", answer: { op: "bindings.state", binding: updated } };
}

function answerBindingCreate(
  state: ServerState,
  bindingWrite: ConnectorBindingWrite,
): BotConnectorSettingsResult {
  if (state.bindingCreateFailure !== null) return state.bindingCreateFailure;
  const created: ConnectorBindingDetails = {
    ...bindingWrite,
    paused: false,
    origin: "manual",
  };
  state.bindings = [...state.bindings, created];
  if (state.bindingCreateAnswerLost) {
    state.bindingCreateAnswerLost = false;
    return { kind: "unavailable" };
  }
  return {
    kind: "ok",
    answer: { op: "bindings.create", binding: created },
  };
}

function answerBindingRemove(
  state: ServerState,
  bindingId: string,
): BotConnectorSettingsResult {
  state.bindings = state.bindings.filter((stored) => stored.id !== bindingId);
  return { kind: "ok", answer: { op: "bindings.remove" } };
}

type ReadRequest = Extract<
  BotConnectorSettingsRequest,
  { op: "channels.list" | "bindings.list" | "options.list" }
>;

/** The reads of the bot's settings, as the server holds them, unless told to fail. */
function answerRead(
  state: ServerState,
  request: ReadRequest,
): BotConnectorSettingsResult {
  switch (request.op) {
    case "channels.list":
      return (
        state.channelsFailure ?? {
          kind: "ok",
          answer: {
            op: "channels.list",
            channels: state.channels,
            failed: state.channelsFailed,
            mayChange: state.mayChange,
          },
        }
      );
    case "bindings.list":
      return (
        state.bindingsFailure ?? {
          kind: "ok",
          answer: {
            op: "bindings.list",
            bindings: listedBindings(state, request.bot),
            supportsPause: state.supportsPause,
          },
        }
      );
    case "options.list":
      if (!state.canEditMentions) return { kind: "forbidden" };
      if (state.optionsClosed.includes(request.query.installKey))
        return { kind: "not_connected" };
      if (state.optionsFailureByCursor !== null) {
        const failure =
          state.optionsFailureByCursor[request.query.cursor ?? "root"];
        if (failure !== undefined) return failure;
      }
      return answerOptions(state, request);
  }
}

type WhoCanMessageRequest = Extract<
  BotConnectorSettingsRequest,
  {
    op:
      | "audience.get"
      | "audience.update"
      | "service-audience.get"
      | "service-audience.update"
      | "people.list"
      | "people.remove";
  }
>;

function isWhoCanMessageRequest(
  request: BotConnectorSettingsRequest,
): request is WhoCanMessageRequest {
  return request.op.includes("audience.") || request.op.startsWith("people.");
}

function answerAudienceUpdate(
  state: ServerState,
  { audience: choice, updatedAt }: ConnectorBotAudienceWrite,
): BotConnectorSettingsResult {
  if (updatedAt !== state.audience.updatedAt) return { kind: "stale" };
  const knowsAnyone = state.audience.whoCanMessage !== undefined;
  // A server that knows two choices refuses the third.
  if (choice === "anyone" && !knowsAnyone) return { kind: "unavailable" };
  state.audience = {
    audience: choice === "anyone" ? "environment" : choice,
    ...(knowsAnyone ? { whoCanMessage: choice } : {}),
    updatedAt: LATER,
  };
  state.picture = { ...state.picture, updatedAt: LATER };
  return {
    kind: "ok",
    answer: { op: "audience.update", audience: state.audience },
  };
}

/** Takes back an answer, unless it is no longer the one the app read. */
function answerPersonRemove(
  state: ServerState,
  { person, version }: ConnectorBotPersonRemoveQuery,
): BotConnectorSettingsResult {
  const people = state.people ?? [];
  if (people.find((row) => row.person === person)?.version !== version)
    return { kind: "stale" };
  state.people = people.filter((row) => row.person !== person);
  return { kind: "ok", answer: { op: "people.remove" } };
}

/** Who may message the bot, and whom its team answered about. */
function answerWhoCanMessage(
  state: ServerState,
  request: WhoCanMessageRequest,
): BotConnectorSettingsResult {
  const { op } = request;
  switch (op) {
    case "audience.get":
      return (
        state.audienceFailure ?? {
          kind: "ok",
          answer: { op, audience: state.audience },
        }
      );
    case "audience.update":
      return (
        state.audienceUpdateFailure ??
        answerAudienceUpdate(state, request.write)
      );
    case "service-audience.get":
      if (state.audienceFailure !== null) return state.audienceFailure;
      if (state.serviceAudience === null) return { kind: "unsupported" };
      return { kind: "ok", answer: { op, audience: state.serviceAudience } };
    case "service-audience.update":
      if (state.audienceUpdateFailure !== null)
        return state.audienceUpdateFailure;
      state.serviceAudience = {
        audience: request.write.audience,
        updatedAt: LATER,
      };
      return { kind: "ok", answer: { op, audience: state.serviceAudience } };
    case "people.list":
      if (state.peopleFailure !== null) return state.peopleFailure;
      if (state.people === null) return { kind: "not_found" };
      return { kind: "ok", answer: { op, people: state.people } };
    case "people.remove":
      return (
        state.personRemoveFailure ?? answerPersonRemove(state, request.query)
      );
  }
}

/** Takes the bot off GitHub with its triggers there, unless told to fail. */
function answerGithubRemove(state: ServerState): BotConnectorSettingsResult {
  if (state.githubRemoveFailure !== null) return state.githubRemoveFailure;
  state.mentions = state.mentions.map((choice) =>
    choice.provider === "github"
      ? { provider: "github", state: "removed", scopes: [] }
      : choice,
  );
  state.bindings = state.bindings.filter((row) => row.provider !== "github");
  state.githubRemoved = true;
  return { kind: "ok", answer: { op: "github.remove" } };
}

/** The trigger descriptors the server lists, unless told to fail. */
function answerDescriptors(state: ServerState): BotConnectorSettingsResult {
  return (
    state.descriptorsFailure ?? {
      kind: "ok",
      answer: {
        op: "descriptors.list",
        descriptors: {
          providers: state.descriptors,
          failed: state.descriptorsFailed,
        },
      },
    }
  );
}

function answerCommon(
  state: ServerState,
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult | undefined {
  switch (request.op) {
    case "linear-app.get":
    case "linear-app.connect":
    case "linear-app.change":
      return answerLinearApp(state, request);
    case "channels.list":
    case "bindings.list":
    case "options.list":
      return answerRead(state, request);
    case "channels.update":
      return answerChannelUpdate(state, request.write);
    case "github.remove":
      return answerGithubRemove(state);
    case "descriptors.list":
      return answerDescriptors(state);
    case "service-name.get":
    case "service-name.update":
      return answerServiceNames(state, request);
    default:
      return undefined;
  }
}

function answerLinearApp(
  state: ServerState,
  request: Extract<
    BotConnectorSettingsRequest,
    { op: "linear-app.get" | "linear-app.connect" | "linear-app.change" }
  >,
): BotConnectorSettingsResult {
  if (request.op === "linear-app.get") {
    return (
      state.linearAppFailure ?? {
        kind: "ok",
        answer: { op: request.op, ...state.linearApp },
      }
    );
  }
  const result = state.onLinearApp(request);
  if ("kind" in result) return result;
  state.linearApp = result;
  return { kind: "ok", answer: { op: request.op, ...result } };
}

type PictureRequest = Extract<
  BotConnectorSettingsRequest,
  { op: "picture.get" | "picture.stage" | "picture.update" }
>;
type PictureAnswer = (request: PictureRequest) => BotConnectorSettingsResult;

/** The picture ops: a stage mints an id, an update names it under the version it was staged against. */
function pictureAnswers(
  state: ServerState,
): (request: PictureRequest) => BotConnectorSettingsResult {
  let stagedPictures = 0;
  let pictureWrites = 0;
  // What each staged picture was drawn from, as the upload named it.
  const sources = new Map<string, string>();
  return (request) => {
    switch (request.op) {
      case "picture.get":
        return (
          state.pictureFailure ?? {
            kind: "ok",
            answer: { op: "picture.get", picture: state.picture },
          }
        );
      case "picture.stage": {
        if (state.pictureStageFailure !== null) {
          return state.pictureStageFailure;
        }
        stagedPictures += 1;
        const stagedId = `picture-${String(stagedPictures)}`;
        sources.set(stagedId, request.upload.source);
        // The server binds exactly the version the upload named.
        const staged: BotConnectorSettingsResult = {
          kind: "ok",
          answer: {
            op: "picture.stage",
            pending: {
              pictureId: stagedId,
              expectedUpdatedAt: request.upload.expectedUpdatedAt,
            },
          },
        };
        if (state.onPictureStaged !== null) state.onPictureStaged();
        return staged;
      }
      case "picture.update": {
        if (state.pictureUpdateFailure !== null) {
          return state.pictureUpdateFailure;
        }
        const { pictureId, expectedUpdatedAt } = request.write;
        const named = state.picture.pictureId === pictureId;
        if (!named && expectedUpdatedAt !== state.picture.updatedAt) {
          return { kind: "stale" };
        }
        if (!named) {
          // The picture shares the settings version with the audience.
          pictureWrites += 1;
          const updatedAt = new Date(
            Date.parse(LATER) + pictureWrites * 1_000,
          ).toISOString();
          state.picture = {
            pictureId,
            pictureUrl: `https://pictures.example.test/${String(pictureId)}`,
            source:
              pictureId === null ? null : (sources.get(pictureId) ?? null),
            updatedAt,
          };
          state.audience = { ...state.audience, updatedAt };
        }
        return {
          kind: "ok",
          answer: { op: "picture.update", picture: state.picture },
        };
      }
    }
  };
}

type MentionSettingsRequest = Extract<
  BotConnectorSettingsRequest,
  {
    op:
      | "mentions.list"
      | "mentions.update"
      | "mention-name.get"
      | "mention-name.check"
      | "mention-name.update";
  }
>;

function storeChatMention(
  state: ServerState,
  provider: ConnectorChatMention["provider"],
  scopeKeys: readonly string[],
): BotConnectorSettingsResult {
  const current = state.chatMentions?.find(
    (item) => item.provider === provider,
  );
  if (current === undefined) return { kind: "not_found" };
  const mention: ConnectorChatMention = {
    ...current,
    state: scopeKeys.length === 0 ? "removed" : "everywhere",
  };
  state.chatMentions = (state.chatMentions ?? []).map((item) =>
    item.provider === provider ? mention : item,
  );
  return { kind: "ok", answer: { op: "mentions.update", mention } };
}

function storeMention(
  state: ServerState,
  write: ConnectorMentionUpdate,
): BotConnectorSettingsResult {
  const chat = connectorChatMentionProviderSchema.safeParse(write.provider);
  if (chat.success) return storeChatMention(state, chat.data, write.scopeKeys);
  const provider = connectorMentionProviderSchema.parse(write.provider);
  const groups = [write, ...(write.otherInstalls ?? [])];
  const scopes = groups.flatMap((group) =>
    group.scopeKeys.map((scopeKey) => ({
      installKey: group.installKey,
      scopeKey,
    })),
  );
  const all = scopes.some((scope) => scope.scopeKey === "all");
  let stateValue: ConnectorMentionChoice["state"] = "narrowed";
  if (scopes.length === 0) stateValue = "removed";
  else if (all) stateValue = "everywhere";
  const choice: ConnectorMentionChoice = {
    provider,
    state: stateValue,
    scopes: all ? [] : scopes,
    // A change of where the bot listens keeps its names.
    ...(stateValue === "removed"
      ? {}
      : {
          names: state.mentions.find((item) => item.provider === provider)
            ?.names,
        }),
  };
  state.mentions = [
    ...state.mentions.filter((item) => item.provider !== provider),
    choice,
  ];
  if (provider === "github") state.githubRemoved = stateValue === "removed";
  return { kind: "ok", answer: { op: "mentions.update", mention: choice } };
}

function answerMentions(
  state: ServerState,
  request: MentionSettingsRequest,
): BotConnectorSettingsResult {
  switch (request.op) {
    case "mentions.list":
      return (
        state.mentionsFailure ?? {
          kind: "ok",
          answer: {
            op: request.op,
            mentions: state.mentions,
            failed: state.mentionsFailed,
            chatMentions: state.chatMentions,
            waitingNames: state.waitingNames,
            githubRemoved: state.githubRemoved,
            canEdit: state.canEditMentions,
          },
        }
      );
    case "mentions.update":
      return state.mentionsUpdateFailure ?? storeMention(state, request.write);
    case "mention-name.get": {
      const installFailure =
        state.mentionNameFailureByInstall[request.query.installKey];
      if (installFailure !== undefined) return installFailure;
      if (state.mentionNameFailure !== null) return state.mentionNameFailure;
      return {
        kind: "ok",
        answer: {
          op: request.op,
          name:
            state.mentionNameByInstall[request.query.installKey] ??
            state.mentionName,
        },
      };
    }
    case "mention-name.check":
      return (
        state.mentionNameCheckFailureByInstall[request.write.installKey] ??
        state.mentionNameFailure ?? {
          kind: "ok",
          answer: { op: request.op, available: true },
        }
      );
    case "mention-name.update": {
      if (state.mentionNameUpdateFailure !== null) {
        return state.mentionNameUpdateFailure;
      }
      state.mentionName = {
        ...state.mentionName,
        mentionName: request.write.mentionName,
        followsDisplayName: false,
      };
      state.chatMentions =
        state.chatMentions?.map((item) =>
          item.provider === request.write.provider
            ? {
                ...item,
                names: item.names.map((name) => ({
                  ...name,
                  mentionName: request.write.mentionName,
                })),
              }
            : item,
        ) ?? null;
      return {
        kind: "ok",
        answer: { op: request.op, name: state.mentionName },
      };
    }
  }
}

type GitlabRequest = Extract<
  BotConnectorSettingsRequest,
  {
    op:
      | "gitlab.get"
      | "gitlab.add"
      | "gitlab.rename"
      | "gitlab.mentions"
      | "gitlab.remove";
  }
>;

function isGitlabRequest(
  request: BotConnectorSettingsRequest,
): request is GitlabRequest {
  return request.op.startsWith("gitlab.");
}

/** The bot as a write leaves it. An add starts the server on it. */
function gitlabAfter(
  current: GitlabBotResponse,
  request: Exclude<GitlabRequest, { op: "gitlab.get" }>,
): GitlabBot | null {
  const { bot, connection } = current;
  switch (request.op) {
    case "gitlab.add":
      return bot?.state === "on"
        ? { ...bot, missing: [] }
        : gitlabBot({ state: "adding", names: [] });
    case "gitlab.rename": {
      if (bot === null) return null;
      const { base } = request.write;
      const names = bot.names.map((name, index) =>
        index === 0 ? { ...name, username: `${base}${bot.ending}` } : name,
      );
      return { ...bot, base, names };
    }
    case "gitlab.mentions": {
      if (bot === null) return null;
      const { scopes } = request.write;
      const mentions =
        scopes === "all"
          ? scopes
          : (connection?.projects.connected ?? [])
              .filter(({ id }) => scopes.includes(id))
              .map(({ id, label }) => ({
                projectId: id,
                label,
                connected: true,
              }));
      return { ...bot, mentions };
    }
    case "gitlab.remove":
      return null;
  }
}

function answerGitlab(
  state: ServerState,
  request: GitlabRequest,
): BotConnectorSettingsResult {
  const current = state.gitlab;
  if (current === null) return { kind: "not_found" };
  const { op } = request;
  if (request.op === "gitlab.get")
    return (
      state.gitlabReadFailure ?? {
        kind: "ok",
        answer: { op: request.op, gitlab: current },
      }
    );
  if (state.gitlabWriteFailure !== null) return state.gitlabWriteFailure;
  const gitlab = { ...current, bot: gitlabAfter(current, request) };
  state.gitlab = gitlab;
  // A removal takes the bot's GitLab triggers with it.
  if (op === "gitlab.remove")
    state.bindings = state.bindings.filter((row) => row.provider !== "gitlab");
  return { kind: "ok", answer: { op: request.op, gitlab } };
}

function answerBindings(
  state: ServerState,
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult | undefined {
  switch (request.op) {
    case "bindings.create":
      return answerBindingCreate(state, request.binding);
    case "bindings.update":
      return answerBindingUpdate(state, request.binding);
    case "bindings.state":
      return answerBindingState(state, request.write);
    case "bindings.remove":
      return answerBindingRemove(state, request.query.bindingId);
    default:
      return undefined;
  }
}

function isPictureRequest(
  request: BotConnectorSettingsRequest,
): request is PictureRequest {
  return (
    request.op === "picture.get" ||
    request.op === "picture.stage" ||
    request.op === "picture.update"
  );
}

function isMentionSettingsRequest(
  request: BotConnectorSettingsRequest,
): request is MentionSettingsRequest {
  return (
    request.op === "mentions.list" ||
    request.op === "mentions.update" ||
    request.op === "mention-name.get" ||
    request.op === "mention-name.check" ||
    request.op === "mention-name.update"
  );
}

export type DiscordRequest = Extract<
  BotConnectorSettingsRequest,
  {
    op:
      | "discord.servers"
      | "discord.add"
      | "discord.remove"
      | "discord.disconnect";
  }
>;

const NO_DISCORD: BotConnectorSettingsResult = {
  kind: "ok",
  answer: { op: "discord.servers", discord: null },
};

function isDiscordRequest(
  request: BotConnectorSettingsRequest,
): request is DiscordRequest {
  return (
    request.op === "discord.servers" ||
    request.op === "discord.add" ||
    request.op === "discord.remove" ||
    request.op === "discord.disconnect"
  );
}

const DEFAULT_OWN_SLACK_INSTALL_KEY = "11111111-1111-4111-8111-111111111111";

function isSettingsResult(
  value: SlackAppState | BotConnectorSettingsResult,
): value is BotConnectorSettingsResult {
  return "kind" in value;
}

function answerSlackApp(
  state: ServerState,
  request: Extract<
    BotConnectorSettingsRequest,
    { op: "slack-app.get" | "slack-app.connect" | "slack-app.disconnect" }
  >,
): BotConnectorSettingsResult {
  if (request.op === "slack-app.get") {
    return (
      state.slackAppFailure ?? {
        kind: "ok",
        answer: { op: "slack-app.get", slackApp: state.slackApp },
      }
    );
  }
  if (request.op === "slack-app.connect") {
    if (state.onSlackAppConnect !== null) {
      const custom = state.onSlackAppConnect();
      if (isSettingsResult(custom)) return custom;
      state.slackApp = custom;
    } else {
      state.slackApp = {
        state: "connected",
        installKey: DEFAULT_OWN_SLACK_INSTALL_KEY,
        name: "Triage Bot",
        openUrl: "https://slack.com/app_redirect?app=A1&team=T1",
      };
    }
    return {
      kind: "ok",
      answer: { op: "slack-app.connect", slackApp: state.slackApp },
    };
  }
  if (state.onSlackAppDisconnect !== null) {
    const custom = state.onSlackAppDisconnect(request.write.installKey);
    if (isSettingsResult(custom)) return custom;
    state.slackApp = custom;
  } else {
    state.slackApp = { state: "none", refusal: null };
  }
  return {
    kind: "ok",
    answer: { op: "slack-app.disconnect", slackApp: state.slackApp },
  };
}

type TeamsRequest =
  | TeamsWriteRequest
  | Extract<
      BotConnectorSettingsRequest,
      { op: "teams-app.get" | "teams-app.choices" }
    >;

function isTeamsAppRequest(
  request: BotConnectorSettingsRequest,
): request is TeamsRequest {
  return request.op.startsWith("teams-app.");
}

function answerTeamsApp(
  state: ServerState,
  request: TeamsRequest,
): BotConnectorSettingsResult {
  if (request.op === "teams-app.choices") {
    return (
      state.teamsChoicesFailure ?? {
        kind: "ok",
        answer: { op: request.op, choices: state.teamsChoices },
      }
    );
  }
  if (request.op === "teams-app.get") {
    if (state.teamsAppFailure !== null) return state.teamsAppFailure;
  } else if (state.onTeamsWrite !== null) {
    const written = state.onTeamsWrite(request);
    if ("kind" in written) return written;
    state.teamsApp = written;
  }
  return {
    kind: "ok",
    answer: {
      op: request.op,
      teamsApp: state.teamsApp,
      environmentId:
        state.teamsApp.state === "unavailable"
          ? null
          : state.teamsEnvironmentId,
      botAddress: state.teamsBotAddress,
    },
  };
}

/** A Slack that has nothing to say beyond the channel list. */
export function slackService(overrides: Partial<ChatService>): ChatService {
  return {
    provider: "slack",
    account: "Acme",
    reconnect: false,
    whoCanConnect: null,
    organisationWide: false,
    waiting: null,
    permissions: null,
    pausedSince: null,
    removed: false,
    requestText: null,
    channels: 0,
    threads: 0,
    everything: [],
    ...overrides,
  };
}

function answerChatServices(
  state: ServerState,
  request: Extract<
    BotConnectorSettingsRequest,
    { op: "chat-services.list" | "chat-services.update" }
  >,
): BotConnectorSettingsResult {
  if (request.op === "chat-services.list") {
    return (
      state.chatServicesFailure ?? {
        kind: "ok",
        answer: {
          op: request.op,
          services: state.chatServices,
          failed: state.chatServicesFailed,
        },
      }
    );
  }
  if (state.chatServiceUpdateFailure !== null) {
    return state.chatServiceUpdateFailure;
  }
  const openUrl = state.onChatServiceUpdate?.(request.write) ?? null;
  return {
    kind: "ok",
    answer: { op: request.op, service: slackService({}), openUrl },
  };
}

const UNSERVED: ReadonlySet<BotConnectorSettingsRequest["op"]> = new Set([
  "usage.list",
  "standing.list",
  "bots.telegram",
]);

function answerServiceNames(
  state: ServerState,
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult | undefined {
  if (request.op === "service-name.get") {
    if (state.serviceNameReadFailure !== null)
      return state.serviceNameReadFailure;
    const key = `${request.query.provider}:${request.query.installKey}`;
    const found = state.serviceNameByInstall[key];
    return {
      kind: "ok",
      answer: { op: request.op, name: found ?? null },
    };
  }
  if (request.op === "service-name.update") {
    if (state.serviceNameUpdateFailure !== null) {
      const failure = state.serviceNameUpdateFailure;
      state.serviceNameUpdateFailure = null;
      state.onServiceNameUpdateFailure?.();
      return failure;
    }
    const write = request.write;
    const targets =
      "targets" in write
        ? write.targets
        : [{ installKey: write.installKey, version: write.version }];
    const installKey = targets[0].installKey;
    const key = `${write.provider}:${installKey}`;
    const current = state.serviceNameByInstall[key];
    if (current === undefined) return { kind: "not_found" };
    const next: ConnectorServiceName = {
      ...current,
      name: write.name ?? current.name,
      followsDisplayName: write.name === null,
      version: `${current.version}:saved`,
    };
    state.serviceNameByInstall[key] = next;
    return { kind: "ok", answer: { op: request.op, name: next } };
  }
  return undefined;
}

function answerSettings(
  state: ServerState,
  answerPicture: PictureAnswer,
  answerTelegram: (request: TelegramRequest) => BotConnectorSettingsResult,
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult {
  if (isTelegramRequest(request)) return answerTelegram(request);
  const common = answerCommon(state, request);
  if (common !== undefined) return common;
  const binding = answerBindings(state, request);
  if (binding !== undefined) return binding;
  if (isPictureRequest(request)) return answerPicture(request);
  if (
    request.op === "slack-app.get" ||
    request.op === "slack-app.connect" ||
    request.op === "slack-app.disconnect"
  ) {
    return answerSlackApp(state, request);
  }
  if (isTeamsAppRequest(request)) return answerTeamsApp(state, request);
  if (
    request.op === "chat-services.list" ||
    request.op === "chat-services.update"
  ) {
    return answerChatServices(state, request);
  }
  if (isGitlabRequest(request)) return answerGitlab(state, request);
  if (UNSERVED.has(request.op)) return { kind: "not_found" };
  if (isMentionSettingsRequest(request)) return answerMentions(state, request);
  if (isWhoCanMessageRequest(request))
    return answerWhoCanMessage(state, request);
  if (isPlacesRequest(request)) return answerPlaces(state, request);
  return { kind: "unavailable" };
}

/** A server that can't put bots in Jira, as its missing route reads. */
function noJiraApp(
  request: BotConnectorSettingsRequest,
): Promise<BotConnectorSettingsResult> | null {
  if (request.op !== "jira-app.get") return null;
  return Promise.resolve({
    kind: "ok",
    answer: { op: request.op, jiraApp: { state: "unavailable" } },
  });
}

async function heldPictureRead(
  state: ServerState,
  asked: BotConnectorSettingsResult,
): Promise<BotConnectorSettingsResult> {
  const gate = state.pictureGates.shift();
  if (gate !== undefined) await gate;
  if (state.onPictureRead !== null) state.onPictureRead();
  return asked;
}

export function createServer(init: Partial<ServerState>): Server {
  const state: ServerState = {
    channels: [DISABLED_SLACK],
    bindings: [],
    supportsPause: true,
    options: [
      { key: "channel:C1", label: "general" },
      { key: "channel:C2", label: "random" },
    ],
    optionsByProvider: null,
    optionsByInstall: null,
    optionsByScopeKind: null,
    audience: { audience: "bot_access", updatedAt: STAMP },
    serviceAudience: { audience: "anyone", updatedAt: null },
    people: [],
    peopleFailure: null,
    personRemoveFailure: null,
    channelsFailure: null,
    mayChange: undefined,
    channelUpdateFailure: null,
    bindingsFailure: null,
    bindingUpdateFailure: null,
    bindingCreateFailure: null,
    bindingStateFailure: null,
    bindingCreateAnswerLost: false,
    audienceFailure: null,
    audienceUpdateFailure: null,
    channelsGate: null,
    bindingsGate: null,
    optionsGate: null,
    optionsClosed: [],
    moreOptions: null,
    optionsByCursor: null,
    optionsSelectedScopeKeyByCursor: null,
    optionsFailureByCursor: null,
    telegramTicket: { username: "my_triage_bot", choices: [], chosen: null },
    telegramOffered: offersTelegram(init),
    telegram: telegramRead(telegramStateOf(init.channels)),
    telegramReadFailure: null,
    telegramClaimFailure: null,
    telegramWriteFailure: null,
    telegramCodeLifeMs: 10 * 60 * 1_000,
    telegramSetupLifeMs: 60 * 60 * 1_000,
    telegramClockAheadMs: 0,
    telegramClaimGate: null,
    telegramWriteGate: null,
    telegramReadGate: null,
    channelUpdateGate: null,
    bindingUpdateGate: null,
    bindingCreateGate: null,
    bindingStateGate: null,
    audienceUpdateGate: null,
    listedInstall: null,
    onBindingUpdateFailure: null,
    removeGate: null,
    nameReadGate: null,
    nameCheckGate: null,
    removalAnsweredAt: null,
    descriptors: [],
    descriptorsFailure: null,
    descriptorsGate: null,
    mentions: [],
    chatMentions: null,
    waitingNames: [],
    mentionsGate: null,
    githubRemoved: false,
    canEditMentions: true,
    gitlab: null,
    gitlabReadFailure: null,
    gitlabWriteFailure: null,
    gitlabWriteGate: null,
    mentionsFailure: null,
    mentionsUpdateFailure: null,
    mentionsUpdateGate: null,
    serviceNameByInstall: {},
    serviceNameReadFailure: null,
    serviceNameUpdateFailure: null,
    onServiceNameUpdateFailure: null,
    githubRemoveFailure: null,
    mentionNameCheckFailureByInstall: {},
    mentionName: {
      mentionName: "Reviewer",
      version: "00000000-0000-4000-8000-000000000001",
      workspaceLabel: "Traycer",
      workspaceKey: "a".repeat(64),
      followsDisplayName: false,
    },
    mentionNameFailure: null,
    mentionNameUpdateFailure: null,
    mentionNameByInstall: {},
    mentionNameFailureByInstall: {},
    webhooks: webhookServer([]),
    picture: {
      pictureId: null,
      pictureUrl: null,
      source: null,
      updatedAt: STAMP,
    },
    pictureFailure: null,
    pictureGates: [],
    onPictureRead: null,
    pictureStageGate: null,
    pictureStageFailure: null,
    pictureUpdateGate: null,
    pictureUpdateFailure: null,
    onPictureStaged: null,
    slackApp: { state: "unavailable" },
    slackAppFailure: null,
    slackAppGetGate: null,
    slackAppConnectGate: null,
    slackAppDisconnectGate: null,
    onSlackAppConnect: null,
    onSlackAppDisconnect: null,
    linearApp: {
      linearApp: {
        state: "unavailable",
        ref: null,
        workspaceName: null,
        workspaceUrl: null,
        name: null,
        number: null,
        expiresAt: null,
        actions: [],
      },
    },
    linearAppFailure: null,
    linearAppGates: [],
    onLinearApp: () => ({ kind: "not_found" }),
    jiraApp: noJiraApp,
    onDiscord: null,
    teamsApp: { state: "unavailable" },
    teamsEnvironmentId: "env-0",
    teamsBotAddress: null,
    teamsAppFailure: null,
    teamsChoices: { ofName: null, choices: [] },
    teamsChoicesFailure: null,
    teamsAppGetGate: null,
    teamsWriteGate: null,
    onTeamsWrite: null,
    chatServices: null,
    chatServicesGate: null,
    chatServiceUpdateFailure: null,
    onChatServiceUpdate: null,
    ...NO_PLACES,
    ...init,
  };
  const requests: BotConnectorSettingsRequest[] = [];
  const answerPicture = pictureAnswers(state);
  const answerTelegram = telegramAnswers(state);
  const answer = (
    request: BotConnectorSettingsRequest,
  ): BotConnectorSettingsResult =>
    answerSettings(state, answerPicture, answerTelegram, request);
  const respond = async (
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> => {
    requests.push(request);
    const own = ownAnswer(state, request);
    if (own !== null) return own;
    if (request.op.startsWith("linear-app.")) {
      const asked = answer(request);
      const gate = state.linearAppGates.shift();
      if (gate !== undefined) await gate;
      return asked;
    }
    if (request.op === "channels.list") {
      const asked = answer(request);
      if (state.channelsGate !== null) await state.channelsGate;
      return asked;
    }
    if (request.op === "bindings.list") {
      // The answer is what the server held when the read was asked.
      const asked = answer(request);
      if (state.bindingsGate !== null) await state.bindingsGate;
      return asked;
    }
    // As asked, like the bindings: a held read answers what it was asked.
    if (request.op === "picture.get")
      return heldPictureRead(state, answer(request));
    if (request.op === "picture.stage") {
      // As asked, like the reads: a held stage answers what it was asked.
      const asked = answer(request);
      if (state.pictureStageGate !== null) await state.pictureStageGate;
      return asked;
    }
    if (request.op === "bindings.update" && state.bindingUpdateGate !== null) {
      const committed = answer(request);
      await state.bindingUpdateGate;
      return committed;
    }
    const gate = isPlacesRequest(request)
      ? placesGateFor(state, request)
      : gateFor(state, request);
    if (gate !== null) await gate;
    if (request.op === "bindings.remove") {
      state.removalAnsweredAt = requests.length;
    }
    return answer(request);
  };
  const client = new FakeClient(respond);
  return {
    state,
    requests,
    client,
    newClient: () => new FakeClient(respond),
    moveClientIdentity: (identity) => {
      act(() => {
        client.identityOverride = identity;
      });
    },
  };
}

/** What Jira, Discord and the webhooks answer by themselves; null for the rest. */
function ownAnswer(
  state: ServerState,
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult | Promise<BotConnectorSettingsResult> | null {
  const jira = state.jiraApp(request);
  if (jira !== null) return jira;
  if (isDiscordRequest(request)) {
    return state.onDiscord === null ? NO_DISCORD : state.onDiscord(request);
  }
  return answerWebhookRequest(state.webhooks, request);
}

/** A server that offers Telegram, for a bot that isn't there yet. */
export function createTelegramServer(init: Partial<ServerState>): Server {
  return createServer({ telegram: telegramRead({ kind: "none" }), ...init });
}

function telegramGateFor(
  state: ServerState,
  op: TelegramRequest["op"],
): Promise<void> | null {
  if (op === "telegram.get") return state.telegramReadGate;
  if (op === "telegram.ticket") return null;
  return op === "telegram.claim"
    ? state.telegramClaimGate
    : state.telegramWriteGate;
}

/** The holds of the requests `gateFor` does not name. */
function otherGate(
  state: ServerState,
  request: BotConnectorSettingsRequest,
): Promise<void> | null {
  switch (request.op) {
    case "mentions.list":
      return state.mentionsGate;
    case "bindings.state":
      return state.bindingStateGate;
    case "gitlab.add":
    case "gitlab.rename":
    case "gitlab.mentions":
    case "gitlab.remove":
      return state.gitlabWriteGate;
    default:
      return null;
  }
}

function gateFor(
  state: ServerState,
  request: BotConnectorSettingsRequest,
): Promise<void> | null {
  if (isTelegramRequest(request)) return telegramGateFor(state, request.op);
  switch (request.op) {
    case "descriptors.list":
      return state.descriptorsGate;
    case "options.list":
      return state.optionsGate;
    case "bindings.create":
      return state.bindingCreateGate;
    case "chat-services.list":
      return state.chatServicesGate;
    case "channels.update":
      return state.channelUpdateGate;
    case "service-audience.update":
      return state.audienceUpdateGate;
    case "picture.update":
      return state.pictureUpdateGate;
    case "bindings.remove":
    case "people.remove":
      return state.removeGate;
    default:
      return appGate(state, request);
  }
}

/** The gates of the bot's own Slack and Teams apps. */
function appGate(
  state: ServerState,
  request: BotConnectorSettingsRequest,
): Promise<void> | null {
  switch (request.op) {
    case "slack-app.get":
      return state.slackAppGetGate;
    case "slack-app.connect":
      return state.slackAppConnectGate;
    case "slack-app.disconnect":
      return state.slackAppDisconnectGate;
    case "teams-app.get":
      return state.teamsAppGetGate;
    case "teams-app.teams":
    case "teams-app.submit":
    case "teams-app.disconnect":
      return state.teamsWriteGate;
    case "linear-app.get":
    case "linear-app.connect":
    case "linear-app.change":
      return null;
    default:
      return mentionGateFor(state, request.op) ?? otherGate(state, request);
  }
}

function mentionGateFor(
  state: ServerState,
  op: BotConnectorSettingsRequest["op"],
): Promise<void> | null {
  if (op === "mentions.update") return state.mentionsUpdateGate;
  if (op === "mention-name.get") return state.nameReadGate;
  return op === "mention-name.check" ? state.nameCheckGate : null;
}

export function opsOf<T extends BotConnectorSettingsRequest["op"]>(
  server: Server,
  op: T,
): Extract<BotConnectorSettingsRequest, { op: T }>[] {
  return server.requests.filter(
    (request): request is Extract<BotConnectorSettingsRequest, { op: T }> =>
      request.op === op,
  );
}

/** The providers the section asked to connect, in press order. */
export const connectRequests: ChannelService[] = [];

export interface HarnessOptions {
  /** The bot's computer. */
  readonly hostId: string;
  /** Whether the server serves the bot picture routes. */
  readonly pictureRoutes: boolean;
  readonly bot: ConnectorBotKey;
  readonly botName: string;
  readonly canEdit: boolean;
  readonly saving: boolean;
  readonly botDescription: string | null;
  readonly onRename: () => void;
  /** The bot's computer is gone. */
  readonly sandboxRemoved?: boolean;
  readonly onConnect?: (provider: ChannelService, success: () => void) => void;
}

export interface Mounted {
  readonly queryClient: QueryClient;
  readonly runnerHost: MockRunnerHost;
  /** Renders again under another bot, options or server, in the same app. */
  readonly rerender: (options: HarnessOptions, server: Server) => void;
  /** Unmounts the dialog surface while a press is still in flight. */
  readonly unmount: () => void;
  /** Mounts it again after `unmount`, with what the app has read since. */
  readonly reopen: () => void;
}

/** Answers every picture request as a server without the picture routes does. */
export function withoutPictureRoutes(server: Server): void {
  server.state.pictureFailure = { kind: "not_found" };
}

export function mount(server: Server, options: HarnessOptions): Mounted {
  return mountUnder(server, options, Fragment);
}

/** Mounts the section inside a task's session, as the open task does. */
export function mountInTask(
  server: Server,
  options: HarnessOptions,
  task: OpenEpicStoreHandle,
): Mounted {
  return mountUnder(server, options, (props) =>
    createElement(MarkTask, { handle: task, children: props.children }),
  );
}

function mountUnder(
  server: Server,
  options: HarnessOptions,
  wrapper: (props: { readonly children: ReactNode }) => ReactNode,
): Mounted {
  if (!options.pictureRoutes) withoutPictureRoutes(server);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.example/sign-in",
    authnBaseUrl: "https://auth.example",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const open = () =>
    render(
      createElement(HarnessTree, { queryClient, server, options, runnerHost }),
      { wrapper },
    );
  const view = open();
  return {
    queryClient,
    runnerHost,
    rerender: (next, nextServer) => {
      if (!next.pictureRoutes) withoutPictureRoutes(nextServer);
      view.rerender(
        createElement(HarnessTree, {
          queryClient,
          server: nextServer,
          options: next,
          runnerHost,
        }),
      );
    },
    unmount: () => view.unmount(),
    reopen: () => void open(),
  };
}

export const EDITABLE: HarnessOptions = {
  hostId: "host-1",
  pictureRoutes: false,
  bot: BOT,
  botName: "Triage Bot",
  canEdit: true,
  saving: false,
  sandboxRemoved: false,
  botDescription: null,
  onRename: () => undefined,
};

/** The Channels section once the channels read has answered, not while it spins. */
export async function sectionLoaded(): Promise<HTMLElement> {
  await screen.findByText("channels loaded");
  return screen.getByRole("region", { name: "Channels" });
}

/** Finds a service's line, whose name and the rest are drawn apart. */
export function statusLine(line: string): MatcherFunction {
  return (_, element) =>
    element?.getAttribute("role") === "status" && element.textContent === line;
}

export function pendingFields(): string | null {
  return screen
    .getByRole("status", { name: "Pending writes" })
    .getAttribute("data-fields");
}

/** The element as the button it is; a role query types it as a plain element. */
export function buttonOf(element: HTMLElement): HTMLButtonElement {
  if (!(element instanceof HTMLButtonElement)) throw new Error("not a button");
  return element;
}

/**
 * The tile that adds the bot to `service`. A bot in a chat service keeps its
 * tiles behind the list's "Add" row.
 */
export async function addTile(
  user: UserEvent,
  service: string,
): Promise<HTMLButtonElement> {
  if (screen.queryByRole("group", { name: "Add" }) === null) {
    await user.click(await screen.findByRole("button", { name: "Add" }));
  }
  return buttonNamed(`Add to ${service}`);
}

export function buttonNamed(name: string): HTMLButtonElement {
  const element = screen.getByRole("button", { name });
  if (!(element instanceof HTMLButtonElement)) throw new Error(name);
  return element;
}

export function inputNamed(name: string): HTMLInputElement {
  const element = screen.getByRole("textbox", { name });
  if (!(element instanceof HTMLInputElement)) throw new Error(name);
  return element;
}

export function handleInput(): HTMLInputElement {
  return inputNamed("Handle");
}

export function nth(
  list: ReadonlyArray<HTMLElement>,
  index: number,
): HTMLElement {
  const element = list.at(index);
  if (element === undefined) throw new Error(`no element at ${index}`);
  return element;
}

export function checkboxes(name: string): HTMLElement[] {
  return screen.getAllByRole("checkbox", { name });
}

export function isChecked(element: HTMLElement): boolean {
  return element.getAttribute("aria-checked") === "true";
}

export function signIn(userId: string): void {
  act(() => {
    moveIdentity(userId);
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId, userName: userId, email: `${userId}@example.com` },
      contextMetadata: { userId, username: userId },
      subscriptionStatus: "FREE",
    });
  });
}

export function signOut(): void {
  act(() => {
    moveIdentity(null);
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });
}
