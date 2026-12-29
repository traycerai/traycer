import {
  act,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import type { BotConnectorSettingsRequest } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import {
  HOST_ID,
  KEY,
  openWindowWith,
  OWNER_ID,
  setupDialogChannelsHooks,
  writesSettled,
} from "@/components/task-bots/__tests__/bot-settings-dialog-channels-support";
import { TriggerProposalLive } from "@/components/chat/segments/trigger-proposal-live";
import { TriggerProposalProvider } from "@/components/chat/segments/trigger-proposal-provider";
import { formSaveButton } from "@/components/task-bots/__tests__/bot-settings-dialog-trigger-support";
import {
  openBotTriggers,
  useBotSettingsDialogStore,
  type ProposedStart,
} from "@/components/task-bots/bot-settings-dialog-store";
import { createServer } from "@/components/task-bots/bot-channels/__tests__/bot-channels-test-fixtures";
import {
  FakeClient,
  BOT,
  endTriggersTest,
  LINEAR,
  linearDescriptors,
  only,
  placeControl,
  readScope,
  startTriggersTest,
  STAMP,
  createServer as createTriggerServer,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { PAGERDUTY_DESCRIPTOR } from "@/components/task-bots/bot-triggers/__tests__/pagerduty-proposal-fixtures";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useBotTriggers } from "@/hooks/bot-triggers/use-bot-triggers";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

setupDialogChannelsHooks();

const PROPOSAL: ProposedStart["proposal"] = {
  proposalRef: "proposal-block-1",
  installSnapshot: { state: "connected", installKeys: ["PD1"] },
  to: { chatId: "worker-1" },
};
const HIGH = { urgencies: ["high"] };
const LOW = { urgencies: ["low"] };

/** What the card passes on: every event there will be, and what it replaces. */
function start(
  kinds: readonly string[],
  replaced: ConnectorBindingDetails | null,
): ProposedStart {
  return {
    scopeKey: "all",
    triggers: kinds.map((kind) => ({ kind, parameters: HIGH })),
    proposal: {
      ...PROPOSAL,
      ...(replaced === null
        ? {}
        : {
            replaces: {
              bindingId: replaced.id,
              updatedAt: replaced.updatedAt,
            },
          }),
    },
  };
}

function trigger(
  id: string,
  kinds: readonly string[],
  parameters: Record<string, string[]>,
): ConnectorBindingDetails {
  return {
    ...KEY,
    id,
    provider: "pagerduty",
    installKey: "PD1",
    scopeKey: "all",
    triggers: kinds.map((kind) => ({ kind, parameters })),
    createdByUserId: "user-1",
    createdAt: STAMP,
    updatedAt: STAMP,
    paused: false,
    origin: "chat",
  };
}

const OLD = trigger("pd-old", ["incident.triggered", "incident.resolved"], LOW);
const REPLACING = start(["incident.triggered", "incident.resolved"], OLD);

interface Opening {
  readonly start: ProposedStart;
  readonly stored: readonly ConnectorBindingDetails[];
  /** How many updates fail before one is taken. */
  readonly failedUpdates: number;
}

function proposalServer(opening: Pick<Opening, "stored" | "failedUpdates">) {
  const server = createServer({
    bindings: [...opening.stored],
    descriptors: [PAGERDUTY_DESCRIPTOR],
    optionsByScopeKind: {
      service: [{ key: "service:P1", label: "Checkout" }],
      priority: [],
    },
  });
  const writes: BotConnectorSettingsRequest[] = [];
  let failures = opening.failedUpdates;
  const client = new FakeClient(async (request) => {
    const origin = server.client.signIn();
    if (origin === null) throw new Error("expected a sign-in");
    if (/^bindings\.(allow|create|update|remove)$/.test(request.op)) {
      writes.push(request);
    }
    if (request.op === "bindings.update" && failures > 0) {
      failures -= 1;
      return { kind: "unavailable" };
    }
    if (request.op === "bindings.list" && "proposalRef" in request.bot) {
      const result = await server.client.send(request, origin);
      if (result.kind !== "ok" || result.answer.op !== "bindings.list")
        return result;
      return {
        kind: "ok",
        answer: { ...result.answer, proposalDecision: { state: "unseen" } },
      };
    }
    if (request.op !== "bindings.allow") {
      return server.client.send(request, origin);
    }
    const { write } = request;
    const had = server.state.bindings.at(0);
    const { replaces } = write;
    if (replaces !== undefined && replaces.updatedAt !== had?.updatedAt)
      return { kind: "stale" };
    const binding =
      had === undefined
        ? {
            ...trigger("pd-new", [write.eventKind], {}),
            scopeKey: write.scopeKey,
            triggers: [{ kind: write.eventKind, parameters: write.filters }],
          }
        : {
            ...trigger(had.id, [], {}),
            triggers:
              replaces !== undefined
                ? had.triggers.map(({ kind }) => ({
                    kind,
                    parameters: write.filters,
                  }))
                : had.triggers,
          };
    server.state.bindings = [binding];
    return {
      kind: "ok",
      answer: {
        op: "bindings.allow",
        binding,
        alreadyAdded: had !== undefined && replaces === undefined,
      },
    };
  });
  return { server: { ...server, client }, writes };
}

async function openProposed(opening: Opening) {
  const { server, writes } = proposalServer(opening);
  openWindowWith(server, OWNER_ID, () =>
    openBotTriggers(KEY, document.body, {
      kind: "new",
      provider: "pagerduty",
      installKey: "PD1",
      start: opening.start,
    }),
  );
  const form = await screen.findByRole("group", {
    name: "New PagerDuty trigger",
  });
  return { server, writes, form };
}

const NEW: Opening = {
  start: start(["incident.resolved"], null),
  stored: [],
  failedUpdates: 0,
};

function ticked(form: HTMLElement): string[] {
  return within(form)
    .getAllByRole("checkbox")
    .filter((box) => box.getAttribute("aria-checked") === "true")
    .map((box) => box.closest("label")?.textContent ?? "");
}

function box(form: HTMLElement, name: string): HTMLElement {
  return within(form).getByRole("checkbox", { name });
}

async function save(user: UserEvent): Promise<void> {
  await waitFor(() => expect(formSaveButton().disabled).toBe(false));
  await user.click(formSaveButton());
  await writesSettled();
}

function allowWrite(filters: Record<string, string[]>, kind: string) {
  return {
    op: "bindings.allow",
    write: {
      ...KEY,
      ...PROPOSAL,
      installKey: "PD1",
      catalogueId: "pagerduty",
      scopeKey: "all",
      eventKind: kind,
      filters,
    },
  };
}

async function closed(): Promise<void> {
  await waitFor(() =>
    expect(useBotSettingsDialogStore.getState().target).toBeNull(),
  );
}

it.each(["Resume", "Edit"])(
  "%s in a thread sends events to the main chat when the proposal names the bot",
  async (action) => {
    const user = userEvent.setup();
    const thread = { ...KEY, botChatId: "thread-chat" };
    const paused = {
      ...trigger("pd-paused", ["incident.resolved"], HIGH),
      paused: true,
      receiverChatId: thread.botChatId,
    };
    const { server, writes } = proposalServer({
      stored: action === "Resume" ? [paused] : [],
      failedUpdates: 0,
    });
    openWindowWith(
      server,
      OWNER_ID,
      <TriggerProposalProvider
        bot={thread}
        threadBot={{ key: KEY, hostId: HOST_ID }}
        hostId={HOST_ID}
        canEdit
        canWrite
        canDismissConnect
      >
        <TriggerProposalLive
          blockId={PROPOSAL.proposalRef}
          proposal={{
            catalogueId: "pagerduty",
            scopeKey: "all",
            scopeLabel: "All services",
            eventKind: "incident.resolved",
            filters: HIGH,
            reason: "Check resolved incidents.",
            installSnapshot: PROPOSAL.installSnapshot,
            dismissed: false,
            heldBecause: action === "Resume" ? "paused" : undefined,
            to: "bot",
          }}
        />
      </TriggerProposalProvider>,
    );

    await waitFor(() =>
      expect(screen.getByRole("button", { name: action })).toHaveProperty(
        "disabled",
        false,
      ),
    );
    await user.click(screen.getByRole("button", { name: action }));
    if (action === "Edit") await save(user);
    else await writesSettled();

    expect(writes).toMatchObject([
      { op: "bindings.allow", write: { to: { chatId: KEY.botChatId } } },
    ]);
  },
);

describe("the form a proposed trigger's Edit opens", () => {
  it("has the proposed event and filters ticked, not the usual start", async () => {
    const { form } = await openProposed(NEW);

    expect(ticked(form)).toEqual(["Incident resolved", "High"]);
  });

  it("sends the one Allow when saved unchanged, and closes", async () => {
    const user = userEvent.setup();
    const { writes } = await openProposed(NEW);

    await save(user);

    await closed();
    expect(writes).toEqual([allowWrite(HIGH, "incident.resolved")]);
  });

  it("opens on All services when the proposal's list of services is empty", async () => {
    const user = userEvent.setup();
    const { writes } = await openProposed({
      ...NEW,
      start: {
        ...NEW.start,
        triggers: [
          {
            kind: "incident.resolved",
            parameters: { ...HIGH, serviceIds: [] },
          },
        ],
      },
    });

    await waitFor(() =>
      expect(placeControl("pagerduty").textContent).toBe("All services"),
    );
    await save(user);

    await closed();
    expect(writes).toEqual([allowWrite(HIGH, "incident.resolved")]);
  });

  it("allows with a changed urgency, then adds a further event to that trigger", async () => {
    const user = userEvent.setup();
    const { writes, form } = await openProposed(NEW);
    await user.click(box(form, "Low"));
    await user.click(box(form, "High"));
    await user.click(box(form, "Incident escalated"));

    await save(user);

    const filters = { urgencies: ["low"] };
    expect(writes).toMatchObject([
      { op: "bindings.allow", write: { filters } },
      {
        op: "bindings.update",
        binding: {
          id: "pd-new",
          triggers: [
            { kind: "incident.resolved", parameters: filters },
            { kind: "incident.escalated", parameters: filters },
          ],
        },
      },
    ]);
    expect(writes).toHaveLength(2);
  });

  it("stays open when the further event isn't saved, and Save sends both again", async () => {
    const user = userEvent.setup();
    const { writes, form } = await openProposed({ ...NEW, failedUpdates: 1 });
    await user.click(box(form, "Incident escalated"));

    await save(user);

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Couldn't save",
    );
    expect(useBotSettingsDialogStore.getState().target).not.toBeNull();

    await save(user);

    await closed();
    expect(writes.map(({ op }) => op)).toEqual([
      "bindings.allow",
      "bindings.update",
      "bindings.allow",
      "bindings.update",
    ]);
    expect(writes[2]).toEqual(allowWrite(HIGH, "incident.resolved"));
  });

  it("keeps the other event of the trigger it replaces, under the new filters", async () => {
    const user = userEvent.setup();
    const { writes, form } = await openProposed({
      ...NEW,
      start: REPLACING,
      stored: [OLD],
    });

    expect(ticked(form)).toEqual([
      "Incident triggered",
      "Incident resolved",
      "High",
    ]);

    await save(user);

    expect(writes).toMatchObject([
      {
        op: "bindings.allow",
        write: {
          eventKind: "incident.triggered",
          replaces: { bindingId: OLD.id, updatedAt: OLD.updatedAt },
          filters: HIGH,
        },
      },
    ]);
    expect(writes).toHaveLength(1);
  });

  it("saves nothing when that trigger changed meanwhile, and then shows what it got", async () => {
    const user = userEvent.setup();
    const { server, writes, form } = await openProposed({
      ...NEW,
      start: REPLACING,
      stored: [OLD],
    });
    const changed = {
      ...trigger(
        OLD.id,
        ["incident.triggered", "incident.resolved", "incident.escalated"],
        LOW,
      ),
      updatedAt: "2026-07-30T12:00:00.000Z",
    };
    server.state.bindings = [changed];

    await save(user);

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Couldn't save",
    );
    expect(server.state.bindings).toEqual([changed]);
    expect(ticked(form)).toEqual([
      "Incident triggered",
      "Incident escalated",
      "Incident resolved",
      "High",
    ]);

    await save(user);

    await closed();
    expect(writes).toMatchObject([
      { write: { replaces: { updatedAt: OLD.updatedAt } } },
      { write: { replaces: { updatedAt: changed.updatedAt } } },
    ]);
    expect(writes).toHaveLength(2);
  });

  it("makes a trigger of its own when that one was removed meanwhile", async () => {
    const user = userEvent.setup();
    const { server, writes } = await openProposed({
      ...NEW,
      start: REPLACING,
      stored: [OLD],
    });
    server.state.bindings = [];

    await save(user);
    await screen.findByRole("alert");
    await save(user);

    await closed();
    expect(writes.map(({ op }) => op)).toEqual([
      "bindings.allow",
      "bindings.allow",
      "bindings.update",
    ]);
    expect(writes[1]).toEqual(allowWrite(HIGH, "incident.triggered"));
  });

  it("takes no event off a trigger the bot had already", async () => {
    const user = userEvent.setup();
    const { server, writes } = await openProposed({
      ...NEW,
      start: start(["incident.triggered"], null),
      stored: [
        trigger("pd-had", ["incident.triggered", "incident.resolved"], HIGH),
      ],
    });

    await save(user);

    await closed();
    expect(writes.map(({ op }) => op)).toEqual(["bindings.allow"]);
    expect(server.state.bindings.at(0)?.triggers).toHaveLength(2);
  });

  it("closes on Cancel without asking or sending anything", async () => {
    const { writes, form } = await openProposed(NEW);

    fireEvent.click(within(form).getByRole("button", { name: "Cancel" }));

    await closed();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(writes).toEqual([]);
  });
});

