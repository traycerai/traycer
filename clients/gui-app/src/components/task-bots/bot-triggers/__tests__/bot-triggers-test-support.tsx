/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
/**
 * The fake connector client and server, the mount harness and the query
 * helpers the Triggers section's suites (`bot-triggers*.test.tsx`) share. It
 * mocks nothing: each suite repeats the `vi.mock` it needs.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { type UserEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect } from "vitest";
import {
  createOwnEnvironmentAuthRuntime,
  type OwnEnvironmentAuthRuntime,
} from "@/hooks/environment/__tests__/own-environment-authn-test-support";
import { OwnEnvironmentAuthProvider } from "@/hooks/environment/__tests__/own-environment-auth-provider";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  type EnvironmentClientFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { RunnerHostContext } from "@/providers/runner-host-context";
import type {
  BotConnectorSettingsFailure,
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBindingSchema } from "@traycer/protocol/environment/connector-bindings";
import type {
  ConnectorBindingDetails,
  ConnectorBindingWrite,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { ConnectorBindingStateWrite } from "@traycer/protocol/environment/connector-bot-settings";
import {
  NO_PLACES,
  answerPlaces,
  isPlacesRequest,
  type PlacesState,
} from "@/components/task-bots/bot-channels/__tests__/bot-places-fixtures";
import { BotTriggersSection } from "@/components/task-bots/bot-triggers/bot-triggers-section";
import {
  BotConnectorSettingsClientContext,
  sameSignIn,
  type BotConnectorSettingsClient,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import type { BotTriggerServiceAdvertisement } from "@/hooks/bot-triggers/bot-trigger-model";
import type { BotBindingsList } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useBotTriggers } from "@/hooks/bot-triggers/use-bot-triggers";
import { botConnectorQueryKeys, isBotConnectorRead } from "@/lib/query-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";
import { useAuthStore } from "@/stores/auth/auth-store";

export const BOT: ConnectorBotKey = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-1",
};
export const BOT_B: ConnectorBotKey = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-b",
};
/** The bot's computer. */
export const BOT_HOST = "host-bot";
export const STAMP = "2026-12-12T08:30:00.000Z";
export const WEBHOOK_INSTALL = "7f0c1e2d-3b4a-4c5d-8e6f-708192a3b4c5";
export const WEBHOOK_URL = `https://events.traycer.example/api/connector-events/vendor/webhook/${WEBHOOK_INSTALL}`;
export const WEBHOOK_KEY = "k".repeat(43);
export const LATER = "2026-12-12T10:00:00.000Z";

export const PUSH_DESCRIPTOR: ConnectorBindingSchema = {
  scopeKinds: ["repo"],
  triggers: [
    {
      kind: "push",
      label: "Push",
      sender: "either",
      requiresExistingConversation: false,
      addressesBot: false,
      parameters: [{ key: "branch", type: "string", required: true }],
    },
  ],
};
export const PUSH_WITH_MENTION_DESCRIPTOR: ConnectorBindingSchema = {
  scopeKinds: ["repo"],
  triggers: [
    {
      kind: "push",
      label: "Push",
      sender: "either",
      requiresExistingConversation: false,
      addressesBot: false,
      parameters: [{ key: "branch", type: "string", required: true }],
    },
    {
      kind: "mention",
      label: "Mention",
      sender: "human",
      requiresExistingConversation: false,
      addressesBot: true,
      parameters: [],
    },
  ],
};
export const MENTION_ONLY_DESCRIPTOR: ConnectorBindingSchema = {
  scopeKinds: ["repo"],
  triggers: [
    {
      kind: "mention",
      label: "Mention",
      sender: "human",
      requiresExistingConversation: false,
      addressesBot: true,
      parameters: [],
    },
  ],
};

