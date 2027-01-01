import { markedLine } from "@/components/chat/__tests__/marked-line-matcher";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { ChatRequestStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { chatApprovalStateSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ChatRequestListening,
  ExternalMessageNote,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  accumulateTurnContent,
  createTurnContentState,
} from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { ChatAttachmentScopeContext } from "@/components/chat/chat-attachment-scope-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";
import { useChatTranscriptJumpStore } from "@/stores/chats/chat-transcript-jump-store";
import type { ApprovalSegment } from "@/stores/composer/chat-store";
import {
  OWNER_ACCESS,
  openRequestSession,
  permissionRequest,
  type PermissionRequest,
  REQUEST_IDS,
  seatRequests,
  settlement,
  stampOf,
  VIEWER_ACCESS,
  type RequestSession,
} from "@/stores/chats/__tests__/request-test-support";

const mockSession = vi.hoisted<{ handle: ChatSessionStoreHandle | null }>(
  () => ({ handle: null }),
);
const openSettings = vi.hoisted(() => vi.fn());
const openLink = vi.hoisted(() => vi.fn());

vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => openLink }));
vi.mock("@/lib/registries/chat-session-registry", () => ({
  useExistingChatSessionHandle: () => mockSession.handle,
}));
vi.mock("@/hooks/epics/use-collaborator-display-name", () => ({
  useCollaboratorDisplayName: () => "Priya",
}));
vi.mock("@/components/chat/segments/use-approval-settings-reach", () => ({
  useApprovalSettingsReach: () => ({ canOpenJudge: true, canDraftRule: true }),
}));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ openSettings }),
}));

import { DetailedBotContext } from "@/components/courier/detailed-bot-context";
import { RequestPermissionCard } from "@/components/chat/segments/request-permission-card";

const SCOPE = {
  transcriptJump: { tileInstanceId: "request-fixture-tile", publicId: null },
  epicId: REQUEST_IDS.epicId,
  chatId: REQUEST_IDS.chatId,
  hostId: "host-a",
  servingHostId: "host-a",
  computerOutOfReach: false,
  imageWaitsFor: null,
  hostVersion: null,
  client: null,
};

let session: RequestSession;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_700_000_000_000 });
  session = openRequestSession(true);
  mockSession.handle = session.handle;
  useChatTranscriptJumpStore.setState({ requestsByTileId: {} });
  openSettings.mockClear();
  openLink.mockClear();
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  session.handle.dispose();
  mockSession.handle = null;
  useAuthStore.setState({ profile: null });
  vi.useRealTimers();
});

function card(stamp: ChatRequestStamp): ReactNode {
  return cardOf(stamp, {
    id: "approval-block",
    kind: "approval",
    toolName: "bash",
    description: "Apply the migration",
    inputSummary: "psql -f 0042.sql",
    inputDetail: null,
    decision: null,
    request: stamp,
  });
}

function cardOf(stamp: ChatRequestStamp, segment: ApprovalSegment): ReactNode {
  return cardIn(SCOPE, stamp, segment);
}

function cardIn(
  scope: typeof SCOPE,
  stamp: ChatRequestStamp,
  segment: ApprovalSegment,
): ReactNode {
  return (
    <TooltipProvider>
      <ChatAttachmentScopeContext.Provider value={scope}>
        <RequestPermissionCard
          subject={{ kind: "tool", segment }}
          stamp={stamp}
          forChild={null}
        />
      </ChatAttachmentScopeContext.Provider>
    </TooltipProvider>
  );
}

