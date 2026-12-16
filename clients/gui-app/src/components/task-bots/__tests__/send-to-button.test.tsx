import "../../../../__tests__/test-browser-apis";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SendToButton } from "@/components/task-bots/send-to-button";
import type { Recipient } from "@/components/task-bots/recipients";
import {
  recordFocusedChat,
  useLastFocusedChatStore,
} from "@/stores/chat/last-focused-chat-store";

const EPIC_ID = "epic-1";

function recipient(
  chatId: string,
  title: string,
  overrides: Partial<Recipient>,
): Recipient {
  return {
    chatId,
    kind: "bot",
    title,
    appearance: null,
    canReceive: true,
    ...overrides,
  };
}

const KICKOFF = recipient("bot-kickoff", "Kickoff", {});
const KICKOFF_THREAD = recipient("thread-kickoff", "Sketch", {
  kind: "thread",
});
const DOCS = recipient("bot-docs", "Docs", {});

interface ButtonProps {
  readonly verb: string;
  readonly recipients: ReadonlyArray<Recipient>;
  readonly sendTo: Recipient | null;
  readonly onSend: (chatId: string) => void;
  readonly onNewBot: (() => void) | null;
  readonly onMenuOpenChange: ((open: boolean) => void) | null;
  readonly disabled: boolean;
  readonly pending: boolean;
}

function ButtonUnderTest(props: ButtonProps) {
  return (
    <SendToButton
      epicId={EPIC_ID}
      recipients={props.recipients}
      sendTo={props.sendTo}
      verb={props.verb}
      onSend={props.onSend}
      onNewBot={props.onNewBot}
      variant="outline"
      disabled={props.disabled}
      pending={props.pending}
      onMenuOpenChange={props.onMenuOpenChange}
      onMenuClosed={null}
      menuContainer={null}
    />
  );
}

function renderButton(overrides: Partial<ButtonProps>) {
  const onSend = vi.fn();
  const onNewBot = vi.fn();
  render(
    <TooltipProvider delayDuration={0}>
      <ButtonUnderTest
        verb="Send to"
        recipients={[KICKOFF, KICKOFF_THREAD, DOCS]}
        sendTo={KICKOFF}
        onSend={onSend}
        onNewBot={onNewBot}
        onMenuOpenChange={null}
        disabled={false}
        pending={false}
        {...overrides}
      />
    </TooltipProvider>,
  );
  return { onSend, onNewBot };
}

async function openList(): Promise<void> {
  await userEvent.click(
    screen.getByRole("button", { name: "Choose who to send to" }),
  );
}

// jsdom applies no CSS, so the words in the main part join without the space
// a browser puts between a flex container's items.
function mainPart(recipientName: string): HTMLElement {
  return screen.getByRole("button", {
    name: new RegExp(`^Send(?: \\d+)? to\\s*${recipientName}$`),
  });
}

function rowTexts(): string[] {
  return screen.getAllByRole("menuitem").map((item) => item.textContent);
}

beforeEach(() => {
  useLastFocusedChatStore.setState(
    useLastFocusedChatStore.getInitialState(),
    true,
  );
});

afterEach(() => {
  cleanup();
});

