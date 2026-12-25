import "./storage";
import { TEAM_COMPUTER_LABEL } from "@/lib/chats/locked-row-copy";
import { describe, expect, it } from "vitest";
import {
  botLines,
  DEFAULT_VIEW,
  filterable,
  keepLines,
  searchLines,
  taskModel,
  threadLines,
  workerLines,
  type Line,
  type ListView,
} from "../lists";
import type { Places } from "../live";
import type { TaskLive } from "../../../live/directory/task";
import {
  chat,
  cloudChat,
  HOST,
  taskLive,
  thread,
  VIEWER,
  worker,
} from "./fixtures";

const ALL: ListView = { ...DEFAULT_VIEW, threads: "all" };
const ARCHIVED: ListView = { ...DEFAULT_VIEW, archived: true };
const NEEDS_YOU: ListView = { ...DEFAULT_VIEW, attention: ["needs-you"] };
const NO_PLACES: Places = new Map();

function modelOf(live: Partial<TaskLive>, places: Places) {
  return taskModel({
    taskId: "task",
    live: taskLive(live),
    viewerId: VIEWER,
    places,
    now: 100,
  });
}

/** A heading as `# title (count)`, a chat as its indented id. */
function drawn(lines: readonly Line[]): string[] {
  return lines.map((line) =>
    line.type === "heading"
      ? `# ${line.title}${line.count === null ? "" : ` (${line.count})`}`
      : `${"  ".repeat(line.depth)}${line.id}`,
  );
}

function chatLine(lines: readonly Line[], id: string) {
  const found = lines.find((line) => line.type === "chat" && line.id === id);
  if (found?.type !== "chat") throw new Error(`No line for ${id}`);
  return found;
}

const TWO_BOTS = [
  chat("second", { createdAt: 2 }),
  chat("first", { createdAt: 1 }),
  thread("old", "first", { createdAt: 3, updatedAt: 30 }),
  thread("new", "first", { createdAt: 4, updatedAt: 10 }),
  thread("theirs", "first", { createdAt: 5, starterUserId: "teammate" }),
];

