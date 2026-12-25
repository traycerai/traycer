/**
 * The counts read beside a trigger's places and events, over a fake connector
 * client.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BotConnectorSettingsResult } from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { ConnectorScopeCounts } from "@traycer/protocol/environment/connector-bot-settings";
import {
  BOT,
  FakeClient,
  deferred,
  endTriggersTest,
  startTriggersTest,
} from "@/components/task-bots/bot-triggers/__tests__/bot-triggers-test-support";
import { BotConnectorSettingsClientContext } from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  sumLevels,
  useWeekCounts,
  type TriggerCountSource,
} from "@/hooks/bot-triggers/use-trigger-counts";
import { hashAppQueryKey } from "@/lib/query/query-key-hash";

beforeEach(startTriggersTest);
afterEach(endTriggersTest);

const SOURCE: TriggerCountSource = {
  bot: BOT,
  provider: "sentry",
  installKey: "S1",
};

type Answer = (scopeKey: string) => Promise<BotConnectorSettingsResult>;

function counted(rows: readonly ConnectorScopeCounts[]) {
  const answer: BotConnectorSettingsResult = {
    kind: "ok",
    answer: { op: "counts.list", counts: rows },
  };
  return answer;
}

function week(scopeKey: string, value: number | null): ConnectorScopeCounts {
  return { scopeKey, week: value, byLevel: null, open: null };
}

function world(answer: Answer) {
  const asked: string[][] = [];
  const client = new FakeClient((request) => {
    if (request.op !== "counts.list") {
      return Promise.resolve({ kind: "unavailable" });
    }
    asked.push([...request.query.scopeKeys]);
    return answer(request.query.scopeKeys[0]);
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { queryKeyHashFn: hashAppQueryKey, retryDelay: 0 },
    },
  });
  const wrapper = (props: { readonly children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <BotConnectorSettingsClientContext value={client}>
        {props.children}
      </BotConnectorSettingsClientContext>
    </QueryClientProvider>
  );
  const read = (scopeKeys: readonly string[]) =>
    renderHook(() => useWeekCounts(SOURCE, scopeKeys), { wrapper });
  return { asked, queryClient, read };
}

describe("the counts of several places", () => {
  it("shows each number as it comes, not waiting for the slowest", async () => {
    const first = deferred();
    const { asked, read } = world(async (scopeKey) => {
      if (scopeKey === "project:1") await first.promise;
      return counted([week(scopeKey, scopeKey === "project:1" ? 1 : 2)]);
    });
    const view = read(["project:1", "project:2"]);

    await waitFor(() => {
      expect([...view.result.current]).toEqual([["project:2", "2"]]);
    });
    expect(asked).toEqual([["project:1"], ["project:2"]]);

    await act(async () => {
      first.resolve();
      await first.promise;
    });
    await waitFor(() => {
      expect(view.result.current.get("project:1")).toBe("1");
    });
  });

  it("doesn't ask again for a place it already knows", async () => {
    const { asked, read } = world((scopeKey) =>
      Promise.resolve(counted([week(scopeKey, 4)])),
    );
    const first = read(["project:1"]);
    await waitFor(() => expect(first.result.current.size).toBe(1));
    first.unmount();

    const second = read(["project:1", "project:2"]);

    await waitFor(() => expect(second.result.current.size).toBe(2));
    expect(asked).toEqual([["project:1"], ["project:2"]]);
  });

  it("leaves out a number that is null, missing or failed, never counting it as 0", async () => {
    const { queryClient, read } = world((scopeKey) => {
      if (scopeKey === "project:1") {
        return Promise.resolve(counted([week(scopeKey, null)]));
      }
      if (scopeKey === "project:2") return Promise.resolve(counted([]));
      if (scopeKey === "project:3") {
        return Promise.resolve({ kind: "unavailable" });
      }
      return Promise.resolve(counted([week(scopeKey, 0)]));
    });

    const view = read(["project:1", "project:2", "project:3", "project:4"]);

    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect([...view.result.current]).toEqual([["project:4", "0"]]);
  });

  it("says a number the service didn't count to the end is a least", async () => {
    const { read } = world((scopeKey) =>
      Promise.resolve(
        counted([
          {
            ...week(scopeKey, 12),
            orMore: [scopeKey === "s:1" ? "week" : "open"],
          },
        ]),
      ),
    );

    const view = read(["s:1", "s:2"]);

    await waitFor(() =>
      expect([...view.result.current]).toEqual([
        ["s:1", "12 or more"],
        ["s:2", "12"],
      ]),
    );
  });
});

describe("sumLevels", () => {
  it.each([
    { counts: [60, 7], orMore: undefined, shown: "67" },
    { counts: [1_000, 3], orMore: undefined, shown: "1,003+" },
    { counts: [1_000], orMore: undefined, shown: "1,000+" },
    { counts: [5, null], orMore: undefined, shown: null },
    { counts: [5, undefined], orMore: undefined, shown: null },
    { counts: [60, 7], orMore: ["byLevel" as const], shown: "67 or more" },
    { counts: [1_000], orMore: ["byLevel" as const], shown: "1,000 or more" },
    { counts: [60, 7], orMore: ["week" as const], shown: "67" },
    { counts: [5, null], orMore: ["byLevel" as const], shown: null },
  ])("shows $counts, more: $orMore, as $shown", ({ counts, orMore, shown }) => {
    const levels = counts.map((_, index) => `level-${index}`);
    const byLevel = Object.fromEntries(
      counts.flatMap((count, index) =>
        count === undefined ? [] : [[levels[index], count]],
      ),
    );
    expect(
      sumLevels(
        { scopeKey: "all", week: null, byLevel, open: null, orMore },
        levels,
      ),
    ).toBe(shown);
  });
});
