import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { useEffect, useRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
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

vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: (_taskId: string, userId: string | null) =>
    userId === "user-1" ? "Priya Shah" : null,
}));

const BOT: ConnectorBotKey = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-1",
};
const BOT_B: ConnectorBotKey = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-b",
};
const STAMP = "2026-12-12T08:30:00.000Z";
const WEBHOOK_INSTALL = "7f0c1e2d-3b4a-4c5d-8e6f-708192a3b4c5";
const WEBHOOK_URL = `https://events.traycer.example/api/connector-events/vendor/webhook/${WEBHOOK_INSTALL}`;
const WEBHOOK_KEY = "k".repeat(43);
const LATER = "2026-12-12T10:00:00.000Z";

const PUSH_DESCRIPTOR: ConnectorBindingSchema = {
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
const PUSH_WITH_MENTION_DESCRIPTOR: ConnectorBindingSchema = {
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
const MENTION_ONLY_DESCRIPTOR: ConnectorBindingSchema = {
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

const LINEAR: BotTriggerServiceAdvertisement = {
  provider: "linear",
  installKey: "L1",
  accountName: "linear-workspace",
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};
const LINEAR_L2: BotTriggerServiceAdvertisement = {
  provider: "linear",
  installKey: "L2",
  accountName: null,
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};
const LINEAR_DISCONNECTED: BotTriggerServiceAdvertisement = {
  provider: "linear",
  installKey: null,
  accountName: null,
  connected: false,
  descriptor: PUSH_DESCRIPTOR,
};
const LINEAR_NO_INSTALL: BotTriggerServiceAdvertisement = {
  provider: "linear",
  installKey: null,
  accountName: null,
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};
const WEBHOOK: BotTriggerServiceAdvertisement = {
  provider: "webhook",
  installKey: null,
  accountName: null,
  connected: false,
  descriptor: PUSH_DESCRIPTOR,
};
const GITHUB: BotTriggerServiceAdvertisement = {
  provider: "github",
  installKey: "G1",
  accountName: "acme-org",
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};
const GITHUB_G2: BotTriggerServiceAdvertisement = {
  ...GITHUB,
  installKey: "G2",
  accountName: "octo-org",
};
const SENTRY: BotTriggerServiceAdvertisement = {
  provider: "sentry",
  installKey: "S1",
  accountName: null,
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};
const SENTRY_PROJECT_DESCRIPTOR: ConnectorBindingSchema = {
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
const JIRA: BotTriggerServiceAdvertisement = {
  provider: "jira",
  installKey: "J1",
  accountName: null,
  connected: true,
  descriptor: PUSH_DESCRIPTOR,
};

function stored(input: {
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

const MAIN_ONLY = stored({
  id: "b1",
  provider: "linear",
  installKey: "L1",
  scopeKey: "repo:1",
  triggers: [{ kind: "push", parameters: { branch: "main" } }],
});
const SECOND = stored({
  id: "b2",
  provider: "linear",
  installKey: "L1",
  scopeKey: "repo:2",
  triggers: [{ kind: "push", parameters: { branch: "dev" } }],
});
const GITHUB_ROW = stored({
  id: "g1",
  provider: "github",
  installKey: "G1",
  scopeKey: "repo:1",
  triggers: [{ kind: "push", parameters: { branch: "main" } }],
});
const SENTRY_ROW = stored({
  id: "sn1",
  provider: "sentry",
  installKey: "S1",
  scopeKey: "repo:2",
  triggers: [{ kind: "push", parameters: { branch: "prod" } }],
});
/** Two push instances and a kind this form does not show. */
const MULTI = stored({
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
const JIRA_ROW = stored({
  id: "j1",
  provider: "jira",
  installKey: "J1",
  scopeKey: "repo:9",
  triggers: [{ kind: "push", parameters: { branch: "main" } }],
});
const SLACK_ROW = stored({
  id: "s1",
  provider: "slack",
  installKey: "T1",
  scopeKey: "channel:C1",
  triggers: [{ kind: "mention", parameters: {} }],
});

interface OptionsPage {
  readonly options: Array<{ key: string; label: string }>;
  readonly nextCursor: string | null;
}

interface ServerState {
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

function moveIdentity(next: string | null): void {
  if (liveIdentity === next) return;
  liveIdentity = next;
  signInSession += 1;
}

class FakeClient implements BotConnectorSettingsClient {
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

interface Server {
  readonly state: ServerState;
  readonly requests: BotConnectorSettingsRequest[];
  readonly client: FakeClient;
  /** Another client instance over the same answers. */
  readonly anotherClient: () => FakeClient;
}

/** The bot's webhook routes; any other op this fake does not serve. */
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

function createServer(init: Partial<ServerState>): Server {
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
        return webhookAnswer(state, request);
    }
  };
  const respond = async (
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> => {
    requests.push(request);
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
    if (request.op === "options.list" && request.query.cursor !== undefined) {
      const hold = state.optionsHolds.shift();
      if (hold !== undefined) await hold;
    }
    return answer(request);
  };
  const client = new FakeClient(respond);
  return {
    state,
    requests,
    client,
    anotherClient: () => new FakeClient(respond),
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

function readScope(client: FakeClient) {
  const signIn = client.signIn();
  if (signIn === null) throw new Error("expected a sign-in");
  return { client, signIn };
}

function bindingsKey(server: Server) {
  return botConnectorQueryKeys.bindings(readScope(server.client), BOT);
}

function descriptorsKey(server: Server) {
  return botConnectorQueryKeys.descriptors(readScope(server.client), BOT);
}

function providerDescriptor(
  provider: ConnectorTriggerDescriptors["providers"][number]["provider"],
  bindingSchema: ConnectorBindingSchema,
  installs: ConnectorTriggerDescriptors["providers"][number]["installs"],
): ConnectorTriggerDescriptors["providers"][number] {
  return { provider, bindingSchema, installs };
}

function linearDescriptors(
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

function githubDescriptors(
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

async function refreshDescriptors(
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

function cachedTriggers(queryClient: QueryClient, server: Server) {
  const list = queryClient.getQueryData<BotBindingsList>(bindingsKey(server));
  if (list === undefined) throw new Error("bindings cache is empty");
  const row = list.bindings.find((item) => item.id === "b1");
  if (row === undefined) throw new Error("b1 is not cached");
  return row.triggers;
}

function saveGateText(): string {
  return screen.getByTestId("triggers-save-blocked").textContent;
}

async function invalidateOptions(
  queryClient: QueryClient,
  server: Server,
): Promise<void> {
  await queryClient.invalidateQueries({
    predicate: (query) =>
      isBotConnectorRead(query.queryKey, readScope(server.client), BOT) &&
      query.queryKey[1] === "options",
  });
}

function only<Op extends BotConnectorSettingsRequest["op"]>(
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

function single<T>(list: readonly T[]): T {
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

interface MountOptions {
  readonly injected: boolean;
  readonly bot: ConnectorBotKey;
  readonly services: readonly BotTriggerServiceAdvertisement[];
  readonly onConnectors: (provider: string) => void;
  readonly expandAddByHand?: boolean;
  readonly editStoredRows?: boolean;
  readonly canEdit?: boolean;
  /** When set, this client is the session instead of `server.client`. */
  readonly client?: FakeClient;
}

let capturedWrite: (() => Promise<boolean>) | null = null;

const BASE: MountOptions = {
  injected: true,
  bot: BOT,
  services: [LINEAR],
  onConnectors: () => undefined,
  expandAddByHand: true,
};

function Harness(props: MountOptions) {
  const openedEditButtons = useRef(new WeakSet<HTMLButtonElement>());
  const controller = useBotTriggers({
    bot: props.bot,
    services: props.services,
    now,
    newId,
    canEdit: props.canEdit ?? true,
  });
  useEffect(() => {
    if (controller.phase !== "ready") return;
    if (props.editStoredRows !== false) {
      for (const edit of screen.queryAllByRole("button", { name: "Edit" })) {
        if (!(edit instanceof HTMLButtonElement)) continue;
        if (edit.disabled) continue;
        if (openedEditButtons.current.has(edit)) continue;
        openedEditButtons.current.add(edit);
        edit.click();
      }
    }
    if (props.expandAddByHand === false) return;
    const add = screen.queryByRole("button", { name: "Add by hand" });
    if (add?.getAttribute("aria-expanded") === "false") add.click();
  }, [
    controller.bindings,
    controller.phase,
    controller.services,
    props.editStoredRows,
    props.expandAddByHand,
  ]);
  return (
    <>
      <span data-testid="triggers-save-blocked">
        {controller.saveBlocked ? "blocked" : "open"}
      </span>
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
        bot={props.bot}
        saveMode="button"
        onConnectors={props.onConnectors}
      />
    </>
  );
}

function triggerTree(
  queryClient: QueryClient,
  server: Server,
  options: MountOptions,
) {
  return (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext
        value={options.injected ? (options.client ?? server.client) : null}
      >
        <Harness {...options} />
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
}

function mount(server: Server, options: MountOptions): QueryClient {
  return renderTriggers(server, options).queryClient;
}

function renderTriggers(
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

function signIn(userId: string): void {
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

function signOut(): void {
  moveIdentity(null);
  useAuthStore.setState(useAuthStore.getInitialState(), true);
}

beforeEach(() => {
  issued = 0;
  capturedWrite = null;
  signIn("user-1");
});

afterEach(() => {
  cleanup();
  signOut();
});

/** Radix's select: open with the keyboard, then commit the named option. */
function openCombobox(name: string): void {
  fireEvent.keyDown(screen.getByRole("combobox", { name }), {
    key: "ArrowDown",
  });
}

function chooseOption(name: string): void {
  const item = screen.getByRole("option", { name });
  fireEvent.focus(item);
  fireEvent.keyDown(item, { key: "Enter" });
}

async function githubCards(): Promise<readonly [HTMLElement, HTMLElement]> {
  const cards = await screen.findAllByTestId("bot-trigger-service-github");
  const first = cards.at(0);
  const second = cards.at(1);
  if (first === undefined || second === undefined || cards.length !== 2) {
    throw new Error("expected one GitHub card for each account");
  }
  return [first, second];
}

function saveButton(): HTMLButtonElement {
  const element = screen.getByRole("button", { name: "Save" });
  if (!(element instanceof HTMLButtonElement)) throw new Error("Save");
  return element;
}

function namedInput(name: string): HTMLInputElement {
  const element = screen.getByRole("textbox", { name });
  if (!(element instanceof HTMLInputElement)) throw new Error(name);
  return element;
}

function branchInput(): HTMLInputElement {
  return namedInput("branch");
}

function nth(list: readonly HTMLElement[], index: number): HTMLElement {
  const element = list.at(index);
  if (element === undefined) throw new Error(`no element at ${index}`);
  return element;
}

function isChecked(element: HTMLElement): boolean {
  return element.getAttribute("aria-checked") === "true";
}

function branchValue(testId: string): string {
  const element = screen.getByTestId(testId);
  if (!(element instanceof HTMLInputElement)) throw new Error(testId);
  return element.value;
}

function controlDisabled(element: HTMLElement): boolean {
  if (
    element instanceof HTMLButtonElement ||
    element instanceof HTMLInputElement
  ) {
    return element.disabled;
  }
  return element.getAttribute("aria-disabled") === "true";
}

/** The service section has drawn: the bindings read answered and the scope list is in. */
async function scopeLoaded(): Promise<HTMLElement> {
  const add = screen.queryByRole("button", { name: "Add by hand" });
  if (add?.getAttribute("aria-expanded") === "false") fireEvent.click(add);
  return screen.findByRole("combobox", { name: "Scope" });
}

async function removeBinding(
  user: UserEvent,
  bindingId: string,
): Promise<void> {
  await user.click(
    await screen.findByTestId(`bot-trigger-remove-${bindingId}`),
  );
}

describe("Triggers section while closed", () => {
  it("draws only the heading and asks for nothing when signed out", () => {
    signOut();
    const server = createServer({ bindings: [MAIN_ONLY] });
    mount(server, BASE);

    expect(
      screen.getByRole("heading", { name: "Event triggers" }),
    ).toBeTruthy();
    expect(screen.queryByText("Linear")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(server.requests).toEqual([]);
  });

  it("draws only the heading and asks for nothing when no client is injected", () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    mount(server, { ...BASE, injected: false });

    expect(
      screen.getByRole("heading", { name: "Event triggers" }),
    ).toBeTruthy();
    expect(screen.queryByText("Linear")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(server.requests).toEqual([]);
  });

  it.each<BotConnectorSettingsFailure>([
    { kind: "forbidden" },
    { kind: "not_found" },
    { kind: "unauthorized" },
  ])(
    "draws only the heading when the bindings read answers $kind",
    async (failure) => {
      const server = createServer({
        bindings: [MAIN_ONLY],
        bindingsFailure: failure,
      });
      mount(server, BASE);

      await waitFor(() => {
        expect(only(server, "bindings.list")).toHaveLength(1);
        expect(screen.queryByTestId("bot-triggers-loading")).toBeNull();
      });

      expect(
        screen.getByRole("heading", { name: "Event triggers" }),
      ).toBeTruthy();
      expect(screen.queryByText("Couldn't load Triggers.")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(screen.queryByText("Linear")).toBeNull();
      expect(screen.queryByText("Repo One")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      expect(only(server, "options.list")).toHaveLength(0);
    },
  );
});

describe("trigger row origin and pause state", () => {
  it("pauses before an edited trigger and spends the returned version", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: PUSH_WITH_MENTION_DESCRIPTOR }],
      expandAddByHand: false,
      editStoredRows: false,
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(within(service).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(service).getByRole("textbox", { name: "branch" }), {
      target: { value: "release" },
    });
    await user.click(
      within(service).getByRole("switch", { name: "Pause Repo One" }),
    );
    expect(
      within(service).queryByRole("checkbox", { name: "Mention" }),
    ).toBeNull();
    await user.click(saveButton());

    await waitFor(() =>
      expect(only(server, "bindings.update")).toHaveLength(1),
    );
    expect(
      server.requests
        .filter(
          (request) =>
            request.op === "bindings.state" || request.op === "bindings.update",
        )
        .map((request) => request.op),
    ).toEqual(["bindings.state", "bindings.update"]);
    expect(single(only(server, "bindings.state")).write).toMatchObject({
      bindingId: MAIN_ONLY.id,
      paused: true,
      updatedAt: STAMP,
    });
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: MAIN_ONLY.id,
      updatedAt: LATER,
      triggers: [{ kind: "push", parameters: { branch: "release" } }],
    });
  });

  it("edits before resuming and never offers Mention from a paused row", async () => {
    const paused = { ...MAIN_ONLY, paused: true };
    const server = createServer({ bindings: [paused] });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: PUSH_WITH_MENTION_DESCRIPTOR }],
      expandAddByHand: false,
      editStoredRows: false,
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(within(service).getByRole("button", { name: "Edit" }));
    expect(
      within(service).queryByRole("checkbox", { name: "Mention" }),
    ).toBeNull();
    fireEvent.change(within(service).getByRole("textbox", { name: "branch" }), {
      target: { value: "release" },
    });
    await user.click(
      within(service).getByRole("switch", { name: "Resume Repo One" }),
    );
    expect(
      within(service).queryByRole("checkbox", { name: "Mention" }),
    ).toBeNull();
    await user.click(saveButton());

    await waitFor(() => expect(only(server, "bindings.state")).toHaveLength(1));
    expect(
      server.requests
        .filter(
          (request) =>
            request.op === "bindings.state" || request.op === "bindings.update",
        )
        .map((request) => request.op),
    ).toEqual(["bindings.update", "bindings.state"]);
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: MAIN_ONLY.id,
      updatedAt: STAMP,
      triggers: [{ kind: "push", parameters: { branch: "release" } }],
    });
    expect(single(only(server, "bindings.state")).write).toMatchObject({
      bindingId: MAIN_ONLY.id,
      paused: false,
      updatedAt: LATER,
    });
  });

  it("retries a failed edit after pausing without spending the pause version twice", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      bindingUpdateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: PUSH_WITH_MENTION_DESCRIPTOR }],
      expandAddByHand: false,
      editStoredRows: false,
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(within(service).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(service).getByRole("textbox", { name: "branch" }), {
      target: { value: "release" },
    });
    await user.click(
      within(service).getByRole("switch", { name: "Pause Repo One" }),
    );
    await user.click(saveButton());
    await screen.findByText("Couldn't save Triggers. Save again to retry.");
    expect(only(server, "bindings.state")).toHaveLength(1);
    expect(only(server, "bindings.update")).toHaveLength(1);

    server.state.bindingUpdateFailure = null;
    await user.click(saveButton());
    await waitFor(() =>
      expect(only(server, "bindings.update")).toHaveLength(2),
    );
    expect(only(server, "bindings.state")).toHaveLength(1);
    expect(
      only(server, "bindings.update").map(
        (request) => request.binding.updatedAt,
      ),
    ).toEqual([LATER, LATER]);
  });

  it("retries resume state after an edit without repeating saved content", async () => {
    const server = createServer({
      bindings: [{ ...MAIN_ONLY, paused: true }],
      bindingStateFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: PUSH_WITH_MENTION_DESCRIPTOR }],
      expandAddByHand: false,
      editStoredRows: false,
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    await user.click(within(service).getByRole("button", { name: "Edit" }));
    fireEvent.change(within(service).getByRole("textbox", { name: "branch" }), {
      target: { value: "release" },
    });
    await user.click(
      within(service).getByRole("switch", { name: "Resume Repo One" }),
    );
    await user.click(saveButton());
    await screen.findByText("Couldn't save Triggers. Save again to retry.");
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(only(server, "bindings.state")).toHaveLength(1);

    server.state.bindingStateFailure = null;
    await user.click(saveButton());
    await waitFor(() => expect(only(server, "bindings.state")).toHaveLength(2));
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(
      only(server, "bindings.state").map((request) => request.write.updatedAt),
    ).toEqual([LATER, LATER]);
  });

  it("keeps Add by hand collapsed until asked and saves pause through the state route", async () => {
    const chatRule: ConnectorBindingDetails = {
      ...stored({
        id: "chat-rule",
        provider: "linear",
        installKey: "L1",
        scopeKey: "repo:2",
        triggers: [{ kind: "push", parameters: { branch: "main" } }],
      }),
      origin: "chat",
    };
    const manualRule = stored({
      id: "manual-rule",
      provider: "linear",
      installKey: "L1",
      scopeKey: "repo:1",
      triggers: [{ kind: "push", parameters: { branch: "release" } }],
    });
    const server = createServer({ bindings: [manualRule, chatRule] });
    const user = userEvent.setup();
    mount(server, { ...BASE, expandAddByHand: false });

    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(within(service).getByText("By hand · Priya Shah")).not.toBeNull();
    expect(within(service).getByText("From chat · Priya Shah")).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Add by hand" }));
    await screen.findByRole("combobox", { name: "Scope" });

    const pause = within(service).getByRole("switch", {
      name: "Pause Repo Two",
    });
    await user.click(pause);
    expect(
      within(service).getByRole("switch", { name: "Resume Repo Two" }),
    ).not.toBeNull();
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.state")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.state")).write).toEqual({
      ...BOT,
      bindingId: "chat-rule",
      paused: true,
      updatedAt: STAMP,
    });
    expect(only(server, "bindings.update")).toEqual([]);
    expect(within(service).getByText("Paused")).not.toBeNull();
  });

  it("hides pause controls when the server says it does not store pause", async () => {
    const rule = stored({
      id: "legacy-rule",
      provider: "linear",
      installKey: "L1",
      scopeKey: "repo:1",
      triggers: [{ kind: "push", parameters: { branch: "main" } }],
    });
    const server = createServer({ bindings: [rule], supportsPause: false });
    mount(server, BASE);

    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(within(service).getByText("By hand · Priya Shah")).not.toBeNull();
    expect(within(service).queryByRole("switch")).toBeNull();
  });
});

describe("Triggers reads", () => {
  it("asks the first options page without a cursor, by the service's install and scope kind", async () => {
    const server = createServer({});
    mount(server, BASE);

    await scopeLoaded();

    const asked = single(only(server, "options.list"));
    expect(asked.query).toStrictEqual({
      taskId: "task-1",
      botOwnerKey: "owner-1",
      botChatId: "chat-1",
      provider: "linear",
      installKey: "L1",
      scopeKind: "repo",
    });
    expect(Object.hasOwn(asked.query, "cursor")).toBe(false);
  });

  it("keeps every binding the bot has in the shared cache while the view draws only its own services", async () => {
    const server = createServer({ bindings: [MULTI, SLACK_ROW] });
    const queryClient = mount(server, BASE);

    await scopeLoaded();

    expect(queryClient.getQueryData(bindingsKey(server))).toStrictEqual({
      op: "bindings.list",
      bindings: [MULTI, SLACK_ROW],
      supportsPause: true,
    });
    expect(screen.queryByText("channel:C1")).toBeNull();
    expect(screen.queryByText("Slack")).toBeNull();
    expect(screen.getAllByRole("checkbox", { name: "Push" })).toHaveLength(2);
  });

  it("offers GitHub and Sentry beside Linear and reads each one's scope options", async () => {
    const server = createServer({});
    mount(server, { ...BASE, services: [GITHUB, SENTRY, LINEAR] });

    await screen.findByText("GitHub");
    expect(screen.getByText("acme-org")).toBeTruthy();
    await screen.findByText("Sentry");
    await screen.findByText("Linear");
    expect(screen.queryByText("linear-workspace")).toBeNull();

    await waitFor(() => {
      const providers = only(server, "options.list").map(
        (request) => request.query.provider,
      );
      expect(providers).toContain("github");
      expect(providers).toContain("sentry");
      expect(providers).toContain("linear");
    });
    const github = only(server, "options.list").filter(
      (request) => request.query.provider === "github",
    );
    expect(github[0].query).toMatchObject({ installKey: "G1" });
  });

  it.each([
    { label: "All projects", key: "all", later: false },
    { label: "Inbox", key: "project:123", later: false },
    { label: "Project 456", key: "project:456", later: true },
  ])(
    "Sentry saves $label with its advertised scope key",
    async ({ label, key, later }) => {
      const server = createServer({
        options: [
          { key: "all", label: "All projects" },
          { key: "project:123", label: "Inbox" },
        ],
        optionsCursor: "next",
        laterOptions: [{ key: "project:456", label: "Project 456" }],
      });
      const user = userEvent.setup();
      mount(server, {
        ...BASE,
        services: [{ ...SENTRY, descriptor: SENTRY_PROJECT_DESCRIPTOR }],
      });
      await scopeLoaded();

      expect(screen.queryByRole("combobox", { name: "Scope kind" })).toBeNull();
      expect(single(only(server, "options.list")).query).toMatchObject({
        provider: "sentry",
        scopeKind: "project",
      });
      if (later) {
        await user.click(screen.getByTestId("bot-trigger-more-sentry"));
        await waitFor(() => {
          expect(screen.queryByTestId("bot-trigger-more-sentry")).toBeNull();
        });
      }
      openCombobox("Scope");
      chooseOption(label);
      await user.click(
        screen.getByRole("checkbox", { name: "Issue resolved" }),
      );
      await user.click(saveButton());

      await waitFor(() => {
        expect(only(server, "bindings.create")).toHaveLength(1);
      });
      expect(single(only(server, "bindings.create")).binding).toMatchObject({
        provider: "sentry",
        scopeKey: key,
        triggers: [{ kind: "issue.resolved", parameters: {} }],
      });
    },
  );

  it("names each GitHub install and draws only its own stored binding", async () => {
    const g1Row = stored({
      id: "g1-binding",
      provider: "github",
      installKey: "G1",
      scopeKey: "repo:1",
      triggers: [{ kind: "push", parameters: { branch: "g1-branch" } }],
    });
    const g2Row = stored({
      id: "g2-binding",
      provider: "github",
      installKey: "G2",
      scopeKey: "repo:2",
      triggers: [{ kind: "push", parameters: { branch: "g2-branch" } }],
    });
    const server = createServer({ bindings: [g1Row, g2Row] });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, {
      ...BASE,
      services: [GITHUB, GITHUB_G2],
    });

    const [cardG1, cardG2] = await githubCards();
    expect(within(cardG1).getByText("acme-org")).toBeTruthy();
    const branchG1 = within(cardG1).getByDisplayValue("g1-branch");
    expect(within(cardG1).queryByDisplayValue("g2-branch")).toBeNull();
    expect(within(cardG2).getByText("octo-org")).toBeTruthy();
    const branchG2 = within(cardG2).getByDisplayValue("g2-branch");
    expect(within(cardG2).queryByDisplayValue("g1-branch")).toBeNull();

    fireEvent.change(branchG1, {
      target: { value: "held-from-g1" },
    });
    server.state.optionsClosed = ["G1"];
    await act(async () => {
      await invalidateOptions(queryClient, server);
    });
    await waitFor(() => {
      expect(
        controlDisabled(screen.getByTestId("bot-trigger-kind-g1-binding-push")),
      ).toBe(true);
    });
    expect(
      within(cardG1).getByRole("button", {
        name: "Connect GitHub (acme-org)",
      }).textContent,
    ).toContain("Connect");
    expect(saveButton().disabled).toBe(true);

    expect(
      controlDisabled(screen.getByTestId("bot-trigger-kind-g2-binding-push")),
    ).toBe(false);
    fireEvent.change(branchG2, {
      target: { value: "updated-by-g2" },
    });
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: "g2-binding",
      installKey: "G2",
      triggers: [{ kind: "push", parameters: { branch: "updated-by-g2" } }],
    });
  });

  it("draws a stored GitHub binding and a stored Sentry binding under their cards with their triggers checked", async () => {
    const server = createServer({ bindings: [GITHUB_ROW, SENTRY_ROW] });
    mount(server, { ...BASE, services: [GITHUB, SENTRY, LINEAR] });

    const githubKind = await screen.findByTestId("bot-trigger-kind-g1-push");
    const sentryKind = await screen.findByTestId("bot-trigger-kind-sn1-push");

    expect(isChecked(githubKind)).toBe(true);
    expect(isChecked(sentryKind)).toBe(true);
    expect(branchValue("bot-trigger-param-g1-push-branch")).toBe("main");
    expect(branchValue("bot-trigger-param-sn1-push-branch")).toBe("prod");
    expect(
      screen.getByTestId("bot-trigger-service-github").contains(githubKind),
    ).toBe(true);
    expect(
      screen.getByTestId("bot-trigger-service-sentry").contains(sentryKind),
    ).toBe(true);
  });

  it("asks for a scope kind only when the descriptor lists more than one", async () => {
    const server = createServer({});
    mount(server, BASE);
    await scopeLoaded();
    expect(screen.queryByRole("combobox", { name: "Scope kind" })).toBeNull();
    cleanup();

    mount(server, {
      ...BASE,
      services: [
        {
          ...LINEAR,
          descriptor: { ...PUSH_DESCRIPTOR, scopeKinds: ["repo", "org"] },
        },
      ],
    });

    expect(
      await screen.findByRole("combobox", { name: "Scope kind" }),
    ).toBeTruthy();
  });

  it("pages More through consecutive empty pages with distinct cursors before finding a repository", async () => {
    const server = createServer({
      optionsPages: {
        root: { options: [], nextCursor: "page-2" },
        "page-2": { options: [], nextCursor: "page-3" },
        "page-3": {
          options: [{ key: "repo:11", label: "Repo Eleven" }],
          nextCursor: null,
        },
      },
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [GITHUB] });

    await screen.findByTestId("bot-trigger-more-github");
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(
      screen.queryByText("No repositories available. Check your access."),
    ).toBeNull();

    await user.click(screen.getByTestId("bot-trigger-kind-new-github-push"));
    fireEvent.change(
      screen.getByTestId("bot-trigger-param-new-github-push-branch"),
      { target: { value: "release" } },
    );

    await user.click(screen.getByTestId("bot-trigger-more-github"));
    await waitFor(() => {
      expect(only(server, "options.list")).toHaveLength(2);
      expect(
        screen.queryByTestId("bot-trigger-more-spinner-github"),
      ).toBeNull();
    });
    expect(screen.getByTestId("bot-trigger-more-github")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(
      screen.queryByText("No repositories available. Check your access."),
    ).toBeNull();
    expect(
      isChecked(screen.getByTestId("bot-trigger-kind-new-github-push")),
    ).toBe(true);
    expect(branchValue("bot-trigger-param-new-github-push-branch")).toBe(
      "release",
    );

    await user.click(screen.getByTestId("bot-trigger-more-github"));
    await scopeLoaded();
    expect(screen.queryByTestId("bot-trigger-more-github")).toBeNull();
    expect(
      only(server, "options.list").map((request) => request.query.cursor),
    ).toEqual([undefined, "page-2", "page-3"]);

    openCombobox("Scope");
    chooseOption("Repo Eleven");
    expect(
      isChecked(screen.getByTestId("bot-trigger-kind-new-github-push")),
    ).toBe(true);
    expect(branchValue("bot-trigger-param-new-github-push-branch")).toBe(
      "release",
    );
    expect(saveButton().disabled).toBe(false);

    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.create")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.create")).binding).toMatchObject({
      provider: "github",
      installKey: "G1",
      scopeKey: "repo:11",
      triggers: [{ kind: "push", parameters: { branch: "release" } }],
    });
  });

  it("stops offering More when a later empty page returns a terminal null cursor", async () => {
    const server = createServer({
      bindings: [GITHUB_ROW],
      optionsPages: {
        root: { options: [], nextCursor: "page-2" },
        "page-2": { options: [], nextCursor: null },
      },
    });
    const user = userEvent.setup();
    mount(server, { ...BASE, services: [GITHUB] });

    await screen.findByTestId("bot-trigger-more-github");
    await screen.findByTestId("bot-trigger-kind-g1-push");
    expect(
      screen.queryByText("No repositories available. Check your access."),
    ).toBeNull();

    fireEvent.change(screen.getByTestId("bot-trigger-param-g1-push-branch"), {
      target: { value: "hotfix" },
    });

    await user.click(screen.getByTestId("bot-trigger-more-github"));
    await screen.findByText("No repositories available. Check your access.");
    expect(screen.queryByTestId("bot-trigger-more-github")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(
      only(server, "options.list").map((request) => request.query.cursor),
    ).toEqual([undefined, "page-2"]);
    expect(isChecked(screen.getByTestId("bot-trigger-kind-g1-push"))).toBe(
      true,
    );
    expect(branchValue("bot-trigger-param-g1-push-branch")).toBe("hotfix");
    expect(saveButton().disabled).toBe(false);

    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: "g1",
      installKey: "G1",
      triggers: [{ kind: "push", parameters: { branch: "hotfix" } }],
    });
  });
});

describe("Triggers services", () => {
  it("names Webhook and gives it no Connectors button", async () => {
    const server = createServer({});
    mount(server, { ...BASE, services: [WEBHOOK] });

    await screen.findByText("Webhook");

    expect(screen.queryByTestId("bot-trigger-connectors-webhook")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Open Connectors/ }),
    ).toBeNull();
    expect(only(server, "options.list")).toHaveLength(0);
  });

  it("links a service that is not connected to Connectors", async () => {
    const onConnectors = vi.fn();
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [LINEAR_DISCONNECTED],
      onConnectors,
    });

    await user.click(
      await screen.findByRole("button", {
        name: "Connect Linear",
      }),
    );

    expect(onConnectors).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(only(server, "options.list")).toHaveLength(0);
  });

  it("links a connected service whose scope list answers not connected, with no scope select", async () => {
    const onConnectors = vi.fn();
    const server = createServer({ optionsFailure: { kind: "not_connected" } });
    const user = userEvent.setup();
    mount(server, { ...BASE, onConnectors });

    await user.click(
      await screen.findByRole("button", {
        name: "Connect Linear",
      }),
    );

    expect(onConnectors).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Push" })).toBeNull();
  });

  it("names a connected service with no install and draws no Connectors button or scope select", async () => {
    const server = createServer({});
    mount(server, { ...BASE, services: [LINEAR_NO_INSTALL] });

    await screen.findByText("Linear");

    expect(
      screen.queryByRole("button", { name: /Open Connectors/ }),
    ).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(only(server, "options.list")).toHaveLength(0);
  });
});

