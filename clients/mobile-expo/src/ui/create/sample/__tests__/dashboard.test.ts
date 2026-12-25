import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { describe, expect, it } from "vitest";
import { openSampleRemote } from "../../../../live/sample/host/remote";
import { sampleDashboard } from "../dashboard";

const closed: Pick<IHostStreamClient<HostStreamRpcRegistry>, "close"> = {
  close: () => undefined,
};

// Every request and answer through it is checked against the host's schemas.
function sample() {
  return openSampleRemote({
    hostId: "sample",
    userId: "person",
    answers: sampleDashboard(),
    streamClient: closed as IHostStreamClient<HostStreamRpcRegistry>,
    delayMs: 0,
  }).remote;
}

const WINDOW = { epicId: "factory", timezone: "UTC", windowDays: 30 };

describe("the sample dashboard", () => {
  it("counts a total as the sum of its days", async () => {
    const { session } = sample();
    const query = {
      per: null,
      groupBy: null,
      filters: {
        traffic: "external" as const,
        origins: null,
        kinds: null,
        labels: null,
      },
    };
    const metrics = await session.sendUnary(
      "host.factory.metrics",
      {
        ...WINDOW,
        queries: (["usage.cost", "work.firstDeliveries"] as const).flatMap(
          (metric) =>
            (["day", "total"] as const).map((bucket) => ({
              ...query,
              queryId: `${metric}-${bucket}`,
              metric,
              bucket,
            })),
        ),
      },
      null,
      null,
      null,
      undefined,
      false,
      null,
    );
    const agents = await session.sendUnary(
      "host.work.agents",
      { ...WINDOW, window: null },
      null,
      null,
      null,
      undefined,
      false,
      null,
    );
    const [costByDay, cost, deliveredByDay, delivered] = metrics.results.map(
      (result) => {
        if (result.status !== "ok") throw new Error(result.status);
        return {
          days: result.rows.reduce((sum, row) => sum + row.count, 0),
          total: result.total.count,
        };
      },
    );
    expect(costByDay.days).toBe(cost.total);
    expect(deliveredByDay.days).toBe(delivered.total);
    expect(agents.totals.delivered).toBe(delivered.total);
    expect(agents.totals.costUsd).toBeCloseTo(cost.total / 1_000_000);
    expect(
      agents.rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0),
    ).toBeCloseTo(cost.total / 1_000_000);
  });

  it("changes what is read, and turns down a change to an old tab", async () => {
    const { session } = sample();
    const get = () =>
      session.sendUnary(
        "host.factory.dashboard.get",
        { epicId: "factory" },
        null,
        null,
        null,
        undefined,
        false,
        null,
      );
    const rename = (title: string) =>
      session.sendUnary(
        "host.factory.dashboard.edit",
        {
          epicId: "factory",
          operationId: title,
          versions: { layout: null, tabs: { quality: 1 } },
          edits: [{ op: "renameTab", tabId: "quality", title }],
        },
        null,
        null,
        null,
        undefined,
        false,
        null,
      );
    expect((await rename("Quality")).outcome).toBe("applied");
    expect((await rename("Speed")).outcome).toBe("stale");
    const after = await get();
    expect(after.tabs.map((tab) => tab.title)).toContain("Quality");
    // The added tab has changed since, so adding it can't be undone.
    const undone = await session.sendUnary(
      "host.factory.dashboard.undo",
      { epicId: "factory", changeSetId: "added-quality", operationId: "u" },
      null,
      null,
      null,
      undefined,
      false,
      null,
    );
    expect(undone.outcome).toBe("stale");
    const kept = await session.sendUnary(
      "host.factory.dashboard.request",
      {
        action: "keep",
        epicId: "factory",
        operationId: "k",
        requestId: "preview-triage",
      },
      null,
      null,
      null,
      undefined,
      false,
      null,
    );
    expect(kept.outcome).toBe("applied");
    expect(kept.dashboard.previews).toEqual([]);
    expect((await get()).tabs.map((tab) => tab.tabId)).toContain("triage");
  });

  it("answers the work, usage and charges a factory screen asks for", async () => {
    const { session } = sample();
    const list = await session.sendUnary(
      "host.work.items.list",
      {
        ...WINDOW,
        kinds: null,
        labels: null,
        limit: 50,
        cursor: null,
        basis: "updated",
        state: null,
        producerAgentId: null,
        search: null,
      },
      null,
      null,
      null,
      undefined,
      false,
      null,
    );
    expect(list.items.length).toBe(list.counts?.all);
    for (const { itemId } of list.items)
      await session.sendUnary(
        "host.work.items.read",
        { epicId: "factory", itemId },
        null,
        null,
        null,
        undefined,
        false,
        null,
      );
    for (const name of ["review.wait_minutes", "tests.pass_rate"])
      for (const bucket of ["total", "day"] as const)
        await session.sendUnary(
          "host.factory.metrics.custom",
          {
            ...WINDOW,
            query: { name, version: 1, bucket, labels: null },
          },
          null,
          null,
          null,
          undefined,
          false,
          null,
        );
    for (const chatId of [null, "factory-fixer"])
      await session.sendUnary(
        "host.usage.summary",
        {
          timezone: "UTC",
          windowDays: 30,
          epicId: chatId === null ? "factory" : null,
          chatId,
          window: "epic",
          owner: null,
        },
        null,
        null,
        null,
        undefined,
        false,
        null,
      );
    await session.sendUnary(
      "host.usage.sandboxSummary",
      {
        epicId: "factory",
        owner: null,
        timezone: "UTC",
        windowDays: 30,
        page: { limit: 10, cursor: null, sortBy: "charge" },
        sandboxId: null,
      },
      null,
      null,
      null,
      undefined,
      false,
      null,
    );
  });
});