export const LINEAR: BotTriggerServiceAdvertisement = {
  provider: "linear",
  installKey: "L1",
  accountName: "linear-workspace",
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};
export const LINEAR_L2: BotTriggerServiceAdvertisement = {
  provider: "linear",
  installKey: "L2",
  accountName: null,
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};
export const LINEAR_DISCONNECTED: BotTriggerServiceAdvertisement = {
  provider: "linear",
  installKey: null,
  accountName: null,
  connected: false,
  descriptor: PUSH_DESCRIPTOR,
};
export const LINEAR_NO_INSTALL: BotTriggerServiceAdvertisement = {
  provider: "linear",
  installKey: null,
  accountName: null,
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};
export const WEBHOOK: BotTriggerServiceAdvertisement = {
  provider: "webhook",
  installKey: null,
  accountName: null,
  connected: false,
  descriptor: PUSH_DESCRIPTOR,
};
export const GITHUB: BotTriggerServiceAdvertisement = {
  provider: "github",
  installKey: "G1",
  accountName: "acme-org",
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};
export const GITHUB_G2: BotTriggerServiceAdvertisement = {
  ...GITHUB,
  installKey: "G2",
  accountName: "octo-org",
};
export const SENTRY: BotTriggerServiceAdvertisement = {
  provider: "sentry",
  installKey: "S1",
  accountName: null,
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};
export const SENTRY_PROJECT_DESCRIPTOR: ConnectorBindingSchema = {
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
};
export const JIRA: BotTriggerServiceAdvertisement = {
  provider: "jira",
  installKey: "J1",
  accountName: null,
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};

export function stored(input: {
  readonly id: string;
  readonly provider: ConnectorBindingWrite["provider"];
  readonly installKey: string;
  readonly scopeKey: string;
  readonly triggers: ConnectorBindingWrite["triggers"];
}): ConnectorBindingDetails {
  return {
    id: input.id,
    provider: input.provider,
    installKey: input.installKey,
    ...BOT,
    scopeKey: input.scopeKey,
    triggers: input.triggers,
    createdByUserId: "user-1",
    createdAt: STAMP,
    updatedAt: STAMP,
    paused: false,
    origin: "manual",
  };
}

export const MAIN_ONLY = stored({
  id: "b1",
  provider: "linear",
  installKey: "L1",
  scopeKey: "repo:1",
  triggers: [{ kind: "push", parameters: { branch: "main" } }],
});
export const SECOND = stored({
  id: "b2",
  provider: "linear",
  installKey: "L1",
  scopeKey: "repo:2",
  triggers: [{ kind: "push", parameters: { branch: "dev" } }],
});
export const GITHUB_ROW = stored({
  id: "g1",
  provider: "github",
  installKey: "G1",
  scopeKey: "repo:1",
  triggers: [{ kind: "push", parameters: { branch: "main" } }],
});
export const SENTRY_ROW = stored({
  id: "sn1",
  provider: "sentry",
  installKey: "S1",
  scopeKey: "repo:2",
  triggers: [{ kind: "push", parameters: { branch: "prod" } }],
});
/** Two push instances and a kind this form does not show. */
export const MULTI = stored({
  id: "b1",
  provider: "linear",
  installKey: "L1",
  scopeKey: "repo:1",
  triggers: [
    { kind: "push", parameters: { branch: "main", extra: "kept" } },
    { kind: "push", parameters: { branch: "other", extra: "second" } },
    { kind: "future_kind", parameters: { depth: 3 } },
  ],
});
export const JIRA_ROW = stored({
  id: "j1",
  provider: "jira",
  installKey: "J1",
  scopeKey: "repo:9",
  triggers: [{ kind: "push", parameters: { branch: "main" } }],
});
export const SLACK_ROW = stored({
  id: "s1",
  provider: "slack",
  installKey: "T1",
  scopeKey: "channel:C1",
  triggers: [{ kind: "mention", parameters: {} }],
});

export interface OptionsPage {
  readonly options: Array<{ key: string; label: string }>;
  readonly nextCursor: string | null;
}