describe("botLines", () => {
  it("lists bots as added, each with the person's threads newest started first", () => {
    const model = modelOf({ rows: TWO_BOTS }, NO_PLACES);
    expect(drawn(botLines(model, DEFAULT_VIEW))).toEqual([
      "first",
      "  new",
      "  old",
      "second",
    ]);
    expect(drawn(botLines(model, ALL))).toEqual([
      "first",
      "  theirs",
      "  new",
      "  old",
      "second",
    ]);
  });

  it("keeps someone else's thread under My threads while it needs the person", () => {
    const model = modelOf(
      { rows: TWO_BOTS, needsYou: new Map([["theirs", "reply"]]) },
      NO_PLACES,
    );
    expect(drawn(botLines(model, DEFAULT_VIEW))).toContain("  theirs");
  });

  it("draws only matching threads, and their bots, under a status filter", () => {
    const model = modelOf(
      { rows: TWO_BOTS, needsYou: new Map([["old", "reply"]]) },
      NO_PLACES,
    );
    expect(drawn(botLines(model, NEEDS_YOU))).toEqual(["first", "  old"]);
  });

  it("appends a matching chat that no bot lists", () => {
    const model = modelOf(
      {
        rows: [chat("bot", {}), worker("helper", "bot", {})],
        needsYou: new Map([["helper", "approval"]]),
      },
      NO_PLACES,
    );
    expect(drawn(botLines(model, NEEDS_YOU))).toEqual(["helper"]);
  });

  it("follows the saved bot order, a teammate's bot among the person's", () => {
    const model = modelOf(
      {
        rows: TWO_BOTS.slice(0, 2),
        cloudChats: [cloudChat("shared", { createdAt: 3 })],
        botOrder: ["t:shared", "me:second"],
      },
      NO_PLACES,
    );
    expect(drawn(botLines(model, DEFAULT_VIEW))).toEqual([
      "shared",
      "second",
      "first",
    ]);
  });

  it("lists a teammate's threads of the person's bot under All threads only", () => {
    const model = modelOf(
      {
        rows: [chat("bot", { userId: "env_team" })],
        cloudChats: [
          cloudChat("bot", {
            identity: {
              taskId: "task",
              chatId: "bot",
              ownerUserId: "env_team",
            },
            ownerHostId: HOST,
          }),
          cloudChat("their-thread", {
            identity: {
              taskId: "task",
              chatId: "their-thread",
              ownerUserId: "env_team",
            },
            chatKind: "thread",
            threadOf: "bot",
            parentChatId: "bot",
          }),
        ],
      },
      NO_PLACES,
    );
    expect(drawn(botLines(model, DEFAULT_VIEW))).toEqual(["bot"]);
    expect(drawn(botLines(model, ALL))).toEqual(["bot", "  their-thread"]);
  });

  it("puts archived threads under their bot and archived bots in a last group", () => {
    const model = modelOf(
      {
        rows: [
          chat("live", {}),
          thread("put-away", "live", { archivedAt: 5 }),
          chat("gone", { archivedAt: 6 }),
          thread("gone-thread", "gone", { archivedAt: 6 }),
        ],
      },
      NO_PLACES,
    );
    expect(drawn(botLines(model, DEFAULT_VIEW))).toEqual(["live"]);
    const lines = botLines(model, ARCHIVED);
    expect(drawn(lines)).toEqual([
      "live",
      "  put-away",
      "# Archived (1)",
      "gone",
      "  gone-thread",
    ]);
    expect(chatLine(lines, "live").archivedThreads).toBe(1);
    expect(chatLine(lines, "gone").archivedThreads).toBe(1);
    expect(chatLine(lines, "gone").key).toBe("archived:gone");
  });

  it("names a row's computer only when it is not the one serving the task", () => {
    const model = modelOf(
      {
        rows: [
          chat("here", { createdAt: 1 }),
          chat("there", { createdAt: 2, hostId: "other" }),
        ],
        cloudChats: [
          cloudChat("team", {
            createdAt: 3,
            identity: {
              taskId: "task",
              chatId: "team",
              ownerUserId: "env_team",
            },
          }),
        ],
      },
      new Map([
        [HOST, { name: "Laptop", away: null }],
        ["other", { name: "Desktop", away: "Offline" }],
      ]),
    );
    const lines = botLines(model, DEFAULT_VIEW);
    expect(chatLine(lines, "here").place).toBeNull();
    expect(chatLine(lines, "there")).toMatchObject({
      place: "Desktop",
      away: "Offline",
    });
    expect(chatLine(lines, "team").place).toBe(TEAM_COMPUTER_LABEL);
  });

  it("draws a chat only the cloud lists as a teammate's, read-only and unmanaged", () => {
    const model = modelOf({ cloudChats: [cloudChat("shared", {})] }, NO_PLACES);
    expect(chatLine(botLines(model, DEFAULT_VIEW), "shared")).toMatchObject({
      role: "bot",
      teammate: true,
      locked: true,
      manageable: false,
      place: null,
    });
  });
});

describe("threadLines", () => {
  it("lists threads by last change, each naming its bot, then the archived ones", () => {
    const model = modelOf(
      {
        rows: [
          ...TWO_BOTS,
          thread("put-away", "first", { archivedAt: 5 }),
          chat("gone", { archivedAt: 9 }),
          thread("gone-thread", "gone", { archivedAt: 9 }),
        ],
      },
      NO_PLACES,
    );
    const lines = threadLines(model, ARCHIVED);
    expect(drawn(lines)).toEqual([
      "old",
      "new",
      "# Archived (2)",
      "gone-thread",
      "put-away",
    ]);
    expect(chatLine(lines, "old").under).toBe("first");
  });
});

