import { createElement } from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostNotificationsCloudFeedRowV17 } from "@traycer/protocol/host/notifications/contracts";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import {
  rowFromHostEntry,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import {
  groupNeedsYouByEpic,
  needsYouReasonOf,
  selectNeedsYouItems,
  useNeedsYouItems,
  withLiveTitles,
  type NeedsYouReason,
} from "@/stores/notifications/needs-you-items";
import { botServiceEntry } from "@/stores/notifications/__tests__/bot-service-row-fixture";

/**
 * `selectNeedsYouItems` / `needsYouReasonOf`: the pure selector behind
 * the Notifications drawer's Needs you group and its count. Rows are built by hand rather
 * than through a live store, since the selector's contract is entirely a
 * function of the merged row - resolution, host kind, and payload. The group's
 * order and its exclusions through the real store are
 * `notifications-popover.test.tsx`'s.
 */

function buildRow(
  overrides: Partial<MergedNotificationRow>,
): MergedNotificationRow {
  return {
    feedId: "host:approval-1",
    source: "host",
    sourceId: "approval-1",
    createdAt: 1_000,
    readAt: null,
    title: "Deploy checkout fix",
    body: "",
    payload: {
      kind: "approval",
      epicId: "epic-1",
      chatId: "chat-1",
      approvalId: "approval-1",
      sessionId: undefined,
      artifactId: undefined,
    },
    hostKind: "approval.requested",
    appLocalKind: null,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    sourceRef: "approval-1",
    originHostId: "host-a",
    category: "task",
    ...overrides,
  };
}

const INTERVIEW_PAYLOAD: MergedNotificationRow["payload"] = {
  kind: "interview",
  epicId: "epic-1",
  chatId: "chat-1",
  interviewBlockId: undefined,
};

const REASON_CASES: ReadonlyArray<
  readonly [string, Partial<MergedNotificationRow>, NeedsYouReason | null]
> = [
  ["an unresolved approval", {}, "approval"],
  [
    "an unresolved interview",
    { hostKind: "interview.requested", payload: INTERVIEW_PAYLOAD },
    "reply",
  ],
  [
    "an agent's question request",
    {
      hostKind: "request.opened",
      requestKind: "input",
      payload: INTERVIEW_PAYLOAD,
    },
    "reply",
  ],
  [
    "an agent's permission request",
    {
      hostKind: "request.opened",
      requestKind: "permission",
      payload: INTERVIEW_PAYLOAD,
    },
    "approval",
  ],
  [
    "an agent's secret request",
    {
      hostKind: "request.opened",
      requestKind: "secret",
      payload: INTERVIEW_PAYLOAD,
    },
    "secret",
  ],
  [
    "a resolved request an agent raised",
    { hostKind: "request.opened", resolvedAt: 2_000 },
    null,
  ],
  // Auto-judge never files an approval otherwise.
  ["a resolved approval", { resolvedAt: 2_000 }, null],
  [
    "a resolved interview",
    { hostKind: "interview.requested", resolvedAt: 2_000 },
    null,
  ],
  // Read vs unread does not matter.
  ["an already-read but unresolved prompt", { readAt: 1_500 }, "approval"],
  [
    "browser.human.needed",
    { hostKind: "browser.human.needed", payload: null },
    null,
  ],
  [
    "any other host kind, e.g. a stopped-agent failure",
    { hostKind: "agent.stopped", severity: "failure", payload: null },
    null,
  ],
  [
    "a row with no host kind (app-local)",
    { source: "app-local", hostKind: null },
    null,
  ],
];

describe("needsYouReasonOf", () => {
  it.each(REASON_CASES)("reads %s as %s", (_name, overrides, expected) => {
    expect(needsYouReasonOf(buildRow(overrides))).toBe(expected);
  });
});

describe("selectNeedsYouItems", () => {
  it("assigns 'Approval requested' / 'Question waiting' asks per reason", () => {
    const approval = selectNeedsYouItems([buildRow({})], () => null);
    expect(approval[0]?.ask).toBe("Approval requested");

    const interview = selectNeedsYouItems(
      [
        buildRow({
          hostKind: "interview.requested",
          payload: INTERVIEW_PAYLOAD,
        }),
      ],
      () => null,
    );
    expect(interview[0]?.ask).toBe("Question waiting");
  });

  it.each([
    {
      cause: "credits" as const,
      account: null,
      ask: "Out of credits",
    },
    {
      cause: "sign_in" as const,
      account: "Priya’s Account",
      ask: "Priya’s Account can’t be used right now",
    },
    {
      cause: "sign_in" as const,
      account: null,
      ask: "Its AI account can’t be used right now",
    },
    {
      cause: "access_ended" as const,
      account: null,
      ask: "Slack access ended",
    },
  ])("asks '$ask' for a bot kept from answering", ({ cause, account, ask }) => {
    const row = rowFromHostEntry(
      botServiceEntry({
        epicId: "epic-1",
        chatId: "chat-1",
        updatedAt: 1_000,
        stop: { cause, account },
      }),
    );

    expect(
      selectNeedsYouItems([row], () => null).map((item) => [
        item.reason,
        item.ask,
      ]),
    ).toEqual([[cause, ask]]);
  });

  it("makes no item of a post that did not go out", () => {
    const rows = (["post_failed", "credits"] as const).map((cause) =>
      rowFromHostEntry({
        ...botServiceEntry({
          epicId: "epic-1",
          chatId: "chat-1",
          updatedAt: 1_000,
          stop: { cause, account: null },
        }),
        readAt: 1_000,
      }),
    );

    expect(
      selectNeedsYouItems(rows, () => null).map((item) => item.reason),
    ).toEqual(["credits"]);
  });

  it("reads taskTitle from the row's title", () => {
    const items = selectNeedsYouItems(
      [buildRow({ title: "Ship the release" })],
      () => null,
    );
    expect(items[0]?.taskTitle).toBe("Ship the release");
  });

  it("reads agentTitle from the injected resolver, per row", () => {
    const items = selectNeedsYouItems(
      [buildRow({ feedId: "host:x", sourceId: "x" })],
      (row) => (row.feedId === "host:x" ? "Deploy agent" : null),
    );
    expect(items[0]?.agentTitle).toBe("Deploy agent");
  });
});

describe("groupNeedsYouByEpic", () => {
  it("groups approvals and interviews by the epic they name, dropping an epic-less approval", () => {
    const items = selectNeedsYouItems(
      [
        buildRow({ feedId: "host:a", sourceId: "a" }),
        buildRow({
          feedId: "host:b",
          sourceId: "b",
          hostKind: "interview.requested",
          payload: INTERVIEW_PAYLOAD,
        }),
        buildRow({
          feedId: "host:c",
          sourceId: "c",
          hostKind: "interview.requested",
          payload: {
            kind: "interview",
            epicId: "epic-2",
            chatId: "chat-2",
            interviewBlockId: undefined,
          },
        }),
        buildRow({
          feedId: "host:d",
          sourceId: "d",
          payload: {
            kind: "approval",
            epicId: undefined,
            chatId: "chat-1",
            approvalId: "approval-1",
            sessionId: undefined,
            artifactId: undefined,
          },
        }),
      ],
      () => null,
    );

    const groups = groupNeedsYouByEpic(items);

    expect([...groups.keys()]).toEqual(["epic-1", "epic-2"]);
    expect(groups.get("epic-1")?.map((item) => item.row.sourceId)).toEqual([
      "a",
      "b",
    ]);
    expect(groups.get("epic-2")?.map((item) => item.row.sourceId)).toEqual([
      "c",
    ]);
  });
});

/**
 * `useNeedsYouItems` against a real `useCloudNotificationsStore` snapshot
 * The cloud store keys its rows by `cloudNotificationFeedId`,
 * not by the bare `entryId`, so this exercises the actual wiring the pure
 * selector's hand-built rows above cannot catch.
 */
describe("useNeedsYouItems (cloud store wiring)", () => {
  beforeEach(() => {
    useCloudNotificationsStore.getState().reset();
  });

  afterEach(() => {
    useCloudNotificationsStore.getState().reset();
  });

  function cloudApprovalRow(
    entryId: string,
    chatTitle: string,
  ): HostNotificationsCloudFeedRowV17 {
    return {
      entryId,
      originHostId: "host-a",
      coalesceKey: "approval.requested:chat-1",
      entry: {
        id: entryId,
        updatedAt: 1_000,
        readAt: null,
        kind: "approval.requested",
        sourceRef: entryId,
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId: "epic-1",
        chatId: "chat-1",
        payload: {
          kind: "approval",
          epicId: "epic-1",
          chatId: "chat-1",
          chatTitle: "Fallback title",
          taskTitle: "Fallback title",
          approvalId: entryId,
        },
      },
      presentation: { epicTitle: "Epic", chatTitle },
    };
  }

  it("reads a cloud item's agentTitle from its chatTitle, keyed by feedId not the bare entryId", () => {
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [cloudApprovalRow("approval-1", "Deploy checkout fix")],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
        version: 1,
      });
    });

    const { result } = renderHook(() => useNeedsYouItems("all"), {
      wrapper: (props: { readonly children: React.ReactNode }) =>
        createElement(
          NotificationFeedModeContext.Provider,
          { value: "cloud" },
          props.children,
        ),
    });

    expect(result.current).toHaveLength(1);
    expect(result.current[0]?.agentTitle).toBe("Deploy checkout fix");
  });
});