function press(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

function decisions() {
  return session.sent.filter((frame) => frame.kind === "requestDecide");
}

function toolRequestWithReason(
  id: string,
  tier: "soft" | "hard",
): PermissionRequest {
  const base = permissionRequest(id, {});
  if (base.payload.approval.kind !== "tool") throw new Error("not a tool");
  return {
    ...base,
    payload: {
      ...base.payload,
      approval: {
        ...base.payload.approval,
        card: {
          ...base.payload.approval.card,
          reason: { rule: "Database writes", text: "It writes.", tier },
        },
      },
    },
  };
}

function open(
  id: string,
  access: typeof OWNER_ACCESS | typeof VIEWER_ACCESS,
  overrides: Parameters<typeof permissionRequest>[1],
) {
  const request = permissionRequest(id, overrides);
  seatRequests(session, access, [request]);
  render(card(stampOf(id, null, null)));
  return request;
}

function openBrowserActionCard(options: {
  readonly id: string;
  readonly allowScopes: readonly ("once" | "chat" | "always")[];
  readonly hasHostFact?: boolean;
  readonly rule?: string;
  readonly reasonText?: string;
}) {
  const request = permissionRequest(options.id, {
    allowScopes: [...options.allowScopes],
  });
  if (request.payload.approval.kind !== "tool")
    throw new Error("expected a browser tool request");
  const browserCard = chatApprovalStateSchema.parse({
    ...request.payload.approval.card,
    toolName: "request_action_confirmation",
    description: "Bot text: open example.com and use the saved session.",
    input: {
      title: "Open example.com",
      message: "Use the signed-in session in the current browser.",
      artifact: null,
    },
    ...(options.hasHostFact === false
      ? {}
      : {
          displayFacts: [
            {
              label: options.rule
                ? "Browser action"
                : "Browser action (default rule)",
              value: "Allow this action in the browser?",
            },
          ],
        }),
    reason: {
      rule: options.rule ?? "Blocked",
      text:
        options.reasonText ??
        "The judge blocked this action and gave no reason.",
      tier: options.rule ? "hard" : null,
    },
  });
  const seated = {
    ...request,
    payload: {
      ...request.payload,
      approval: { kind: "tool" as const, card: browserCard },
    },
  };
  seatRequests(session, OWNER_ACCESS, [seated]);
  const stamp = stampOf(request.id, null, null);
  render(
    cardOf(stamp, {
      id: `block-${options.id}`,
      kind: "approval",
      toolName: browserCard.toolName,
      description: browserCard.description,
      inputSummary: null,
      inputDetail: null,
      decision: null,
      request: stamp,
    }),
  );
  return screen.getByRole("region", {
    name: "Permission request from the agent",
  });
}

describe("RequestPermissionCard open", () => {
  it("uses the host browser question and keeps bot-written details beneath it", () => {
    const shell = openBrowserActionCard({
      id: "browser-action-once",
      allowScopes: ["once"],
    });
    const question = within(shell).getByText(
      "Allow this action in the browser?",
    );
    const title = within(shell).getByText("Open example.com");
    expect(question).toBeTruthy();
    expect(title).toBeTruthy();
    expect(within(shell).getByText("From the bot")).toBeTruthy();
    expect(within(shell).queryByText("Blocked")).toBeNull();
    expect(
      within(shell).getByText(
        "Use the signed-in session in the current browser.",
      ),
    ).toBeTruthy();
    expect(
      question.compareDocumentPosition(title) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
    expect(
      within(shell)
        .getAllByRole("button", { name: /^(Allow|Always|Deny)/u })
        .map((button) => button.textContent),
    ).toEqual(["Allow", "Deny…"]);
    expect(
      within(shell).queryByText(
        "The judge blocked this action and gave no reason.",
      ),
    ).toBeNull();
  });

  it("keeps Allow once when the browser action request offers wider scopes", () => {
    const shell = openBrowserActionCard({
      id: "browser-action-scoped",
      allowScopes: ["once", "chat", "always"],
    });
    expect(
      within(shell).getByText("Allow this action in the browser?"),
    ).toBeTruthy();
    expect(
      within(shell)
        .getAllByRole("button", { name: /^(Allow|Always|Deny)/u })
        .map((button) => button.textContent),
    ).toEqual(["Allow once", "Allow in this chat", "Always allow", "Deny…"]);
  });

  it("does not treat a custom browser-tool namesake as a host browser action", () => {
    const shell = openBrowserActionCard({
      id: "browser-namesake",
      allowScopes: ["once"],
      hasHostFact: false,
    });
    expect(
      within(shell).queryByText("Allow this action in the browser?"),
    ).toBeNull();
    expect(within(shell).getByText("request_action_confirmation")).toBeTruthy();
  });

  it("keeps an actual Blocked rule and its reason on a browser action", () => {
    const shell = openBrowserActionCard({
      id: "browser-action-blocked",
      allowScopes: ["once"],
      rule: "Blocked",
      reasonText: "This browser action was blocked by policy.",
    });
    expect(within(shell).getByText("Blocked")).toBeTruthy();
    expect(
      within(shell).getByText("This browser action was blocked by policy."),
    ).toBeTruthy();
  });

  it("names the bot on a saved browser approval without repeating the service in Details", () => {
    const id = "browser";
    const request = permissionRequest(id, {});
    if (request.payload.approval.kind !== "tool")
      throw new Error("expected a tool");
    const browser = chatApprovalStateSchema.parse({
      ...request.payload.approval.card,
      toolName: "mcp__traycer-browser__repl",
      description: "Check the page",
      input: { code: "return 1" },
      displayFacts: [
        { label: "Connected service", value: "Traycer's browser" },
      ],
    });
    seatRequests(session, OWNER_ACCESS, [
      {
        ...request,
        payload: {
          ...request.payload,
          approval: { kind: "tool", card: browser },
        },
      },
    ]);
    const stamp = stampOf(id, null, null);
    render(
      <DetailedBotContext.Provider
        value={{
          chatId: REQUEST_IDS.chatId,
          botChatId: "bot",
          botName: "Scout",
        }}
      >
        {cardOf(stamp, {
          id: "browser-block",
          kind: "approval",
          toolName: browser.toolName,
          description: browser.description,
          inputSummary: null,
          inputDetail: null,
          decision: null,
          request: stamp,
        })}
      </DetailedBotContext.Provider>,
    );
    expect(screen.getByText("Let Scout use Traycer's browser?")).toBeTruthy();
    expect(screen.queryByText("Unverified")).toBeNull();
    expect(screen.queryByText("Connected service")).toBeNull();
    expect(screen.getByText("return 1")).toBeTruthy();
  });

  it("shows a connected Slack post as a plain-language ask with its full message, and denies it in the same words", () => {
    const id = "slack-post";
    const base = permissionRequest(id, {});
    if (base.payload.approval.kind !== "tool") throw new Error("not a tool");
    const request = {
      ...base,
      payload: {
        ...base.payload,
        approval: {
          kind: "tool" as const,
          card: chatApprovalStateSchema.parse({
            ...base.payload.approval.card,
            toolName: "mcp__slack__post_message",
            description: "Allow tool mcp__slack__post_message?",
            input: { channel: "#general", text: "Deployment is complete." },
            displayFacts: [{ label: "Connected service", value: "Slack" }],
            reason: {
              rule: "",
              text: "The judge blocked this action and gave no reason.",
              tier: null,
            },
          }),
        },
      },
    };
    seatRequests(session, OWNER_ACCESS, [request]);
    const stamp = stampOf(id, null, null);
    render(
      cardOf(stamp, {
        id: `block-${id}`,
        kind: "approval",
        toolName: "mcp__slack__post_message",
        description: "Allow tool mcp__slack__post_message?",
        inputSummary: null,
        inputDetail: null,
        decision: null,
        request: stamp,
      }),
    );

    const shell = screen.getByRole("region", {
      name: "Permission request from the agent",
    });
    expect(
      within(shell).getByText("Post this message in #general?"),
    ).toBeTruthy();
    expect(within(shell).getByText("Deployment is complete.")).toBeTruthy();
    expect(within(shell).getByText("Slack")).toBeTruthy();
    expect(
      within(shell).queryByText(
        "The judge blocked this action and gave no reason.",
      ),
    ).toBeNull();
    expect(
      within(shell)
        .getByRole("button", { name: "Details" })
        .getAttribute("aria-expanded"),
    ).toBe("false");

    fireEvent.click(press("Don't post"));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Not yet." },
    });
    expect(press("Don't post").getAttribute("type")).toBe("submit");
  });

  it("draws the request in a shell with its footer actions and sends Allow once", () => {
    const request = open("allow-once", OWNER_ACCESS, {});

    const shell = screen.getByRole("region", {
      name: "Permission request from the agent",
    });
    expect(within(shell).getByText("Needs you")).toBeDefined();
    expect(within(shell).getByText("Permission")).toBeDefined();
    expect(within(shell).getByText(markedLine("Use bash?"))).toBeDefined();
    expect(
      within(shell)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Allow once", "Allow in this chat", "Always allow", "Deny…"]);
    fireEvent.click(press("Allow once"));

    expect(decisions()).toEqual([
      expect.objectContaining({
        requestId: request.id,
        decision: "allowOnce",
        note: null,
      }),
    ]);
    expect(press("Allow once").hasAttribute("disabled")).toBe(true);
  });

  it("shows a call named by its whole command once, under the question it asks", () => {
    const command = "curl -sS -X PUT https://postman-echo.com/put";
    const request = permissionRequest("named-by-command", {});
    seatRequests(session, OWNER_ACCESS, [request]);
    const stamp = stampOf(request.id, null, null);
    render(
      cardOf(stamp, {
        id: "approval-block",
        kind: "approval",
        toolName: command,
        description: "PUT README.md to Postman Echo",
        inputSummary: command,
        inputDetail: { kind: "command", command },
        decision: null,
        request: stamp,
      }),
    );

    expect(screen.getByText("Run this command?")).toBeDefined();
    expect(screen.getAllByText(command)).toHaveLength(1);
  });

  it("heads a bot post with its question, shows what it sends below, and keeps Full input", () => {
    const request = permissionRequest("post-open", {});
    seatRequests(session, OWNER_ACCESS, [request]);
    const stamp = stampOf(request.id, null, null);
    render(
      cardOf(stamp, {
        id: "approval-block",
        kind: "approval",
        toolName: "mcp__traycer_a2a__traycer_post",
        description: "Post in #run-4?\n\nDeployed.",
        inputSummary: null,
        inputDetail: {
          kind: "fields",
          entries: [
            { key: "service", label: "Service", value: "slack" },
            { key: "place", label: "Place", value: "C1" },
            { key: "text", label: "Text", value: "Deployed." },
          ],
        },
        decision: null,
        request: stamp,
      }),
    );

    expect(screen.getByText(markedLine("Post in #run-4?"))).toBeDefined();
    expect(screen.queryByText(/Use /)).toBeNull();
    expect(screen.getByText("Deployed.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Full input" })).toBeDefined();
  });

  it("offers only once or deny for a Jira post with unknown project type", () => {
    const request = permissionRequest("unknown-project", {
      allowScopes: ["once"],
    });
    seatRequests(session, OWNER_ACCESS, [request]);
    const stamp = stampOf(request.id, null, null);
    render(
      cardOf(stamp, {
        id: "approval-block",
        kind: "approval",
        toolName: "mcp__traycer_a2a__traycer_post",
        description: "Post on HELP-42?\n\nWaiting for your answer.",
        inputSummary: null,
        inputDetail: null,
        decision: null,
        request: stamp,
      }),
    );

    expect(screen.getByText("Waiting for your answer.")).toBeDefined();
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Allow once", "Deny…"]);
  });

  it("shows a Codex command as its model typed it, a multi-line one in the mono block", () => {
    const typed =
      "set -o pipefail\ncurl -sS -X PUT --data-binary @README.md https://postman-echo.com/put | python -c 'print(1)'";
    const wrapped = `/usr/bin/zsh -lc "${typed}"`;
    const { blocks } = accumulateTurnContent(createTurnContentState(), {
      type: "approval.requested",
      blockId: "approval-block",
      timestamp: 1,
      toolName: "command",
      description: wrapped,
      input: { command: wrapped },
    });
    const block = blocks.find((each) => each.type === "approval");
    if (block?.type !== "approval") throw new Error("no approval block");
    const request = permissionRequest("codex-command", {});
    seatRequests(session, OWNER_ACCESS, [request]);
    const stamp = stampOf(request.id, null, null);
    render(
      cardOf(stamp, {
        id: block.blockId,
        kind: "approval",
        toolName: block.toolName,
        description: block.description,
        inputSummary: block.inputSummary,
        inputDetail: block.inputDetail,
        decision: null,
        request: stamp,
      }),
    );

    const shown = screen.getByText(
      (_content, element) =>
        element?.tagName === "PRE" && element.textContent === typed,
    );
    expect(shown.className).toContain("whitespace-pre-wrap");
    expect(shown.className).toContain("font-mono");
    expect(screen.queryByText(/zsh -lc/)).toBeNull();
  });

  it("asks before allowing in this chat, and Back sends nothing", () => {
    open("allow-chat", OWNER_ACCESS, {});

    fireEvent.click(press("Allow in this chat"));
    fireEvent.click(press("Back"));
    expect(decisions()).toEqual([]);

    fireEvent.click(press("Allow in this chat"));
    fireEvent.click(press("Allow in this chat"));
    expect(decisions()).toEqual([
      expect.objectContaining({ decision: "allowInChat" }),
    ]);
  });

  it("moves focus to each step it opens, and Escape in the note returns to the choice without leaving the card", () => {
    open("focus-steps", OWNER_ACCESS, {});

    fireEvent.click(press("Allow in this chat"));
    expect(document.activeElement).toBe(press("Allow in this chat"));
    expect(screen.getByRole("button", { name: "Back" })).toBeDefined();
    fireEvent.click(press("Back"));
    expect(document.activeElement).toBe(press("Allow in this chat"));

    fireEvent.click(press("Deny…"));
    const note = screen.getByLabelText("Tell the agent why (optional)");
    expect(document.activeElement).toBe(note);
    fireEvent.click(press("Cancel"));
    expect(document.activeElement).toBe(press("Deny…"));

    fireEvent.click(press("Deny…"));
    const reachedDocument = vi.fn();
    document.addEventListener("keydown", reachedDocument);
    fireEvent.keyDown(screen.getByLabelText("Tell the agent why (optional)"), {
      key: "Escape",
    });
    document.removeEventListener("keydown", reachedDocument);

    expect(document.activeElement).toBe(press("Deny…"));
    expect(reachedDocument).not.toHaveBeenCalled();
  });

  it("sends a trimmed denial note, and null when the note is empty", () => {
    open("deny-note", OWNER_ACCESS, {});
    fireEvent.click(press("Deny…"));
    fireEvent.change(screen.getByLabelText("Tell the agent why (optional)"), {
      target: { value: "  not on prod \n" },
    });
    fireEvent.click(press("Deny"));
    expect(decisions()).toEqual([
      expect.objectContaining({ decision: "deny", note: "not on prod" }),
    ]);
    cleanup();

    session.sent.length = 0;
    open("deny-empty", OWNER_ACCESS, {});
    fireEvent.click(press("Deny…"));
    fireEvent.click(press("Deny"));
    expect(decisions()).toEqual([
      expect.objectContaining({ decision: "deny", note: null }),
    ]);
  });

  it("keeps a typed denial note across a card remount without taking focus, and Cancel keeps it for the next Deny", () => {
    const request = permissionRequest("deny-remount", {});
    seatRequests(session, OWNER_ACCESS, [request]);
    const stamp = stampOf(request.id, null, null);
    const view = render(card(stamp));

    fireEvent.click(press("Deny…"));
    const note = screen.getByRole<HTMLInputElement>("textbox");
    fireEvent.change(note, {
      target: { value: "hold the export until legal signs off" },
    });
    note.blur();
    view.unmount();
    render(card(stamp));

    const restored = screen.getByRole<HTMLInputElement>("textbox");
    expect(restored.value).toBe("hold the export until legal signs off");
    expect(document.activeElement).not.toBe(restored);

    fireEvent.click(press("Cancel"));
    fireEvent.click(press("Deny…"));
    expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe(
      "hold the export until legal signs off",
    );
  });

  it("keeps one request's denial note away from another card and drops it after settlement", () => {
    const first = permissionRequest("deny-private-first", {});
    const second = permissionRequest("deny-private-second", {});
    seatRequests(session, OWNER_ACCESS, [first]);
    const view = render(card(stampOf(first.id, null, null)));
    fireEvent.click(press("Deny…"));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "first request only" },
    });

    seatRequests(session, OWNER_ACCESS, [first, second]);
    view.rerender(card(stampOf(second.id, null, null)));
    fireEvent.click(press("Deny…"));
    expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("");

    view.rerender(card(stampOf(first.id, null, null)));
    seatRequests(session, OWNER_ACCESS, []);
    view.unmount();
    seatRequests(session, OWNER_ACCESS, [first]);
    render(card(stampOf(first.id, null, null)));
    fireEvent.click(press("Deny…"));
    expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("");
  });

  it("sends Always allow without drafting a judge rule, and stays open with the host's words when the rule is not saved", () => {
    recordNegotiatedHostMethods("host-a", ["permissionAllows.removeRule"]);
    const request = toolRequestWithReason("always", "soft");
    seatRequests(session, OWNER_ACCESS, [request]);
    render(card(stampOf(request.id, null, null)));

    fireEvent.click(press("Always allow"));
    const [sent] = decisions();
    expect(sent).toMatchObject({
      requestId: request.id,
      decision: "allowAlways",
    });
    expect(openSettings).not.toHaveBeenCalled();

    const reason =
      "The rule could not be saved on this computer. Try again, or allow it in this chat.";
    act(() => {
      session.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        clientActionId: sent.clientActionId,
        action: "requestDecide",
        status: "rejected",
        reason,
        code: "REQUEST_RULE_NOT_SAVED",
        backgroundStopTaskIds: [],
        token: null,
      });
    });
    expect(session.handle.store.getState().errorNotices).toEqual([
      expect.objectContaining({
        code: "REQUEST_RULE_NOT_SAVED",
        message: reason,
      }),
    ]);
    expect(press("Always allow").hasAttribute("disabled")).toBe(false);
  });

  it("drafts the allow rule in Settings on the chat's host, then sends Always allow, on a host that saves no rules", () => {
    const request = toolRequestWithReason("older-soft", "soft");
    seatRequests(session, OWNER_ACCESS, [request]);
    render(card(stampOf(request.id, null, null)));

    fireEvent.click(press("Always allow"));

    expect(openSettings.mock.calls).toMatchObject([
      [
        {
          section: "permissions",
          tab: "rules",
          hostId: "host-a",
          draft: { section: "allow" },
        },
      ],
    ]);
    expect(decisions()).toEqual([
      expect.objectContaining({ decision: "allowAlways" }),
    ]);
  });

  it("only sends Always allow on a host that saves no rules when the judge's reason is not soft", () => {
    const request = toolRequestWithReason("older-hard", "hard");
    seatRequests(session, OWNER_ACCESS, [request]);
    render(card(stampOf(request.id, null, null)));

    fireEvent.click(press("Always allow"));

    expect(openSettings).not.toHaveBeenCalled();
    expect(decisions()).toEqual([
      expect.objectContaining({ decision: "allowAlways" }),
    ]);
  });

  it("follows a child's own host, not its parent's, for what Always allow does", () => {
    recordNegotiatedHostMethods("host-a", ["permissionAllows.removeRule"]);
    recordNegotiatedHostMethods("host-child", []);
    const request = toolRequestWithReason("child-older", "soft");
    seatRequests(session, OWNER_ACCESS, [request]);
    const stamp = stampOf(request.id, null, null);
    render(
      cardIn(
        { ...SCOPE, hostId: "host-child", servingHostId: "host-child" },
        stamp,
        {
          id: "approval-block",
          kind: "approval",
          toolName: "bash",
          description: "Apply the migration",
          inputSummary: "psql -f 0042.sql",
          inputDetail: null,
          decision: null,
          request: stamp,
        },
      ),
    );

    fireEvent.click(press("Always allow"));

    expect(openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "host-child" }),
    );
  });

  it("offers only what the request's scopes allow", () => {
    open("once-only", OWNER_ACCESS, { allowScopes: ["once"] });

    expect(
      screen
        .getAllByRole("button")
        .map((button) => button.textContent)
        .sort(),
    ).toEqual(["Allow once", "Deny…"]);
  });

  it("tells a viewer who may answer and offers them nothing", () => {
    open("viewer", VIEWER_ACCESS, {});

    expect(screen.getByText("Only Priya can answer this.")).toBeDefined();
    expect(screen.queryAllByRole("button")).toEqual([]);
  });

  it("points at the earlier request only while it is still open", () => {
    const earlier = permissionRequest("earlier", {});
    const later = permissionRequest("later", { linkedRequestId: earlier.id });
    seatRequests(session, OWNER_ACCESS, [earlier, later]);
    render(card(stampOf(later.id, null, null)));

    fireEvent.click(press("Show it"));
    expect(
      useChatTranscriptJumpStore.getState().requestsByTileId[
        "request-fixture-tile"
      ],
    ).toMatchObject({ target: { kind: "block", blockId: earlier.blockId } });
    cleanup();

    const settled = {
      ...earlier,
      settlement: settlement({ outcome: "denied" }),
    };
    seatRequests(session, OWNER_ACCESS, [settled, later]);
    render(card(stampOf(later.id, null, null)));
    expect(screen.queryByRole("button", { name: "Show it" })).toBeNull();
  });
});

