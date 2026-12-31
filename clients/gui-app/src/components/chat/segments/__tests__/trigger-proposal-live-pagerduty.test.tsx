import "../../../../../__tests__/test-browser-apis";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { withTriggerTask } from "./trigger-task-fixture";
import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import {
  CONNECTOR_SET_UP_ACTION,
  type ConnectorBindingDetails,
  type ConnectorProposalDecision,
  type ConnectorStandingRow,
} from "@traycer/protocol/environment/connector-bot-settings";
import { eventsAfterReplacing } from "@traycer/protocol/environment/connector-trigger-replacement";
import type { TriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { mentionsAnswer } from "@/components/chat/segments/__tests__/connector-right-fixture";
import { TriggerProposalLive } from "@/components/chat/segments/trigger-proposal-live";
import { TriggerProposalProvider } from "@/components/chat/segments/trigger-proposal-provider";
import { CourierConnectorLine } from "@/components/courier/courier-connector-line";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import {
  BOT,
  createServer,
  endTriggersTest,
  LATER,
  only,
  single,
  startTriggersTest,
  STAMP,
  stored,
  type Server,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { PAGERDUTY_DESCRIPTOR } from "@/components/task-bots/bot-triggers/__tests__/pagerduty-proposal-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { computer } from "@/hooks/chats/__tests__/chat-move-hosts-fixture";
import { HostDirectoryReadingContext } from "@/hooks/host/use-host-directory-reading";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

const host = vi.hoisted(() => ({ client: { clientId: "host-client" } }));

vi.mock("@/hooks/factory-dashboard/use-task-agent-name", () => ({
  useTaskAgentName: (id: string | null) =>
    id === "triage-agent" ? "Triage" : null,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => host.client,
}));
vi.mock("@/hooks/environment/use-host-own-environment", () => ({
  useHostOwnEnvironment: () => ({
    environmentId: "environment-1",
    resolved: true,
    failed: false,
    local: false,
    retry: () => undefined,
  }),
}));
vi.mock(
  "@/hooks/environment/use-environment-cloud",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/environment/use-environment-cloud")
    >()),
    useEnvironmentCloud: () => null,
  }),
);
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
  useHostMethodSchemaVersion: () => ({ major: 1, minor: 2 }),
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostMutation: () => ({
    isError: false,
    data: undefined,
    mutateAsync: () => Promise.resolve(),
  }),
}));

const BLOCK_ID = "proposal-block-1";
const WORDS = "All services · Incident triggered · High and low urgency";
const PAGERDUTY_STANDING_LABEL =
  "Allow this bot to add and change alerts for this PagerDuty account";
const WATCHING = "Watching all PagerDuty services. New incidents appear here.";
const HOST_SENTENCE =
  "I only answer while Old Mac is on. Incidents wait until it’s back.";

const PROPOSAL: TriggerProposalStamp = {
  catalogueId: "pagerduty",
  scopeKey: "all",
  scopeLabel: "All services",
  eventKind: "incident.triggered",
  filters: {},
  reason: "Look at new incidents.",
  installSnapshot: { state: "connected", installKeys: ["PD1"] },
  dismissed: false,
};

interface Setup {
  readonly decision: ConnectorProposalDecision;
  /** What the bot may do without asking; `null` where that can't be read. */
  readonly standing: readonly ConnectorStandingRow[] | null;
  /** Last week by urgency; "never" leaves the read unanswered. */
  readonly byLevel: Readonly<Record<string, number>> | null | "never";
  readonly bindings: ConnectorBindingDetails[];
  readonly places: readonly { readonly key: string; readonly label: string }[];
  /** Whether the card's read of the triggers gets an answer now. */
  readonly readable: () => boolean;
  /** The connector right; "never" leaves the read of it unanswered. */
  readonly mayChange: boolean | "never";
}

const UNSEEN: Setup = {
  decision: { state: "unseen" },
  standing: [],
  byLevel: null,
  bindings: [],
  places: [{ key: "service:P1", label: "Checkout" }],
  readable: () => true,
  mayChange: true,
};

function allowedToSetUp(installKey: string | undefined): ConnectorStandingRow {
  return {
    provider: "pagerduty",
    action: CONNECTOR_SET_UP_ACTION,
    installKey,
    label: "Set up in PagerDuty",
    allowedBy: "user-1",
  };
}

function rightAnswer(
  mayChange: Setup["mayChange"],
): Promise<BotConnectorSettingsResult> {
  return mayChange === "never"
    ? new Promise(() => undefined)
    : Promise.resolve(mentionsAnswer(mayChange));
}

