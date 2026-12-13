import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ChatUserMessageContent } from "@/components/chat/chat-user-message-content";
import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer/composer-content-renderer";
import { ComposerMentionDecorator } from "@/components/chat/composer/nodes/composer-mention-decorator";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import { createLegacyMentionAttachment } from "@/lib/composer/mentions/legacy";

const spies = vi.hoisted(() => ({
  navigate: vi.fn(),
  openEpicFromList: vi.fn(),
  openEpicInBackground: vi.fn(),
  openTaskChat: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => spies.navigate,
  useRouter: () => ({ state: { location: { pathname: "/somewhere" } } }),
}));
vi.mock("@/lib/commands/actions/open-epic-from-list", () => ({
  openEpicFromList: spies.openEpicFromList,
}));
vi.mock("@/lib/commands/actions/open-epic-in-background", () => ({
  openEpicInBackground: spies.openEpicInBackground,
}));
vi.mock(
  "@/components/task-bots/task-panel/task-panel-open",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-panel-open")
    >()),
    openTaskChat: spies.openTaskChat,
  }),
);
vi.mock("sonner", async (importOriginal) => {
  const original = await importOriginal<typeof import("sonner")>();
  return {
    ...original,
    toast: Object.assign(original.toast, { error: spies.toastError }),
  };
});

const OPEN_TASK = "open-task";
const OTHER_TASK = "other-task";
const GONE_NOTICE = "This chat is no longer in the task";

beforeEach(() => {
  warmEpic(OPEN_TASK, [chatProjection("bot", { chatKind: "bot" })]);
});

afterEach(() => {
  cleanup();
  coolAllEpics();
  for (const spy of Object.values(spies)) spy.mockClear();
});

function InOpenTask(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(OPEN_TASK);
  if (handle === null) throw new Error("the task is not warm");
  return (
    <EpicSessionContext.Provider value={handle}>
      {props.children}
    </EpicSessionContext.Provider>
  );
}

function mentionNode(attrs: Record<string, unknown>): JsonContent {
  return { type: "mention", attrs };
}

function structured(
  mention: JsonContent,
  variant: "message" | "minimap" | "preview",
) {
  const doc: JsonContent = {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          { type: "text", text: "See " },
          mention,
          { type: "text", text: " now" },
        ],
      },
    ],
  };
  return (
    <ComposerContentRenderer
      content={doc}
      variant={variant}
      className={undefined}
      testId={undefined}
    />
  );
}

/** One way to draw a sent message that mentions something, by token. */
interface Renderer {
  readonly name: string;
  readonly task: (taskId: string) => ReactNode;
  readonly chat: (taskId: string, chatId: string) => ReactNode;
  readonly file: () => ReactNode;
}

const PLAIN: Renderer = {
  name: "plain text",
  task: (taskId) => (
    <ChatUserMessageContent
      content={`See @epic:${taskId} now`}
      attachments={[]}
      openMentions
    />
  ),
  chat: (taskId, chatId) => (
    <ChatUserMessageContent
      content={`See @chat:${taskId}/${chatId} now`}
      attachments={[]}
      openMentions
    />
  ),
  file: () => (
    <ChatUserMessageContent
      content="See @src/app.tsx now"
      attachments={[createLegacyMentionAttachment("src/app.tsx")]}
      openMentions
    />
  ),
};

const STRUCTURED: Renderer = {
  name: "structured content",
  task: (taskId) =>
    structured(
      mentionNode({
        contextType: "epic",
        epicId: taskId,
        id: taskId,
        label: "Release task",
        description: "Release task",
      }),
      "message",
    ),
  chat: (taskId, chatId) =>
    structured(
      mentionNode({
        contextType: "chat",
        epicId: taskId,
        id: chatId,
        chatId,
        label: "A chat",
        description: "A chat",
      }),
      "message",
    ),
  file: () =>
    structured(
      mentionNode({
        contextType: "file",
        path: "src/app.tsx",
        relPath: "src/app.tsx",
        pathKind: "file",
      }),
      "message",
    ),
};

const chip = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    "[data-composer-chip='mention']",
  );
  if (found === null) throw new Error("no mention chip");
  return found;
};