export interface ServerState extends PlacesState {
  bindings: ConnectorBindingDetails[];
  descriptors: ConnectorTriggerDescriptors | null;
  supportsPause: boolean;
  options: Array<{ key: string; label: string }>;
  laterOptions: Array<{ key: string; label: string }>;
  /** Cursor-keyed options pages ("root" for page 1); overrides options and laterOptions when set. */
  optionsPages: Readonly<Record<string, OptionsPage>> | null;
  optionsFailure: BotConnectorSettingsFailure | null;
  /** Install keys whose options.list answers not_connected. */
  optionsClosed: readonly string[];
  /** First-page nextCursor. Null means the list is complete. */
  optionsCursor: string | null;
  /** Holds the first options page until it settles. */
  optionsHold: Promise<void> | null;
  /** Providers whose options.list answers not_connected once a cursor is sent. */
  closedOnCursor: readonly string[];
  bindingsFailure: BotConnectorSettingsFailure | null;
  writeFailure: BotConnectorSettingsFailure | null;
  bindingUpdateFailure: BotConnectorSettingsFailure | null;
  bindingStateFailure: BotConnectorSettingsFailure | null;
  listHold: Promise<void> | null;
  removeHold: Promise<void> | null;
  /** Holds bindings.update until it settles, so a late failure can be aimed. */
  writeHold: Promise<void> | null;
  /** Holds a bindings.update acknowledgement after the server has stored it. */
  writeAnswerHold: Promise<void> | null;
  /** Holds a bindings.list answer, read when the request arrives. */
  listAnswerHold: Promise<void> | null;
  /** Holds later options pages, one promise each, in the order they are asked. */
  optionsHolds: Array<Promise<void>>;
  /** The bot's webhook address; null while it has none. */
  webhook: { installKey: string; url: string } | null;
  /** A suite's own answer to a request; null leaves it to this server. */
  intercept:
    | ((
        request: BotConnectorSettingsRequest,
      ) => Promise<BotConnectorSettingsResult> | null)
    | null;
}

/**
 * A class instance, as the session's client is: the app keys a query by an
 * instance's identity, where a plain object would be hashed by its fields.
 */
/**
 * The sign-in the fake clients answer for: the session moves on every change
 * of who is signed in, so the same person signing out and in is a new one.
 */
let signInSession = 0;
let liveIdentity: string | null = null;

export function moveIdentity(next: string | null): void {
  if (liveIdentity === next) return;
  liveIdentity = next;
  signInSession += 1;
}

export class FakeClient implements BotConnectorSettingsClient {
  readonly #respond: (
    request: BotConnectorSettingsRequest,
  ) => Promise<BotConnectorSettingsResult>;
  readonly #credential = 0;
  readonly #listeners = new Set<() => void>();

  constructor(
    respond: (
      request: BotConnectorSettingsRequest,
    ) => Promise<BotConnectorSettingsResult>,
  ) {
    this.#respond = respond;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Tells the section the client's sign-in may have moved. */
  notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }

  signIn(): BotConnectorSignIn | null {
    const { status, contextMetadata } = useAuthStore.getState();
    const identity = contextMetadata?.userId ?? null;
    if (status !== "signed-in" || identity === null) return null;
    return {
      identity,
      session: signInSession,
      credential: this.#credential,
    };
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
  readonly client: FakeClient;
  /** Another client instance over the same answers. */
  readonly anotherClient: () => FakeClient;
}