describe("Triggers reconnect", () => {
  it("keeps a disconnected service's triggers inactive and restores them without creating", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, {
      ...BASE,
      services: [LINEAR_DISCONNECTED],
      editStoredRows: false,
    });

    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(within(service).getByText("Push")).not.toBeNull();
    expect(
      controlDisabled(within(service).getByRole("button", { name: "Edit" })),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Connect Linear" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Scope" })).toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "options.list")).toHaveLength(0);
    expect(only(server, "bindings.create")).toHaveLength(0);

    rerender({ ...BASE, editStoredRows: false });

    const reconnectedService = await screen.findByTestId(
      "bot-trigger-service-linear",
    );
    const editAfterReconnect = within(reconnectedService).getByRole("button", {
      name: "Edit",
    });
    await waitFor(() =>
      expect(controlDisabled(editAfterReconnect)).toBe(false),
    );
    await user.click(editAfterReconnect);
    const retained = await screen.findByTestId("bot-trigger-kind-b1-push");
    expect(isChecked(retained)).toBe(true);
    expect(controlDisabled(retained)).toBe(false);
    expect(branchInput().value).toBe("main");
    expect(controlDisabled(screen.getByTestId("bot-trigger-remove-b1"))).toBe(
      false,
    );
    expect(only(server, "bindings.create")).toHaveLength(0);
    expect(only(server, "bindings.remove")).toHaveLength(0);
  });

  it("hides a binding the read omitted and does not delete it", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const { queryClient } = renderTriggers(server, {
      ...BASE,
      services: [LINEAR_DISCONNECTED],
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(within(service).getByText("Push")).not.toBeNull();
    expect(
      controlDisabled(within(service).getByRole("button", { name: "Edit" })),
    ).toBe(true);
    server.state.bindings = [];
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: bindingsKey(server),
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId("bot-trigger-kind-b1-push")).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Connect Linear" })).toBeTruthy();
    expect(
      screen.queryByText("Couldn't save Triggers. Save again to retry."),
    ).toBeNull();
    expect(only(server, "bindings.remove")).toHaveLength(0);
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it.each<{
    readonly name: string;
    readonly service: BotTriggerServiceAdvertisement;
    readonly binding: ConnectorBindingDetails;
    readonly visible: boolean;
  }>([
    {
      name: "a Sentry row from S1 is hidden under connected S2",
      service: { ...SENTRY, installKey: "S2" },
      binding: SENTRY_ROW,
      visible: false,
    },
    {
      name: "a server-returned Sentry row stays disabled on its disconnected card",
      service: { ...SENTRY, installKey: null, connected: false },
      binding: SENTRY_ROW,
      visible: true,
    },
    {
      name: "an old GitHub row stays hidden on its disconnected card",
      service: {
        ...GITHUB,
        installKey: null,
        accountName: null,
        connected: false,
      },
      binding: GITHUB_ROW,
      visible: false,
    },
  ])("$name", async ({ service, binding, visible }) => {
    const server = createServer({ bindings: [binding] });
    mount(server, { ...BASE, services: [service] });

    await screen.findByTestId(`bot-trigger-service-${service.provider}`);
    const row = screen.queryByTestId(`bot-trigger-kind-${binding.id}-push`);
    if (!visible) {
      expect(row).toBeNull();
      return;
    }
    const serviceCard = screen.getByTestId(
      `bot-trigger-service-${service.provider}`,
    );
    expect(within(serviceCard).getByText("Push")).not.toBeNull();
    expect(
      controlDisabled(
        within(serviceCard).getByRole("button", { name: "Edit" }),
      ),
    ).toBe(true);
  });

  it("refetches triggers and marks Channels stale when the service disconnects, keeping the edit", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { queryClient, rerender } = renderTriggers(server, {
      ...BASE,
      editStoredRows: false,
    });
    const channelsKey = botConnectorQueryKeys.channels(
      readScope(server.client),
      BOT,
    );
    queryClient.setQueryData(channelsKey, []);
    const service = await screen.findByTestId("bot-trigger-service-linear");
    const editBeforeDisconnect = within(service).getByRole("button", {
      name: "Edit",
    });
    await waitFor(() =>
      expect(controlDisabled(editBeforeDisconnect)).toBe(false),
    );
    await user.click(editBeforeDisconnect);
    await screen.findByTestId("bot-trigger-kind-b1-push");
    expect(only(server, "bindings.list")).toHaveLength(1);
    fireEvent.change(branchInput(), { target: { value: "topic" } });

    rerender({
      ...BASE,
      editStoredRows: false,
      services: [LINEAR_DISCONNECTED],
    });

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    expect(
      controlDisabled(
        within(screen.getByTestId("bot-trigger-service-linear")).getByRole(
          "button",
          { name: "Edit" },
        ),
      ),
    ).toBe(true);
    expect(screen.queryByRole("textbox", { name: "branch" })).toBeNull();
    expect(queryClient.getQueryState(channelsKey)?.isInvalidated).toBe(true);
    expect(screen.getByRole("button", { name: "Connect Linear" })).toBeTruthy();
    expect(only(server, "bindings.create")).toHaveLength(0);
    expect(only(server, "bindings.remove")).toHaveLength(0);

    rerender({ ...BASE, editStoredRows: false });
    const reconnectedService = await screen.findByTestId(
      "bot-trigger-service-linear",
    );
    const edit = within(reconnectedService).getByRole("button", {
      name: "Edit",
    });
    await waitFor(() => expect(controlDisabled(edit)).toBe(false));
    await user.click(edit);
    expect(branchInput().value).toBe("topic");
  });

  it("saves a returned row after the advertisement install changes and holds the edit while disconnected", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, {
      ...BASE,
      editStoredRows: false,
    });
    const service = await screen.findByTestId("bot-trigger-service-linear");
    const edit = within(service).getByRole("button", { name: "Edit" });
    await waitFor(() => expect(controlDisabled(edit)).toBe(false));
    await user.click(edit);
    await screen.findByTestId("bot-trigger-kind-b1-push");
    fireEvent.change(branchInput(), { target: { value: "topic" } });
    expect(saveButton().disabled).toBe(false);

    rerender({
      ...BASE,
      editStoredRows: false,
      services: [LINEAR_DISCONNECTED],
    });

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);
    expect(
      controlDisabled(
        within(screen.getByTestId("bot-trigger-service-linear")).getByRole(
          "button",
          { name: "Edit" },
        ),
      ),
    ).toBe(true);
    expect(screen.queryByRole("textbox", { name: "branch" })).toBeNull();

    rerender({
      ...BASE,
      editStoredRows: false,
      services: [LINEAR_L2],
    });

    const reconnectedService = await screen.findByTestId(
      "bot-trigger-service-linear",
    );
    const editAfterReconnect = within(reconnectedService).getByRole("button", {
      name: "Edit",
    });
    await waitFor(() =>
      expect(controlDisabled(editAfterReconnect)).toBe(false),
    );
    await user.click(editAfterReconnect);
    expect(branchInput().value).toBe("topic");
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    const update = single(only(server, "bindings.update"));
    expect(update.binding.installKey).toBe("L1");
    expect(update.binding.triggers).toStrictEqual([
      { kind: "push", parameters: { branch: "topic" } },
    ]);
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it("does not let a hidden draft block the advertisement that replaced it", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, BASE);
    await scopeLoaded();
    openCombobox("Scope");
    chooseOption("Repo One");
    expect(saveButton().disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(saveButton().disabled).toBe(false);

    rerender({ ...BASE, services: [LINEAR_L2] });

    await scopeLoaded();
    expect(saveButton().disabled).toBe(true);
    openCombobox("Scope");
    chooseOption("Repo One");
    expect(saveButton().disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.create")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.create")).binding.installKey).toBe(
      "L2",
    );
  });

  it("marks Channels stale while the bindings reload is still in flight", async () => {
    let release = (): void => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = createServer({ bindings: [MAIN_ONLY] });
    const { queryClient, rerender } = renderTriggers(server, BASE);
    const channelsKey = botConnectorQueryKeys.channels(
      readScope(server.client),
      BOT,
    );
    queryClient.setQueryData(channelsKey, []);
    await screen.findByTestId("bot-trigger-kind-b1-push");
    server.state.listHold = hold;

    rerender({ ...BASE, services: [LINEAR_DISCONNECTED] });

    await waitFor(() => {
      expect(queryClient.getQueryState(channelsKey)?.isInvalidated).toBe(true);
    });
    release();
    server.state.listHold = null;
  });
});

