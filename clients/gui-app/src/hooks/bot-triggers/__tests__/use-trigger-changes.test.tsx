import { act, renderHook, waitFor } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorBindingDetails } from "@traycer/protocol/environment/connector-bot-settings";
import {
  BOT,
  FakeClient,
  LATER,
  MAIN_ONLY,
  SECOND,
  STAMP,
  createServer,
  deferred,
  endTriggersTest,
  readScope,
  signOut,
  startTriggersTest,
  stored,
  type Server,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import {
  useTriggerChanges,
  type TriggerChange,
  type TriggerChangeAnswer,
} from "@/hooks/bot-triggers/use-trigger-changes";
import { botConnectorQueryKeys } from "@/lib/query-keys";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

type Op = BotConnectorSettingsRequest["op"];

interface Answers {
  /** Holds every request of an op until the promise settles. */
  readonly holds: Map<Op, Promise<void>>;
  /** Whether a removal says it can be brought back. */
  restorable: boolean;
  /** What `bindings.restore` brings back. */
  removed: ConnectorBindingDetails | null;
}

/**
 * The shared fake server behind a client that can hold an answer and serves
 * what the fake does not: a restore and `restorable`.
 */
function clientOver(server: Server, answers: Answers) {
  const sent: BotConnectorSettingsRequest[] = [];
  const serve = async (
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> => {
    if (request.op === "bindings.restore") {
      const binding = answers.removed;
      if (binding === null) return { kind: "not_found" };
      server.state.bindings = [...server.state.bindings, binding];
      return { kind: "ok", answer: { op: "bindings.restore", binding } };
    }
    const signedIn = server.client.signIn();
    if (signedIn === null) return { kind: "unauthorized" };
    const result = await server.client.send(request, signedIn);
    return request.op === "bindings.remove" && answers.restorable
      ? { kind: "ok", answer: { op: "bindings.remove", restorable: true } }
      : result;
  };
  const client = new FakeClient(async (request) => {
    sent.push(request);
    await answers.holds.get(request.op);
    return serve(request);
  });
  return {
    client,
    sent: <Name extends Op>(op: Name) =>
      sent.filter(
        (
          request,
        ): request is Extract<
          BotConnectorSettingsRequest,
          { readonly op: Name }
        > => request.op === op,
      ),
    all: sent,
  };
}

/** The fake server, and what a place that presses is mounted in. */
function setUp(bindings: ConnectorBindingDetails[]) {
  const server = createServer({ bindings });
  const answers: Answers = {
    holds: new Map(),
    restorable: false,
    removed: null,
  };
  const fake = clientOver(server, answers);
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retry: false },
    },
  });
  const wrapper = (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={fake.client}>
        {props.children}
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  return { server, answers, fake, queryClient, wrapper };
}

/**
 * The hook mounted beside the bot's bindings read and another of its reads, as
 * a surface that draws them holds them. `another` mounts a second place.
 */
async function mount(bindings: ConnectorBindingDetails[]) {
  const { server, answers, fake, queryClient, wrapper } = setUp(bindings);
  const webhook = queryOptions({
    queryKey: botConnectorQueryKeys.webhooks(readScope(fake.client), BOT),
    queryFn: () => true,
  });
  /** What each render showed of b2: whether it waited, and its row. */
  const b2: { waiting: boolean; paused: boolean | undefined }[] = [];
  const hook = renderHook(
    () => {
      const changes = useTriggerChanges(BOT);
      const list = useBotConnectorBindings(BOT);
      b2.push({
        waiting: changes.pending.has("b2"),
        paused: list.data?.bindings.find(({ id }) => id === "b2")?.paused,
      });
      return { changes, list, webhook: useQuery(webhook) };
    },
    { wrapper },
  );
  const settled = () =>
    waitFor(() => {
      expect(queryClient.isFetching()).toBe(0);
      expect(queryClient.isMutating()).toBe(0);
    });
  await settled();
  return {
    server,
    answers,
    fake,
    queryClient,
    hook,
    settled,
    b2,
    webhookReads: () =>
      queryClient.getQueryState(webhook.queryKey)?.dataUpdateCount ?? 0,
    rows: () => hook.result.current.list.data?.bindings,
    pending: () => [...hook.result.current.changes.pending],
    failed: () => [...hook.result.current.changes.failed],
    another: () => renderHook(() => useTriggerChanges(BOT), { wrapper }),
    /** Presses, and waits for the answer. */
    async apply(change: TriggerChange) {
      let answer: TriggerChangeAnswer | null = null;
      await act(async () => {
        answer = await hook.result.current.changes.applyTriggerChange(change);
      });
      return answer;
    },
    /** Keeps the list from being read again, so only an answer can move it. */
    holdList() {
      server.state.listHold = deferred().promise;
    },
  };
}