/** The bot's webhook routes; this server is older than the standing answers. */
function webhookAnswer(
  state: ServerState,
  request: BotConnectorSettingsRequest,
): BotConnectorSettingsResult {
  switch (request.op) {
    case "webhook.get":
      return {
        kind: "ok",
        answer: { op: "webhook.get", webhook: state.webhook },
      };
    case "webhook.create":
      state.webhook = { installKey: WEBHOOK_INSTALL, url: WEBHOOK_URL };
      return {
        kind: "ok",
        answer: {
          op: "webhook.create",
          webhook: { ...state.webhook, key: WEBHOOK_KEY },
        },
      };
    case "webhook.remove":
      state.webhook = null;
      return { kind: "ok", answer: { op: "webhook.remove" } };
    case "standing.list":
      return { kind: "not_found" };
    default:
      return { kind: "unavailable" };
  }
}

function optionsListAnswer(
  state: ServerState,
  request: Extract<BotConnectorSettingsRequest, { op: "options.list" }>,
): BotConnectorSettingsResult {
  if (state.optionsFailure !== null) return state.optionsFailure;
  const provider = request.query.provider;
  if (state.optionsClosed.includes(request.query.installKey)) {
    return { kind: "not_connected" };
  }
  const cursor = request.query.cursor;
  if (cursor !== undefined && state.closedOnCursor.includes(provider)) {
    return { kind: "not_connected" };
  }
  const page =
    state.optionsPages !== null
      ? (state.optionsPages[cursor ?? "root"] ?? {
          options: [],
          nextCursor: null,
        })
      : {
          options: optionsForPage(state, cursor),
          nextCursor: cursor === undefined ? state.optionsCursor : null,
        };
  return {
    kind: "ok",
    answer: {
      op: "options.list",
      page,
    },
  };
}

