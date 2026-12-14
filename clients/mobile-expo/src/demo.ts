import type { Client, Message, Conversation, Chat, Task } from "./client";

const examples = [
  { id: "check", title: "Test the checkout flow", chat: "Checkout review" },
  { id: "search", title: "Improve search on mobile", chat: "Search design" },
  { id: "factory", title: "Review pull requests", chat: "Review bot" },
  { id: "notes", title: "Draft release notes", chat: "Release writer" },
];

const script = [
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

function history(id: string): Message[] {
  if (id === "search")
    return [
      {
        id: "ask",
        role: "user",
        text: "Can you make search feel faster on mobile?",
      },
      {
        id: "answer",
        role: "assistant",
        text: [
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
      },
    ];
  if (id !== "check")
    return [
      {
        id: "1",
        role: "assistant",
        text: "What should we highlight in this release?",
      },
    ];
  return script.flatMap(([question, answer], i) => [
    { id: String(2 * i), role: "user" as const, text: question },
    { id: String(2 * i + 1), role: "assistant" as const, text: answer },
  ]);
}

// Sample mode has its own in-memory account. A message never leaves the device.
export const demo: Client = {
  async restore() {
    return null;
  },
  async signIn() {
    const now = Date.now();
    const tasks: Task[] = examples.map((t, i) => ({
      id: t.id,
      title: t.title,
      kind: t.id === "factory" ? "factory" : "task",
      createdAt: now - (i + 4) * 86400000,
      updatedAt: now - [420000, 3600000, 86400000, 345600000][i],
    }));
    const chats = new Map<string, Chat[]>(
      examples.map((t) => [
        t.id,
        [
          {
            id: t.id,
            title: t.chat,
            kind: "bot",
            updatedAt: tasks.find((task) => task.id === t.id)?.updatedAt,
          },
        ],
      ]),
    );
    chats.get("check")?.push(
      { id: "layout", kind: "bot", title: "Layout", updatedAt: now - 600000 },
      {
        id: "small",
        kind: "worker",
        parentId: "check",
        title: "Test a small screen",
        updatedAt: now - 1200000,
      },
      {
        id: "cart",
        kind: "thread",
        threadOf: "check",
        title: "Cart totals",
        updatedAt: now - 1680000,
      },
    );
    const sessions = new Map<string, Conversation>();
    const listeners = new Map<string, (state: Conversation) => void>();
    const timers = new Map<string, () => void>();
    return {
      async signOut() {
        for (const stop of timers.values()) stop();
        timers.clear();
        listeners.clear();
        sessions.clear();
      },
      userId: null,
      async computers() {
        return [{ hostId: "sample", name: "Sample Mac" }];
      },
      async connect() {
        return {
          remote: null,
          name: "Sample Mac",
          editSample(taskId, chat) {
            chats.set(
              taskId,
              (chats.get(taskId) ?? []).map((c) =>
                c.id === chat.id ? chat : c,
              ),
            );
          },
          addSample(task, chat, initial) {
            const existing = tasks.find((t) => t.id === task.id);
            if (!existing) tasks.unshift({ ...task, updatedAt: Date.now() });
            else existing.updatedAt = Date.now();
            if (!chat) return;
            chats.set(task.id, [
              chat,
              ...(chats.get(task.id) ?? []).filter((c) => c.id !== chat.id),
            ]);
            sessions.set(chat.id, {
              messages: initial
                ? [
                    {
                      id: "prompt",
                      text: initial,
                      role: "user",
                      timestamp: Date.now(),
                    },
                    {
                      id: "reply",
                      role: "assistant",
                      timestamp: Date.now(),
                      text: "This is a sample conversation. You can explore this task and try the composer here.",
                    },
                  ]
                : [],
              status: "ready",
              working: false,
              readOnly: false,
              error: null,
            });
          },
          async tasks() {
            return tasks;
          },
          async chats(id) {
            return chats.get(id) ?? [];
          },
          open(taskId, id, notify) {
            const chat = chats.get(taskId)?.find((c) => c.id === id);
            if (!chat) throw new Error("Sample chat not found.");
            const time = chat.updatedAt ?? Date.now();
            if (!sessions.has(id))
              sessions.set(id, {
                messages: (taskId === id
                  ? history(id)
                  : [
                      {
                        id: "start",
                        role: "assistant" as const,
                        text: chat.title + " is ready for review.",
                      },
                    ]
                ).map((m, i, rows) => {
                  const at = new Date(time);
                  if (id === "check" && i < 8) {
                    at.setDate(at.getDate() - 1);
                    at.setHours(i < 6 ? 17 : 21, 35 + i, 0, 0);
                  } else {
                    at.setMinutes(at.getMinutes() - (rows.length - 1 - i));
                  }
                  return { ...m, timestamp: at.getTime() };
                }),
                status: "ready",
                readOnly: false,
                working: false,
                error: null,
              });
            listeners.set(id, notify);
            const publish = (state: Conversation) => {
              state = { ...state, reactions: true };
              sessions.set(id, state);
              listeners.get(id)?.(state);
            };
            const initial = sessions.get(id);
            if (initial) notify({ ...initial, reactions: true });
            return {
              stop() {
                timers.get(id)?.();
                timers.delete(id);
                const current = sessions.get(id);
                if (current) publish({ ...current, working: false });
              },
              close() {
                if (listeners.get(id) === notify) listeners.delete(id);
              },
              async react(messageId, emoji) {
                const state = sessions.get(id);
                if (!state || state.working)
                  throw new Error("Wait for the sample reply.");
                publish({
                  ...state,
                  messages: state.messages.map((m) =>
                    m.id === messageId && m.role === "assistant"
                      ? { ...m, reaction: emoji ?? undefined }
                      : m,
                  ),
                });
              },
              async send(text) {
                const state = sessions.get(id);
                if (!state || state.working)
                  throw new Error("Wait for the sample reply.");
                const messages: Message[] = [
                  ...state.messages,
                  {
                    id: String(state.messages.length + 1),
                    role: "user",
                    timestamp: Date.now(),
                    text,
                  },
                ];
                publish({ ...state, messages, working: true });
                const words =
                  "This is a sample reply. Try scrolling back while it appears, or leave the chat and reopen it. Your draft and messages stay here until you exit the sample.".split(
                    " ",
                  );
                let count = 0;
                const timer = setInterval(() => {
                  count++;
                  const reply: Message = {
                    id: String(messages.length + 1),
                    role: "assistant",
                    timestamp: Date.now(),
                    text: words.slice(0, count).join(" "),
                  };
                  publish({
                    ...state,
                    messages: [...messages, reply],
                    working: count < words.length,
                  });
                  if (count === words.length) {
                    clearInterval(timer);
                    timers.delete(id);
                  }
                }, 105);
                const stop = () => clearInterval(timer);
                timers.set(id, stop);
              },
            };
          },
          dispose() {
            listeners.clear();
          },
        };
      },
    };
  },
};