describe("useTriggerChanges", () => {
  it("refuses a press after its service becomes unread", async () => {
    const page = await mount([MAIN_ONLY]);
    const provider = MAIN_ONLY.provider;
    page.queryClient.setQueryData(
      botConnectorQueryKeys.descriptors(readScope(page.fake.client), BOT),
      {
        providers: [],
        failed: [provider],
      },
    );
    for (const change of [
      { op: "pause", bindingIds: ["b1"] },
      { op: "remove", bindingId: "b1", keep: null },
      { op: "undo", bindingIds: ["b1"], provider },
    ] as const) {
      expect(await page.apply(change)).toMatchObject({
        saved: false,
        refused: ["b1"],
      });
      await page.settled();
    }
    expect(page.fake.sent("bindings.state")).toEqual([]);
    expect(page.fake.sent("bindings.remove")).toEqual([]);
    expect(page.fake.sent("bindings.restore")).toEqual([]);
  });

  it("pauses with the listed row's stamp, and puts the answered row in the read only once it answers", async () => {
    const page = await mount([MAIN_ONLY]);
    const before = page.hook.result.current.list.data;
    const gate = deferred();
    page.answers.holds.set("bindings.state", gate.promise);
    page.holdList();

    let press: Promise<TriggerChangeAnswer | null> | undefined;
    act(() => {
      press = page.hook.result.current.changes.applyTriggerChange({
        op: "pause",
        bindingIds: ["b1"],
      });
    });
    await waitFor(() => expect(page.pending()).toEqual(["b1"]));
    expect(page.hook.result.current.list.data).toBe(before);

    await act(async () => {
      gate.resolve();
      await press;
    });

    expect(await press).toEqual({
      saved: true,
      refused: [],
      restorable: null,
    });
    expect(page.fake.sent("bindings.state").map(({ write }) => write)).toEqual([
      { ...BOT, bindingId: "b1", paused: true, updatedAt: STAMP },
    ]);
    await waitFor(() =>
      expect(page.rows()).toEqual([
        { ...MAIN_ONLY, paused: true, updatedAt: LATER },
      ]),
    );
    await waitFor(() => expect(page.pending()).toEqual([]));
  });

  it("sends the second of two after the first is refused as stale, and asks the bot's reads again", async () => {
    const page = await mount([MAIN_ONLY, SECOND]);
    page.server.state.bindings = [{ ...MAIN_ONLY, updatedAt: LATER }, SECOND];
    const webhooks = page.webhookReads();
    const lists = page.fake.sent("bindings.list").length;

    const answer = await page.apply({ op: "pause", bindingIds: ["b1", "b2"] });
    await page.settled();

    expect(answer).toEqual({
      saved: false,
      refused: ["b1"],
      restorable: null,
    });
    expect(
      page.fake.sent("bindings.state").map(({ write }) => write.bindingId),
    ).toEqual(["b1", "b2"]);
    expect(page.server.state.bindings.map(({ paused }) => paused)).toEqual([
      false,
      true,
    ]);
    expect(page.failed()).toEqual(["b1"]);
    expect(page.webhookReads()).toBeGreaterThan(webhooks);
    expect(page.fake.sent("bindings.list").length).toBeGreaterThan(lists);
  });

  it("answers null to a second place pressing the same trigger while it is on its way, and lets another through", async () => {
    const page = await mount([MAIN_ONLY, SECOND]);
    const other = page.another();
    const gate = deferred();
    page.answers.holds.set("bindings.state", gate.promise);

    let first: Promise<TriggerChangeAnswer | null> | undefined;
    act(() => {
      first = page.hook.result.current.changes.applyTriggerChange({
        op: "pause",
        bindingIds: ["b1"],
      });
    });
    let same: Promise<TriggerChangeAnswer | null> | undefined;
    let elsewhere: Promise<TriggerChangeAnswer | null> | undefined;
    act(() => {
      same = other.result.current.applyTriggerChange({
        op: "pause",
        bindingIds: ["b1"],
      });
      elsewhere = other.result.current.applyTriggerChange({
        op: "pause",
        bindingIds: ["b2"],
      });
    });

    await act(async () => {
      gate.resolve();
      await Promise.all([first, same, elsewhere]);
    });

    expect(await same).toBeNull();
    expect(await elsewhere).toEqual({
      saved: true,
      refused: [],
      restorable: null,
    });
    expect(
      page.fake.sent("bindings.state").map(({ write }) => write.bindingId),
    ).toEqual(["b1", "b2"]);
  });

  it.each([
    { says: "it can be brought back", restorable: true, answered: MAIN_ONLY },
    { says: "nothing of that", restorable: false, answered: null },
  ])(
    "takes a removed trigger out of the read, where the server says $says",
    async ({ restorable, answered }) => {
      const page = await mount([MAIN_ONLY, SECOND]);
      page.answers.restorable = restorable;
      page.holdList();

      const answer = await page.apply({
        op: "remove",
        bindingId: "b1",
        keep: null,
      });

      expect(answer).toEqual({
        saved: true,
        refused: [],
        restorable: answered,
      });
      await waitFor(() => expect(page.rows()).toEqual([SECOND]));
    },
  );

  it("updates the trigger to the kept mentions alone, and removes nothing", async () => {
    const mention = { kind: "mention", parameters: {} };
    const row = stored({
      id: "b1",
      provider: "linear",
      installKey: "L1",
      scopeKey: "repo:1",
      triggers: [{ kind: "push", parameters: { branch: "main" } }, mention],
    });
    const page = await mount([row]);
    page.answers.restorable = true;

    const answer = await page.apply({
      op: "remove",
      bindingId: "b1",
      keep: [mention],
    });
    await page.settled();

    expect(answer).toEqual({
      saved: true,
      refused: [],
      restorable: null,
    });
    expect(
      page.fake.sent("bindings.update").map(({ binding }) => binding.triggers),
    ).toEqual([[mention]]);
    expect(page.fake.sent("bindings.remove")).toEqual([]);
  });

  it("brings a removed trigger back into the read with undo", async () => {
    const page = await mount([SECOND]);
    page.answers.removed = MAIN_ONLY;
    page.holdList();

    const answer = await page.apply({
      op: "undo",
      provider: MAIN_ONLY.provider,
      bindingIds: ["b1"],
    });

    expect(answer).toEqual({
      saved: true,
      refused: [],
      restorable: null,
    });
    expect(
      page.fake.sent("bindings.restore").map(({ write }) => write),
    ).toEqual([{ ...BOT, bindingId: "b1" }]);
    await waitFor(() => expect(page.rows()).toEqual([SECOND, MAIN_ONLY]));
  });

  it("forgets that a trigger failed as soon as it is pressed again", async () => {
    const page = await mount([MAIN_ONLY]);
    page.server.state.bindingStateFailure = { kind: "unavailable" };
    await page.apply({ op: "pause", bindingIds: ["b1"] });
    await page.settled();
    expect(page.failed()).toEqual(["b1"]);
    const gate = deferred();
    page.answers.holds.set("bindings.state", gate.promise);

    let press: Promise<TriggerChangeAnswer | null> | undefined;
    act(() => {
      press = page.hook.result.current.changes.applyTriggerChange({
        op: "pause",
        bindingIds: ["b1"],
      });
    });

    expect(page.failed()).toEqual([]);
    await act(async () => {
      gate.resolve();
      await press;
    });
  });

  it("sends nothing when the person has signed out by the press", async () => {
    const page = await mount([MAIN_ONLY]);
    const { applyTriggerChange } = page.hook.result.current.changes;
    act(() => signOut());
    const before = page.fake.all.length;

    let answer: TriggerChangeAnswer | null = null;
    await act(async () => {
      answer = await applyTriggerChange({ op: "pause", bindingIds: ["b1"] });
    });

    expect(answer).toEqual({
      saved: false,
      refused: ["b1"],
      restorable: null,
    });
    expect(page.fake.all).toHaveLength(before);
  });

  it("keeps a trigger waiting until the list shows an answer that came after the list was read again", async () => {
    const page = await mount([MAIN_ONLY, SECOND]);
    // Answered from the server as it was when asked: b2 not paused yet.
    const earlierRead = deferred();
    page.server.state.listAnswerHold = earlierRead.promise;
    await page.apply({ op: "pause", bindingIds: ["b1"] });
    const write = deferred();
    page.answers.holds.set("bindings.state", write.promise);
    let press: Promise<TriggerChangeAnswer | null> | undefined;
    act(() => {
      press = page.hook.result.current.changes.applyTriggerChange({
        op: "pause",
        bindingIds: ["b2"],
      });
    });
    await act(async () => {
      earlierRead.resolve();
      await earlierRead.promise;
    });
    await waitFor(() =>
      expect(page.hook.result.current.list.isFetching).toBe(false),
    );
    const laterRead = deferred();
    page.server.state.listAnswerHold = laterRead.promise;
    const lists = page.fake.sent("bindings.list").length;

    await act(async () => {
      write.resolve();
      await write.promise;
    });
    await waitFor(() =>
      expect(page.fake.sent("bindings.list").length).toBeGreaterThan(lists),
    );
    // Draws what stands now, while the list is still being read.
    page.hook.rerender();
    await act(async () => {
      laterRead.resolve();
      await press;
    });
    await page.settled();

    const since = page.b2.slice(page.b2.findIndex(({ waiting }) => waiting));
    expect(
      new Set(since.filter(({ waiting }) => !waiting).map((r) => r.paused)),
    ).toEqual(new Set([true]));
  });

  it("reads the list itself where nothing shows it, and again for the next press", async () => {
    const page = setUp([MAIN_ONLY]);
    const hook = renderHook(() => useTriggerChanges(BOT), {
      wrapper: page.wrapper,
    });
    const pause = async () => {
      let answer: TriggerChangeAnswer | null = null;
      await act(async () => {
        answer = await hook.result.current.applyTriggerChange({
          op: "pause",
          bindingIds: ["b1"],
        });
      });
      return answer;
    };

    expect(await pause()).toEqual({
      saved: true,
      refused: [],
      restorable: null,
    });
    const moved = "2026-12-12T11:00:00.000Z";
    page.server.state.bindings = [{ ...MAIN_ONLY, updatedAt: moved }];
    expect(await pause()).toEqual({
      saved: true,
      refused: [],
      restorable: null,
    });

    expect(
      page.fake.sent("bindings.state").map(({ write }) => write.updatedAt),
    ).toEqual([STAMP, moved]);
  });

  it("sends the write without reading a list that is on the screen again", async () => {
    const page = await mount([MAIN_ONLY]);
    const before = page.fake.all.length;

    await page.apply({ op: "pause", bindingIds: ["b1"] });
    await page.settled();

    expect(page.fake.all.slice(before).at(0)?.op).toBe("bindings.state");
  });
});
