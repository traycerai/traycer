import { use, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { COURIER_PERSON_RECIPIENT } from "@traycer/protocol/host/courier/constants";
import type { PrLightItem } from "@traycer/protocol/host/pr-schemas";
import { makeMessage } from "@/components/chat/__tests__/chat-message-fixtures";
import {
  CourierPullRequestCardsContext,
  type CourierPullRequestCards,
} from "@/components/courier/courier-thread-context";
import { CourierThreadProvider } from "@/components/courier/courier-thread-provider";
import { projectCourierTranscript } from "@/components/courier/courier-transcript-projection";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import type {
  ChatMessage,
  MessageSegment,
  ToolSegment,
} from "@/stores/composer/chat-store";

/**
 * Where the real provider places a bot chat's pull request card, over rows
 * projected by the real bot-view projection: never only where the agent's own
 * prose was drawn.
 */

const PULL_REQUEST: PrLightItem = {
  githubHost: "github.com",
  base: { owner: "acme", repo: "app", prNumber: 42 },
  prUrl: "https://github.com/acme/app/pull/42",
  state: "open",
  liveness: "live",
  observedAt: 1_000,
  isDraft: false,
  title: "Add the thing",
  baseRefName: "main",
  headRefName: "feature/thing",
  additions: 10,
  deletions: 2,
  checksRollup: null,
  reviewDecision: null,
  commentCount: 0,
  updatedAt: null,
  repoIdentifier: { owner: "acme", repo: "app" },
  repoRole: "superproject",
  linkGroupKey: null,
  owners: [],
};

/** What the chat's pull request query answers, per case. */
const query = vi.hoisted(() => ({
  items: new Array<PrLightItem>(),
}));

vi.mock("@/hooks/pr/use-owner-pr-references", () => ({
  useOwnerPrItems: () => query.items,
}));

beforeEach(() => {
  query.items = [PULL_REQUEST];
});

afterEach(() => {
  cleanup();
});

function pullRequest(prNumber: number): PrLightItem {
  return {
    ...PULL_REQUEST,
    base: { owner: "acme", repo: "app", prNumber },
    prUrl: `https://github.com/acme/app/pull/${String(prNumber)}`,
  };
}

function send(id: string, message: string): ToolSegment {
  return tool({
    id,
    toolName: "mcp__traycer_a2a__traycer_send_message",
    command: null,
    send: message,
  });
}

function openPr(id: string): ToolSegment {
  return tool({
    id,
    toolName: "Bash",
    command: "gh pr create --fill",
    send: null,
  });
}

function person(index: number, content: string): ChatMessage {
  return { ...makeMessage(index, "user"), content };
}

function bot(
  index: number,
  segments: ReadonlyArray<MessageSegment>,
  running: boolean,
): ChatMessage {
  return {
    ...makeMessage(index, "assistant"),
    segments: [...segments],
    runState: running ? "running" : null,
    completedAt: running ? null : index + 1,
  };
}

/** Another agent's message into the chat, which the bot view does not draw. */
function fromAgent(index: number, content: string): ChatMessage {
  return {
    ...makeMessage(index, "user"),
    content,
    agentSenderInfo: {
      agentId: "agent-other",
      senderTitle: "Another agent",
      expectReply: false,
      responseId: null,
    },
  };
}

/** The person's steer, between two rows of the turn it steered. */
function steer(index: number, content: string): ChatMessage {
  return {
    ...person(index, content),
    steerBadge: { status: "steered", mode: null },
  };
}

/**
 * One row of a turn a steer split, which all share the host's turn id; only
 * the last carries the turn's end.
 */
function slice(
  index: number,
  segments: ReadonlyArray<MessageSegment>,
  last: boolean,
): ChatMessage {
  return {
    ...makeMessage(index, "assistant"),
    segments: [...segments],
    turnId: "steered-turn",
    completedAt: last ? index + 1 : null,
  };
}

function tool(input: {
  readonly id: string;
  readonly toolName: string;
  readonly command: string | null;
  readonly send: string | null;
}): ToolSegment {
  return {
    id: input.id,
    kind: "tool",
    toolName: input.toolName,
    inputSummary: input.command,
    inputDetail:
      input.command === null
        ? null
        : { kind: "command", command: input.command },
    taskTodoItems: null,
    error: null,
    agentMessageSend:
      input.send === null
        ? null
        : {
            receiverAgentId: COURIER_PERSON_RECIPIENT,
            message: input.send,
            responseId: `${input.id}-response`,
            expectReply: false,
          },
    managedCommand: null,
    agentMessageReceipt: null,
    agentMessageDelivery: null,
    botSendReceipt: null,
    status: "completed",
    isStreaming: false,
    endState: null,
    stopped: false,
    progress: null,
    backgroundOutput: null,
    backgroundTask: false,
    imageResults: [],
    artifact: null,
    mcpApp: null,
    feedbackDraft: null,
    startedAt: 1,
    durationMs: null,
    parentId: null,
  };
}

const OPEN_PR = tool({
  id: "open-pr",
  toolName: "Bash",
  command: "gh pr create --fill",
  send: null,
});

const PROSE: MessageSegment = {
  id: "prose",
  kind: "text",
  markdown: "Opened the pull request.",
  isStreaming: false,
};

function turn(
  segments: ReadonlyArray<MessageSegment>,
): ReadonlyArray<ChatMessage> {
  return [
    { ...makeMessage(0, "user"), content: "open a PR" },
    { ...makeMessage(1, "assistant"), segments: [...segments], completedAt: 2 },
  ];
}

/** The placement the provider hands the rows, for `sourceRows`. */
function placementFor(
  sourceRows: ReadonlyArray<ChatMessage>,
): CourierPullRequestCards | null {
  return placementWithOld(sourceRows, null);
}

/** The placement when `isOldMessage` says which rows are an old chat's folded conversation. */
function placementWithOld(
  sourceRows: ReadonlyArray<ChatMessage>,
  isOldMessage: ((message: ChatMessage) => boolean) | null,
): CourierPullRequestCards | null {
  let seen: CourierPullRequestCards | null = null;
  function Probe(): ReactNode {
    seen = use(CourierPullRequestCardsContext);
    return null;
  }
  const projected = projectCourierTranscript({
    messages: sourceRows,
    judgingApprovalIds: new Set(),
  });
  render(
    <CourierThreadProvider
      isOldMessage={isOldMessage}
      previousAt={null}
      rows={transcriptListRows({
        window: null,
        rendered: projected,
        splitLongTurns: true,
        oldHistory: null,
      })}
      sourceRows={sourceRows}
      epicId="task"
      hostId="host"
      chatId="bot"
    >
      <Probe />
    </CourierThreadProvider>,
  );
  return seen;
}

function cardsBy(
  cards: CourierPullRequestCards | null,
): ReadonlyArray<readonly [string, string, number]> {
  if (cards === null) return [];
  return [
    ...[...cards.byBubble].map(
      ([key, prs]) => ["bubble", key, prs.length] as const,
    ),
    ...[...cards.byMessageId].map(
      ([key, prs]) => ["row", key, prs.length] as const,
    ),
    ...[...cards.aboveMessageId].map(
      ([key, prs]) => ["above", key, prs.length] as const,
    ),
    ...(cards.standalone.length === 0
      ? []
      : [["standalone", "", cards.standalone.length] as const]),
  ];
}

describe("a bot chat's pull request card", () => {
  it("still shows for a turn that opened it and ended on prose the bot view does not draw, after the person's message", () => {
    const rows = turn([OPEN_PR, PROSE]);
    expect(
      projectCourierTranscript({
        messages: rows,
        judgingApprovalIds: new Set(),
      }).map((row) => row.role),
    ).toEqual(["user"]);
    expect(cardsBy(placementFor(rows))).toEqual([["row", rows[0].id, 1]]);
  });

  it("still follows the bot's send that reports it", () => {
    const rows = turn([
      OPEN_PR,
      PROSE,
      tool({
        id: "send",
        toolName: "mcp__traycer_a2a__traycer_send_message",
        command: null,
        send: "The pull request is up.",
      }),
    ]);
    expect(cardsBy(placementFor(rows))).toEqual([
      ["bubble", `${rows[1].id}:send`, 1],
    ]);
  });

  it("keeps each card in the exchange that made it, though only the later exchange has a send", () => {
    query.items = [pullRequest(42), pullRequest(43)];
    const rows = [
      person(0, "open a PR for the fix"),
      bot(1, [openPr("open-42"), PROSE], false),
      person(2, "and one for the docs"),
      bot(
        3,
        [openPr("open-43"), PROSE, send("send-43", "PR 43 is up.")],
        false,
      ),
    ];
    expect(cardsBy(placementFor(rows))).toEqual([
      ["bubble", `${rows[3].id}:send-43`, 1],
      ["row", rows[0].id, 1],
    ]);
  });

  it("draws one card for a pull request a send reports and the query finds", () => {
    query.items = [pullRequest(42)];
    const rows = [
      person(0, "open a PR"),
      bot(1, [openPr("open-42"), send("send-42", "PR 42 is up.")], false),
    ];
    expect(cardsBy(placementFor(rows))).toEqual([
      ["bubble", `${rows[1].id}:send-42`, 1],
    ]);
  });

  it("keeps an earlier turn's card in its exchange while a later turn runs", () => {
    query.items = [pullRequest(42)];
    const rows = [
      person(0, "open a PR"),
      bot(1, [openPr("open-42"), PROSE], false),
      person(2, "now check the tests"),
      bot(3, [send("send-running", "On it.")], true),
    ];
    expect(cardsBy(placementFor(rows))).toEqual([["row", rows[0].id, 1]]);
  });

  it("keeps the place of a pull request opened before any drawn row, above the first row, not under a later reply", () => {
    query.items = [pullRequest(42), pullRequest(43)];
    const rows = [
      fromAgent(0, "Open a PR for the flaky test."),
      bot(1, [openPr("open-42"), PROSE], false),
      person(2, "and one for the docs"),
      bot(3, [openPr("open-43"), send("send-43", "PR 43 is up.")], false),
    ];
    expect(cardsBy(placementFor(rows))).toEqual([
      ["bubble", `${rows[3].id}:send-43`, 1],
      ["above", rows[2].id, 1],
    ]);
  });

  it("draws every card on its own while the conversation draws no row, and by the rules once one is drawn", () => {
    query.items = [pullRequest(42)];
    const started = [
      fromAgent(0, "Open a PR for the flaky test."),
      bot(1, [openPr("open-42"), PROSE], false),
    ];
    expect(cardsBy(placementFor(started))).toEqual([["standalone", "", 1]]);

    cleanup();
    const replied = [...started, person(2, "Thanks. What's in it?")];
    expect(cardsBy(placementFor(replied))).toEqual([
      ["above", replied[2].id, 1],
    ]);
  });

  it("keeps a card with its own turn's send across a steer, when the bot view draws nothing of the turn before the steer", () => {
    query.items = [pullRequest(42)];
    const rows = [
      person(0, "open a PR"),
      slice(1, [openPr("open-42"), PROSE], false),
      steer(2, "and mention the docs"),
      slice(3, [send("send-42", "PR 42 is up.")], true),
    ];
    expect(cardsBy(placementFor(rows))).toEqual([
      ["bubble", `${rows[3].id}:send-42`, 1],
    ]);
  });

  it("ends the drawn row of its turn that holds the call, though the turn's send after a steer is in the next one", () => {
    query.items = [pullRequest(42)];
    const rows = [
      person(0, "open a PR"),
      slice(
        1,
        [send("send-start", "Opening it now."), openPr("open-42"), PROSE],
        false,
      ),
      steer(2, "and mention the docs"),
      slice(3, [send("send-42", "PR 42 is up.")], true),
    ];
    expect(cardsBy(placementFor(rows))).toEqual([["row", rows[1].id, 1]]);
  });

  it("puts a call after a steer that the bot view does not draw at its turn's last drawn row, not after the steer or under a later turn", () => {
    query.items = [pullRequest(42)];
    const rows = [
      person(0, "open a PR"),
      slice(1, [send("send-start", "Opening it now.")], false),
      steer(2, "and mention the docs"),
      slice(3, [openPr("open-42"), PROSE], true),
      person(4, "thanks, now check the tests"),
      bot(5, [send("send-next", "Tests pass.")], false),
    ];
    expect(cardsBy(placementFor(rows))).toEqual([["row", rows[1].id, 1]]);
  });
});

/** A pull request of `owner/repo`, which the chat's query finds. */
function repoPullRequest(
  owner: string,
  repo: string,
  prNumber: number,
): PrLightItem {
  return {
    ...PULL_REQUEST,
    base: { owner, repo, prNumber },
    prUrl: `https://github.com/${owner}/${repo}/pull/${String(prNumber)}`,
    repoIdentifier: { owner, repo },
  };
}

/** A call to `gh pr create` as the bot ran it. */
function createCommand(id: string, command: string): ToolSegment {
  return tool({ id, toolName: "Bash", command, send: null });
}

/**
 * Where each pull request's card went: `kind:key` of its place, by the
 * `owner/repo#number` of its pull request.
 */
function placesOf(
  cards: CourierPullRequestCards | null,
): Readonly<Record<string, string>> {
  const places: Record<string, string> = {};
  if (cards === null) return places;
  const maps = [
    ["bubble", cards.byBubble],
    ["row", cards.byMessageId],
    ["above", cards.aboveMessageId],
  ] as const;
  for (const [kind, map] of maps) {
    for (const [key, prs] of map) {
      for (const pr of prs) {
        const base = pr.base;
        if (base === null) continue;
        places[`${base.owner}/${base.repo}#${String(base.prNumber)}`] =
          `${kind}:${key}`;
      }
    }
  }
  return places;
}

/**
 * One exchange per call: the person asks, the bot makes the call, and its
 * send closes the exchange, so each call's card goes under that send's
 * bubble.
 */
function exchanges(calls: ReadonlyArray<ToolSegment>): {
  readonly rows: ReadonlyArray<ChatMessage>;
  readonly bubbleOf: (index: number) => string;
} {
  const rows = calls.flatMap((call, index) => [
    person(index * 2, `request ${String(index)}`),
    bot(index * 2 + 1, [call, send(`send-${String(index)}`, "Done.")], false),
  ]);
  return {
    rows,
    bubbleOf: (index) =>
      `bubble:${rows[index * 2 + 1].id}:send-${String(index)}`,
  };
}

describe("a bot chat's pull request cards across repositories", () => {
  it("pairs each card with the call that opened a pull request in its own repository, not by number across repositories", () => {
    query.items = [
      repoPullRequest("acme", "a", 12),
      repoPullRequest("acme", "b", 7),
    ];
    const { rows, bubbleOf } = exchanges([
      createCommand("open-a", "gh pr create --repo acme/a --fill"),
      createCommand("open-b", "gh pr create --repo acme/b --fill"),
    ]);

    expect(placesOf(placementFor(rows))).toEqual({
      "acme/a#12": bubbleOf(0),
      "acme/b#7": bubbleOf(1),
    });
  });

  it("pairs interleaved numbers within each repository, in number order, whichever way the repository is named", () => {
    query.items = [
      repoPullRequest("acme", "a", 5),
      repoPullRequest("acme", "b", 7),
      repoPullRequest("acme", "a", 9),
    ];
    const { rows, bubbleOf } = exchanges([
      createCommand("open-1", "gh pr create -R acme/b --fill"),
      createCommand("open-2", "gh pr create --repo=acme/a --fill"),
      createCommand("open-3", "gh pr create --repo acme/a --fill"),
    ]);

    expect(placesOf(placementFor(rows))).toEqual({
      "acme/b#7": bubbleOf(0),
      "acme/a#5": bubbleOf(1),
      "acme/a#9": bubbleOf(2),
    });
  });

  it("reads the repository of a create tool's call from its owner and repo fields", () => {
    query.items = [
      repoPullRequest("acme", "a", 3),
      repoPullRequest("acme", "b", 8),
    ];
    const createTool: ToolSegment = {
      ...tool({
        id: "open-tool",
        toolName: "mcp__github__create_pull_request",
        command: null,
        send: null,
      }),
      inputDetail: {
        kind: "fields",
        entries: [
          { key: "owner", label: "Owner", value: "acme" },
          { key: "repo", label: "Repo", value: "b" },
        ],
      },
    };
    const { rows, bubbleOf } = exchanges([
      createTool,
      createCommand("open-a", "gh pr create --repo acme/a --fill"),
    ]);

    expect(placesOf(placementFor(rows))).toEqual({
      "acme/b#8": bubbleOf(0),
      "acme/a#3": bubbleOf(1),
    });
  });

  it("keeps the number-order placement for calls that state no repository", () => {
    query.items = [
      repoPullRequest("acme", "b", 9),
      repoPullRequest("acme", "a", 5),
    ];
    const { rows, bubbleOf } = exchanges([
      createCommand("open-1", "gh pr create --fill"),
      createCommand("open-2", "gh pr create --fill"),
    ]);

    expect(placesOf(placementFor(rows))).toEqual({
      "acme/a#5": bubbleOf(0),
      "acme/b#9": bubbleOf(1),
    });
  });
});

describe("a bot chat's pull request cards when only some calls state a repository", () => {
  it("never pairs a repository's cards worse than by number: a plain call first, then one naming the repository", () => {
    query.items = [
      repoPullRequest("acme", "a", 1),
      repoPullRequest("acme", "a", 2),
    ];
    const { rows, bubbleOf } = exchanges([
      createCommand("open-1", "gh pr create --fill"),
      createCommand("open-2", "gh pr create --repo acme/a --fill"),
    ]);

    expect(placesOf(placementFor(rows))).toEqual({
      "acme/a#1": bubbleOf(0),
      "acme/a#2": bubbleOf(1),
    });
  });

  it("gives the plain call to the repository no call names, and the named call to its own", () => {
    query.items = [
      repoPullRequest("acme", "b", 2),
      repoPullRequest("acme", "a", 3),
    ];
    const { rows, bubbleOf } = exchanges([
      createCommand("open-1", "gh pr create --fill"),
      createCommand("open-2", "gh pr create --repo acme/b --fill"),
    ]);

    expect(placesOf(placementFor(rows))).toEqual({
      "acme/a#3": bubbleOf(0),
      "acme/b#2": bubbleOf(1),
    });
  });

  it("keeps number order within one repository when two plain calls come before the one that names it", () => {
    query.items = [
      repoPullRequest("acme", "a", 1),
      repoPullRequest("acme", "a", 2),
      repoPullRequest("acme", "a", 3),
    ];
    const { rows, bubbleOf } = exchanges([
      createCommand("open-1", "gh pr create --fill"),
      createCommand("open-2", "gh pr create --fill"),
      createCommand("open-3", "gh pr create --repo acme/a --fill"),
    ]);

    expect(placesOf(placementFor(rows))).toEqual({
      "acme/a#1": bubbleOf(0),
      "acme/a#2": bubbleOf(1),
      "acme/a#3": bubbleOf(2),
    });
  });
});

describe("a bot chat's leftover pull request cards", () => {
  const PRS = [
    repoPullRequest("acme", "a", 2),
    repoPullRequest("acme", "b", 1),
    repoPullRequest("acme", "b", 2),
    repoPullRequest("acme", "b", 4),
  ];

  it("goes to the newest call that names no repository or its own, not to a call naming another one", () => {
    query.items = PRS;
    const { rows, bubbleOf } = exchanges([
      createCommand("open-1", "gh pr create --fill"),
      createCommand("open-2", "gh pr create --fill"),
      createCommand("open-3", "gh pr create --repo acme/b --fill"),
    ]);

    expect(placesOf(placementFor(rows))).toEqual({
      "acme/b#1": bubbleOf(0),
      "acme/b#2": bubbleOf(1),
      "acme/a#2": bubbleOf(1),
      "acme/b#4": bubbleOf(2),
    });
  });

  it("goes to the newest call that names no repository when only one call names none", () => {
    query.items = PRS;
    const { rows, bubbleOf } = exchanges([
      createCommand("open-1", "gh pr create --fill"),
      createCommand("open-2", "gh pr create --repo acme/b --fill"),
      createCommand("open-3", "gh pr create --repo acme/b --fill"),
      createCommand("open-4", "gh pr create --repo acme/b --fill"),
    ]);

    expect(placesOf(placementFor(rows))).toEqual({
      "acme/a#2": bubbleOf(0),
      "acme/b#1": bubbleOf(1),
      "acme/b#2": bubbleOf(2),
      "acme/b#4": bubbleOf(3),
    });
  });
});

describe("a folded old chat's pull request cards", () => {
  /** Two exchanges, one call each; the first exchange is the old conversation. */
  function oldThenNew() {
    const built = exchanges([
      createCommand("open-1", "gh pr create --fill"),
      createCommand("open-2", "gh pr create --fill"),
    ]);
    const oldIds = new Set([built.rows[0].id, built.rows[1].id]);
    return {
      ...built,
      isOld: (message: ChatMessage): boolean => oldIds.has(message.id),
    };
  }

  it("gives no card to a pull request an old call opened, and keeps the one a call below the fold opened", () => {
    query.items = [
      repoPullRequest("acme", "a", 1),
      repoPullRequest("acme", "a", 2),
    ];
    const { rows, bubbleOf, isOld } = oldThenNew();

    expect(placesOf(placementWithOld(rows, isOld))).toEqual({
      "acme/a#2": bubbleOf(1),
    });
  });

  it("still places both cards where their calls are when no row is old", () => {
    query.items = [
      repoPullRequest("acme", "a", 1),
      repoPullRequest("acme", "a", 2),
    ];
    const { rows, bubbleOf } = oldThenNew();

    expect(placesOf(placementWithOld(rows, () => false))).toEqual({
      "acme/a#1": bubbleOf(0),
      "acme/a#2": bubbleOf(1),
    });
  });

  it("places the old call's card in a chat that is not folded, as before", () => {
    query.items = [
      repoPullRequest("acme", "a", 1),
      repoPullRequest("acme", "a", 2),
    ];
    const { rows, bubbleOf } = oldThenNew();

    expect(placesOf(placementWithOld(rows, null))).toEqual({
      "acme/a#1": bubbleOf(0),
      "acme/a#2": bubbleOf(1),
    });
  });

  it("gives no card to a pull request no call opened, where an unfolded chat would give it the newest call's", () => {
    query.items = [
      repoPullRequest("acme", "a", 1),
      repoPullRequest("acme", "a", 2),
      repoPullRequest("acme", "a", 3),
    ];
    const { rows, bubbleOf, isOld } = oldThenNew();

    expect(placesOf(placementWithOld(rows, null))).toEqual({
      "acme/a#1": bubbleOf(0),
      "acme/a#2": bubbleOf(1),
      "acme/a#3": bubbleOf(1),
    });
    expect(placesOf(placementWithOld(rows, isOld))).toEqual({
      "acme/a#2": bubbleOf(1),
    });
  });

  it("gives no card at all when every call is old", () => {
    query.items = [repoPullRequest("acme", "a", 1)];
    const { rows } = oldThenNew();

    expect(placesOf(placementWithOld(rows, () => true))).toEqual({});
  });

  it("gives a pull request no call opened no card even with no call at all, in a folded chat", () => {
    query.items = [repoPullRequest("acme", "a", 1)];
    const rows = [person(0, "hello"), bot(1, [PROSE], false)];

    expect(placesOf(placementWithOld(rows, () => false))).toEqual({});
    expect(Object.keys(placesOf(placementWithOld(rows, null)))).toHaveLength(1);
  });

  it("pairs by repository among the calls below the fold, the old calls keeping their pull requests out of the pairing", () => {
    query.items = [
      repoPullRequest("acme", "a", 5),
      repoPullRequest("acme", "b", 7),
    ];
    const built = exchanges([
      createCommand("open-a", "gh pr create --repo acme/a --fill"),
      createCommand("open-b", "gh pr create --repo acme/b --fill"),
    ]);
    const oldIds = new Set([built.rows[0].id, built.rows[1].id]);

    expect(
      placesOf(
        placementWithOld(built.rows, (message) => oldIds.has(message.id)),
      ),
    ).toEqual({ "acme/b#7": built.bubbleOf(1) });
  });
});

describe("pull request placement using the shared protocol rule", () => {
  it("places a PR opened by a shell-wrapped command or github/create_pull_request under its own turn's bubble", () => {
    query.items = [repoPullRequest("acme", "a", 1)];

    const wrappedRows = [
      person(0, "open PR"),
      bot(
        1,
        [
          createCommand(
            "open-wrapped",
            "/bin/zsh -lc 'gh pr create --repo Acme/A --fill'",
          ),
          send("s", "PR is up."),
        ],
        false,
      ),
      person(2, "thanks"),
      bot(3, [send("u-send", "You're welcome.")], false),
    ];
    expect(placesOf(placementFor(wrappedRows))).toEqual({
      "acme/a#1": `bubble:${wrappedRows[1].id}:s`,
    });

    const githubTool: ToolSegment = {
      ...tool({
        id: "open-github-tool",
        toolName: "github/create_pull_request",
        command: null,
        send: null,
      }),
      inputDetail: {
        kind: "fields",
        entries: [
          { key: "owner", label: "Owner", value: "Acme" },
          { key: "repo", label: "Repo", value: "A" },
        ],
      },
    };
    const toolRows = [
      person(0, "open PR"),
      bot(1, [githubTool, send("s", "PR is up.")], false),
      person(2, "thanks"),
      bot(3, [send("u-send", "You're welcome.")], false),
    ];
    expect(placesOf(placementFor(toolRows))).toEqual({
      "acme/a#1": `bubble:${toolRows[1].id}:s`,
    });
  });

  it("pairs -R=Acme/A and -R=Acme/B calls in one slice with their respective bubbles", () => {
    query.items = [
      repoPullRequest("acme", "a", 99),
      repoPullRequest("acme", "b", 2),
    ];
    const rows = [
      person(0, "open both"),
      bot(
        1,
        [
          createCommand("open-a", "gh pr create -R=Acme/A --fill"),
          send("s", "A is up."),
          createCommand("open-b", "gh pr create -R=Acme/B --fill"),
          send("t", "B is up."),
        ],
        false,
      ),
    ];
    expect(placesOf(placementFor(rows))).toEqual({
      "acme/a#99": `bubble:${rows[1].id}:s`,
      "acme/b#2": `bubble:${rows[1].id}:t`,
    });
  });

  it("treats a comment-marker command as having no repository and never pairs by the commented path", () => {
    query.items = [
      repoPullRequest("acme", "real", 1),
      repoPullRequest("private-x", "local.txt", 9),
    ];
    const { rows, bubbleOf } = exchanges([
      createCommand(
        "open-comment",
        "gh pr create --fill # example --repo PRIVATE-X/local.txt",
      ),
      createCommand("open-plain", "gh pr create --fill"),
    ]);
    expect(placesOf(placementFor(rows))).toEqual({
      "acme/real#1": bubbleOf(0),
      "private-x/local.txt#9": bubbleOf(1),
    });
  });

  it("places a PR opened by a chained git push && gh pr create command under its own turn's bubble", () => {
    query.items = [repoPullRequest("acme", "a", 1)];
    const rows = [
      person(0, "push and open PR"),
      bot(
        1,
        [
          createCommand(
            "open-chained",
            "git push && gh pr create --repo Acme/A --fill",
          ),
          send("s", "PR is up."),
        ],
        false,
      ),
      person(2, "thanks"),
      bot(3, [send("u-send", "Done.")], false),
    ];
    expect(placesOf(placementFor(rows))).toEqual({
      "acme/a#1": `bubble:${rows[1].id}:s`,
    });
  });

  it("pairs a chained call for A and a quoted-# title call for B with their respective bubbles", () => {
    query.items = [
      repoPullRequest("acme", "a", 99),
      repoPullRequest("acme", "b", 2),
    ];
    const rows = [
      person(0, "open both"),
      bot(
        1,
        [
          createCommand(
            "open-a",
            "git push && gh pr create --repo Acme/A --fill",
          ),
          send("s", "A is up."),
          createCommand("open-b", 'gh pr create --title "#123" -R=Acme/B'),
          send("t", "B is up."),
        ],
        false,
      ),
    ];
    expect(placesOf(placementFor(rows))).toEqual({
      "acme/a#99": `bubble:${rows[1].id}:s`,
      "acme/b#2": `bubble:${rows[1].id}:t`,
    });
  });
});