function standingAnswer(
  standing: Setup["standing"],
): Promise<BotConnectorSettingsResult> | null {
  return standing === null
    ? null
    : Promise.resolve({
        kind: "ok",
        answer: { op: "standing.list", standing: [...standing] },
      });
}

/** The triggers server, which also answers what a proposal's card asks. */
function pagerdutyServer(setup: Setup): Server {
  let decision = setup.decision;
  const ok = (
    answer: Extract<BotConnectorSettingsResult, { kind: "ok" }>["answer"],
  ): Promise<BotConnectorSettingsResult> =>
    Promise.resolve({ kind: "ok", answer });
  const server: Server = createServer({
    descriptors: { providers: [PAGERDUTY_DESCRIPTOR] },
    bindings: setup.bindings,
    options: [...setup.places],
    intercept: (request) => {
      switch (request.op) {
        case "bindings.list":
          if (!("proposalRef" in request.bot)) return null;
          if (!setup.readable())
            return Promise.resolve({ kind: "unavailable" });
          return ok({
            op: "bindings.list",
            bindings: [...server.state.bindings],
            supportsPause: true,
            proposalDecision: decision,
          });
        case "bindings.allow": {
          const { write } = request;
          const old = server.state.bindings.find(
            ({ id }) => id === write.replaces?.bindingId,
          );
          if (old?.updatedAt !== write.replaces?.updatedAt)
            return Promise.resolve({ kind: "stale" });
          const triggers = [
            { kind: write.eventKind, parameters: write.filters },
          ];
          const binding = {
            ...stored({
              id: old?.id ?? "pd-1",
              provider: "pagerduty",
              installKey: write.installKey,
              scopeKey: write.scopeKey,
              triggers:
                old === undefined
                  ? triggers
                  : eventsAfterReplacing(old, {
                      provider: "pagerduty",
                      triggers,
                    }),
            }),
            origin: "chat" as const,
            originRef: BLOCK_ID,
          };
          server.state.bindings = [binding];
          decision = {
            state: "bound",
            bindingId: binding.id,
            createdAt: binding.createdAt,
          };
          return ok({ op: "bindings.allow", binding, alreadyAdded: false });
        }
        case "standing.list":
          return standingAnswer(setup.standing);
        case "counts.list":
          if (setup.byLevel === "never") return new Promise(() => undefined);
          return ok({
            op: "counts.list",
            counts: request.query.scopeKeys.map((scopeKey) => ({
              scopeKey,
              week: null,
              byLevel: setup.byLevel === "never" ? null : setup.byLevel,
              open: null,
            })),
          });
        case "mentions.list":
          return rightAnswer(setup.mayChange);
        case "standing.allow":
          return ok({
            op: "standing.allow",
            row: allowedToSetUp(request.write.installKey),
          });
        default:
          return null;
      }
    },
  });
  return server;
}

function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        queryKeyHashFn: hashAppQueryKey,
        retry: false,
        // The app's own: a card drawn within it doesn't read the list again.
        staleTime: 60 * 1000,
      },
      mutations: { retry: false },
    },
  });
}

function mount(
  server: Server,
  proposal: TriggerProposalStamp,
  canEdit: boolean,
): QueryClient {
  const queryClient = newQueryClient();
  drawIn(
    server,
    queryClient,
    canEdit,
    <TriggerProposalLive blockId={BLOCK_ID} proposal={proposal} />,
  );
  return queryClient;
}

/** Draws `cards` in the bot's chat, over the reads `queryClient` has. */
function drawIn(
  server: Server,
  queryClient: QueryClient,
  canEdit: boolean,
  cards: ReactNode,
): void {
  render(
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={server.client}>
        <HostDirectoryReadingContext
          value={{ entries: [computer("host-1", "Old Mac")], loading: false }}
        >
          <TriggerProposalProvider
            bot={BOT}
            hostId="host-1"
            canEdit={canEdit}
            canWrite={canEdit}
            canDismissConnect={canEdit}
          >
            {cards}
          </TriggerProposalProvider>
        </HostDirectoryReadingContext>
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>,
    { wrapper: withTriggerTask(BOT) },
  );
}