describe("Triggers create", () => {
  it("creates the unprefixed option key, and keeps Save off while a checked trigger lacks a required parameter", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded();
    expect(saveButton().disabled).toBe(true);

    openCombobox("Scope");
    chooseOption("Repo One");
    expect(saveGateText()).toBe("blocked");
    expect(saveButton().disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    expect(saveButton().disabled).toBe(true);
    expect(branchInput().value).toBe("");
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());

    await screen.findByTestId("bot-trigger-remove-id-new");
    const created = single(only(server, "bindings.create"));
    expect(created.binding).toStrictEqual({
      id: "id-new",
      provider: "linear",
      installKey: "L1",
      ...BOT,
      scopeKey: "repo:1",
      triggers: [{ kind: "push", parameters: { branch: "main" } }],
      createdByUserId: "user-1",
      createdAt: STAMP,
      updatedAt: STAMP,
    });
    expect(Object.hasOwn(created.binding, "environmentId")).toBe(false);
    expect(only(server, "bindings.list")).toHaveLength(2);
  });

  it("keeps Save off while a new trigger has a trigger checked and no scope, rather than dropping it", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded();

    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "main" } });

    expect(screen.getByTestId("triggers-save-blocked").textContent).toBe(
      "blocked",
    );
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it.each(["removed", "not_connected"] as const)(
    "lets G2 save while G1's unsaved trigger is closed by %s",
    async (closure) => {
      const server = createServer({});
      const user = userEvent.setup();
      const { queryClient, rerender } = renderTriggers(server, {
        ...BASE,
        services: [GITHUB, GITHUB_G2],
      });
      const [cardG1, cardG2] = await githubCards();
      await within(cardG1).findByRole("combobox", { name: "Scope" });
      await within(cardG2).findByRole("combobox", { name: "Scope" });

      await user.click(within(cardG1).getByRole("checkbox", { name: "Push" }));
      expect(saveGateText()).toBe("blocked");
      if (closure === "removed") {
        rerender({ ...BASE, services: [GITHUB_G2] });
      } else {
        server.state.optionsClosed = ["G1"];
        await act(async () => {
          await invalidateOptions(queryClient, server);
        });
        await within(cardG1).findByTestId("bot-trigger-connectors-github");
        expect(
          within(cardG1).queryByRole("checkbox", { name: "Push" }),
        ).toBeNull();
      }

      await waitFor(() => {
        expect(saveGateText()).toBe(closure === "removed" ? "open" : "blocked");
      });

      fireEvent.keyDown(
        within(cardG2).getByRole("combobox", { name: "Scope" }),
        { key: "ArrowDown" },
      );
      chooseOption("Repo One");
      await user.click(within(cardG2).getByRole("checkbox", { name: "Push" }));
      fireEvent.change(
        within(cardG2).getByRole("textbox", { name: "branch" }),
        {
          target: { value: "g2-branch" },
        },
      );
      expect(saveButton().disabled).toBe(false);
      await user.click(saveButton());

      await waitFor(() => {
        expect(only(server, "bindings.create")).toHaveLength(1);
        expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
        expect(saveGateText()).toBe(closure === "removed" ? "open" : "blocked");
      });
      expect(single(only(server, "bindings.create")).binding).toMatchObject({
        provider: "github",
        installKey: "G2",
        triggers: [{ kind: "push", parameters: { branch: "g2-branch" } }],
      });
      expect(only(server, "bindings.update")).toHaveLength(0);
      expect(only(server, "bindings.remove")).toHaveLength(0);

      if (closure === "not_connected") {
        await user.click(
          screen.getByRole("button", { name: "Discard unavailable edits" }),
        );
        expect(saveGateText()).toBe("open");
        server.state.optionsClosed = [];
        await act(async () => {
          await invalidateOptions(queryClient, server);
        });
        const push = await within(cardG1).findByRole("checkbox", {
          name: "Push",
        });
        expect(isChecked(push)).toBe(false);
      }
    },
  );
});

