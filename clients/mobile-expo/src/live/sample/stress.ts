import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ContentBlock } from "@traycer/protocol/persistence/epic/content-blocks";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import type { Chat, Task } from "../../client";
import { largePicture } from "./picture";
import {
  command,
  paragraphs,
  personRecord,
  text,
  toolCall,
  turnRecord,
} from "./records";
import { writes } from "./replies";
import { nothingOpen } from "./waits";
import type { SampleChatPlan, SampleWorkspace } from "./workspace";

const minute = 60_000;
const day = 24 * 60 * minute;
/** Fixed, so every run draws the same history. */
const start = Date.UTC(2026, 10, 1, 9);

const vocabulary =
  "the change keeps each row stable while newer text arrives and the list stays where the reader left it so a long answer never moves what is on screen even when images load late".split(
    " ",
  );

/** Words that differ from row to row and never from run to run. */
function prose(seed: number, length: number): string {
  let state = (seed * 2654435761 + 1) >>> 0;
  let result = "";
  while (result.length < length) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    result += vocabulary[state % vocabulary.length] + " ";
  }
  return result.trimEnd();
}

function code(seed: number, lines: number): string {
  const body = Array.from(
    { length: lines },
    (_, line) =>
      `  const row${line} = rows[${(seed + line) % 97}] ?? "${prose(seed + line, 24)}";`,
  );
  return ["```ts", "function draw(rows: string[]) {", ...body, "}", "```"].join(
    "\n",
  );
}

function table(seed: number): string {
  const rows = Array.from(
    { length: 6 },
    (_, row) => `| ${prose(seed + row, 12)} | ${row * 17} | ${seed % 90} ms |`,
  );
  return ["| Screen | Rows | Time |", "| --- | --- | --- |", ...rows].join(
    "\n",
  );
}

function picture(seed: number): JsonContent {
  const id = `picture-${seed}`;
  return {
    type: "imageAttachment",
    attrs: {
      id,
      fileName: `${id}.png`,
      mimeType: "image/png",
      size: 1024,
      b64content: largePicture(
        40 + ((seed * 47) % 180),
        40 + ((seed * 89) % 180),
        40 + ((seed * 131) % 180),
      ),
    },
  };
}

const lengths = [40, 90, 260, 700, 1600];

/** `count` messages, three of five from the agent. */
function mixed(id: string, count: number): readonly Message[] {
  return Array.from({ length: count }, (_, index) => {
    const at = start + index * minute;
    const key = `${id}-${index}`;
    const length = lengths[(index * 7) % lengths.length];
    const words = `${index}. ${prose(index, length)}`;
    if (index % 5 === 0 || index % 5 === 2) {
      const content = paragraphs(words.slice(0, 280));
      return personRecord(
        key,
        at,
        index % 40 === 0
          ? {
              ...content,
              content: [picture(index), ...(content.content ?? [])],
            }
          : content,
      );
    }
    const parts = [words];
    if (index % 10 === 1) parts.push(code(index, 12));
    if (index % 25 === 3) parts.push(table(index));
    return turnRecord(key, at, at + 20_000, [
      text(`${key}-text`, at, parts.join("\n\n")),
    ]);
  });
}

function working(id: string): readonly Message[] {
  return Array.from({ length: 200 }, (_, turn) => {
    const at = start + turn * 5 * minute;
    const key = `${id}-${turn}`;
    const steps = Array.from({ length: 15 }, (__, step): ContentBlock => {
      const block = `${key}-step-${step}`;
      const when = at + step * 1000;
      return step % 3 === 0
        ? command(block, when, `bun run check ${prose(turn + step, 40)}`)
        : toolCall(
            block,
            when,
            step % 3 === 1 ? "Read" : "Grep",
            `src/${prose(turn + step, 30).replaceAll(" ", "/")}.ts`,
          );
    });
    return [
      personRecord(`${key}-ask`, at, paragraphs(prose(turn, 80))),
      turnRecord(key, at, at + 30_000, [
        ...steps,
        text(`${key}-text`, at + 20_000, prose(turn, 300)),
      ]),
    ];
  }).flat();
}

