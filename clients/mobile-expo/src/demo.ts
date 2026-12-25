import type { Chat, Task } from "./client";
import type { SampleReply } from "./live/sample/chat-host";
import {
  botMessage,
  paragraphs,
  personRecord,
  text,
  turnRecord,
} from "./live/sample/records";
import { sends, writes } from "./live/sample/replies";
import { nothingOpen } from "./live/sample/waits";
import { blockedSample, cardSample } from "./ui/chat/segments/cards/sample";
import {
  sampleClient,
  type SampleChatPlan,
  type SampleWorkspace,
} from "./live/sample/workspace";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

const examples = [
  {
    id: "check",
    title: "Test the checkout flow",
    chat: "Checkout review",
    age: 7 * minute,
  },
  {
    id: "search",
    title: "Improve search on mobile",
    chat: "Search design",
    age: hour,
  },
  {
    id: "factory",
    title: "Review pull requests",
    chat: "Review bot",
    age: day,
  },
  {
    id: "cards",
    title: "Try every kind of card",
    chat: "Cards",
    age: 2 * day,
  },
  {
    id: "notes",
    title: "Draft release notes",
    chat: "Release writer",
    age: 4 * day,
  },
] as const;

type Exchange = readonly [question: string | null, answer: string];

const checkout: readonly Exchange[] = [
  [
    "Can you check the new checkout flow?",
    "I’ll walk through it on a small phone, starting with a guest order.",
  ],
  [
    "Try a saved address too.",
    "The saved address fills in correctly. The apartment field wraps onto a second line.",
  ],
  [
    "How does that look?",
    "The full address stays visible. The payment button moves down as the text grows.",
  ],
  [
    "What if the keyboard is open?",
    "It covers the button on smaller screens. I’d keep the button just above the keyboard.",
  ],
  [
    "Does the cart total still fit?",
    "Yes. The total fits next to the button, even with a discount applied.",
  ],
  [
    "What’s left to test?",
    "I’d check the back gesture and make sure the address survives a trip to another app.",
  ],
];

const search: readonly Exchange[] = [
  [
    "Can you make search feel faster on mobile?",
    [
      "I’d keep typing instant and delay just the request.",
      "",
      "### Two changes",
      "",
      "1. **Keep results visible** while the next page loads.",
      "2. Cancel the previous request when the query changes.",
      "",
      "```ts",
      "const query = input.trim()",
      "if (query) search(query, signal)",
      "```",
      "",
      "Use a `250 ms` delay for typing. Tapping **Search** should skip the wait.",
    ].join("\n"),
  ],
];

const words =
  "This is a sample reply. Try scrolling back while it appears, or leave the chat and reopen it. Your draft and messages stay here until you exit the sample.";
const answersInWords = writes(
  (index) => words.split(" ").map((word) => `${word} `)[index] ?? null,
  105,
);
const answersAsBot = sends(words);

function plan(
  chat: Chat & { updatedAt: number },
  exchanges: readonly Exchange[],
  reply: SampleReply,
): SampleChatPlan {
  const start = chat.updatedAt - exchanges.length * 2 * minute;
  return {
    chat,
    reply,
    open: nothingOpen,
    history: () =>
      exchanges.flatMap(([question, answer], index) => {
        const id = `${chat.id}-${index}`;
        const asked = start + index * 2 * minute;
        const answered = asked + minute;
        const block = chat.kind === "worker" ? text : botMessage;
        const turn = turnRecord(id, asked, answered, [
          block(`${id}-answer`, answered, answer),
        ]);
        return question === null
          ? [turn]
          : [personRecord(`${id}-ask`, asked, paragraphs(question)), turn];
      }),
  };
}

export function example(): SampleWorkspace {
  const now = Date.now();
  const tasks: Task[] = examples.map(({ id, title, age }, index) => ({
    id,
    title,
    kind: id === "factory" ? "factory" : "task",
    createdAt: now - (id === "factory" ? 40 : index + 4) * day,
    updatedAt: now - age,
  }));
  return {
    tasks,
    reply: answersAsBot,
    delayMs: 0,
    chats(taskId) {
      const task = examples.find(({ id }) => id === taskId);
      if (task === undefined) return [];
      if (taskId === "cards") {
        const cards = cardSample(now);
        const blocked = blockedSample(now);
        return [
          {
            chat: {
              id: task.id,
              title: task.chat,
              kind: "bot",
              updatedAt: now - task.age,
            },
            history: () => cards.history,
            open: cards.open,
            reply: answersAsBot,
          },
          {
            chat: {
              id: "waiting",
              title: "Waiting on you",
              kind: "bot",
              updatedAt: now - task.age - hour,
            },
            history: () => blocked.history,
            open: blocked.open,
            reply: answersAsBot,
          },
          {
            ...plan(
              {
                id: "queue",
                title: "Message queue",
                kind: "bot",
                updatedAt: now - task.age - 2 * hour,
              },
              [["Run every test.", "I’ve started. This takes a while."]],
              answersAsBot,
            ),
            open: {
              ...nothingOpen,
              queued: [
                "Add a test for an empty cart.",
                "Then check the total with a discount.",
                "Write a short summary at the end.",
              ],
            },
          },
        ];
      }
      const ready = (chat: Chat & { updatedAt: number }) =>
        plan(
          chat,
          [[null, `${chat.title} is ready for review.`]],
          chat.kind === "worker" ? answersInWords : answersAsBot,
        );
      const main = plan(
        {
          id: task.id,
          title: task.chat,
          kind: "bot",
          updatedAt: now - task.age,
        },
        taskId === "check"
          ? checkout
          : taskId === "search"
            ? search
            : [[null, "What should we highlight in this release?"]],
        answersAsBot,
      );
      if (taskId === "factory")
        return [
          main,
          ready({
            id: "factory-fixer",
            kind: "bot",
            title: "Fix-up bot",
            updatedAt: now - task.age - 2 * hour,
          }),
          ready({
            id: "factory-tests",
            kind: "worker",
            parentId: "factory",
            title: "Run the checks",
            updatedAt: now - task.age - 3 * hour,
          }),
          ready({
            id: "factory-triage",
            kind: "thread",
            threadOf: "factory",
            title: "Triage",
            updatedAt: now - task.age - 5 * hour,
          }),
        ];
      if (taskId !== "check") return [main];
      return [
        main,
        ready({
          id: "layout",
          kind: "bot",
          title: "Layout",
          updatedAt: now - 10 * minute,
        }),
        ready({
          id: "small",
          kind: "worker",
          parentId: "check",
          title: "Test a small screen",
          updatedAt: now - 20 * minute,
        }),
        ready({
          id: "cart",
          kind: "thread",
          threadOf: "check",
          title: "Cart totals",
          updatedAt: now - 28 * minute,
        }),
      ];
    },
  };
}

export const demo = sampleClient(false, example);