describe("Triggers update", () => {
  it("keeps a staged whole-row removal unavailable when the catalogue adds an addressed event before Save", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await scopeLoaded();
    await removeBinding(user, "b1");

    await refreshDescriptors(
      queryClient,
      server,
      linearDescriptors(PUSH_WITH_MENTION_DESCRIPTOR),
    );
    server.state.bindings = server.state.bindings.map((binding) =>
      binding.id === "b1"
        ? {
            ...binding,
            triggers: [
              ...binding.triggers,
              { kind: "mention", parameters: {} },
            ],
          }
        : binding,
    );
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(saveGateText()).toBe("blocked");
      expect(
        screen.getByRole("button", { name: "Discard unavailable edits" }),
      ).toBeTruthy();
    });
    await user.click(saveButton());

    expect(only(server, "bindings.remove")).toHaveLength(0);
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("keeps a staged removal unavailable when the last ordinary definition disappears", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await scopeLoaded();
    await removeBinding(user, "b1");
    await refreshDescriptors(
      queryClient,
      server,
      linearDescriptors(MENTION_ONLY_DESCRIPTOR),
    );

    await waitFor(() => {
      expect(saveGateText()).toBe("blocked");
      expect(
        screen.getByRole("button", { name: "Discard unavailable edits" }),
      ).toBeTruthy();
    });
    expect(only(server, "bindings.remove")).toHaveLength(0);

    await user.click(
      screen.getByRole("button", { name: "Discard unavailable edits" }),
    );
    expect(saveGateText()).toBe("open");
    expect(only(server, "bindings.remove")).toHaveLength(0);
  });

  it("rechecks the next row after an ordinary removal when a refreshed row gains an addressed event", async () => {
    const firstRemoval = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY, SECOND],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
      removeHold: firstRemoval.promise,
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await user.click(await screen.findByTestId("bot-trigger-remove-b1"));
    await user.click(await screen.findByTestId("bot-trigger-remove-b2"));
    await user.click(saveButton());
    await waitFor(() =>
      expect(only(server, "bindings.remove")).toHaveLength(1),
    );

    server.state.bindings = server.state.bindings.map((row) =>
      row.id === "b2"
        ? {
            ...row,
            triggers: [...row.triggers, { kind: "mention", parameters: {} }],
          }
        : row,
    );
    await refreshDescriptors(
      queryClient,
      server,
      linearDescriptors(PUSH_WITH_MENTION_DESCRIPTOR),
    );
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    firstRemoval.resolve();

    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });
    expect(only(server, "bindings.remove")[0]?.query.bindingId).toBe("b1");
    expect(server.state.bindings.some((row) => row.id === "b2")).toBe(true);
  });

  it("stops the next whole-row removal when its ordinary event definition disappears mid-save", async () => {
    const firstRemoval = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY, SECOND],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
      removeHold: firstRemoval.promise,
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await user.click(await screen.findByTestId("bot-trigger-remove-b1"));
    await user.click(await screen.findByTestId("bot-trigger-remove-b2"));
    await user.click(saveButton());
    await waitFor(() =>
      expect(only(server, "bindings.remove")).toHaveLength(1),
    );

    await refreshDescriptors(
      queryClient,
      server,
      linearDescriptors(MENTION_ONLY_DESCRIPTOR),
    );
    firstRemoval.resolve();

    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });
    expect(only(server, "bindings.remove")[0]?.query.bindingId).toBe("b1");
    expect(server.state.bindings.some((row) => row.id === "b2")).toBe(true);
    expect(
      screen.getByRole("button", { name: "Discard unavailable edits" }),
    ).toBeTruthy();
  });

  it("blocks the next removal when descriptors become not_found with cached data", async () => {
    const firstRemoval = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY, SECOND],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
      removeHold: firstRemoval.promise,
    });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await user.click(await screen.findByTestId("bot-trigger-remove-b1"));
    await user.click(await screen.findByTestId("bot-trigger-remove-b2"));
    await user.click(saveButton());
    await waitFor(() =>
      expect(only(server, "bindings.remove")).toHaveLength(1),
    );

    server.state.descriptors = null;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: descriptorsKey(server) });
    });
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(2),
    );
    expect(queryClient.getQueryData(descriptorsKey(server))).toEqual(
      linearDescriptors(PUSH_DESCRIPTOR),
    );
    expect(
      queryClient.getQueryState(descriptorsKey(server))?.isInvalidated,
    ).toBe(true);
    firstRemoval.resolve();

    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });
    expect(only(server, "bindings.remove")[0]?.query.bindingId).toBe("b1");
    expect(server.state.bindings.some((row) => row.id === "b2")).toBe(true);
  });

  it("edits only the shown branch and sends every other stored trigger and parameter back as read", async () => {
    const server = createServer({ bindings: [MULTI] });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded();
    expect(branchInput().value).toBe("main");

    fireEvent.change(branchInput(), { target: { value: "release" } });
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    const update = single(only(server, "bindings.update"));
    const { paused: _paused, origin: _origin, ...expectedWrite } = MULTI;
    expect(update.binding).toStrictEqual({
      ...expectedWrite,
      updatedAt: STAMP,
      triggers: [
        { kind: "push", parameters: { branch: "release", extra: "kept" } },
        { kind: "push", parameters: { branch: "other", extra: "second" } },
        { kind: "future_kind", parameters: { depth: 3 } },
      ],
    });
    expect(Object.hasOwn(update.binding, "environmentId")).toBe(false);
  });

  it("unchecking Push removes every push instance and keeps the kinds the form does not show", async () => {
    const server = createServer({ bindings: [MULTI] });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded();
    const existingPush = nth(
      screen.getAllByRole("checkbox", { name: "Push" }),
      0,
    );
    expect(isChecked(existingPush)).toBe(true);

    await user.click(existingPush);

    expect(isChecked(existingPush)).toBe(false);
    expect(screen.queryByRole("textbox", { name: "branch" })).toBeNull();
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    const update = single(only(server, "bindings.update"));
    expect(update.binding.triggers).toStrictEqual([
      { kind: "future_kind", parameters: { depth: 3 } },
    ]);
    expect(update.binding.updatedAt).toBe(STAMP);
    expect(Object.hasOwn(update.binding, "environmentId")).toBe(false);
  });

  it("blocks an edit after its last event is unchecked until the row is explicitly removed", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await scopeLoaded();

    await user.click(screen.getByTestId("bot-trigger-kind-b1-push"));

    expect(saveGateText()).toBe("blocked");
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);

    await user.click(screen.getByTestId("bot-trigger-remove-b1"));
    expect(saveButton().disabled).toBe(false);
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("sends the stamp the last read gave on the next write", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "release" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(branchInput().value).toBe("release");
      expect(only(server, "bindings.list")).toHaveLength(2);
      expect(saveButton().disabled).toBe(true);
    });

    fireEvent.change(branchInput(), { target: { value: "hotfix" } });
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(2);
    });
    const [first, second] = only(server, "bindings.update");
    expect(first.binding.updatedAt).toBe(STAMP);
    expect(second.binding.updatedAt).toBe(LATER);
  });
});