function button(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

function buttons(): (string | null)[] {
  return screen.queryAllByRole("button").map((item) => item.textContent);
}

/** The buttons that have a place, seen or not. */
function places(): (string | null)[] {
  return screen
    .queryAllByRole("button", { hidden: true })
    .map((item) => item.textContent);
}

/** An answer once it can be pressed: until then it waits in its place. */
function pressable(name: string): Promise<HTMLButtonElement> {
  return waitFor(() => {
    const found = screen.getByRole<HTMLButtonElement>("button", { name });
    expect(found.disabled).toBe(false);
    return found;
  });
}

/** The card's reads have answered once it stops saying it is checking. */
async function read(): Promise<void> {
  await waitFor(() => expect(screen.queryByText("Checking…")).toBeNull());
}

beforeEach(startTriggersTest);
afterEach(() => {
  closeBotSettings();
  endTriggersTest();
  coolAllEpics();
});

describe("a proposed PagerDuty trigger", () => {
  it("resolves service names on a dismissed thread proposal through its parent bot", async () => {
    const server = createServer({
      descriptors: { providers: [PAGERDUTY_DESCRIPTOR] },
      options: [...UNSEEN.places],
      intercept: (request) =>
        request.op === "options.list" &&
        request.query.botChatId !== BOT.botChatId
          ? Promise.resolve({ kind: "unavailable" })
          : null,
    });
    drawIn(
      server,
      newQueryClient(),
      false,
      <TriggerProposalProvider
        bot={{ ...BOT, botChatId: "thread-chat" }}
        threadBot={{ key: BOT, hostId: "host-1" }}
        hostId="host-1"
        canEdit={false}
        canWrite={false}
        canDismissConnect={false}
      >
        <TriggerProposalLive
          blockId={BLOCK_ID}
          proposal={{
            ...PROPOSAL,
            dismissed: true,
            filters: { serviceIds: ["P1"] },
          }}
        />
      </TriggerProposalProvider>,
    );
    await screen.findByText(
      "Checkout · Incident triggered · High and low urgency",
    );
  });

  it("leaves reconnect directions off a disconnected trigger", async () => {
    mount(
      pagerdutyServer({ ...UNSEEN, decision: { state: "disconnected" } }),
      PROPOSAL,
      true,
    );
    await screen.findByText("Not connected");
  });

  it("offers no connection on a saved card after disconnection", async () => {
    const server = pagerdutyServer(UNSEEN);
    server.state.descriptors = {
      providers: [{ ...PAGERDUTY_DESCRIPTOR, installs: [] }],
    };
    mount(server, PROPOSAL, true);
    await screen.findByText("Unavailable");
    expect(buttons()).not.toContain("Connect");
  });

  it("reads as a row with words, with Not now, Edit and Allow", async () => {
    mount(pagerdutyServer(UNSEEN), PROPOSAL, true);

    await pressable("Allow");

    expect(buttons()).toEqual(["Not now", "Edit", "Allow"]);
    screen.getByText(WORDS);
    // Find reads the heading and nothing else of the row.
    expect(
      document.querySelector(`[data-chat-find-unit="proposal:${BLOCK_ID}"]`)
        ?.textContent,
    ).toBe("PagerDuty");
  });

  it("says how many incidents the last week had", async () => {
    mount(
      pagerdutyServer({ ...UNSEEN, byLevel: { high: 4, low: 27 } }),
      PROPOSAL,
      true,
    );

    await screen.findByText("Last 7 days: 31 incidents, 4 high");
  });

  it("leaves the count out where PagerDuty can't count", async () => {
    const server = pagerdutyServer(UNSEEN);
    const queryClient = mount(server, PROPOSAL, true);

    await pressable("Allow");
    await waitFor(() => {
      expect(only(server, "counts.list")).toHaveLength(1);
      expect(queryClient.isFetching()).toBe(0);
    });

    expect(screen.queryByText(/Last 7 days/)).toBeNull();
  });

  it("saves the account standing permission and becomes the running trigger while the count never comes", async () => {
    const server = pagerdutyServer({ ...UNSEEN, byLevel: "never" });
    mount(server, { ...PROPOSAL, heldBecause: "allow" }, true);
    const always = await pressable(PAGERDUTY_STANDING_LABEL);
    await waitFor(() => expect(only(server, "counts.list")).toHaveLength(1));

    fireEvent.click(always);

    await pressable("Pause");
    await waitFor(() => expect(only(server, "standing.allow")).toHaveLength(1));
  });

  it("is the running trigger with its present words once a person edited it", async () => {
    const edited = stored({
      id: "pd-1",
      provider: "pagerduty",
      installKey: "PD1",
      scopeKey: "all",
      triggers: [
        { kind: "incident.resolved", parameters: { urgencies: ["low"] } },
      ],
    });
    mount(
      pagerdutyServer({
        ...UNSEEN,
        decision: {
          state: "removed",
          edited: { bindingId: edited.id, createdAt: edited.createdAt },
        },
        bindings: [edited],
      }),
      PROPOSAL,
      true,
    );

    await pressable("Pause");

    screen.getByText(
      "Watching all PagerDuty services. Incident updates appear here.",
    );
    expect(buttons()).toEqual(["Edit", "Pause"]);
  });

  it("has Retry at the row's end, where no answer comes after it", async () => {
    let readable = false;
    mount(
      pagerdutyServer({ ...UNSEEN, readable: () => readable }),
      PROPOSAL,
      true,
    );

    const retry = await pressable("Retry");
    expect(buttons()).toEqual(["Retry"]);
    expect(
      retry.closest("[data-find-skip]")?.previousElementSibling?.textContent,
    ).toBe(`PagerDuty${WORDS}`);

    readable = true;
    fireEvent.click(retry);
    await pressable("Allow");
    expect(buttons()).toEqual(["Not now", "Edit", "Allow"]);
  });

  it("offers neither Edit nor Allow without the connector right, and says who can", async () => {
    mount(
      pagerdutyServer({ ...UNSEEN, mayChange: false }),
      { ...PROPOSAL, heldBecause: "allow" },
      true,
    );

    await screen.findByText("Ask a team admin to change the triggers.");

    screen.getByText(WORDS);
    expect(buttons()).toEqual(["Not now"]);
    // So "Not now" stands where it stood while the right was read.
    expect(places()).toEqual([
      "Not now",
      "Edit",
      PAGERDUTY_STANDING_LABEL,
      "Allow",
    ]);
  });

  it("has every answer in its place from the start, those that add not to press until the right is read", async () => {
    const server = pagerdutyServer({ ...UNSEEN, mayChange: "never" });
    const queryClient = mount(
      server,
      { ...PROPOSAL, heldBecause: "allow" },
      true,
    );

    await waitFor(() => {
      expect(only(server, "mentions.list")).toHaveLength(1);
      expect(queryClient.isFetching()).toBe(1);
    });

    expect(buttons()).toEqual([
      "Not now",
      "Edit",
      PAGERDUTY_STANDING_LABEL,
      "Allow",
    ]);
    expect(button("Not now")).toHaveProperty("disabled", false);
    for (const name of ["Edit", PAGERDUTY_STANDING_LABEL, "Allow"])
      expect(button(name)).toHaveProperty("disabled", true);
  });

  it.each([
    { right: "can't change it", mayChange: false, drawn: [] },
    {
      right: "may not have the right, while that is read",
      mayChange: "never",
      drawn: ["Edit", "Pause"],
    },
  ] as const)(
    "is the running trigger with nothing to press for someone who $right",
    async ({ mayChange, drawn }) => {
      const running = stored({
        id: "pd-1",
        provider: "pagerduty",
        installKey: "PD1",
        scopeKey: "all",
        triggers: [{ kind: "incident.triggered", parameters: {} }],
      });
      const server = pagerdutyServer({
        ...UNSEEN,
        decision: {
          state: "bound",
          bindingId: running.id,
          createdAt: running.createdAt,
        },
        bindings: [running],
        mayChange,
      });
      const queryClient = mount(server, PROPOSAL, true);

      await screen.findByText(WATCHING);
      await waitFor(() => {
        expect(only(server, "mentions.list")).toHaveLength(1);
        expect(queryClient.isFetching()).toBe(mayChange === "never" ? 1 : 0);
      });

      expect(buttons()).toEqual(drawn);
      for (const name of drawn)
        expect(button(name)).toHaveProperty("disabled", true);
    },
  );

  function activeProposal(): Server {
    const active = {
      ...stored({
        id: "pd-1",
        provider: "pagerduty",
        installKey: "PD1",
        scopeKey: "all",
        triggers: [{ kind: "incident.triggered", parameters: {} }],
      }),
      origin: "chat" as const,
      originRef: BLOCK_ID,
    };
    return pagerdutyServer({
      ...UNSEEN,
      decision: {
        state: "bound",
        bindingId: active.id,
        createdAt: active.createdAt,
      },
      bindings: [active],
    });
  }

  it("keeps the original words when a reread confirms removal after the proposal read", async () => {
    const server = activeProposal();
    const answer = server.state.intercept;
    server.state.intercept = (request) => {
      if (request.op === "bindings.list" && !("proposalRef" in request.bot)) {
        server.state.bindings = [];
      }
      return answer?.(request) ?? null;
    };
    const client = mount(server, PROPOSAL, true);
    await waitFor(() => {
      expect(only(server, "bindings.list")).toHaveLength(3);
      expect(client.isFetching()).toBe(0);
      expect(buttons()).toEqual([]);
    });
    screen.getByText(WORDS);
    expect(screen.queryByText(WATCHING)).toBeNull();
  });

  it("reopens a same-origin trigger from a cached active binding after it was paused", async () => {
    const server = activeProposal();
    const active = single(server.state.bindings);
    const queryClient = newQueryClient();

    drawIn(
      server,
      queryClient,
      true,
      <TriggerProposalLive blockId={BLOCK_ID} proposal={PROPOSAL} />,
    );
    await screen.findByText(WATCHING);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    server.state.bindings = [{ ...active, paused: true, updatedAt: LATER }];
    cleanup();
    drawIn(
      server,
      queryClient,
      true,
      <TriggerProposalLive blockId={BLOCK_ID} proposal={PROPOSAL} />,
    );

    await screen.findByText("Paused");
    await pressable("Resume");
    expect(buttons()).toEqual(["Resume"]);
    expect(screen.queryByText(WATCHING)).toBeNull();
  });

  it("stays as the running trigger after Allow, and pauses and resumes it", async () => {
    const server = pagerdutyServer(UNSEEN);
    mount(server, PROPOSAL, true);

    fireEvent.click(await pressable("Allow"));

    await pressable("Pause");
    expect(single(only(server, "bindings.allow")).write).toEqual({
      ...BOT,
      proposalRef: BLOCK_ID,
      installKey: "PD1",
      installSnapshot: PROPOSAL.installSnapshot,
      catalogueId: "pagerduty",
      scopeKey: "all",
      eventKind: "incident.triggered",
      filters: {},
      to: undefined,
    });
    expect(buttons()).toEqual(["Edit", "Pause"]);
    screen.getByText("PagerDuty");
    screen.getByText(WATCHING);
    expect(screen.queryByText(HOST_SENTENCE)).toBeNull();

    fireEvent.click(button("Edit"));
    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      botChatId: BOT.botChatId,
      botOwnerKey: BOT.botOwnerKey,
      initialTab: "triggers",
      triggersOn: { kind: "trigger", bindingId: "pd-1" },
    });

    fireEvent.click(button("Pause"));
    await pressable("Resume");
    screen.getByText("Paused");
    screen.getByText(WORDS);
    expect(screen.queryByText(WATCHING)).toBeNull();
    expect(buttons()).toEqual(["Resume"]);
    expect(screen.queryByText(HOST_SENTENCE)).toBeNull();
    expect(single(only(server, "bindings.state")).write).toEqual({
      ...BOT,
      bindingId: "pd-1",
      paused: true,
      updatedAt: STAMP,
    });

    fireEvent.click(button("Resume"));
    await pressable("Pause");
    expect(screen.queryByText("Paused")).toBeNull();
    screen.getByText(WATCHING);
    expect(
      only(server, "bindings.state").map(({ write }) => write.paused),
    ).toEqual([true, false]);
  });

  it.each<{
    name: string;
    scopeKey: string;
    parameters: ConnectorBindingDetails["triggers"][number]["parameters"];
    places: Setup["places"];
    receiverChatId: string | undefined;
    line: string;
  }>([
    {
      name: "a service named by the scope",
      scopeKey: "service:P1",
      parameters: { priorityIds: ["P100"] },
      places: UNSEEN.places,
      receiverChatId: undefined,
      line: "Watching Checkout. New incidents appear here.",
    },
    {
      name: "more than three services",
      scopeKey: "all",
      parameters: { serviceIds: ["P1", "P2", "P3", "P4", "P5"] },
      places: [],
      receiverChatId: undefined,
      line: "Watching 5 PagerDuty services. New incidents appear here.",
    },
    {
      name: "an unnamed service",
      scopeKey: "all",
      parameters: { serviceIds: ["P9"] },
      places: [],
      receiverChatId: undefined,
      line: "Watching 1 PagerDuty service. New incidents appear here.",
    },
    {
      name: "two unnamed services",
      scopeKey: "all",
      parameters: { serviceIds: ["P9", "P10"] },
      places: [],
      receiverChatId: undefined,
      line: "Watching 2 PagerDuty services. New incidents appear here.",
    },
    {
      name: "three named services",
      scopeKey: "all",
      parameters: { serviceIds: ["P1", "P2", "P3"] },
      places: [
        { key: "service:P1", label: "Checkout" },
        { key: "service:P2", label: "Search" },
        { key: "service:P3", label: "Payments" },
      ],
      receiverChatId: undefined,
      line: "Watching Checkout, Search and Payments. New incidents appear here.",
    },
    {
      name: "two services sent to a named agent",
      scopeKey: "all",
      parameters: { serviceIds: ["P1", "P2"] },
      places: [...UNSEEN.places, { key: "service:P2", label: "Search" }],
      receiverChatId: "triage-agent",
      line: "Watching Checkout and Search. New incidents go to Triage.",
    },
    {
      name: "an unknown receiving agent",
      scopeKey: "all",
      parameters: {},
      places: [],
      receiverChatId: "unknown-agent-id",
      line: "Watching all PagerDuty services. New incidents go to another agent.",
    },
  ])(
    "shows the live one-line summary for $name without history reads",
    async ({ scopeKey, parameters, places, receiverChatId, line }) => {
      const binding = {
        ...stored({
          id: "pd-1",
          provider: "pagerduty",
          installKey: "PD1",
          scopeKey,
          triggers: [{ kind: "incident.triggered", parameters }],
        }),
        origin: "chat" as const,
        originRef: BLOCK_ID,
        receiverChatId,
      };
      const server = pagerdutyServer({
        ...UNSEEN,
        decision: {
          state: "bound",
          bindingId: binding.id,
          createdAt: binding.createdAt,
        },
        bindings: [binding],
        places,
      });
      const client = mount(server, PROPOSAL, true);

      await pressable("Pause");
      await waitFor(() => expect(client.isFetching()).toBe(0));
      await screen.findByText(line);

      expect(buttons()).toEqual(["Edit", "Pause"]);
      expect(screen.queryByText(HOST_SENTENCE)).toBeNull();
      expect(only(server, "counts.list")).toEqual([]);
      expect(
        only(server, "options.list").some(
          ({ query }) => query.scopeKind === "priority",
        ),
      ).toBe(false);
    },
  );

  it("opens the bot's triggers with the proposed rule filled in from Edit", async () => {
    const proposal: TriggerProposalStamp = {
      ...PROPOSAL,
      scopeKey: "service:P1",
      scopeLabel: "Checkout",
      filters: { urgencies: ["high"] },
      to: "bot",
    };
    mount(pagerdutyServer(UNSEEN), proposal, true);
    await pressable("Allow");
    screen.getByText("Checkout · Incident triggered · High urgency");

    fireEvent.click(button("Edit"));

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      botChatId: BOT.botChatId,
      botOwnerKey: BOT.botOwnerKey,
      initialTab: "triggers",
      triggersOn: {
        kind: "new",
        provider: "pagerduty",
        installKey: "PD1",
        start: {
          scopeKey: "service:P1",
          triggers: [
            {
              kind: "incident.triggered",
              parameters: { urgencies: ["high"] },
            },
          ],
          proposal: {
            proposalRef: BLOCK_ID,
            installSnapshot: PROPOSAL.installSnapshot,
            to: { chatId: BOT.botChatId },
          },
        },
      },
    });
  });

  it("allows this trigger and the bot's later ones for the PagerDuty account", async () => {
    const server = pagerdutyServer(UNSEEN);
    mount(server, { ...PROPOSAL, heldBecause: "allow" }, true);

    fireEvent.click(await pressable(PAGERDUTY_STANDING_LABEL));

    await waitFor(() => expect(only(server, "standing.allow")).toHaveLength(1));
    expect(only(server, "bindings.allow")).toHaveLength(1);
    expect(single(only(server, "standing.allow")).write).toEqual({
      ...BOT,
      provider: "pagerduty",
      action: CONNECTOR_SET_UP_ACTION,
      installKey: "PD1",
    });
  });

  it.each([
    { account: "this account", installKey: "PD1", offered: [] },
    {
      account: "the account before it",
      installKey: "PD0",
      offered: [PAGERDUTY_STANDING_LABEL],
    },
  ])(
    "offers $offered where standing permission was given for $account",
    async ({ installKey, offered }) => {
      const server = pagerdutyServer({
        ...UNSEEN,
        standing: [allowedToSetUp(installKey)],
      });
      const queryClient = mount(
        server,
        { ...PROPOSAL, heldBecause: "allow" },
        true,
      );

      await pressable("Allow");
      await waitFor(() => {
        expect(only(server, "standing.list")).toHaveLength(1);
        expect(queryClient.isFetching()).toBe(0);
      });

      expect(buttons()).toEqual(["Not now", "Edit", ...offered, "Allow"]);
    },
  );

  it("leaves its buttons to the card of a change the bot makes right after standing permission", async () => {
    const server = pagerdutyServer(UNSEEN);
    const queryClient = mount(
      server,
      { ...PROPOSAL, heldBecause: "allow" },
      true,
    );
    fireEvent.click(await pressable(PAGERDUTY_STANDING_LABEL));
    await pressable("Pause");
    await waitFor(() => {
      expect(only(server, "standing.allow")).toHaveLength(1);
      expect(queryClient.isFetching()).toBe(0);
    });

    server.state.bindings = [
      {
        ...single(server.state.bindings),
        triggers: [
          { kind: "incident.triggered", parameters: { urgencies: ["high"] } },
        ],
        originRef: "call-2",
      },
    ];
    drawIn(
      server,
      queryClient,
      true,
      <CourierConnectorLine
        segmentId="segment-2"
        line={{
          kind: "watching",
          provider: "pagerduty",
          bindingId: "pd-1",
          line: "Set by call-2",
          originRef: "call-2",
        }}
      />,
    );

    await screen.findByText(WORDS);
    await waitFor(() => expect(buttons()).toEqual(["Edit", "Pause"]));
    screen.getByText(WATCHING);
    expect(screen.queryByText("Set by call-2")).toBeNull();
  });

  it("takes the buttons from the older card once it was allowed on another device", async () => {
    const before = {
      ...stored({
        id: "pd-1",
        provider: "pagerduty",
        installKey: "PD1",
        scopeKey: "all",
        triggers: [
          { kind: "incident.triggered", parameters: { urgencies: ["low"] } },
        ],
      }),
      origin: "chat" as const,
      originRef: "call-1",
    };
    const server = pagerdutyServer({
      ...UNSEEN,
      decision: { state: "bound", bindingId: "pd-1", createdAt: STAMP },
      bindings: [before],
    });
    const queryClient = newQueryClient();
    drawIn(
      server,
      queryClient,
      true,
      <CourierConnectorLine
        segmentId="segment-1"
        line={{
          kind: "watching",
          provider: "pagerduty",
          bindingId: "pd-1",
          line: "Set by call-1",
          originRef: "call-1",
        }}
      />,
    );
    await screen.findByText(WATCHING);
    await waitFor(() => expect(buttons()).toEqual(["Edit", "Pause"]));

    server.state.bindings = [
      {
        ...before,
        triggers: [{ kind: "incident.triggered", parameters: {} }],
        updatedAt: LATER,
        originRef: BLOCK_ID,
      },
    ];
    drawIn(
      server,
      queryClient,
      true,
      <TriggerProposalLive blockId={BLOCK_ID} proposal={PROPOSAL} />,
    );

    await screen.findByText("Set by call-1");
    await screen.findByText(WATCHING);
    expect(buttons()).toEqual(["Edit", "Pause"]);
  });

  it("offers no Always allow where what the bot may do can't be read", async () => {
    const server = pagerdutyServer({ ...UNSEEN, standing: null });
    mount(server, { ...PROPOSAL, heldBecause: "allow" }, true);

    await pressable("Allow");
    await waitFor(() => expect(only(server, "standing.list")).toHaveLength(1));

    expect(buttons()).toEqual(["Not now", "Edit", "Allow"]);
  });

  it("is headed Resume PagerDuty for a paused trigger, and Resume allows it", async () => {
    const server = pagerdutyServer(UNSEEN);
    mount(server, { ...PROPOSAL, heldBecause: "paused" }, true);

    await pressable("Resume");
    screen.getByText("Resume PagerDuty");
    expect(buttons()).toEqual(["Not now", "Resume"]);

    fireEvent.click(button("Resume"));

    await pressable("Pause");
    expect(only(server, "bindings.allow")).toHaveLength(1);
  });

  it("keeps its words and has no buttons once another trigger replaced it", async () => {
    mount(
      pagerdutyServer({
        ...UNSEEN,
        decision: { state: "removed", replaced: true },
      }),
      PROPOSAL,
      true,
    );

    await read();

    screen.getByText("PagerDuty");
    screen.getByText(WORDS);
    expect(buttons()).toEqual([]);
  });

  it("keeps its words and has no buttons once the trigger is gone", async () => {
    mount(
      pagerdutyServer({ ...UNSEEN, decision: { state: "removed" } }),
      PROPOSAL,
      true,
    );

    await screen.findByText("Removed");

    screen.getByText("PagerDuty");
    screen.getByText(WORDS);
    expect(buttons()).toEqual([]);
  });

  it("shows someone who can't edit the bot the words and no buttons", () => {
    mount(pagerdutyServer(UNSEEN), PROPOSAL, false);

    screen.getByText("PagerDuty");
    screen.getByText(WORDS);
    expect(buttons()).toEqual([]);
  });
});