describe.each([PLAIN, STRUCTURED])("a sent mention, $name", (renderer) => {
  it("opens a mentioned task on a click, and in a background tab on Ctrl-click", async () => {
    render(renderer.task(OTHER_TASK));
    expect(chip().tagName).toBe("BUTTON");

    await userEvent.click(chip());

    expect(spies.openEpicFromList).toHaveBeenCalledExactlyOnceWith(
      spies.navigate,
      OTHER_TASK,
      "/somewhere",
      expect.objectContaining({ source: "message_mention_chip" }),
    );
    expect(spies.openEpicInBackground).not.toHaveBeenCalled();

    spies.openEpicFromList.mockClear();
    fireEvent.click(chip(), { ctrlKey: true });
    expect(spies.openEpicInBackground).toHaveBeenCalledExactlyOnceWith(
      OTHER_TASK,
      expect.any(String),
      "message_mention_chip",
    );
    expect(spies.openEpicFromList).not.toHaveBeenCalled();
  });

  it("opens a mentioned task with Enter and with Space on the focused chip", async () => {
    render(renderer.task(OTHER_TASK));
    chip().focus();

    await userEvent.keyboard("{Enter}");
    expect(spies.openEpicFromList).toHaveBeenCalledTimes(1);

    await userEvent.keyboard(" ");
    expect(spies.openEpicFromList).toHaveBeenCalledTimes(2);
  });

  it("opens a chat of the open task through the task panel's own open", async () => {
    render(<InOpenTask>{renderer.chat(OPEN_TASK, "bot")}</InOpenTask>);

    await userEvent.click(chip());

    expect(spies.openTaskChat).toHaveBeenCalledExactlyOnceWith(
      OPEN_TASK,
      "bot",
      null,
    );
    expect(spies.openEpicFromList).not.toHaveBeenCalled();
    expect(spies.toastError).not.toHaveBeenCalled();
  });

  it("says so and opens nothing for a chat the open task no longer holds", async () => {
    render(<InOpenTask>{renderer.chat(OPEN_TASK, "ghost")}</InOpenTask>);

    await userEvent.click(chip());

    expect(spies.toastError).toHaveBeenCalledExactlyOnceWith(GONE_NOTICE);
    expect(spies.openTaskChat).not.toHaveBeenCalled();
    expect(spies.openEpicFromList).not.toHaveBeenCalled();
  });

  it("opens the task of a chat that belongs to another task", async () => {
    render(<InOpenTask>{renderer.chat(OTHER_TASK, "bot")}</InOpenTask>);

    await userEvent.click(chip());

    expect(spies.openEpicFromList).toHaveBeenCalledExactlyOnceWith(
      spies.navigate,
      OTHER_TASK,
      "/somewhere",
      expect.objectContaining({ source: "message_mention_chip" }),
    );
    expect(spies.openTaskChat).not.toHaveBeenCalled();
  });

  it("leaves a file mention a plain span that opens nothing", async () => {
    render(renderer.file());

    expect(chip().tagName).toBe("SPAN");
    await userEvent.click(chip());

    expect(spies.openEpicFromList).not.toHaveBeenCalled();
    expect(spies.openTaskChat).not.toHaveBeenCalled();
  });
});

describe("where a mention's chip is not a control", () => {
  it("keeps a plain-text chip a span when the message does not open mentions", () => {
    render(
      <ChatUserMessageContent
        content={`See @epic:${OTHER_TASK} now`}
        attachments={[]}
        openMentions={false}
      />,
    );

    expect(chip().tagName).toBe("SPAN");
  });

  it.each(["minimap", "preview"] as const)(
    "keeps a structured chip a span in the %s",
    (variant) => {
      render(
        structured(
          mentionNode({
            contextType: "epic",
            epicId: OTHER_TASK,
            id: OTHER_TASK,
            label: "Release task",
            description: "Release task",
          }),
          variant,
        ),
      );

      expect(chip().tagName).toBe("SPAN");
    },
  );

  it("keeps the prompt box's chip a span, and a sent one a button, from the same decorator", () => {
    const mention = createLegacyMentionAttachment(`epic:${OTHER_TASK}`);
    const { rerender } = render(
      <ComposerMentionDecorator
        mention={mention}
        density="regular"
        clipboardTwin={null}
        openable={false}
      />,
    );
    expect(chip().tagName).toBe("SPAN");

    rerender(
      <ComposerMentionDecorator
        mention={mention}
        density="regular"
        clipboardTwin={null}
        openable
      />,
    );
    expect(screen.getByRole("button").tagName).toBe("BUTTON");
  });
});