describe("Triggers remove", () => {
  it("hides the row at once and sends the removal on Save", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await scopeLoaded();

    await user.click(screen.getByRole("button", { name: "Remove" }));

    expect(screen.queryByTestId("bot-trigger-remove-b1")).toBeNull();
    expect(screen.queryByText("Repo One")).toBeNull();
    expect(only(server, "bindings.remove")).toHaveLength(0);
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    const removal = single(only(server, "bindings.remove"));
    expect(removal.query).toStrictEqual({ ...BOT, bindingId: "b1" });
    expect(Object.hasOwn(removal.query, "environmentId")).toBe(false);
  });

  it("keeps G2's missing removal pending without stopping a later G1 update", async () => {
    const hold = deferred();
    const g2 = { ...GITHUB_ROW, id: "g2", installKey: "G2" };
    const other = { ...GITHUB_ROW, id: "other", scopeKey: "repo:2" };
    const server = createServer({
      bindings: [GITHUB_ROW, g2, other],
      descriptors: githubDescriptors(PUSH_DESCRIPTOR),
      removeHold: hold.promise,
    });
    const user = userEvent.setup();
    const queryClient = mount(server, {
      ...BASE,
      services: [GITHUB, GITHUB_G2],
    });
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await user.click(await screen.findByTestId("bot-trigger-remove-g1"));
    await user.click(screen.getByTestId("bot-trigger-remove-g2"));
    fireEvent.change(
      screen.getByTestId("bot-trigger-param-other-push-branch"),
      {
        target: { value: "release" },
      },
    );
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });

    server.state.bindings = [GITHUB_ROW, other];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    server.state.removeHold = null;
    hold.resolve();

    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      expect(saveGateText()).toBe("blocked");
    });
    expect(single(only(server, "bindings.remove")).query.bindingId).toBe("g1");
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: "other",
      triggers: [{ kind: "push", parameters: { branch: "release" } }],
    });

    server.state.bindings.push(g2);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(saveGateText()).toBe("open");
      expect(saveButton().disabled).toBe(true);
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    });
    expect(
      only(server, "bindings.remove").map((call) => call.query.bindingId),
    ).toEqual(["g1", "g2"]);
    expect(only(server, "bindings.update")).toHaveLength(1);
  });
});

const NOTE_DESCRIPTOR: ConnectorBindingSchema = {
  scopeKinds: ["repo"],
  triggers: [
    {
      kind: "push",
      label: "Push",
      sender: "either",
      requiresExistingConversation: false,
      addressesBot: false,
      parameters: [
        { key: "branch", type: "string", required: true },
        { key: "note", type: "string", required: false },
      ],
    },
  ],
};

describe("Triggers write answers", () => {
  it.each(["replacement", "newer version"] as const)(
    "does not rebase a planned update onto a %s while an earlier update is pending",
    async (change) => {
      const held = deferred();
      const server = createServer({
        bindings: [MAIN_ONLY, SECOND],
        writeAnswerHold: held.promise,
      });
      const user = userEvent.setup();
      const queryClient = mount(server, BASE);
      const branch = "bot-trigger-param-b2-push-branch";
      fireEvent.change(await screen.findByTestId(branch), {
        target: { value: "topic" },
      });
      fireEvent.change(screen.getByTestId("bot-trigger-param-b1-push-branch"), {
        target: { value: "release" },
      });
      await user.click(saveButton());
      await waitFor(() => {
        expect(single(only(server, "bindings.update")).binding.id).toBe("b1");
      });

      const refreshed =
        change === "replacement"
          ? { ...SECOND, id: "replacement" }
          : { ...SECOND, updatedAt: LATER };
      server.state.bindings = server.state.bindings.map((row) =>
        row.id === SECOND.id ? refreshed : row,
      );
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
      });
      if (change === "newer version")
        server.state.writeFailure = { kind: "stale" };
      server.state.writeAnswerHold = null;
      held.resolve();

      if (change === "replacement") {
        await waitFor(() =>
          expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull(),
        );
        expect(only(server, "bindings.update")).toHaveLength(1);
        expect(branchValue("bot-trigger-param-replacement-push-branch")).toBe(
          "dev",
        );
        expect(saveGateText()).toBe("blocked");
        await user.click(
          screen.getByRole("button", { name: "Discard unavailable edits" }),
        );
        expect(saveGateText()).toBe("open");
        return;
      }

      await screen.findByText("Couldn't save Triggers. Save again to retry.");
      expect(only(server, "bindings.update")).toMatchObject([
        { binding: { id: "b1" } },
        { binding: { id: "b2", updatedAt: STAMP } },
      ]);
      expect(branchValue(branch)).toBe("topic");

      server.state.writeFailure = null;
      await user.click(saveButton());
      await waitFor(() => {
        expect(only(server, "bindings.update")).toHaveLength(3);
        expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      });
      expect(only(server, "bindings.update")[2].binding).toMatchObject({
        id: "b2",
        updatedAt: LATER,
        triggers: [{ kind: "push", parameters: { branch: "topic" } }],
      });
    },
  );

  it("keeps a touched branch on a newer row and sends it on the next Save", async () => {
    const row = stored({
      id: "b1",
      provider: "linear",
      installKey: "L1",
      scopeKey: "repo:1",
      triggers: [
        { kind: "push", parameters: { branch: "main", note: "kept" } },
        { kind: "push", parameters: { branch: "other", extra: "second" } },
        { kind: "future_kind", parameters: { depth: 3 } },
      ],
    });
    const server = createServer({ bindings: [row] });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [{ ...LINEAR, descriptor: NOTE_DESCRIPTOR }],
    });
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "release" } });
    const fresh: ConnectorBindingDetails = {
      ...row,
      updatedAt: LATER,
      triggers: [
        { kind: "push", parameters: { branch: "main", note: "theirs" } },
        { kind: "future_kind", parameters: { depth: 9 } },
      ],
    };
    server.state.bindings = [fresh];
    server.state.writeFailure = { kind: "stale" };

    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
      expect(branchInput().value).toBe("release");
      expect(namedInput("note").value).toBe("theirs");
    });
    expect(
      screen.getByText("Couldn't save Triggers. Save again to retry."),
    ).toBeTruthy();
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      updatedAt: STAMP,
      triggers: [
        { kind: "push", parameters: { branch: "release", note: "kept" } },
        { kind: "push", parameters: { branch: "other", extra: "second" } },
        { kind: "future_kind", parameters: { depth: 3 } },
      ],
    });

    server.state.writeFailure = null;
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(2);
    });
    const second = only(server, "bindings.update")[1];
    const { paused: _paused, origin: _origin, ...expectedWrite } = fresh;
    expect(second.binding).toStrictEqual({
      ...expectedWrite,
      triggers: [
        { kind: "push", parameters: { branch: "release", note: "theirs" } },
        { kind: "future_kind", parameters: { depth: 9 } },
      ],
    });
    expect(Object.hasOwn(second.binding, "environmentId")).toBe(false);
  });

  it("does not write a row the reread no longer has", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "release" } });
    server.state.bindings = [];
    server.state.writeFailure = { kind: "stale" };

    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
    });
    expect(screen.queryByTestId("bot-trigger-remove-b1")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "branch" })).toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it("keeps the edit and reads nothing again when the write is unavailable", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "release" } });
    server.state.writeFailure = { kind: "unavailable" };

    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
      expect(saveButton().disabled).toBe(false);
    });
    expect(branchInput().value).toBe("release");
    expect(
      screen.getByText("Couldn't save Triggers. Save again to retry."),
    ).toBeTruthy();
    expect(only(server, "bindings.list")).toHaveLength(1);
  });
});

