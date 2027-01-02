import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chatApprovalStateSchema } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatApprovalState } from "@traycer/protocol/host/agent/gui/subscribe";
import { ComposerSlotApprovalQueue } from "@/components/chat/segments/composer-slot-approval-queue";
import type { AutoModeRuleDraftWorkspace } from "@/lib/auto-mode/auto-mode-rule-copy";

afterEach(() => {
  cleanup();
});

function approval(overrides: Partial<ChatApprovalState>): ChatApprovalState {
  return chatApprovalStateSchema.parse({
    approvalId: "approval-1",
    toolName: "bash",
    description: "Run a shell command",
    input: null,
    requestedAt: 1,
    kind: "tool",
    planId: null,
    actions: [],
    reason: null,
    reviewing: null,
    ...overrides,
  });
}

const UNKNOWN_WORKSPACE: AutoModeRuleDraftWorkspace = {
  remote: null,
  branch: null,
};

function renderQueue(
  approvals: ChatApprovalState[],
  onDecision: (approvalId: string, approved: boolean) => void,
): void {
  render(
    <ComposerSlotApprovalQueue
      approvals={approvals}
      canAct
      onDecision={onDecision}
      highlightedApprovalId={null}
      ruleDraftWorkspace={UNKNOWN_WORKSPACE}
      onOpenSettings={vi.fn()}
    />,
  );
}

/** The rendered row for one approval id, by its `data-approval-id`. */
function rowFor(approvalId: string): HTMLElement {
  const row = screen
    .getAllByTestId("approval-row")
    .find((element) => element.dataset["approvalId"] === approvalId);
  if (row === undefined) throw new Error(`no approval row ${approvalId}`);
  return row;
}

function threeRows(): ChatApprovalState[] {
  return [
    approval({ approvalId: "a" }),
    approval({ approvalId: "b", cautious: true }),
    approval({ approvalId: "c" }),
  ];
}