describe("the main part", () => {
  it("names the recipient with its mark and sends there in one click, leaving the list shut", async () => {
    const { onSend, onNewBot } = renderButton({});

    const main = mainPart("Kickoff");
    expect(within(main).getByTestId("bot-mascot-bot-kickoff")).toBeTruthy();
    await userEvent.click(main);

    expect(onSend).toHaveBeenCalledExactlyOnceWith("bot-kickoff");
    expect(onNewBot).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("wears a thread's mark when a thread is the recipient", () => {
    renderButton({ sendTo: KICKOFF_THREAD });

    const main = mainPart("Sketch");
    expect(within(main).getByTestId("thread-mark")).toBeTruthy();
  });

  it("reads New bot and does what the footer does when nobody can receive", async () => {
    const { onSend, onNewBot } = renderButton({
      recipients: [recipient("bot-away", "Away", { canReceive: false })],
      sendTo: null,
    });

    await userEvent.click(screen.getByRole("button", { name: "New bot" }));

    expect(onNewBot).toHaveBeenCalledOnce();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("is disabled when nobody can receive and a new bot cannot be started either", () => {
    renderButton({ recipients: [], sendTo: null, onNewBot: null });

    expect(
      screen.getByRole("button", { name: "New bot" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Choose who to send to" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("keeps both parts shut while a send is under way or the caller says so", () => {
    const first = render(
      <ButtonUnderTest
        verb="Send to"
        recipients={[KICKOFF]}
        sendTo={KICKOFF}
        onSend={vi.fn()}
        onNewBot={vi.fn()}
        onMenuOpenChange={null}
        disabled={false}
        pending
      />,
    );
    expect(mainPart("Kickoff").hasAttribute("disabled")).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Choose who to send to" })
        .hasAttribute("disabled"),
    ).toBe(true);
    first.unmount();

    render(
      <ButtonUnderTest
        verb="Send to"
        recipients={[KICKOFF]}
        sendTo={KICKOFF}
        onSend={vi.fn()}
        onNewBot={vi.fn()}
        onMenuOpenChange={null}
        disabled
        pending={false}
      />,
    );
    expect(mainPart("Kickoff").hasAttribute("disabled")).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Choose who to send to" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });
});

describe("the list", () => {
  it("lists bots with their threads indented under them, no headings, and New bot last", async () => {
    renderButton({});

    await openList();

    expect(rowTexts()).toEqual(["Kickoff", "Sketch", "Docs", "New bot"]);
    // The row indents on the attribute's presence, so a bot carries none.
    expect(
      screen
        .getAllByRole("menuitem")
        .map((item) => item.hasAttribute("data-inset")),
    ).toEqual([false, true, false, false]);
    expect(screen.queryByText("Open")).toBeNull();
    expect(screen.queryByText("Other agents")).toBeNull();
    expect(screen.queryByText("Bots")).toBeNull();
  });

  it("marks only the recipient whose message box the person used last", async () => {
    recordFocusedChat(EPIC_ID, "bot-docs");
    renderButton({});

    await openList();

    expect(rowTexts()).toEqual([
      "Kickoff",
      "Sketch",
      "DocsLast used",
      "New bot",
    ]);
  });

  it("sends to the row that is picked, not to the one the main part names", async () => {
    const { onSend } = renderButton({});

    await openList();
    await userEvent.click(screen.getByRole("menuitem", { name: /Docs/ }));

    expect(onSend).toHaveBeenCalledExactlyOnceWith("bot-docs");
  });

  it("starts a new bot from the footer", async () => {
    const { onSend, onNewBot } = renderButton({});

    await openList();
    await userEvent.click(screen.getByRole("menuitem", { name: "New bot" }));

    expect(onNewBot).toHaveBeenCalledOnce();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("leaves the footer out where a new bot cannot be started", async () => {
    renderButton({ onNewBot: null });

    await openList();

    expect(rowTexts()).toEqual(["Kickoff", "Sketch", "Docs"]);
    expect(screen.queryByRole("separator")).toBeNull();
  });

  it("keeps New bot reachable when the task has no bot to list", async () => {
    const { onNewBot } = renderButton({ recipients: [], sendTo: null });

    await openList();
    await userEvent.click(screen.getByRole("menuitem", { name: "New bot" }));

    expect(onNewBot).toHaveBeenCalledOnce();
  });

  it("shows a bot on another computer greyed with the reason, and sends nothing for it", async () => {
    recordFocusedChat(EPIC_ID, "bot-away");
    const { onSend } = renderButton({
      recipients: [
        recipient("bot-away", "Refactor", { canReceive: false }),
        KICKOFF,
      ],
      sendTo: KICKOFF,
    });

    await openList();
    const away = screen.getByRole("menuitem", { name: /Refactor/ });

    // Why it cannot be picked outranks its being the last used.
    expect(away.textContent).toBe("RefactorOn a different host");
    expect(away.getAttribute("data-disabled")).not.toBeNull();

    await userEvent.click(away);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("skips a greyed row when arrowing through the list", async () => {
    renderButton({
      recipients: [
        recipient("bot-away", "Refactor", { canReceive: false }),
        KICKOFF,
      ],
      sendTo: KICKOFF,
    });

    await openList();
    await userEvent.keyboard("{ArrowDown}");

    expect(screen.getByRole("menuitem", { name: "Kickoff" })).toBe(
      document.activeElement,
    );
  });

  it("pins New bot below the scrolling rows", async () => {
    renderButton({
      recipients: Array.from({ length: 30 }, (_, index) =>
        recipient(`bot-${index}`, `Bot ${index}`, {}),
      ),
      sendTo: null,
    });

    await openList();
    const rows = screen.getByRole("menuitem", { name: "Bot 0" }).parentElement;
    const footer = screen.getByRole("menuitem", { name: "New bot" });

    // The rows scroll; the footer is outside them, so a long list cannot push
    // it out of reach.
    expect(rows?.className).toContain("overflow-y-auto");
    expect(rows?.contains(footer)).toBe(false);
  });
});

describe("in a narrow place", () => {
  const LONG_NAME = "Docs Refresh Bot Initialization";
  const LONG = recipient("bot-long", LONG_NAME, {});

  it("clips what no longer fits instead of painting over its neighbours", () => {
    renderButton({});

    expect(mainPart("Kickoff").classList.contains("overflow-hidden")).toBe(
      true,
    );
    expect(mainPart("Kickoff").classList.contains("justify-start")).toBe(true);
  });

  it("keeps the words whole while the name shortens", () => {
    renderButton({});

    const main = mainPart("Kickoff");
    const verb = within(main).getByText("Send to");
    const name = within(main).getByText("Kickoff");
    expect(verb.classList.contains("shrink-0")).toBe(true);
    expect(verb.classList.contains("truncate")).toBe(false);
    expect(name.classList.contains("shrink-0")).toBe(false);
    expect(name.classList.contains("min-w-0")).toBe(true);
    expect(name.classList.contains("truncate")).toBe(true);
  });

  it("reads the full name in a tooltip when the main part is hovered", async () => {
    renderButton({ verb: "Send 3 to", sendTo: LONG, recipients: [LONG] });
    expect(screen.queryByRole("tooltip")).toBeNull();

    await userEvent.hover(mainPart(LONG_NAME));

    expect((await screen.findByRole("tooltip")).textContent).toBe(
      `Send 3 to ${LONG_NAME}`,
    );
  });

  it("reads the full name in a tooltip when the main part is reached by keyboard", async () => {
    renderButton({ sendTo: LONG, recipients: [LONG] });

    await userEvent.tab();

    expect(document.activeElement).toBe(mainPart(LONG_NAME));
    expect((await screen.findByRole("tooltip")).textContent).toBe(
      `Send to ${LONG_NAME}`,
    );
  });

  it("has no tooltip where the main part is New bot", async () => {
    renderButton({ recipients: [], sendTo: null });

    await userEvent.hover(screen.getByRole("button", { name: "New bot" }));

    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

describe("telling the caller the list is open", () => {
  it("reports the list opening, and closing after a pick and after Escape", async () => {
    const onMenuOpenChange = vi.fn<(open: boolean) => void>();
    renderButton({ onMenuOpenChange });

    await openList();
    expect(onMenuOpenChange).toHaveBeenLastCalledWith(true);
    await userEvent.click(screen.getByRole("menuitem", { name: /Docs/ }));
    expect(onMenuOpenChange).toHaveBeenLastCalledWith(false);

    await openList();
    await userEvent.keyboard("{Escape}");
    expect(onMenuOpenChange.mock.calls.map(([open]) => open)).toEqual([
      true,
      false,
      true,
      false,
    ]);
  });
});

describe("focus when the list closes", () => {
  it("is not handed back to the arrow after a pick", async () => {
    renderButton({});

    await openList();
    await userEvent.click(screen.getByRole("menuitem", { name: /Docs/ }));

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).not.toBe(
      screen.getByRole("button", { name: "Choose who to send to" }),
    );
  });

  it("is handed back to the arrow after Escape", async () => {
    renderButton({});

    await openList();
    await userEvent.keyboard("{Escape}");

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Choose who to send to" }),
    );
  });

  it("is handed back to the arrow after Escape that follows a pick", async () => {
    renderButton({});

    await openList();
    await userEvent.click(screen.getByRole("menuitem", { name: /Docs/ }));
    await openList();
    await userEvent.keyboard("{Escape}");

    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Choose who to send to" }),
    );
  });
});