describe("Triggers reads that fail", () => {
  it("says the bindings read failed and loads on Retry", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      bindingsFailure: { kind: "unavailable" },
    });
    const user = userEvent.setup();
    mount(server, BASE);

    expect(await screen.findByText("Couldn't load Triggers.")).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "Event triggers" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("Linear")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(only(server, "options.list")).toHaveLength(0);

    server.state.bindingsFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("Linear")).toBeTruthy();
    expect(screen.queryByText("Couldn't load Triggers.")).toBeNull();
  });

  it("keeps a branch edit through an outage and sends it after Retry", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "release" } });
    server.state.bindingsFailure = { kind: "unavailable" };
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: bindingsKey(server),
      });
    });

    expect(await screen.findByText("Couldn't load Triggers.")).toBeTruthy();
    expect(screen.queryByText("Linear")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    server.state.bindingsFailure = null;
    await user.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(branchInput().value).toBe("release");
      expect(saveButton().disabled).toBe(false);
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(
      single(only(server, "bindings.update")).binding.triggers,
    ).toStrictEqual([{ kind: "push", parameters: { branch: "release" } }]);
  });

  it("keeps a branch edit while the bindings read is in flight", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const queryClient = mount(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "release" } });
    const gate = Promise.withResolvers<void>();
    server.state.listHold = gate.promise;
    act(() => {
      void queryClient.resetQueries({
        queryKey: bindingsKey(server),
      });
    });

    expect(await screen.findByTestId("bot-triggers-loading")).toBeTruthy();
    gate.resolve();

    await waitFor(() => {
      expect(branchInput().value).toBe("release");
      expect(saveButton().disabled).toBe(false);
    });
  });
});

describe("Triggers held across sign-in, disconnect, and undo", () => {
  it("drops an edit when the sign-in changes and does not send it", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    mount(server, BASE);
    await screen.findByTestId("bot-trigger-kind-b1-push");
    fireEvent.change(branchInput(), { target: { value: "topic" } });
    expect(saveButton().disabled).toBe(false);

    signIn("user-2");
    act(() => {
      server.client.notify();
    });

    await waitFor(() => {
      expect(branchInput().value).toBe("main");
    });
    expect(saveButton().disabled).toBe(true);
    expect(saveGateText()).toBe("open");
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("keeps a chosen scope blocking save until the bindings read settles", async () => {
    let release = (): void => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const server = createServer({});
    const user = userEvent.setup();
    const { queryClient, rerender } = renderTriggers(server, BASE);
    await scopeLoaded();
    openCombobox("Scope");
    chooseOption("Repo One");
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(saveButton().disabled).toBe(false);
    expect(saveGateText()).toBe("open");

    server.state.listHold = hold;
    act(() => {
      void queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(saveGateText()).toBe("blocked");
    });
    expect(
      screen.getByRole("combobox", { name: "Scope" }).textContent,
    ).toContain("Repo One");

    release();
    server.state.listHold = null;
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    expect(
      screen.getByRole("combobox", { name: "Scope" }).textContent,
    ).toContain("Repo One");

    server.state.bindingsFailure = { kind: "unavailable" };
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    expect(await screen.findByText("Couldn't load Triggers.")).toBeTruthy();
    expect(saveGateText()).toBe("blocked");

    server.state.bindingsFailure = null;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Scope" }).textContent,
      ).toContain("Repo One");
    });

    let resume = (): void => undefined;
    const paused = new Promise<void>((resolve) => {
      resume = resolve;
    });
    server.state.listHold = paused;
    act(() => {
      void queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(saveGateText()).toBe("blocked");
    });
    rerender({ ...BASE, services: [WEBHOOK] });
    await waitFor(() => {
      expect(screen.getByText("Webhook")).toBeTruthy();
    });
    expect(saveGateText()).toBe("blocked");
    rerender(BASE);
    resume();
    server.state.listHold = null;
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    expect(
      screen.getByRole("combobox", { name: "Scope" }).textContent,
    ).toContain("Repo One");
  });

  it("clears a held new draft once a settled read no longer shows its card", async () => {
    const server = createServer({});
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, BASE);
    await scopeLoaded();
    openCombobox("Scope");
    chooseOption("Repo One");
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(saveButton().disabled).toBe(false);

    rerender({ ...BASE, services: [WEBHOOK] });

    await screen.findByText("Webhook");
    await waitFor(() => {
      expect(saveGateText()).toBe("open");
    });

    rerender(BASE);
    await scopeLoaded();
    expect(saveButton().disabled).toBe(true);
    expect(
      screen.getByRole("combobox", { name: "Scope" }).textContent,
    ).not.toContain("Repo One");
  });

  it("disables a retained row when options say not connected and still saves the other provider", async () => {
    const server = createServer({ bindings: [MAIN_ONLY, JIRA_ROW] });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, {
      ...BASE,
      services: [LINEAR, JIRA],
    });
    const linearBranch = await screen.findByTestId(
      "bot-trigger-param-b1-push-branch",
    );
    const jiraBranch = await screen.findByTestId(
      "bot-trigger-param-j1-push-branch",
    );
    fireEvent.change(linearBranch, { target: { value: "topic" } });
    server.state.optionsClosed = ["L1"];
    await act(async () => {
      await invalidateOptions(queryClient, server);
    });

    await waitFor(() => {
      expect(
        controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
      ).toBe(true);
    });
    expect(branchValue("bot-trigger-param-b1-push-branch")).toBe("topic");
    expect(controlDisabled(screen.getByTestId("bot-trigger-remove-b1"))).toBe(
      true,
    );
    expect(screen.getByTestId("bot-trigger-connectors-linear")).toBeTruthy();
    expect(
      controlDisabled(screen.getByTestId("bot-trigger-kind-j1-push")),
    ).toBe(false);
    fireEvent.change(jiraBranch, { target: { value: "hotfix" } });
    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(single(only(server, "bindings.update")).binding).toMatchObject({
      id: "j1",
      installKey: "J1",
      triggers: [{ kind: "push", parameters: { branch: "hotfix" } }],
    });
    expect(branchValue("bot-trigger-param-b1-push-branch")).toBe("topic");

    server.state.optionsClosed = [];
    await act(async () => {
      await invalidateOptions(queryClient, server);
    });
    await waitFor(() => {
      expect(
        controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
      ).toBe(false);
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(2);
    });
    expect(only(server, "bindings.update")[1].binding).toMatchObject({
      id: "b1",
      installKey: "L1",
      triggers: [{ kind: "push", parameters: { branch: "topic" } }],
    });
    expect(only(server, "bindings.create")).toHaveLength(0);
    expect(only(server, "bindings.remove")).toHaveLength(0);
  });

  it("closes the provider when a later options page says not connected", async () => {
    const server = createServer({
      bindings: [MAIN_ONLY],
      optionsCursor: "next",
      closedOnCursor: ["linear"],
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await screen.findByTestId("bot-trigger-more-linear");
    fireEvent.change(branchInput(), { target: { value: "topic" } });
    await user.click(screen.getByTestId("bot-trigger-more-linear"));

    await waitFor(() => {
      expect(
        controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
      ).toBe(true);
    });
    expect(branchInput().disabled).toBe(true);
    expect(branchInput().value).toBe("topic");
    expect(controlDisabled(screen.getByTestId("bot-trigger-remove-b1"))).toBe(
      true,
    );
    expect(screen.getByTestId("bot-trigger-connectors-linear")).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);
    expect(only(server, "options.list").at(-1)?.query.cursor).toBe("next");

    server.state.closedOnCursor = [];
    await act(async () => {
      await invalidateOptions(queryClient, server);
    });
    await waitFor(() => {
      expect(
        controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
      ).toBe(false);
    });
    expect(branchInput().value).toBe("topic");
    expect(saveButton().disabled).toBe(false);
  });

  it("does not replay a parameter edit that was put back onto a newer row", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const { queryClient } = renderTriggers(server, BASE);
    await screen.findByTestId("bot-trigger-kind-b1-push");
    fireEvent.change(branchInput(), { target: { value: "topic" } });
    fireEvent.change(branchInput(), { target: { value: "main" } });
    expect(branchInput().value).toBe("main");
    expect(saveButton().disabled).toBe(true);

    server.state.bindings = [
      {
        ...MAIN_ONLY,
        updatedAt: LATER,
        triggers: [{ kind: "push", parameters: { branch: "dev" } }],
      },
    ];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });

    await waitFor(() => {
      expect(branchInput().value).toBe("dev");
    });
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("does not replay a toggle that was put back onto a newer row", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    const checkbox = await screen.findByTestId("bot-trigger-kind-b1-push");
    await user.click(checkbox);
    await user.click(checkbox);
    expect(isChecked(screen.getByTestId("bot-trigger-kind-b1-push"))).toBe(
      true,
    );
    expect(saveButton().disabled).toBe(true);

    server.state.bindings = [
      {
        ...MAIN_ONLY,
        updatedAt: LATER,
        triggers: [{ kind: "push", parameters: { branch: "dev" } }],
      },
    ];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });

    await waitFor(() => {
      expect(branchInput().value).toBe("dev");
    });
    expect(isChecked(screen.getByTestId("bot-trigger-kind-b1-push"))).toBe(
      true,
    );
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(0);
  });

  it("leaves triggers inactive when the dialog cannot edit", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    mount(server, {
      ...BASE,
      canEdit: false,
      expandAddByHand: false,
    });

    const service = await screen.findByTestId("bot-trigger-service-linear");
    expect(within(service).getByText("Push")).not.toBeNull();
    expect(
      controlDisabled(within(service).getByRole("button", { name: "Edit" })),
    ).toBe(true);
    expect(
      within(service).queryByRole("textbox", { name: "branch" }),
    ).toBeNull();
    expect(
      within(service).queryByRole("button", { name: "Remove" }),
    ).toBeNull();
    expect(saveButton().disabled).toBe(true);
    expect(saveGateText()).toBe("open");
    expect(only(server, "bindings.update")).toHaveLength(0);
  });
});

describe("Triggers scope labels", () => {
  it("shows an option whose label sanitizes to nothing as its key", async () => {
    const server = createServer({
      options: [{ key: "repo:2", label: "‮ \n\t" }],
    });
    mount(server, BASE);
    await scopeLoaded();

    openCombobox("Scope");

    expect(screen.getByRole("option", { name: "repo:2" })).toBeTruthy();
  });

  it("shows a stored scope the loaded page does not list by its key", async () => {
    const missing = { ...MAIN_ONLY, scopeKey: "repo:9" };
    const server = createServer({ bindings: [missing] });
    mount(server, BASE);
    await scopeLoaded();

    expect(screen.getByText("repo:9")).toBeTruthy();
    expect(branchInput().value).toBe("main");
  });

  it("shows a stored scope whose label sanitizes to nothing by its key", async () => {
    const server = createServer({
      bindings: [{ ...MAIN_ONLY, scopeKey: "repo:2" }],
      options: [{ key: "repo:2", label: "‮ \n\t" }],
    });
    mount(server, BASE);
    await scopeLoaded();

    expect(screen.getByText("repo:2")).toBeTruthy();
  });
});