describe("withLiveTitles", () => {
  // Filed as "Untitled agent" under task "Deploy checkout fix" (`buildRow`).
  const filed = selectNeedsYouItems([buildRow({})], () => "Untitled agent")[0];

  it.each([
    [
      "the chat's own title, when this window holds the chat",
      null,
      { title: "Using Ask Question Tool", hostId: null },
      "Using Ask Question Tool",
    ],
    [
      "no name, when the chat it holds is untitled",
      null,
      { title: null, hostId: null },
      null,
    ],
    [
      "the filed name, when it holds no record of the chat",
      null,
      null,
      "Untitled agent",
    ],
    [
      "no name, when the chat's title only repeats the filed task's",
      null,
      { title: "Deploy checkout fix", hostId: null },
      null,
    ],
    [
      "no name, when the chat's title only repeats the task's own title",
      "Checkout",
      { title: "Checkout", hostId: null },
      null,
    ],
  ] as const)("names the agent by %s", (_name, task, agent, expected) => {
    expect(withLiveTitles(filed, task, agent).agentTitle).toBe(expected);
  });

  it("names the task by its own title where this window holds it, else by the filed one", () => {
    expect(withLiveTitles(filed, "Checkout", null).taskTitle).toBe("Checkout");
    expect(withLiveTitles(filed, null, null).taskTitle).toBe(
      "Deploy checkout fix",
    );
  });

  describe("for a row that says who it is from", () => {
    const docsBot = { chatId: "bot-1", title: "Docs bot", appearance: null };
    const withSender = (
      chatSender: NonNullable<MergedNotificationRow["chatSender"]>,
    ) =>
      selectNeedsYouItems(
        [buildRow({ chatSender })],
        () => "Untitled agent",
      )[0];

    it.each([
      [
        "a bot by its live name over the filed one",
        { chatKind: "bot", bot: docsBot },
        { title: "Docs bot (renamed)", hostId: null },
        "Docs bot (renamed)",
      ],
      [
        "a bot named as its task by that name",
        { chatKind: "bot", bot: null },
        { title: "Deploy checkout fix", hostId: null },
        "Deploy checkout fix",
      ],
      [
        "a worker named as its task as Worker",
        { chatKind: "agent", bot: null },
        { title: "Deploy checkout fix", hostId: null },
        "Worker",
      ],
      [
        "an unnamed worker as Worker",
        { chatKind: "agent", bot: null },
        { title: null, hostId: null },
        "Worker",
      ],
      [
        "a thread by its name and its bot",
        { chatKind: "thread", bot: docsBot },
        { title: "Release notes", hostId: null },
        "Release notes · Docs bot",
      ],
    ] as const)("names %s", (_name, sender, agent, expected) => {
      expect(withLiveTitles(withSender(sender), null, agent).agentTitle).toBe(
        expected,
      );
    });

    describe("for an approval whose sender names another host than a same-id live chat", () => {
      const threadOnHostB = {
        chatKind: "thread",
        hostId: "host-b",
        bot: docsBot,
      } as const;
      // Filed as "Release notes" by the row itself.
      const filedOnB = () =>
        selectNeedsYouItems(
          [buildRow({ chatSender: threadOnHostB })],
          () => "Release notes",
        )[0];

      it("names the chat by its filed name, not the other host's title", () => {
        expect(
          withLiveTitles(filedOnB(), null, {
            title: "Host A bot",
            hostId: "host-a",
          }).agentTitle,
        ).toBe("Release notes · Docs bot");
      });

      it("names the chat by the live title when it is on the sender's host", () => {
        expect(
          withLiveTitles(filedOnB(), null, {
            title: "Renamed notes",
            hostId: "host-b",
          }).agentTitle,
        ).toBe("Renamed notes · Docs bot");
      });
    });

    it("names no sender line for a malformed approval, which carries no sender", () => {
      const row = rowFromHostEntry({
        id: "approval-malformed",
        updatedAt: 1_000,
        readAt: null,
        kind: "approval.requested",
        sourceRef: "approval-malformed",
        severity: "needs_action",
        outcome: null,
        resolvedAt: null,
        epicId: "epic-1",
        chatId: "chat-1",
        payload: {
          kind: "approval",
          epicId: "epic-1",
          chatId: "chat-1",
          chatTitle: "Deploy fix",
          taskTitle: "Checkout",
          sender: { chatKind: "thread", hostId: "host-b", bot: docsBot },
        },
      });
      const [item] = selectNeedsYouItems([row], () => "Deploy fix");

      expect(item).toBeDefined();
      expect(withLiveTitles(item, null, null).agentTitle).toBe("Deploy fix");
    });
  });
});
