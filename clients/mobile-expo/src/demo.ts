import type { Client, Message, Conversation } from "./client";

const tasks = [
  { id: "check", title: "Test the checkout flow", chat: "Checkout review" },
  { id: "search", title: "Improve search on mobile", chat: "Search design" },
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
  if (id !== "check")
    return [
      {
        id: "1",
        role: "assistant",
        text:
          id === "search"
            ? "Let’s start with the search field. What should happen when you tap it?"
            : "What should we highlight in this release?",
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
    const sessions = new Map<string, Conversation>();
    const listeners = new Map<string, (state: Conversation) => void>();
    const timers = new Set<() => void>();
    return {
      async signOut() {
        for (const stop of timers) stop();
        listeners.clear();
        sessions.clear();
      },
      async computers() {
        return [{ hostId: "sample", name: "Sample Mac" }];
      },
      async connect() {
        return {
          async tasks() {
            return tasks;
          },
          async chats(id) {
            return tasks
              .filter((t) => t.id === id)
              .map((t) => ({ id, title: t.chat }));
          },
          open(id, _chat, notify) {
            if (!sessions.has(id))
              sessions.set(id, {
                messages: history(id),
                status: "ready",
                readOnly: false,
                working: false,
                error: null,
              });
            listeners.set(id, notify);
            const publish = (state: Conversation) => {
              sessions.set(id, state);
              listeners.get(id)?.(state);
            };
            const initial = sessions.get(id);
            if (initial) notify(initial);
            return {
              close() {
                if (listeners.get(id) === notify) listeners.delete(id);
              },
              async send(text) {
                const state = sessions.get(id);
                if (!state || state.working)
                  throw new Error("Wait for the sample reply.");
                const messages: Message[] = [
                  ...state.messages,
                  { id: String(state.messages.length + 1), role: "user", text },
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
                    text: words.slice(0, count).join(" "),
                  };
                  publish({
                    ...state,
                    messages: [...messages, reply],
                    working: count < words.length,
                  });
                  if (count === words.length) {
                    clearInterval(timer);
                    timers.delete(stop);
                  }
                }, 105);
                const stop = () => clearInterval(timer);
                timers.add(stop);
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