function deferred(): { readonly promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("Triggers page, save, and conflict races", () => {
  it("ignores a stale later options page after the first page recovers", async () => {
    const first = deferred();
    const second = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      optionsCursor: "next",
      closedOnCursor: ["linear"],
      optionsHolds: [first.promise, second.promise],
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await screen.findByTestId("bot-trigger-more-linear");
    await user.click(screen.getByTestId("bot-trigger-more-linear"));
    await waitFor(() => {
      expect(only(server, "options.list")).toHaveLength(2);
    });

    server.state.closedOnCursor = [];
    await act(async () => {
      await invalidateOptions(queryClient, server);
    });
    await waitFor(() => {
      expect(
        controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
      ).toBe(false);
    });
    server.state.closedOnCursor = ["linear"];
    await user.click(screen.getByTestId("bot-trigger-more-linear"));
    expect(
      await screen.findByTestId("bot-trigger-more-spinner-linear"),
    ).toBeTruthy();

    first.resolve();
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
    ).toBe(false);
    expect(screen.queryByTestId("bot-trigger-connectors-linear")).toBeNull();
    expect(screen.getByTestId("bot-trigger-more-spinner-linear")).toBeTruthy();

    server.state.closedOnCursor = [];
    second.resolve();
    await waitFor(() => {
      expect(
        screen.queryByTestId("bot-trigger-more-spinner-linear"),
      ).toBeNull();
    });
    expect(
      controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
    ).toBe(false);
  });

  it("ignores a stale later options page after the client is replaced", async () => {
    const later = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      optionsCursor: "next",
      closedOnCursor: ["linear"],
      optionsHolds: [later.promise],
    });
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, BASE);
    await screen.findByTestId("bot-trigger-more-linear");
    await user.click(screen.getByTestId("bot-trigger-more-linear"));
    await waitFor(() => {
      expect(only(server, "options.list")).toHaveLength(2);
    });

    rerender({ ...BASE, client: server.anotherClient() });
    await screen.findByTestId("bot-trigger-kind-b1-push");
    later.resolve();
    await act(async () => {
      await Promise.resolve();
    });

    expect(
      controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
    ).toBe(false);
    expect(screen.queryByTestId("bot-trigger-connectors-linear")).toBeNull();
  });

  it("does not send a captured write once the bindings read is unsettled", async () => {
    const held = deferred();
    const server = createServer({ bindings: [MAIN_ONLY] });
    const queryClient = mount(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "release" } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(screen.getByTestId("triggers-capture-write"));

    server.state.listHold = held.promise;
    act(() => {
      void queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(saveGateText()).toBe("blocked");
    });
    fireEvent.click(screen.getByTestId("triggers-run-captured"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(only(server, "bindings.update")).toHaveLength(0);
    expect(only(server, "bindings.create")).toHaveLength(0);
    held.resolve();
    server.state.listHold = null;
    await waitFor(() => {
      expect(saveButton().disabled).toBe(false);
    });
    expect(branchInput().value).toBe("release");
    expect(
      screen.queryByText("Couldn't save Triggers. Save again to retry."),
    ).toBeNull();
  });

  it("stops before creating when a removal lands on an invalidated list with no fetch in flight", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
      removeHold: held.promise,
    });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await scopeLoaded();
    await user.click(screen.getByTestId("bot-trigger-remove-b1"));
    openCombobox("Scope");
    chooseOption("Repo One");
    await user.click(screen.getByRole("checkbox", { name: "Push" }));
    fireEvent.change(branchInput(), { target: { value: "replacement" } });
    await user.click(saveButton());
    await waitFor(() =>
      expect(only(server, "bindings.remove")).toHaveLength(1),
    );

    const queryKey = bindingsKey(server);
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey, refetchType: "none" });
    });
    expect(queryClient.getQueryState(queryKey)).toMatchObject({
      status: "success",
      isInvalidated: true,
      fetchStatus: "idle",
    });
    const reads = only(server, "bindings.list").length;
    held.resolve();
    await waitFor(() => {
      expect(only(server, "bindings.list").length).toBeGreaterThan(reads);
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    });
    expect(only(server, "bindings.create")).toHaveLength(0);
    expect(branchInput().value).toBe("replacement");
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.create")).toMatchObject([
        {
          binding: {
            triggers: [{ kind: "push", parameters: { branch: "replacement" } }],
          },
        },
      ]);
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    });
    expect(only(server, "bindings.remove")).toHaveLength(1);
  });

  it("does not send a later update after bindings leave the settled state", async () => {
    const removeHeld = deferred();
    const listHeld = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY, SECOND],
      descriptors: linearDescriptors(PUSH_DESCRIPTOR),
      removeHold: removeHeld.promise,
    });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await waitFor(() =>
      expect(only(server, "descriptors.list")).toHaveLength(1),
    );
    await screen.findByTestId("bot-trigger-param-b2-push-branch");
    await user.click(screen.getByTestId("bot-trigger-remove-b1"));
    fireEvent.change(screen.getByTestId("bot-trigger-param-b2-push-branch"), {
      target: { value: "topic" },
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.remove")).toHaveLength(1);
    });

    server.state.listHold = listHeld.promise;
    act(() => {
      void queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });
    await waitFor(() => {
      expect(only(server, "bindings.list").length).toBeGreaterThan(1);
    });
    removeHeld.resolve();
    server.state.removeHold = null;
    await act(async () => {
      await Promise.resolve();
    });

    expect(only(server, "bindings.update")).toHaveLength(0);
    expect(
      screen.queryByText("Couldn't save Triggers. Save again to retry."),
    ).toBeNull();
    listHeld.resolve();
    server.state.listHold = null;
    await waitFor(() => {
      expect(branchValue("bot-trigger-param-b2-push-branch")).toBe("topic");
    });
  });

  it("rereads a landed update when a read from before it was still in flight and the next edit stops", async () => {
    const write = deferred();
    const staleRead = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY, SECOND],
      writeHold: write.promise,
    });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await screen.findByTestId("bot-trigger-param-b2-push-branch");
    fireEvent.change(screen.getByTestId("bot-trigger-param-b1-push-branch"), {
      target: { value: "release" },
    });
    fireEvent.change(screen.getByTestId("bot-trigger-param-b2-push-branch"), {
      target: { value: "topic" },
    });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });

    const reads = only(server, "bindings.list").length;
    server.state.listAnswerHold = staleRead.promise;
    act(() => {
      void queryClient.refetchQueries({
        queryKey: bindingsKey(server),
        exact: true,
      });
    });
    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(reads + 1);
    });
    server.state.writeHold = null;
    write.resolve();
    await waitFor(() => {
      expect(server.state.bindings[0].triggers).toEqual([
        { kind: "push", parameters: { branch: "release" } },
      ]);
    });

    server.state.listAnswerHold = null;
    staleRead.resolve();
    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
      expect(queryClient.getQueryState(bindingsKey(server))?.fetchStatus).toBe(
        "idle",
      );
    });

    expect(cachedTriggers(queryClient, server)).toEqual([
      { kind: "push", parameters: { branch: "release" } },
    ]);
    expect(branchValue("bot-trigger-param-b1-push-branch")).toBe("release");
    expect(branchValue("bot-trigger-param-b2-push-branch")).toBe("topic");
    expect(only(server, "bindings.update")).toHaveLength(1);
  });

  it("forgets an edit once a settled conflict reload shows its row gone", async () => {
    const server = createServer({ bindings: [MAIN_ONLY] });
    const user = userEvent.setup();
    const queryClient = mount(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "release" } });
    server.state.bindings = [];
    server.state.writeFailure = { kind: "stale" };

    await user.click(saveButton());

    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(2);
      expect(screen.queryByRole("textbox", { name: "branch" })).toBeNull();
    });
    server.state.bindings = [MAIN_ONLY];
    server.state.writeFailure = null;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
    });

    await waitFor(() => {
      expect(branchInput().value).toBe("main");
    });
    expect(saveButton().disabled).toBe(true);
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(only(server, "bindings.create")).toHaveLength(0);
  });

  it.each([
    {
      name: "Linear disconnects",
      binding: MAIN_ONLY,
      connected: [LINEAR],
      remaining: [LINEAR_DISCONNECTED],
      remainingLabel: "Linear",
    },
    {
      name: "one GitHub account disconnects and the other remains connected",
      binding: GITHUB_ROW,
      connected: [GITHUB, GITHUB_G2],
      remaining: [GITHUB_G2],
      remainingLabel: "octo-org",
    },
  ])(
    "keeps the edit if $name during a conflict reload",
    async ({ binding, connected, remaining, remainingLabel }) => {
      const held = deferred();
      const server = createServer({ bindings: [binding] });
      const user = userEvent.setup();
      const { queryClient, rerender } = renderTriggers(server, {
        ...BASE,
        services: connected,
      });
      const branchId = `bot-trigger-param-${binding.id}-push-branch`;
      const branch = await screen.findByTestId(branchId);
      fireEvent.change(branch, { target: { value: "release" } });
      server.state.bindings = [];
      server.state.writeFailure = { kind: "stale" };
      server.state.listHold = held.promise;
      await user.click(saveButton());
      await waitFor(() => {
        expect(only(server, "bindings.list")).toHaveLength(2);
      });

      rerender({ ...BASE, services: remaining });
      held.resolve();
      server.state.listHold = null;
      await waitFor(() => {
        const state = queryClient.getQueryState(bindingsKey(server));
        expect(state?.fetchStatus).toBe("idle");
        expect(queryClient.getQueryData(bindingsKey(server))).toEqual({
          op: "bindings.list",
          bindings: [],
          supportsPause: true,
        });
        expect(screen.getByText(remainingLabel)).toBeTruthy();
        expect(screen.queryByTestId(branchId)).toBeNull();
      });

      server.state.bindings = [binding];
      server.state.writeFailure = null;
      rerender({ ...BASE, services: connected });
      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: bindingsKey(server) });
      });
      await waitFor(() => {
        expect(branchValue(branchId)).toBe("release");
      });
      expect(saveButton().disabled).toBe(false);
      expect(only(server, "bindings.update")).toHaveLength(1);
      expect(only(server, "bindings.create")).toHaveLength(0);
    },
  );

  it("does not mark the next sign-in when an earlier save fails late", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeHold: held.promise,
    });
    const user = userEvent.setup();
    mount(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "release" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });

    signIn("user-2");
    act(() => {
      server.client.notify();
    });
    server.state.writeFailure = { kind: "unavailable" };
    held.resolve();
    await waitFor(() => {
      expect(branchInput().value).toBe("main");
    });
    expect(
      screen.queryByText("Couldn't save Triggers. Save again to retry."),
    ).toBeNull();
    expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    expect(saveButton().disabled).toBe(true);
  });

  it("keeps a new edit when an older save retires after the same sign-in returns", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeHold: held.promise,
    });
    const user = userEvent.setup();
    const { rerender } = renderTriggers(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "old" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });

    rerender({ ...BASE, bot: BOT_B });
    await screen.findByTestId("bot-trigger-param-b1-push-branch");
    rerender(BASE);
    await waitFor(() => {
      expect(branchInput().value).toBe("main");
    });
    fireEvent.change(branchInput(), { target: { value: "fresh" } });
    expect(saveButton().disabled).toBe(false);

    held.resolve();
    server.state.writeHold = null;
    await act(async () => {
      await held.promise;
      await Promise.resolve();
    });

    expect(branchInput().value).toBe("fresh");
    expect(saveButton().disabled).toBe(false);
    expect(only(server, "bindings.update")).toHaveLength(1);
    expect(single(only(server, "bindings.update")).binding.triggers).toEqual([
      { kind: "push", parameters: { branch: "old" } },
    ]);
    expect(
      screen.queryByText("Couldn't save Triggers. Save again to retry."),
    ).toBeNull();

    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(2);
    });
    expect(only(server, "bindings.update")[1].binding.triggers).toEqual([
      { kind: "push", parameters: { branch: "fresh" } },
    ]);
  });

  it("keeps a newer bindings revision when an older post-commit response arrives", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeAnswerHold: held.promise,
    });
    const user = userEvent.setup();
    const { queryClient, rerender } = renderTriggers(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "old" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    expect(server.state.bindings[0].triggers).toEqual([
      { kind: "push", parameters: { branch: "old" } },
    ]);

    rerender({ ...BASE, bot: BOT_B });
    await screen.findByTestId("bot-trigger-param-b1-push-branch");
    rerender(BASE);
    await waitFor(() => {
      expect(branchInput().value).toBe("old");
    });
    fireEvent.change(branchInput(), { target: { value: "fresh" } });
    server.state.writeAnswerHold = null;
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(2);
      expect(branchInput().value).toBe("fresh");
      expect(cachedTriggers(queryClient, server)).toEqual([
        { kind: "push", parameters: { branch: "fresh" } },
      ]);
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    });

    held.resolve();
    await act(async () => {
      await held.promise;
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(cachedTriggers(queryClient, server)).toEqual([
      { kind: "push", parameters: { branch: "fresh" } },
    ]);
    expect(branchInput().value).toBe("fresh");
    expect(only(server, "bindings.update")).toHaveLength(2);
    expect(only(server, "bindings.update")[1].binding.triggers).toEqual([
      { kind: "push", parameters: { branch: "fresh" } },
    ]);
  });

  it("keeps a newer read from the same millisecond when an older post-commit response arrives", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    onTestFinished(() => {
      clock.mockRestore();
    });
    const held = deferred();
    const refresh = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeAnswerHold: held.promise,
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "old" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });

    const newer: ConnectorBindingWrite["triggers"] = [
      { kind: "push", parameters: { branch: "newer" } },
    ];
    server.state.bindings = server.state.bindings.map((row) => ({
      ...row,
      triggers: newer,
    }));
    await act(() =>
      queryClient.refetchQueries({
        queryKey: bindingsKey(server),
        exact: true,
      }),
    );
    expect(cachedTriggers(queryClient, server)).toEqual(newer);

    const reads = only(server, "bindings.list").length;
    server.state.listHold = refresh.promise;
    server.state.writeAnswerHold = null;
    held.resolve();
    await waitFor(() => {
      expect(only(server, "bindings.list").length).toBeGreaterThan(reads);
    });
    expect(cachedTriggers(queryClient, server)).toEqual(newer);

    server.state.listHold = null;
    refresh.resolve();
    await waitFor(() => {
      expect(screen.queryByTestId("bot-triggers-save-spinner")).toBeNull();
    });
    expect(cachedTriggers(queryClient, server)).toEqual(newer);
    expect(only(server, "bindings.update")).toHaveLength(1);
  });

  it("rereads a write the server took after its view moved on and a fresh read came back without it", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeHold: held.promise,
    });
    const user = userEvent.setup();
    const { queryClient, rerender } = renderTriggers(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "old" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });
    const main = [{ kind: "push", parameters: { branch: "main" } }];
    expect(server.state.bindings[0].triggers).toEqual(main);
    const sawCount = queryClient.getQueryState(
      bindingsKey(server),
    )?.dataUpdateCount;

    rerender({ ...BASE, bot: BOT_B });
    await screen.findByTestId("bot-trigger-param-b1-push-branch");
    rerender(BASE);
    await waitFor(() => {
      const state = queryClient.getQueryState(bindingsKey(server));
      expect(state?.dataUpdateCount).toBeGreaterThan(sawCount ?? 0);
      expect(state?.fetchStatus).toBe("idle");
    });
    expect(cachedTriggers(queryClient, server)).toEqual(main);

    server.state.writeHold = null;
    held.resolve();

    const old = [{ kind: "push", parameters: { branch: "old" } }];
    await waitFor(() => {
      expect(cachedTriggers(queryClient, server)).toEqual(old);
      expect(branchInput().value).toBe("old");
    });
    expect(server.state.bindings[0].triggers).toEqual(old);
    expect(only(server, "bindings.update")).toHaveLength(1);
  });

  it("keeps Save usable when another Triggers view mounts during a save", async () => {
    const held = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      writeAnswerHold: held.promise,
    });
    const user = userEvent.setup();
    const { queryClient } = renderTriggers(server, BASE);
    await scopeLoaded();
    fireEvent.change(branchInput(), { target: { value: "old" } });
    await user.click(saveButton());
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(1);
    });

    render(triggerTree(queryClient, server, BASE));
    await waitFor(() => {
      expect(screen.getAllByRole("combobox", { name: "Scope" })).toHaveLength(
        2,
      );
    });
    server.state.writeAnswerHold = null;
    held.resolve();

    await waitFor(() => {
      expect(screen.queryAllByTestId("bot-triggers-save-spinner")).toHaveLength(
        0,
      );
      expect(cachedTriggers(queryClient, server)).toEqual([
        { kind: "push", parameters: { branch: "old" } },
      ]);
    });
    const [first] = screen.getAllByRole("textbox", { name: "branch" });
    fireEvent.change(first, { target: { value: "again" } });
    const [firstSave] = screen.getAllByRole("button", { name: "Save" });
    await waitFor(() => {
      expect(firstSave).toHaveProperty("disabled", false);
    });
    await user.click(firstSave);
    await waitFor(() => {
      expect(only(server, "bindings.update")).toHaveLength(2);
    });
    expect(only(server, "bindings.update")[1].binding.triggers).toEqual([
      { kind: "push", parameters: { branch: "again" } },
    ]);
  });

  it("retires a held options page when the scope returns to a cached first page", async () => {
    const later = deferred();
    const server = createServer({
      bindings: [MAIN_ONLY],
      optionsCursor: "next",
      closedOnCursor: ["linear"],
      optionsHolds: [later.promise],
    });
    const user = userEvent.setup();
    mount(server, {
      ...BASE,
      services: [
        {
          ...LINEAR,
          descriptor: { ...PUSH_DESCRIPTOR, scopeKinds: ["repo", "org"] },
        },
      ],
    });
    await screen.findByTestId("bot-trigger-more-linear");
    await user.click(screen.getByTestId("bot-trigger-more-linear"));
    await waitFor(() => {
      expect(only(server, "options.list")).toHaveLength(2);
    });

    openCombobox("Scope kind");
    chooseOption("org");
    await waitFor(() => {
      expect(
        only(server, "options.list").some(
          (request) => request.query.scopeKind === "org",
        ),
      ).toBe(true);
    });
    openCombobox("Scope kind");
    chooseOption("repo");
    await waitFor(() => {
      expect(
        screen.getByRole("combobox", { name: "Scope kind" }).textContent,
      ).toContain("repo");
    });

    later.resolve();
    await act(async () => {
      await later.promise;
      await Promise.resolve();
    });

    expect(
      controlDisabled(screen.getByTestId("bot-trigger-kind-b1-push")),
    ).toBe(false);
    expect(screen.queryByTestId("bot-trigger-connectors-linear")).toBeNull();
    expect(branchInput().disabled).toBe(false);
  });
});