const LOW = { urgencies: ["low"] };
const OLD_WORDS =
  "Checkout · Incident triggered, Incident resolved · Low urgency";

function old(kinds: readonly string[]): ConnectorBindingDetails {
  return stored({
    id: "pd-old",
    provider: "pagerduty",
    installKey: "PD1",
    scopeKey: "service:P1",
    triggers: kinds.map((kind) => ({ kind, parameters: LOW })),
  });
}

const OLD = old(["incident.triggered", "incident.resolved"]);
const REPLACING: TriggerProposalStamp = {
  ...PROPOSAL,
  replaces: OLD.id,
  replaced: { scopeKey: OLD.scopeKey, triggers: OLD.triggers },
};
const REPLACING_WORDS =
  "All services · Incident triggered, Incident resolved · High and low urgency";

describe("a proposed PagerDuty trigger that takes another one's place", () => {
  it.each([
    {
      case: "keeps the old one's other event, under the new filters",
      kinds: ["incident.triggered", "incident.resolved"],
      words: REPLACING_WORDS,
      replaces: OLD_WORDS,
    },
    {
      case: "drops the events of one that has not the asked event",
      kinds: ["incident.escalated"],
      words: WORDS,
      replaces: "Checkout · Incident escalated · Low urgency",
    },
  ])("says so where it $case", async ({ kinds, words, replaces }) => {
    mount(
      pagerdutyServer({ ...UNSEEN, bindings: [old(kinds)] }),
      REPLACING,
      true,
    );

    await pressable("Allow");

    screen.getByText(words);
    await screen.findByText(`Replaces: ${replaces}`);
  });

  it("allows the replacement and shows what it watches", async () => {
    const server = pagerdutyServer({ ...UNSEEN, bindings: [OLD] });
    mount(server, REPLACING, true);

    fireEvent.click(await pressable("Allow"));

    await pressable("Pause");
    expect(single(only(server, "bindings.allow")).write.replaces).toEqual({
      bindingId: OLD.id,
      updatedAt: OLD.updatedAt,
    });
    screen.getByText(WATCHING);
    expect(screen.queryByText(/^Replaces/)).toBeNull();
  });

  it("is refused when the old one changed meanwhile, and shows what Allow does now", async () => {
    const server = pagerdutyServer({ ...UNSEEN, bindings: [OLD] });
    mount(server, REPLACING, true);
    const allow = await pressable("Allow");
    const changed = {
      ...old(["incident.triggered", "incident.escalated"]),
      updatedAt: "2026-07-30T12:00:00.000Z",
    };
    server.state.bindings = [changed];

    fireEvent.click(allow);

    await screen.findByText("Couldn’t add trigger");
    screen.getByText(
      "All services · Incident triggered, Incident escalated · High and low urgency",
    );
    await screen.findByText(
      "Replaces: Checkout · Incident triggered, Incident escalated · Low urgency",
    );
    expect(server.state.bindings).toEqual([changed]);

    fireEvent.click(button("Allow"));

    await pressable("Pause");
    expect(
      only(server, "bindings.allow").map(({ write }) => write.replaces),
    ).toEqual([
      { bindingId: OLD.id, updatedAt: OLD.updatedAt },
      { bindingId: OLD.id, updatedAt: changed.updatedAt },
    ]);
  });

  it("adds a trigger of its own once the old one is gone", async () => {
    const server = pagerdutyServer(UNSEEN);
    mount(server, REPLACING, true);

    const allow = await pressable("Allow");
    screen.getByText(WORDS);
    expect(screen.queryByText(/^Replaces/)).toBeNull();
    fireEvent.click(allow);

    await pressable("Pause");
    expect(
      single(only(server, "bindings.allow")).write.replaces,
    ).toBeUndefined();
  });

  it("opens the form on every event, and on the old one as the card showed it", async () => {
    mount(pagerdutyServer({ ...UNSEEN, bindings: [OLD] }), REPLACING, true);
    await pressable("Allow");

    fireEvent.click(button("Edit"));

    expect(useBotSettingsDialogStore.getState().target).toMatchObject({
      triggersOn: {
        start: {
          scopeKey: "all",
          triggers: [
            { kind: "incident.triggered", parameters: {} },
            { kind: "incident.resolved", parameters: {} },
          ],
          proposal: {
            replaces: { bindingId: OLD.id, updatedAt: OLD.updatedAt },
          },
        },
      },
    });
  });

  it.each([
    { reader: "someone who can't edit the bot", canEdit: false, now: [OLD] },
    {
      reader: "its editor once a later one replaced it",
      canEdit: true,
      now: [],
    },
  ])("keeps both lines as asked for $reader", async ({ canEdit, now }) => {
    mount(
      pagerdutyServer({
        ...UNSEEN,
        decision: { state: "removed", replaced: true },
        bindings: now,
      }),
      REPLACING,
      canEdit,
    );

    await read();

    screen.getByText(REPLACING_WORDS);
    await screen.findByText(`Replaces: ${OLD_WORDS}`);
    expect(buttons()).toEqual([]);
  });
});