describe("workerLines", () => {
  const rows = [
    chat("first", { createdAt: 1 }),
    chat("second", { createdAt: 2 }),
    thread("branch", "second", {}),
    worker("a", "first", { createdAt: 3 }),
    worker("a-child", "a", { createdAt: 4 }),
    worker("b", "branch", { createdAt: 5 }),
    chat("gone", { archivedAt: 8 }),
    worker("orphan", "gone", { createdAt: 6 }),
    worker("done", "first", { archivedAt: 7 }),
  ];

  it("groups workers under their bot in the Bots list's order", () => {
    const model = modelOf({ rows, botOrder: ["me:second"] }, NO_PLACES);
    expect(drawn(workerLines(model, DEFAULT_VIEW))).toEqual([
      "# second",
      "b",
      "# first",
      "a",
      "  a-child",
      "# Not under a bot",
      "orphan",
    ]);
    expect(drawn(workerLines(model, ARCHIVED)).slice(-2)).toEqual([
      "# Archived (1)",
      "done",
    ]);
  });

  it("says working in a turn and waiting on background work", () => {
    const model = modelOf(
      {
        rows,
        activity: { turn: new Set(["a"]), working: new Set(["a", "b"]) },
      },
      NO_PLACES,
    );
    const lines = workerLines(model, DEFAULT_VIEW);
    expect(chatLine(lines, "a").activity).toBe("working");
    expect(chatLine(lines, "b").activity).toBe("waiting");
    expect(chatLine(lines, "a-child").activity).toBe("idle");
  });
});

describe("searchLines", () => {
  const rows = [
    chat("bot", { title: "Release notes" }),
    thread("branch", "bot", { title: "Release checklist" }),
    thread("shelved", "bot", { title: "Release draft", archivedAt: 5 }),
    worker("helper", "bot", { title: "Release builder" }),
    chat("gone", { title: "Old bot", archivedAt: 5 }),
    thread("left", "gone", { title: "Release archive" }),
  ];
  const model = modelOf({ rows }, NO_PLACES);
  const OTHER = "# Other bots and threads in this task";

  /** The ids above the "Other" heading and below it, order aside. */
  function parts(lines: readonly Line[]) {
    const all = drawn(lines);
    const at = all.indexOf(OTHER);
    return [all.slice(0, at).sort(), all.slice(at + 1).sort()];
  }

  it("finds bots and threads by title, a thread of an archived bot set apart", () => {
    expect(
      parts(searchLines(model, "bots", DEFAULT_VIEW)("release", [])),
    ).toEqual([["bot", "branch"], ["left"]]);
    expect(
      parts(searchLines(model, "threads", DEFAULT_VIEW)("release", [])),
    ).toEqual([["branch"], ["left"]]);
  });

  it("finds an archived thread only while archived ones show", () => {
    expect(
      parts(searchLines(model, "bots", ARCHIVED)("release", []))[1],
    ).toEqual(["left", "shelved"]);
  });

  it("finds workers by name alone", () => {
    const search = searchLines(model, "chats", NEEDS_YOU);
    expect(drawn(search("  BUILD ", []))).toEqual(["helper"]);
    expect(drawn(search("checklist", []))).toEqual([]);
  });
});

describe("filterable", () => {
  const plain = [chat("bot", {}), thread("mine", "bot", {})];

  it("is false while no filter choice would change a list", () => {
    expect(filterable(modelOf({ rows: plain }, NO_PLACES))).toBe(false);
  });

  it.each<[string, Partial<TaskLive>]>([
    [
      "a chat needs the person",
      { rows: plain, needsYou: new Map([["bot", "reply"]]) },
    ],
    [
      "a chat is archived",
      { rows: [...plain, chat("gone", { archivedAt: 2 })] },
    ],
    [
      "a thread is someone else's",
      {
        rows: [...plain, thread("x", "bot", { starterUserId: "teammate" })],
      },
    ],
  ])("is true once %s", (_, live) => {
    expect(filterable(modelOf(live, NO_PLACES))).toBe(true);
  });
});

describe("keepLines", () => {
  const rows = [chat("a", { createdAt: 1 }), chat("b", { createdAt: 2 })];
  const linesOf = (next: typeof rows) =>
    botLines(modelOf({ rows: next }, NO_PLACES), DEFAULT_VIEW);

  it("returns the previous list when nothing changed", () => {
    const before = linesOf(rows);
    expect(keepLines(before, linesOf(rows))).toBe(before);
  });

  it("keeps the unchanged row's object and replaces the changed one", () => {
    const before = linesOf(rows);
    const kept = keepLines(
      before,
      linesOf([rows[0], { ...rows[1], title: "Renamed" }]),
    );
    expect(kept[0]).toBe(before[0]);
    expect(chatLine(kept, "b").title).toBe("Renamed");
  });
});