describe("Triggers webhook", () => {
  it.each(["replacement", "removal"] as const)(
    "keeps Copy Key on first advertisement and retires it on descriptor %s",
    async (change) => {
      const server = createServer({});
      const { rerender } = renderTriggers(server, {
        ...BASE,
        services: [WEBHOOK],
      });
      await userEvent.click(await screen.findByTestId("bot-webhook-create"));
      await screen.findByRole("button", { name: "Copy Key" });

      const installed = {
        ...WEBHOOK,
        connected: true,
        installKey: WEBHOOK_INSTALL,
      };
      rerender({ ...BASE, services: [installed] });
      expect(screen.queryByRole("button", { name: "Copy Key" })).not.toBeNull();

      // Descriptors can move before the address read catches up.
      const next =
        change === "removal"
          ? WEBHOOK
          : { ...installed, installKey: "replacement" };
      rerender({ ...BASE, services: [next] });
      expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
      rerender({ ...BASE, services: [installed] });
      expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
    },
  );

  it.each(["bot", "viewer", "session", "removal"] as const)(
    "releases Save while waiting for the first advertisement on %s change",
    async (change) => {
      const server = createServer({});
      const options = {
        ...BASE,
        services: [{ ...WEBHOOK, connected: true, installKey: "previous" }],
      };
      const { queryClient, rerender } = renderTriggers(server, options);
      await userEvent.click(await screen.findByTestId("bot-webhook-create"));
      await screen.findByRole("button", { name: "Copy URL" });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(saveGateText()).toBe("blocked");
      expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();

      if (change === "bot") rerender({ ...options, bot: BOT_B });
      if (change === "viewer") signIn("user-2");
      if (change === "session") {
        act(() => {
          moveIdentity(null);
          moveIdentity("user-1");
          server.client.notify();
        });
      }
      if (change === "removal") {
        await userEvent.click(screen.getByTestId("bot-webhook-remove"));
        await screen.findByTestId("bot-webhook-create");
      }
      await waitFor(() => expect(saveGateText()).toBe("open"));
      expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
    },
  );

  it("resets URL copy feedback when the address changes to another install", async () => {
    const user = userEvent.setup();
    const server = createServer({
      webhook: { installKey: WEBHOOK_INSTALL, url: WEBHOOK_URL },
    });
    const queryClient = mount(server, { ...BASE, services: [WEBHOOK] });
    const copy = await screen.findByRole("button", { name: "Copy URL" });
    await user.click(copy);
    await waitFor(() => expect(copy.textContent).toBe("Copied"));

    const url = "https://events.example.test/webhooks/replacement";
    server.state.webhook = { installKey: "replacement", url };
    await act(async () => {
      await queryClient.invalidateQueries({
        queryKey: botConnectorQueryKeys.webhook(readScope(server.client), BOT),
      });
    });
    await screen.findByText(url);
    const replacement = screen.getByRole("button", { name: "Copy URL" });
    expect(replacement.textContent).toBe("Copy");
  });

  it("does not restore the key when a stale address follows a read with no webhook", async () => {
    const server = createServer({});
    const queryClient = mount(server, { ...BASE, services: [WEBHOOK] });
    await userEvent.click(await screen.findByTestId("bot-webhook-create"));
    await screen.findByRole("button", { name: "Copy Key" });
    const address = server.state.webhook;
    const queryKey = botConnectorQueryKeys.webhook(
      readScope(server.client),
      BOT,
    );

    server.state.webhook = null;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey });
    });
    await screen.findByTestId("bot-webhook-create");
    server.state.webhook = address;
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey });
    });
    await screen.findByRole("button", { name: "Copy URL" });
    expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
  });

  it.each(["bot", "viewer", "client", "session"] as const)(
    "drops the issued view when the %s changes even with cached reads for the same install",
    async (change) => {
      const server = createServer({});
      const options = { ...BASE, services: [WEBHOOK] };
      const { queryClient, rerender } = renderTriggers(server, options);
      await userEvent.click(await screen.findByTestId("bot-webhook-create"));
      await screen.findByRole("button", { name: "Copy Key" });

      // With a warm destination the card never unmounts for a loading screen.
      const bot = change === "bot" ? BOT_B : BOT;
      const client =
        change === "client" ? server.anotherClient() : server.client;
      act(() => {
        if (change === "viewer") signIn("user-2");
        if (change === "session") {
          moveIdentity(null);
          moveIdentity("user-1");
          client.notify();
        }
        const scope = readScope(client);
        queryClient.setQueryData(botConnectorQueryKeys.bindings(scope, bot), {
          op: "bindings.list",
          bindings: [],
          supportsPause: true,
        });
        queryClient.setQueryData(
          botConnectorQueryKeys.webhook(scope, bot),
          server.state.webhook,
        );
        rerender({ ...options, bot, client });
      });
      expect(screen.getByRole("button", { name: "Copy URL" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Copy Key" })).toBeNull();
    },
  );

  it("creates the bot's webhook, shows its URL and the key only as created, and removes it", async () => {
    const writeText = vi.fn((_value: string) => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    onTestFinished(() => {
      Reflect.deleteProperty(navigator, "clipboard");
    });
    const server = createServer({});
    mount(server, { ...BASE, services: [WEBHOOK] });

    await userEvent.click(await screen.findByTestId("bot-webhook-create"));

    expect(only(server, "webhook.create")).toEqual([
      { op: "webhook.create", bot: BOT },
    ]);
    expect((await screen.findByTestId("bot-webhook-url")).textContent).toBe(
      WEBHOOK_URL,
    );
    expect(screen.getByTestId("bot-webhook-key").textContent).toBe(WEBHOOK_KEY);
    await userEvent.click(screen.getByRole("button", { name: "Copy Key" }));
    expect(writeText).toHaveBeenCalledWith(WEBHOOK_KEY);

    cleanup();
    mount(server, { ...BASE, services: [WEBHOOK] });
    expect((await screen.findByTestId("bot-webhook-url")).textContent).toBe(
      WEBHOOK_URL,
    );
    expect(screen.queryByTestId("bot-webhook-key")).toBeNull();

    await userEvent.click(screen.getByTestId("bot-webhook-remove"));

    expect(only(server, "webhook.remove")).toEqual([
      { op: "webhook.remove", bot: BOT },
    ]);
    await screen.findByTestId("bot-webhook-create");
    expect(screen.queryByTestId("bot-webhook-url")).toBeNull();
  });
});