export function createServer(init: Partial<ServerState>): Server {
  const state: ServerState = {
    bindings: [],
    descriptors: null,
    supportsPause: true,
    options: [
      { key: "repo:1", label: "Repo One" },
      { key: "repo:2", label: "Repo Two" },
    ],
    laterOptions: [],
    optionsPages: null,
    optionsFailure: null,
    optionsClosed: [],
    optionsCursor: null,
    optionsHold: null,
    closedOnCursor: [],
    bindingsFailure: null,
    writeFailure: null,
    bindingUpdateFailure: null,
    bindingStateFailure: null,
    listHold: null,
    removeHold: null,
    writeHold: null,
    writeAnswerHold: null,
    listAnswerHold: null,
    optionsHolds: [],
    webhook: null,
    intercept: null,
    ...NO_PLACES,
    ...init,
  };
  const requests: BotConnectorSettingsRequest[] = [];
  const answer = (
    request: BotConnectorSettingsRequest,
  ): BotConnectorSettingsResult => {
    switch (request.op) {
      case "descriptors.list":
        if (state.descriptors === null) return { kind: "not_found" };
        return {
          kind: "ok",
          answer: { op: request.op, descriptors: state.descriptors },
        };
      case "bindings.list":
        return (
          state.bindingsFailure ?? {
            kind: "ok",
            answer: {
              op: "bindings.list",
              bindings: [...state.bindings],
              supportsPause: state.supportsPause,
            },
          }
        );
      case "options.list":
        return optionsListAnswer(state, request);
      case "bindings.create":
        return answerBindingCreate(state, request.binding);
      case "bindings.update":
        return answerBindingUpdate(state, request.binding);
      case "bindings.state":
        return answerBindingState(state, request.write);
      case "bindings.remove":
        if (state.writeFailure !== null) return state.writeFailure;
        state.bindings = state.bindings.filter(
          (row) => row.id !== request.query.bindingId,
        );
        return { kind: "ok", answer: { op: "bindings.remove" } };
      default:
        return isPlacesRequest(request)
          ? answerPlaces(state, request)
          : webhookAnswer(state, request);
    }
  };
  const respond = async (
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> => {
    if (request.op === "bindings.list" && state.listHold !== null) {
      await state.listHold;
    }
    if (request.op === "bindings.list" && state.listAnswerHold !== null) {
      const read = answer(request);
      await state.listAnswerHold;
      return read;
    }
    if (request.op === "bindings.remove" && state.removeHold !== null) {
      await state.removeHold;
    }
    if (request.op === "bindings.update" && state.writeHold !== null) {
      await state.writeHold;
    }
    if (request.op === "bindings.update" && state.writeAnswerHold !== null) {
      const committed = answer(request);
      await state.writeAnswerHold;
      return committed;
    }
    if (request.op === "options.list" && request.query.cursor === undefined) {
      await state.optionsHold;
    }
    if (request.op === "options.list" && request.query.cursor !== undefined) {
      const hold = state.optionsHolds.shift();
      if (hold !== undefined) await hold;
    }
    return answer(request);
  };
  const receive = (
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> => {
    requests.push(request);
    return state.intercept?.(request) ?? respond(request);
  };
  const client = new FakeClient(receive);
  return {
    state,
    requests,
    client,
    anotherClient: () => new FakeClient(receive),
  };
}

function answerBindingCreate(
  state: ServerState,
  bindingWrite: ConnectorBindingWrite,
): BotConnectorSettingsResult {
  if (state.writeFailure !== null) return state.writeFailure;
  const created: ConnectorBindingDetails = {
    ...bindingWrite,
    paused: false,
    origin: "manual",
  };
  state.bindings = [...state.bindings, created];
  return {
    kind: "ok",
    answer: { op: "bindings.create", binding: created },
  };
}

function answerBindingUpdate(
  state: ServerState,
  bindingWrite: ConnectorBindingWrite,
): BotConnectorSettingsResult {
  const failure = state.bindingUpdateFailure ?? state.writeFailure;
  if (failure !== null) return failure;
  const previous = state.bindings.find((row) => row.id === bindingWrite.id);
  if (previous === undefined) return { kind: "not_found" };
  const updated = {
    ...bindingWrite,
    paused: previous.paused,
    origin: previous.origin,
    updatedAt: LATER,
  };
  state.bindings = state.bindings.map((row) =>
    row.id === updated.id ? updated : row,
  );
  return { kind: "ok", answer: { op: "bindings.update", binding: updated } };
}

function answerBindingState(
  state: ServerState,
  write: ConnectorBindingStateWrite,
): BotConnectorSettingsResult {
  const failure = state.bindingStateFailure ?? state.writeFailure;
  if (failure !== null) return failure;
  const previous = state.bindings.find((row) => row.id === write.bindingId);
  if (previous === undefined) return { kind: "not_found" };
  if (previous.updatedAt !== write.updatedAt) return { kind: "stale" };
  const updated = { ...previous, paused: write.paused, updatedAt: LATER };
  state.bindings = state.bindings.map((row) =>
    row.id === updated.id ? updated : row,
  );
  return { kind: "ok", answer: { op: "bindings.state", binding: updated } };
}

function optionsForPage(
  state: Pick<ServerState, "options" | "laterOptions">,
  cursor: string | undefined,
): ServerState["options"] {
  if (cursor === undefined || state.laterOptions.length === 0) {
    return state.options;
  }
  return state.laterOptions;
}

export function readScope(client: FakeClient) {
  const signIn = client.signIn();
  if (signIn === null) throw new Error("expected a sign-in");
  return { client, signIn };
}

export function bindingsKey(server: Server) {
  return botConnectorQueryKeys.bindings(readScope(server.client), BOT);
}

export function descriptorsKey(server: Server) {
  return botConnectorQueryKeys.descriptors(readScope(server.client), BOT);
}

function providerDescriptor(
  provider: ConnectorTriggerDescriptors["providers"][number]["provider"],
  bindingSchema: ConnectorBindingSchema,
  installs: ConnectorTriggerDescriptors["providers"][number]["installs"],
): ConnectorTriggerDescriptors["providers"][number] {
  return { provider, bindingSchema, installs };
}

export function linearDescriptors(
  bindingSchema: ConnectorBindingSchema,
): ConnectorTriggerDescriptors {
  return {
    providers: [
      providerDescriptor("linear", bindingSchema, [
        { installKey: "L1", accountDisplayName: "linear-workspace" },
      ]),
    ],
  };
}

export function githubDescriptors(
  bindingSchema: ConnectorBindingSchema,
): ConnectorTriggerDescriptors {
  return {
    providers: [
      providerDescriptor("github", bindingSchema, [
        { installKey: "G1", accountDisplayName: "acme-org" },
        { installKey: "G2", accountDisplayName: "octo-org" },
      ]),
    ],
  };
}

export async function refreshDescriptors(
  queryClient: QueryClient,
  server: Server,
  descriptors: ConnectorTriggerDescriptors,
): Promise<void> {
  server.state.descriptors = descriptors;
  const reads = only(server, "descriptors.list").length;
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: descriptorsKey(server) });
  });
  await waitFor(() =>
    expect(only(server, "descriptors.list").length).toBeGreaterThan(reads),
  );
}