describe("RequestPermissionCard settled", () => {
  it.each([
    ["allowedOnce", null, "Allowed once", "Allow once"],
    ["allowedInChat", null, "Allowed in this chat", "Allow in this chat"],
    ["allowedAlways", null, "Always allowed", "Always allow"],
    ["denied", "too risky", "Denied", "Denied"],
  ] as const)(
    "draws %s as a closed bubble that opens to the frozen card with only its answer marked",
    (outcome, note, verdict, chosenLabel) => {
      seatRequests(session, OWNER_ACCESS, []);
      render(
        card(
          stampOf("settled", null, settlement({ outcome, note, by: "owner" })),
        ),
      );

      expect(document.querySelector("[data-request-line]")).toBeNull();
      const bubble = document.querySelector("section[data-settled]");
      if (!(bubble instanceof HTMLElement))
        throw new Error("no settled bubble");
      const toggle = within(bubble).getByRole("button", { expanded: false });
      expect(within(toggle).getByText(verdict)).toBeDefined();
      expect(within(toggle).getByText("psql -f 0042.sql")).toBeDefined();

      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(within(bubble).getByText(markedLine("Use bash?"))).toBeDefined();
      expect(within(bubble).getByText("psql -f 0042.sql")).toBeDefined();
      if (note !== null)
        expect(
          within(bubble).getByText(markedLine(`Your note: ${note}`)),
        ).toBeDefined();

      const footer = within(bubble)
        .getAllByRole("button")
        .filter((button) => button !== toggle);
      // Only "Allow once" is on every card; the others show only when taken.
      expect(footer.map((button) => button.textContent)).toEqual([
        "Allow once",
        ...(outcome === "allowedInChat" ? ["Allow in this chat"] : []),
        ...(outcome === "allowedAlways" ? ["Always allow"] : []),
        outcome === "denied" ? "Denied" : "Deny…",
      ]);
      for (const button of footer) {
        expect(button.hasAttribute("disabled")).toBe(true);
      }
      expect(
        footer
          .filter((button) => button.querySelector(".lucide-check") !== null)
          .map((button) => button.textContent),
      ).toEqual([chosenLabel]);
    },
  );

  it("does not call a colleague's note the viewer's", () => {
    useAuthStore.setState({
      profile: {
        userId: REQUEST_IDS.userId,
        userName: "Priya",
        email: "priya@example.com",
      },
    });
    seatRequests(session, OWNER_ACCESS, []);
    render(
      card(
        stampOf(
          "settled",
          null,
          settlement({
            outcome: "denied",
            note: "too risky",
            by: "owner",
            byName: "Omar Farouk",
            byUserId: "user-omar",
          }),
        ),
      ),
    );

    expect(screen.getByText(markedLine("Note: too risky"))).toBeDefined();
  });

  it("stays decided when the request closes before its settled row is read", () => {
    const request = open("closed-first", OWNER_ACCESS, {});
    act(() => {
      session.callbacks().onRequestFrame({
        kind: "requestChanged",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        request: {
          ...request,
          settlement: settlement({ outcome: "allowedOnce" }),
        },
      });
      session.callbacks().onRequestFrame({
        kind: "requestClosed",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        requestId: request.id,
      });
    });
    expect(screen.queryByText("Needs you")).toBeNull();
    expect(
      screen.getByRole("button", { expanded: false, name: /Allowed once/ }),
    ).toBeDefined();
  });

  it("names the question on a settled bot post's closed line", () => {
    seatRequests(session, OWNER_ACCESS, []);
    const stamp = stampOf(
      "settled-post",
      null,
      settlement({ outcome: "allowedOnce", by: "owner" }),
    );
    render(
      cardOf(stamp, {
        id: "approval-block",
        kind: "approval",
        toolName: "mcp__traycer_a2a__traycer_post",
        description: "Post in #run-4?\n\nDeployed.",
        inputSummary: null,
        inputDetail: {
          kind: "fields",
          entries: [
            { key: "service", label: "Service", value: "slack" },
            { key: "place", label: "Place", value: "C1" },
            { key: "text", label: "Text", value: "Deployed." },
          ],
        },
        decision: null,
        request: stamp,
      }),
    );

    const toggle = screen.getByRole("button", {
      expanded: false,
      name: /Allowed once/,
    });
    expect(within(toggle).getByText("Allowed once")).toBeDefined();
    expect(within(toggle).getByText("Post in #run-4?")).toBeDefined();
    expect(toggle.textContent).not.toContain("traycer_post");
  });

  it("says an allow in this chat lets the agent run it again, and names no Settings path that may not reach its host", () => {
    seatRequests(session, OWNER_ACCESS, []);
    render(
      card(
        stampOf(
          "settled",
          null,
          settlement({ outcome: "allowedInChat", by: "owner" }),
        ),
      ),
    );

    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(
      screen.getByText(
        "The agent can run this again in this chat without asking. Agents working with it may not be asked either.",
      ),
    ).toBeDefined();
  });

  it("says an always allow holds in this repo", () => {
    recordNegotiatedHostMethods("host-a", ["permissionAllows.removeRule"]);
    seatRequests(session, OWNER_ACCESS, []);
    render(
      card(
        stampOf(
          "settled",
          null,
          settlement({ outcome: "allowedAlways", by: "owner" }),
        ),
      ),
    );

    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(
      screen.getByText(
        "The agent can do this in this repo from now on without asking.",
      ),
    ).toBeDefined();
  });

  it("promises an always allow only for the chat on a host that saves no rules", () => {
    seatRequests(session, OWNER_ACCESS, []);
    const stamp = stampOf(
      "settled-older",
      null,
      settlement({ outcome: "allowedAlways", by: "owner" }),
    );
    render(card(stamp));
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    expect(
      screen.getByText(
        "The agent can run this again in this chat without asking.",
      ),
    ).toBeDefined();
    expect(screen.queryByText(/in this repo/)).toBeNull();
  });

  it.each([
    [
      "autoAllowed",
      "Auto-allowed",
      "Full access was on, so it ran without asking.",
    ],
    [
      "withdrawn",
      "Taken back",
      "The agent no longer needs this. It did not run.",
    ],
  ] as const)(
    "draws %s as a frozen card that marks no answer and says what became of it",
    (outcome, verdict, sentence) => {
      seatRequests(session, OWNER_ACCESS, []);
      render(
        card(stampOf("settled", null, settlement({ outcome, by: "owner" }))),
      );

      const toggle = screen.getByRole("button", { expanded: false });
      expect(within(toggle).getByText(verdict)).toBeDefined();
      fireEvent.click(toggle);
      expect(screen.getByText(sentence)).toBeDefined();
      const others = screen
        .getAllByRole("button")
        .filter((button) => button !== toggle);
      for (const button of others) {
        expect(button.hasAttribute("disabled")).toBe(true);
        expect(button.querySelector(".lucide-check")).toBeNull();
      }
    },
  );

  it("keeps a decision the agent has not received in plain view, and interrupts only for the owner while a turn runs", () => {
    const request = permissionRequest("undelivered", {
      settlement: settlement({ outcome: "allowedOnce" }),
    });
    seatRequests(session, OWNER_ACCESS, [request]);
    const stamp = stampOf(request.id, null, request.settlement);
    const { rerender } = render(card(stamp));

    expect(screen.queryByRole("button", { name: "Interrupt now" })).toBeNull();

    session.handle.store.setState({ runStatus: "running" });
    rerender(card(stamp));
    expect(
      screen.getByText(
        "The agent gets this when it finishes its current step.",
      ),
    ).toBeDefined();
    fireEvent.click(press("Interrupt now"));

    expect(
      session.sent.filter((frame) => frame.kind === "requestInterruptNow"),
    ).toEqual([expect.objectContaining({ requestId: request.id })]);
    expect(press("Interrupt now").hasAttribute("disabled")).toBe(true);

    const [sent] = session.sent.filter(
      (frame) => frame.kind === "requestInterruptNow",
    );
    act(() => {
      session.callbacks().onActionAck({
        kind: "actionAck",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        clientActionId: sent.clientActionId,
        action: "requestInterruptNow",
        status: "rejected",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    });
    expect(screen.queryByRole("button", { name: "Interrupt now" })).toBeNull();
  });

  it("offers the interrupt again when its press was dropped by a reconnect, not refused", () => {
    const request = permissionRequest("dropped-interrupt", {
      settlement: settlement({ outcome: "allowedOnce" }),
    });
    seatRequests(session, OWNER_ACCESS, [request]);
    session.handle.store.setState({ runStatus: "running" });
    const stamp = stampOf(request.id, null, request.settlement);
    render(card(stamp));
    fireEvent.click(press("Interrupt now"));
    expect(press("Interrupt now").hasAttribute("disabled")).toBe(true);

    act(() => {
      session.callbacks().onConnectionStatus("closed", null, null, null);
    });
    seatRequests(session, OWNER_ACCESS, [request]);
    act(() => {
      session.handle.store.setState({ runStatus: "running" });
    });

    expect(press("Interrupt now").hasAttribute("disabled")).toBe(false);
  });

  it("offers a viewer no interrupt", () => {
    const request = permissionRequest("viewer-undelivered", {
      settlement: settlement({ outcome: "allowedOnce" }),
    });
    seatRequests(session, VIEWER_ACCESS, [request]);
    session.handle.store.setState({ runStatus: "running" });
    render(card(stampOf(request.id, null, request.settlement)));

    expect(screen.queryByRole("button", { name: "Interrupt now" })).toBeNull();
  });
});

describe("RequestPermissionCard settled by a named person", () => {
  it.each([
    ["allowedOnce", "Allowed by Omar Farouk"],
    ["denied", "Denied by Omar Farouk"],
  ] as const)("says who answered an %s request", (outcome, verdict) => {
    seatRequests(session, OWNER_ACCESS, []);
    render(
      card(
        stampOf(
          "named",
          null,
          settlement({ outcome, by: "member", byName: "Omar Farouk" }),
        ),
      ),
    );

    expect(screen.getByText(verdict)).toBeDefined();
  });
});

const LISTENING: ChatRequestListening = {
  provider: "slack",
  place: { id: "C-alerts", name: "#sentry-alerts", kind: "public" },
  thread: null,
  threadTitle: null,
  level: "everything",
  posts: { count: 214, more: false },
  receiver: { chatId: "worker-1", name: "Sentry triage" },
};

function listeningCard(
  listening: ChatRequestListening,
  stamp: ChatRequestStamp,
): ReactNode {
  return (
    <TooltipProvider>
      <ChatAttachmentScopeContext.Provider value={SCOPE}>
        <RequestPermissionCard
          subject={{ kind: "listening", listening }}
          stamp={stamp}
          forChild={null}
        />
      </ChatAttachmentScopeContext.Provider>
    </TooltipProvider>
  );
}

describe("RequestPermissionCard asking to hear more in a place", () => {
  function openListening(listening: ChatRequestListening): void {
    seatRequests(session, OWNER_ACCESS, [permissionRequest("listen", {})]);
    render(listeningCard(listening, stampOf("listen", null, null)));
  }

  it("asks for the level with how much comes and to whom, and offers two answers", () => {
    openListening(LISTENING);

    expect(
      screen.getByText(
        markedLine(
          "#sentry-alerts: Everything · 214 posts in 24 h, to Sentry triage",
        ),
      ),
    ).toBeDefined();
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Allow", "Not now"]);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("asks for a Telegram group's messages in words, under the service's name", () => {
    openListening({
      ...LISTENING,
      provider: "telegram",
      place: {
        ...LISTENING.place,
        id: "-1001",
        name: "Launch team",
        kind: "group",
      },
      posts: null,
      receiver: null,
    });

    expect(
      screen.getByText(markedLine("Hear all messages in Launch team")),
    ).toBeDefined();
    expect(screen.getByText("Telegram")).toBeDefined();
    expect(screen.queryByText("Permission")).toBeNull();
  });

  it.each([
    ["Allow", "allowOnce"],
    ["Not now", "deny"],
  ])("sends %s as %s", (name, decision) => {
    openListening(LISTENING);

    fireEvent.click(press(name));

    expect(decisions()).toEqual([
      expect.objectContaining({ requestId: "listen", decision, note: null }),
    ]);
  });

  it.each([
    {
      volume: "more posts than were counted",
      posts: { count: 214, more: true },
      receiver: null,
      words: "#sentry-alerts: Everything · 214+ posts in 24 h",
    },
    {
      volume: "a count in the thousands",
      posts: { count: 1214, more: false },
      receiver: null,
      words: "#sentry-alerts: Everything · 1,214 posts in 24 h",
    },
    {
      volume: "one post",
      posts: { count: 1, more: false },
      receiver: null,
      words: "#sentry-alerts: Everything · 1 post in 24 h",
    },
    {
      volume: "a receiver without a name",
      posts: { count: 214, more: false },
      receiver: { chatId: "worker-1", name: "" },
      words:
        "#sentry-alerts: Everything · 214 posts in 24 h, to Untitled worker",
    },
    {
      volume: "no count and no receiver",
      posts: null,
      receiver: null,
      words: "#sentry-alerts: Everything",
    },
  ])("says $volume", ({ posts, receiver, words }) => {
    openListening({ ...LISTENING, posts, receiver });

    expect(screen.getByText(markedLine(words))).toBeDefined();
  });

  it.each([
    { outcome: "allowedOnce" as const, byName: undefined, verdict: "Allowed" },
    { outcome: "denied" as const, byName: undefined, verdict: "Not now" },
    {
      outcome: "allowedOnce" as const,
      byName: "Omar Farouk",
      verdict: "Allowed by Omar Farouk",
    },
  ])("reads $verdict once settled", ({ outcome, byName, verdict }) => {
    seatRequests(session, OWNER_ACCESS, []);
    render(
      listeningCard(
        LISTENING,
        stampOf(
          "listen",
          null,
          settlement({
            outcome,
            ...(byName === undefined ? {} : { byName }),
          }),
        ),
      ),
    );

    const toggle = screen.getByRole("button", { expanded: false });
    expect(within(toggle).getByText(verdict)).toBeDefined();
  });
});

describe("RequestPermissionCard for something asked for outside", () => {
  const PAGE = "https://discord.com/channels/1001/2/3";

  /** An open request that answers what Priya K wrote, or did, in #web. */
  function openAskedOutside(asked: {
    readonly provider: "discord" | "slack";
    readonly url: string | null;
    readonly note: ExternalMessageNote | null;
  }): void {
    seatRequests(session, OWNER_ACCESS, [permissionRequest("outside", {})]);
    session.handle.store.setState({
      messages: [
        {
          role: "user",
          messageId: "message-1",
          sender: { type: "user", userId: REQUEST_IDS.userId },
          message: {
            kind: "external",
            content: { type: "doc", content: [] },
            sender: { displayName: "Priya K", provider: asked.provider },
            replyable: true,
            late: false,
            place: {
              id: "2",
              name: "#web",
              kind: "public",
              shared: false,
              thread: null,
              threadTitle: null,
              message: "3",
              asked: true,
              url: asked.url,
              botsInARow: null,
            },
            ...(asked.note === null ? {} : { note: asked.note }),
          },
          timestamp: 1,
          sessionAnchor: null,
        },
      ],
    });
    render(
      card({
        ...stampOf("outside", null, null),
        answersEvent: { messageId: "message-1" },
      }),
    );
  }

  function asker(): string | null {
    return screen.getByText(/asked for it in/).textContent;
  }

  it("says who asked and where, and opens the message there", () => {
    openAskedOutside({ provider: "discord", url: PAGE, note: null });

    expect(asker()).toBe("Priya K asked for it in #web");
    fireEvent.click(press("#web"));
    expect(openLink.mock.calls).toEqual([[PAGE, "app", expect.anything()]]);
  });

  it("names the place without a link where the message has none", () => {
    openAskedOutside({ provider: "discord", url: null, note: null });

    expect(asker()).toBe("Priya K asked for it in #web");
    expect(screen.queryByRole("button", { name: "#web" })).toBeNull();
  });

  it("says nobody asked where the bot was only told that something happened", () => {
    openAskedOutside({
      provider: "discord",
      url: PAGE,
      note: { kind: "added" },
    });

    expect(screen.queryByText(/asked for it/)).toBeNull();
  });

  it("leaves the card of a request from Slack as it was", () => {
    openAskedOutside({ provider: "slack", url: PAGE, note: null });

    expect(screen.queryByText(/asked for it/)).toBeNull();
  });
});