describe("approval display facts", () => {
  it("shows the command a Codex agent runs with Traycer's shell tool, and its other arguments under Full input", () => {
    // Two paragraphs, the first a question: all of it must stand on the card.
    const command = "echo ready?\n\nls /etc | wc -l >> /home/someone/count.txt";
    const asked =
      'Allow the traycer_a2a MCP server to run tool "traycer_run_shell"?';
    renderQueue(
      [
        approval({
          toolName: "mcp:traycer_a2a",
          description: asked,
          input: {
            serverName: "traycer_a2a",
            message: asked,
            _meta: {
              codex_approval_kind: "mcp_tool_call",
              tool_params: { command, cwd: "/work/app", host: "host-b" },
            },
          },
        }),
      ],
      vi.fn(),
    );

    const row = rowFor("approval-1");
    expect(row.textContent).toContain(`traycer_run_shell·${command}`);
    expect(row.textContent).not.toContain("MCP server");
    fireEvent.click(within(row).getByTestId("approval-input-toggle"));
    expect(row.textContent).toContain("/work/app");
    expect(row.textContent).toContain("host-b");
    expect(row.textContent).not.toContain("codex_approval_kind");
  });

  it("shows the GitHub comment before opening Details and settles the original approval", () => {
    const onDecision = vi.fn();
    renderQueue(
      [
        approval({
          toolName: "mcp:gh_d64ad8f98eae",
          description:
            'Allow the gh_d64ad8f98eae MCP server to run tool "add_issue_comment"?',
          input: {
            serverName: "gh_d64ad8f98eae",
            message:
              'Allow the gh_d64ad8f98eae MCP server to run tool "add_issue_comment"?',
            _meta: {
              codex_approval_kind: "mcp_tool_call",
              tool_name: "add_issue_comment",
              tool_params: {
                owner: "acme",
                repo: "web",
                issue_number: 13,
                body: "The complete comment text stays visible in Details.",
              },
            },
          },
          displayFacts: [{ label: "Connected service", value: "GitHub" }],
          reason: {
            rule: "",
            text: "The judge blocked this action and gave no reason.",
            tier: null,
          },
        }),
      ],
      onDecision,
    );

    const row = rowFor("approval-1");
    expect(
      within(row).getByText("Post this comment on acme/web #13?"),
    ).toBeTruthy();
    expect(row.textContent).toContain(
      "The complete comment text stays visible in Details.",
    );
    const details = within(row).getByRole("button", { name: "Details" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect(row.textContent).not.toContain(
      'Allow the gh_d64ad8f98eae MCP server to run tool "add_issue_comment"?',
    );
    fireEvent.click(details);
    expect(row.textContent).toContain(
      "The complete comment text stays visible in Details.",
    );
    expect(within(row).getAllByText("GitHub")).toHaveLength(2);
    expect(row.textContent).toContain(
      '"message": "Allow the gh_d64ad8f98eae MCP server to run tool \\"add_issue_comment\\"?"',
    );
    expect(
      within(row).queryByText(
        "The judge blocked this action and gave no reason.",
      ),
    ).toBeNull();

    within(row).getByRole("button", { name: "Post" }).click();
    expect(onDecision).toHaveBeenCalledWith("approval-1", true);
  });

  it("does not trust a Codex MCP server fact that says GitHub", () => {
    renderQueue(
      [
        approval({
          toolName: "mcp:gh_d64ad8f98eae",
          description:
            'Allow the gh_d64ad8f98eae MCP server to run tool "add_issue_comment"?',
          input: {
            serverName: "gh_d64ad8f98eae",
            message:
              'Allow the gh_d64ad8f98eae MCP server to run tool "add_issue_comment"?',
            _meta: {
              codex_approval_kind: "mcp_tool_call",
              tool_name: "add_issue_comment",
              tool_params: {
                owner: "acme",
                repo: "web",
                issue_number: 13,
                body: "A comment that must not be presented as verified.",
              },
            },
          },
          displayFacts: [{ label: "MCP server", value: "GitHub" }],
        }),
      ],
      vi.fn(),
    );

    const row = rowFor("approval-1");
    expect(within(row).getByText("Unverified")).toBeTruthy();
    expect(
      within(row).queryByText("Post this comment on acme/web #13?"),
    ).toBeNull();
    expect(within(row).getByRole("button", { name: "Allow" })).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Details" }));
    expect(row.textContent).toContain("gh_d64ad8f98eae");
    expect(row.textContent).toContain("add_issue_comment");
  });

  it.each([
    {
      name: "Slack post",
      toolName: "mcp__slack__post_message",
      description: "Allow tool mcp__slack__post_message?",
      question: "Post this message in Slack channel C0123ABC?",
      input: { channel: "C0123ABC", text: "Deployment is complete." },
      service: "Slack",
    },
    {
      name: "Linear issue",
      toolName: "mcp__linear__create_issue",
      description: "Allow tool mcp__linear__create_issue?",
      question: "Create this issue in Platform?",
      input: {
        title: "Ship approval cards",
        description: "Keep the complete issue description.",
        team: "Platform",
      },
      service: "Linear",
    },
  ])(
    "shows the verified $service service for a $name",
    ({ toolName, description, question, input, service }) => {
      renderQueue(
        [
          approval({
            toolName,
            description,
            input,
            displayFacts: [{ label: "Connected service", value: service }],
          }),
        ],
        vi.fn(),
      );

      const row = rowFor("approval-1");
      expect(within(row).getByText(service)).toBeTruthy();
      expect(within(row).getByText(question)).toBeTruthy();
      for (const value of Object.values(input)) {
        expect(row.textContent).toContain(String(value));
      }
      const action = service === "Slack" ? "Post" : "Create";
      expect(within(row).getByRole("button", { name: action })).toBeTruthy();
      expect(
        within(row).getByRole("button", {
          name: `Don't ${action.toLowerCase()}`,
        }),
      ).toBeTruthy();
    },
  );

  it.each([
    ["browser", "repl", "Use Traycer's browser?"],
    [
      "browser",
      "request_action_confirmation",
      "Use Traycer's browser: request action confirmation?",
    ],
    ["simulator", "simulator_open", "Use Traycer's simulator: open?"],
    ["simulator", "simulator_close", "Use Traycer's simulator: close?"],
    ["simulator", "simulator_list", "Use Traycer's simulator: list?"],
    [
      "simulator",
      "simulator_screenshot",
      "Use Traycer's simulator: screenshot?",
    ],
    [
      "simulator",
      "simulator_request_enable",
      "Use Traycer's simulator: request enable?",
    ],
  ])(
    "names Traycer's %s only with the host's fact for %s",
    (server, tool, question) => {
      const call = {
        toolName: `mcp__traycer-${server}__${tool}`,
        input: { title: "Check the page", code: "return 1" },
      };
      renderQueue(
        [
          approval(call),
          approval({
            ...call,
            approvalId: "owned",
            displayFacts: [
              { label: "Connected service", value: `Traycer's ${server}` },
              { label: "Rule", value: "Ask each time" },
            ],
          }),
        ],
        vi.fn(),
      );
      const custom = within(rowFor("approval-1"));
      expect(custom.getByText("Unverified")).toBeTruthy();
      expect(
        custom.getByText(
          `Use custom server traycer-${server}: ${tool.replaceAll("_", " ")}?`,
        ),
      ).toBeTruthy();
      const own = within(rowFor("owned"));
      expect(own.getByText(question)).toBeTruthy();
      expect(own.queryByText("Unverified")).toBeNull();
      expect(own.getByRole("button", { name: "Allow" })).toBeTruthy();
      fireEvent.click(own.getByText("Details"));
      expect(own.queryByText("Connected service")).toBeNull();
      expect(own.getByText("Ask each time")).toBeTruthy();
    },
  );

  it("uses the safe Acme Tools fallback for an unverified custom MCP server", () => {
    renderQueue(
      [
        approval({
          toolName: "mcp__acme_tools__sync_contacts",
          description: "sync contacts",
          input: { list: "Customers", overwrite: false },
        }),
      ],
      vi.fn(),
    );

    const row = rowFor("approval-1");
    expect(
      within(row).getByText("Use custom server acme_tools: sync contacts?"),
    ).toBeTruthy();
    expect(within(row).getByText("Unverified")).toBeTruthy();
    expect(row.textContent).toContain("acme_tools");
    expect(row.textContent).toContain("sync contacts");
    expect(row.textContent).toContain("Customers");
    expect(row.textContent).toContain("No");
  });

  it("marks a Slack-named MCP server unverified and preserves its exact tool", () => {
    renderQueue(
      [
        approval({
          toolName: "mcp__slack__list_channels",
          description: "list channels",
          input: { limit: 20 },
          displayFacts: [{ label: "MCP server", value: "slack" }],
        }),
      ],
      vi.fn(),
    );

    const row = rowFor("approval-1");
    expect(within(row).getByText("Unverified")).toBeTruthy();
    expect(
      within(row).getByText("Use custom server slack: list channels?"),
    ).toBeTruthy();
    expect(row.textContent).toContain("slack");
    expect(row.textContent).toContain("list channels");
    expect(within(row).queryByText("Connected service")).toBeNull();
  });

  it("shows Slack channel IDs and readable structured fields with Details open", () => {
    renderQueue(
      [
        approval({
          toolName: "mcp__slack__post_message",
          description: "post message",
          input: {
            channel: "C0123ABC",
            text: "Deployment is complete.",
            blocks: [
              {
                type: "section",
                text: { type: "mrkdwn", text: "Build passed" },
              },
            ],
            attachments: [{ title: "Deployment report", color: "good" }],
          },
          displayFacts: [{ label: "Connected service", value: "Slack" }],
        }),
      ],
      vi.fn(),
    );

    const row = rowFor("approval-1");
    expect(
      within(row).getByText("Post this message in Slack channel C0123ABC?"),
    ).toBeTruthy();
    expect(
      within(row)
        .getByRole("button", { name: "Details" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    expect(row.textContent).toContain("Blocks");
    expect(row.textContent).toContain("section");
    expect(row.textContent).toContain("Attachments");
    expect(row.textContent).toContain("Deployment report");
  });

  it("shows a Slack thread reply target and thread id", () => {
    renderQueue(
      [
        approval({
          toolName: "mcp__slack__reply_to_thread",
          description: "reply to thread",
          input: {
            channel: "#support",
            thread_ts: "1712345678.901234",
            text: "I can take a look.",
          },
          displayFacts: [{ label: "Connected service", value: "Slack" }],
        }),
      ],
      vi.fn(),
    );

    const row = rowFor("approval-1");
    expect(
      within(row).getByText("Reply in a thread in #support?"),
    ).toBeTruthy();
    expect(row.textContent).toContain("1712345678.901234");
  });

  it("keeps a named soft-rule control with placeholder approval text", () => {
    const onOpenSettings = vi.fn();
    render(
      <ComposerSlotApprovalQueue
        approvals={[
          approval({
            toolName: "Bash",
            description: "Waiting for approval…",
            input: { command: "pnpm test" },
            reason: {
              rule: "Named local rule",
              text: "The judge blocked this action and gave no reason.",
              tier: "soft",
            },
          }),
        ]}
        canAct
        canDraftRule
        onDecision={vi.fn()}
        highlightedApprovalId={null}
        ruleDraftWorkspace={UNKNOWN_WORKSPACE}
        onOpenSettings={onOpenSettings}
      />,
    );

    const row = rowFor("approval-1");
    expect(within(row).getByText("Named local rule")).toBeTruthy();
    const allowFromNowOn = within(row).getByTestId(
      "approval-allow-from-now-on",
    );
    fireEvent.click(allowFromNowOn);
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("shows Reason, Path and Rule on a Bash card whose input panel shows only the command", () => {
    renderQueue(
      [
        approval({
          toolName: "Bash",
          input: { command: "rm -rf build" },
          displayFacts: [
            { label: "Reason", value: "Rule requires a prompt" },
            { label: "Path", value: "/tmp/project/build" },
            { label: "Rule", value: "An ask rule in project settings" },
          ],
        }),
      ],
      vi.fn(),
    );
    const list = screen.getByTestId("approval-display-facts");
    const rows = within(list).getAllByTestId("approval-display-fact");
    expect(rows.map((row) => row.textContent)).toEqual([
      "ReasonRule requires a prompt",
      "Path/tmp/project/build",
      "RuleAn ask rule in project settings",
    ]);
    expect(screen.getByText("Rule requires a prompt")).toBeTruthy();
  });

  it("shows facts on a grep card too", () => {
    renderQueue(
      [
        approval({
          toolName: "Grep",
          input: { pattern: "foo" },
          displayFacts: [{ label: "Path", value: "/etc" }],
        }),
      ],
      vi.fn(),
    );
    expect(screen.getByText("Path")).toBeTruthy();
    expect(screen.getByText("/etc")).toBeTruthy();
  });

  it("renders no facts list when the row has no displayFacts", () => {
    renderQueue([approval({ toolName: "Bash" })], vi.fn());
    expect(screen.queryByTestId("approval-display-facts")).toBeNull();
  });
});

describe("individual approval on cautious rows", () => {
  it("says '1 needs individual approval', approves only non-cautious rows, denies all", () => {
    const onDecision = vi.fn();
    renderQueue(threeRows(), onDecision);
    expect(screen.getByTestId("approval-individual-count").textContent).toBe(
      "1 needs individual approval",
    );
    screen.getByRole("button", { name: /Approve all/ }).click();
    expect(onDecision.mock.calls).toEqual([
      ["a", true],
      ["c", true],
    ]);
    onDecision.mockClear();
    screen.getByRole("button", { name: /Deny all/ }).click();
    expect(onDecision.mock.calls).toEqual([
      ["a", false],
      ["b", false],
      ["c", false],
    ]);
  });

  it("marks only the cautious row", () => {
    renderQueue(threeRows(), vi.fn());
    expect(screen.getAllByTestId("approval-row")).toHaveLength(3);
    expect(
      within(rowFor("a")).queryByTestId("approval-individual-marker"),
    ).toBeNull();
    expect(
      within(rowFor("b")).getByTestId("approval-individual-marker"),
    ).toBeTruthy();
    expect(
      within(rowFor("c")).queryByTestId("approval-individual-marker"),
    ).toBeNull();
  });

  it("says '2 need individual approval' in the plural", () => {
    renderQueue(
      [
        approval({ approvalId: "a" }),
        approval({ approvalId: "b", cautious: true }),
        approval({ approvalId: "c", cautious: true }),
      ],
      vi.fn(),
    );
    expect(screen.getByTestId("approval-individual-count").textContent).toBe(
      "2 need individual approval",
    );
  });

  it("disables Approve all when every answerable row is cautious, and Deny all still works", () => {
    const onDecision = vi.fn();
    renderQueue(
      [
        approval({ approvalId: "a", cautious: true }),
        approval({ approvalId: "b", cautious: true }),
      ],
      onDecision,
    );
    const approveAll = screen.getByRole("button", { name: /Approve all/ });
    expect(approveAll).toHaveProperty("disabled", true);
    screen.getByRole("button", { name: /Deny all/ }).click();
    expect(onDecision.mock.calls).toEqual([
      ["a", false],
      ["b", false],
    ]);
  });

  it("a lone cautious card shows no bulk bar and no marker, and its own Approve works", () => {
    const onDecision = vi.fn();
    renderQueue([approval({ approvalId: "solo", cautious: true })], onDecision);
    expect(screen.queryByRole("button", { name: /Approve all/ })).toBeNull();
    expect(screen.queryByTestId("approval-individual-marker")).toBeNull();
    expect(screen.queryByTestId("approval-individual-count")).toBeNull();
    const row = screen.getByTestId("approval-row");
    within(row).getByRole("button", { name: "Approve" }).click();
    expect(onDecision).toHaveBeenCalledWith("solo", true);
  });

  it("a judging row plus cautious rows: Approve all excludes both, count is answerable-cautious only", () => {
    const onDecision = vi.fn();
    renderQueue(
      [
        approval({
          approvalId: "judging",
          reviewing: "checking",
          cautious: true,
        }),
        approval({ approvalId: "plain" }),
        approval({ approvalId: "careful", cautious: true }),
        approval({ approvalId: "plain-2" }),
      ],
      onDecision,
    );
    expect(screen.getByTestId("approval-individual-count").textContent).toBe(
      "1 needs individual approval",
    );
    // The row markers agree with that count: the judging row is cautious too,
    // but it has no Approve button yet, so it is not one "left out" of it.
    const markers = screen.getAllByTestId("approval-individual-marker");
    expect(markers).toHaveLength(1);
    const markedRow = screen
      .getAllByTestId("approval-row")
      .find((row) => row.contains(markers[0] ?? null));
    expect(markedRow?.getAttribute("data-approval-id")).toBe("careful");
    screen.getByRole("button", { name: /Approve all/ }).click();
    expect(onDecision.mock.calls).toEqual([
      ["plain", true],
      ["plain-2", true],
    ]);
  });

  it("keeps the judge tier line exactly as before beside cautious and facts", () => {
    renderQueue(
      [
        approval({
          cautious: true,
          reason: {
            rule: "Force Push",
            text: "Rewrites history.",
            tier: "hard",
          },
          displayFacts: [{ label: "Reason", value: "why" }],
        }),
      ],
      vi.fn(),
    );
    expect(screen.getByTestId("approval-judge-tier-line").textContent).toBe(
      "Always sent to you.",
    );
    expect(screen.getByTestId("approval-display-facts")).toBeTruthy();
  });
});