export function cachedTriggers(queryClient: QueryClient, server: Server) {
  const list = queryClient.getQueryData<BotBindingsList>(bindingsKey(server));
  if (list === undefined) throw new Error("bindings cache is empty");
  const row = list.bindings.find((item) => item.id === "b1");
  if (row === undefined) throw new Error("b1 is not cached");
  return row.triggers;
}

export function saveGateText(): string {
  return screen.getByTestId("triggers-save-blocked").textContent;
}

export async function invalidateOptions(
  queryClient: QueryClient,
  server: Server,
): Promise<void> {
  await queryClient.invalidateQueries({
    predicate: (query) =>
      isBotConnectorRead(query.queryKey, readScope(server.client), BOT) &&
      query.queryKey[1] === "options",
  });
}

export function only<Op extends BotConnectorSettingsRequest["op"]>(
  server: Server,
  op: Op,
): Array<Extract<BotConnectorSettingsRequest, { readonly op: Op }>> {
  return server.requests.filter(
    (
      request,
    ): request is Extract<BotConnectorSettingsRequest, { readonly op: Op }> =>
      request.op === op,
  );
}

export function single<T>(list: readonly T[]): T {
  const [first, ...rest] = list;
  if (first === undefined || rest.length > 0) {
    throw new Error(`expected exactly one, got ${list.length}`);
  }
  return first;
}

let issued = 0;
function newId(): string {
  issued += 1;
  return issued === 1 ? "id-new" : `id-new-${issued}`;
}

function now(): string {
  return STAMP;
}

export interface MountOptions {
  readonly injected: boolean;
  readonly bot: ConnectorBotKey;
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly onConnectors: (provider: string) => void;
  readonly canEdit?: boolean;
  /** Given, the section offers "Ask in chat", as the editor does. */
  readonly onAsk: (() => void) | undefined;
  /** When set, this client is the session instead of `server.client`. */
  readonly client?: FakeClient;
}

let capturedWrite: (() => Promise<boolean>) | null = null;

export const BASE: MountOptions = {
  injected: true,
  bot: BOT,
  services: [LINEAR],
  onConnectors: () => undefined,
  onAsk: undefined,
};

function Harness(props: MountOptions) {
  const controller = useBotTriggers({
    removalsOnly: false,
    bot: props.bot,
    services: props.services,
    now,
    newId,
    canEdit: props.canEdit ?? true,
  });
  return (
    <>
      <span data-testid="triggers-save-blocked">
        {controller.saveBlocked ? "blocked" : "open"}
      </span>
      <span data-testid="triggers-writes">{controller.writes.length}</span>
      <button
        type="button"
        data-testid="triggers-capture-write"
        onClick={() => {
          const write = controller.writes.at(0);
          capturedWrite = write === undefined ? null : write.write;
        }}
      >
        Capture write
      </button>
      <button
        type="button"
        data-testid="triggers-run-captured"
        onClick={() => {
          if (capturedWrite === null) return;
          void capturedWrite();
        }}
      >
        Run captured
      </button>
      <BotTriggersSection
        controller={controller}
        hostId={BOT_HOST}
        bot={props.bot}
        onAsk={props.onAsk}
        projectOff={() => false}
        onConnectors={props.onConnectors}
      />
    </>
  );
}