function oneBlock(id: string): readonly Message[] {
  return [
    personRecord(`${id}-ask`, start, paragraphs("Show me the whole file.")),
    turnRecord(id, start, start + minute, [
      text(`${id}-text`, start, code(1, 1998)),
    ]),
  ];
}

function pictures(id: string): readonly Message[] {
  return Array.from({ length: 120 }, (_, index) =>
    personRecord(`${id}-${index}`, start + index * minute, {
      type: "doc",
      content: [picture(index + 1)],
    }),
  );
}

/** A paragraph is twelve pieces; every eighth one is a block of code. */
function piece(index: number): string {
  const words = prose(index, 39).slice(0, 39);
  const place = index % 12;
  if (Math.floor(index / 12) % 8 !== 7)
    return place === 11 ? `${words}\n\n` : `${words} `;
  const line = `// ${words}\n`;
  return place === 0
    ? `\`\`\`ts\n${line}`
    : place === 11
      ? `${line}\`\`\`\n\n`
      : line;
}

/** 40 letters every 50 ms for ten minutes, or until Stop. */
const streams = writes((index) => (index < 12_000 ? piece(index) : null), 50);

function plan(
  id: string,
  title: string,
  history: () => readonly Message[],
): SampleChatPlan {
  return {
    // Neither a bot, whose view hides these words, nor a worker, which takes
    // no messages from a person.
    chat: { id, title, createdAt: start, updatedAt: start },
    history,
    reply: streams,
    open: nothingOpen,
  };
}

const lists = "stress-lists";

function crowd(): readonly SampleChatPlan[] {
  return Array.from({ length: 500 }, (_, index) => {
    const at = start - index * minute;
    const chat: Chat = {
      id: `${lists}-${index}`,
      title: prose(index, 26),
      createdAt: at,
      updatedAt: at,
      ...(index < 200
        ? { kind: "bot" }
        : index % 2 === 0
          ? { kind: "worker", parentId: `${lists}-${index % 200}` }
          : { kind: "thread", threadOf: `${lists}-${index % 200}` }),
    };
    return {
      chat,
      history: () => mixed(chat.id, 20),
      reply: streams,
      open: nothingOpen,
    };
  });
}

const chats: ReadonlyMap<string, () => readonly SampleChatPlan[]> = new Map([
  [
    "stress-chats",
    () => [
      plan("stress-5k", "5,000 messages", () => mixed("stress-5k", 5000)),
      plan("stress-stream", "Streaming", () => mixed("stress-stream", 2000)),
      plan("stress-tools", "3,000 tool calls", () => working("stress-tools")),
      plan("stress-code", "2,000 lines", () => oneBlock("stress-code")),
      plan("stress-images", "120 pictures", () => pictures("stress-images")),
    ],
  ],
  [
    "stress-fifty",
    () =>
      Array.from({ length: 50 }, (_, index) => {
        const id = `stress-chat-${index}`;
        return plan(id, `Chat ${index}`, () => mixed(id, 200));
      }),
  ],
  [lists, crowd],
]);

const named: readonly Task[] = [
  { id: "stress-chats", title: "Long chats" },
  { id: "stress-fifty", title: "Fifty chats" },
  { id: lists, title: "200 bots and 300 agents" },
];

/** What the performance checks open. The same data on every run. */
export function stressWorkspace(): SampleWorkspace {
  const now = Date.now();
  return {
    delayMs: 60,
    reply: streams,
    tasks: Array.from({ length: 500 }, (_, index): Task => {
      const known = named.at(index) ?? null;
      const at = now - Math.floor((index * index * minute) / 4);
      return {
        id: known?.id ?? `stress-task-${index}`,
        title: known?.title ?? prose(index, 34),
        kind: index % 9 === 4 ? "factory" : "task",
        createdAt: at - day,
        updatedAt: at,
        pinned: index < 3 || index % 60 === 7,
      };
    }),
    chats: (taskId) =>
      chats.get(taskId)?.() ?? [
        plan(`${taskId}-chat`, "Agent", () => mixed(taskId, 40)),
      ],
  };
}