it("does not allow a retained proposal when a person adds a trigger by hand", async () => {
  startTriggersTest();
  const descriptors = {
    providers: [
      ...linearDescriptors(LINEAR.descriptor).providers,
      PAGERDUTY_DESCRIPTOR,
    ],
  };
  const server = createTriggerServer({ descriptors });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, queryKeyHashFn: hashAppQueryKey },
    },
  });
  const wrapper = ({ children }: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={server.client}>
        {children}
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  try {
    const key = botConnectorQueryKeys.descriptors(
      readScope(server.client),
      BOT,
    );
    const { result } = renderHook(
      () =>
        useBotTriggers({
          bot: BOT,
          services: [],
          removalsOnly: false,
          now: () => STAMP,
          newId: () => "manual-id",
        }),
      { wrapper },
    );
    await waitFor(() => expect(result.current.phase).toBe("ready"));
    act(() =>
      result.current.editProposed(
        { provider: "pagerduty", installKey: "PD1" },
        {
          scopeKey: "all",
          triggers: [{ kind: "incident.triggered", parameters: {} }],
          proposal: {
            proposalRef: "old-proposal",
            installSnapshot: {
              state: "connected",
              installKeys: ["PD1"],
            },
            to: { chatId: "receiver" },
          },
        },
      ),
    );
    expect(result.current.form?.kind).toBe("new");
    act(() => {
      queryClient.setQueryData(key, { ...descriptors, failed: ["pagerduty"] });
    });
    await waitFor(() => expect(result.current.form).toBeNull());
    act(() => result.current.setAdding("choose"));
    act(() => {
      queryClient.setQueryData(key, descriptors);
    });
    await waitFor(() =>
      expect(
        result.current.available.some((row) => row.provider === "pagerduty"),
      ).toBe(true),
    );

    await act(() => result.current.addAtOnce("PD1", "PCHECK"));

    expect(only(server, "bindings.allow")).toHaveLength(0);
    expect(only(server, "bindings.create")).toHaveLength(1);
    expect(only(server, "bindings.create")[0]?.binding).toMatchObject({
      scopeKey: "all",
      triggers: [
        { kind: "incident.triggered", parameters: { serviceIds: ["PCHECK"] } },
      ],
    });
  } finally {
    endTriggersTest();
  }
});