interface BotComputer {
  readonly runtime: OwnEnvironmentAuthRuntime;
  readonly host: EnvironmentClientFixture;
}

let computer: BotComputer | null = null;

/** The running test's app runtime and the bot's computer in it. */
export function botComputer(): BotComputer {
  if (computer === null) throw new Error("startTriggersTest was not run");
  return computer;
}

export function triggerTree(
  queryClient: QueryClient,
  server: Server,
  options: MountOptions,
) {
  return (
    <OwnEnvironmentAuthProvider
      binding={{
        ...botComputer().runtime.binding,
        hostClient: botComputer().host.spine,
      }}
    >
      <RunnerHostContext.Provider value={botComputer().runtime.runnerHost}>
        <QueryClientProvider client={queryClient}>
          <BotConnectorSettingsClientContext
            value={options.injected ? (options.client ?? server.client) : null}
          >
            <Harness {...options} />
          </BotConnectorSettingsClientContext>
        </QueryClientProvider>
      </RunnerHostContext.Provider>
    </OwnEnvironmentAuthProvider>
  );
}

export function mount(server: Server, options: MountOptions): QueryClient {
  return renderTriggers(server, options).queryClient;
}

export function renderTriggers(
  server: Server,
  options: MountOptions,
): {
  readonly queryClient: QueryClient;
  readonly rerender: (next: MountOptions) => void;
} {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
  const view = render(triggerTree(queryClient, server, options));
  return {
    queryClient,
    rerender: (next) => {
      view.rerender(triggerTree(queryClient, server, next));
    },
  };
}

export function signIn(userId: string): void {
  moveIdentity(userId);
  act(() => {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId, userName: userId, email: `${userId}@example.com` },
      contextMetadata: { userId, username: userId },
      subscriptionStatus: "FREE",
    });
  });
}

export function signOut(): void {
  moveIdentity(null);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
}

/** Radix's select: open with the keyboard, then commit the named option. */
export function openCombobox(name: string): void {
  fireEvent.keyDown(screen.getByRole("combobox", { name }), {
    key: "ArrowDown",
  });
}

export function chooseOption(name: string): void {
  const item = screen.getByRole("option", { name });
  fireEvent.focus(item);
  fireEvent.keyDown(item, { key: "Enter" });
}

export async function githubCards(): Promise<
  readonly [HTMLElement, HTMLElement]
> {
  const cards = await screen.findAllByTestId("bot-trigger-service-github");
  const first = cards.at(0);
  const second = cards.at(1);
  if (first === undefined || second === undefined || cards.length !== 2) {
    throw new Error("expected one GitHub card for each account");
  }
  return [first, second];
}

/**
 * A button that sends the held trigger writes: the section's "Save" for a
 * changed trigger, else a new trigger's "Add". Each sends them all.
 */
export function saveButton(): HTMLButtonElement {
  const element =
    screen.queryByRole("button", { name: "Save" }) ??
    screen.getAllByRole("button", { name: "Add" })[0];
  if (!(element instanceof HTMLButtonElement)) throw new Error("Save");
  return element;
}

/** No "Add" or "Save" that is drawn can be pressed. */
export function nothingCanBeSent(): boolean {
  return screen
    .queryAllByRole("button", { name: /^(Add|Save)$/ })
    .every((button) => button.hasAttribute("disabled"));
}

export function namedInput(name: string): HTMLInputElement {
  const element = screen.getByRole("textbox", { name });
  if (!(element instanceof HTMLInputElement)) throw new Error(name);
  return element;
}

export function branchInput(): HTMLInputElement {
  return namedInput("Branch");
}

export function nth(list: readonly HTMLElement[], index: number): HTMLElement {
  const element = list.at(index);
  if (element === undefined) throw new Error(`no element at ${index}`);
  return element;
}

export function isChecked(element: HTMLElement): boolean {
  return element.getAttribute("aria-checked") === "true";
}

export function branchValue(testId: string): string {
  const element = screen.getByTestId(testId);
  if (!(element instanceof HTMLInputElement)) throw new Error(testId);
  return element.value;
}

export function controlDisabled(element: HTMLElement): boolean {
  if (
    element instanceof HTMLButtonElement ||
    element instanceof HTMLInputElement
  ) {
    return element.disabled;
  }
  return element.getAttribute("aria-disabled") === "true";
}

/** The list "Add by hand" shows, opened if it is closed. */
export async function showServices(): Promise<HTMLElement> {
  const add = await screen.findByRole("button", { name: "Add by hand" });
  if (add.getAttribute("aria-expanded") === "false") fireEvent.click(add);
  return screen.findByRole("list", { name: "Services" });
}

/** Opens one service's new trigger from the list, by the name its row carries. */
export async function openService(name: string): Promise<HTMLElement> {
  const list = await showServices();
  fireEvent.click(within(list).getByRole("button", { name }));
  return screen.findByRole("group", { name: `New ${name} trigger` });
}

/** Opens a service's new trigger and waits for its place control. */
export async function scopeLoaded(name: string): Promise<HTMLElement> {
  const trigger = await openService(name);
  return within(trigger).findByTestId(/^bot-trigger-scope-/);
}

/** Presses Edit on the stored row of `place`, once that row can be edited. */
export async function openEdit(
  user: UserEvent,
  place: string,
): Promise<HTMLElement> {
  const edit = await screen.findByRole("button", { name: `Edit ${place}` });
  await waitFor(() => expect(controlDisabled(edit)).toBe(false));
  await user.click(edit);
  return screen.findByRole("group", { name: /^Edit .+ trigger$/ });
}

export async function cancelForm(user: UserEvent): Promise<void> {
  await user.click(screen.getByRole("button", { name: "Cancel" }));
}

/** The open form's place control. */
export function placeControl(provider: string): HTMLElement {
  return screen.getByTestId(`bot-trigger-scope-${provider}`);
}

/** Opens the place list, or leaves it open. */
export async function openPlaces(
  user: UserEvent,
  provider: string,
): Promise<void> {
  const control = placeControl(provider);
  if (control.getAttribute("aria-expanded") === "true") return;
  await user.click(control);
}

export async function choosePlace(
  user: UserEvent,
  provider: string,
  label: string,
): Promise<void> {
  await openPlaces(user, provider);
  await user.click(await screen.findByRole("option", { name: label }));
}

export async function removeBinding(
  user: UserEvent,
  bindingId: string,
): Promise<void> {
  await user.click(
    await screen.findByTestId(`bot-trigger-remove-${bindingId}`),
  );
}

/** Resolves when `resolve` is called, so a test can hold one answer back. */
export function deferred(): {
  readonly promise: Promise<void>;
  resolve: () => void;
} {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Starts a test signed in as `user-1`, with no write captured. */
export function startTriggersTest(): void {
  issued = 0;
  capturedWrite = null;
  computer = {
    runtime: createOwnEnvironmentAuthRuntime(),
    host: buildEnvironmentClient({
      hostId: BOT_HOST,
      handlers: {
        "environment.status": () =>
          environmentStatusFixture({
            principal: { kind: "team", teamName: "Team" },
          }),
      },
    }),
  };
  signIn("user-1");
}

/** Ends a test: unmounts the view and signs out. */
export function endTriggersTest(): void {
  cleanup();
  botComputer().runtime.dispose();
  computer = null;
  signOut();
}
