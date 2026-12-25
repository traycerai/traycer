import {
  chatApprovalStateSchema,
  chatFileEditApprovalStateSchema,
  chatRequestSchema,
  PERMISSION_WAITING_REASON_OPENING,
  type ChatRequest,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  contentBlockSchema,
  type ChatRequestInput,
  type ChatRequestSettlement,
  type ContentBlock,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { Message } from "@traycer/protocol/persistence/epic/messages";
import {
  botMessage,
  paragraphs,
  personMessage,
  personRecord,
  sendTool,
  turnRecord,
} from "../../../../live/sample/records";
import type { SampleOpen } from "../../../../live/sample/waits";

/** One chat of the sample workspace, with what it is waiting for. */
export interface CardSample {
  readonly history: readonly Message[];
  readonly open: SampleOpen;
}

const minute = 60_000;

function block(id: string, at: number, fields: object): ContentBlock {
  return contentBlockSchema.parse({
    blockId: id,
    status: "completed",
    timestamp: at,
    ...fields,
  });
}

function tool(id: string, at: number, fields: object): ContentBlock {
  return block(id, at, {
    type: "tool_call",
    toolName: "traycer_ask",
    error: null,
    startedAt: at,
    endedAt: at,
    ...fields,
  });
}

/** Writes one chat, a turn a minute, ending just before `now`. */
class Pages {
  readonly history: Message[] = [];
  readonly requests: ChatRequest[] = [];
  private at: number;

  constructor(
    private readonly id: string,
    now: number,
    turns: number,
  ) {
    this.at = now - (turns + 1) * minute;
  }

  turn(
    asked: string,
    said: string | null,
    blocks: (key: string, at: number) => readonly ContentBlock[],
  ): void {
    this.at += minute;
    const at = this.at;
    const key = `${this.id}-${this.history.length}`;
    this.history.push(
      personRecord(`${key}-ask`, at, paragraphs(asked)),
      turnRecord(key, at + 1000, at + 9000, [
        ...(said === null ? [] : [botMessage(`${key}-said`, at + 2000, said)]),
        ...blocks(key, at + 3000),
      ]),
    );
  }

  /** A turn that asks `input`, open while `settlement` is null. */
  question(
    asked: string,
    input: ChatRequestInput,
    settlement: Omit<ChatRequestSettlement, "at"> | null,
  ): void {
    this.turn(asked, null, (key, at) => {
      const requestId = `${key}-request`;
      const blockId = `${key}-question`;
      const settled =
        settlement === null ? null : { ...settlement, at: at + 5000 };
      if (settled === null)
        this.requests.push(
          chatRequestSchema.parse({
            id: requestId,
            blockId,
            responders: "owner",
            settlement: null,
            kind: "input",
            payload: input,
          }),
        );
      return [
        tool(blockId, at, {
          request: { requestId, input, secret: null, settlement: settled },
        }),
      ];
    });
  }

  /** A turn that asks to run or change something. */
  permission(
    asked: string,
    subject:
      | {
          readonly kind: "command";
          readonly command: string;
          readonly reason: object | null;
        }
      | { readonly kind: "edit"; readonly paths: readonly string[] },
    settlement: Omit<ChatRequestSettlement, "at"> | null,
  ): void {
    this.turn(asked, null, (key, at) => {
      const requestId = `${key}-request`;
      const blockId = `${key}-asked`;
      const settled =
        settlement === null ? null : { ...settlement, at: at + 5000 };
      const request = {
        requestId,
        input: null,
        secret: null,
        settlement: settled,
      };
      const common = {
        approvalId: requestId,
        requestedAt: at,
      };
      const approval =
        subject.kind === "command"
          ? {
              kind: "tool",
              card: {
                ...common,
                toolName: "Bash",
                description: subject.command,
                input: { command: subject.command },
                reason: subject.reason,
              },
            }
          : {
              kind: "fileEdit",
              card: {
                ...common,
                toolName: "Edit",
                description: "Edit files",
                paths: subject.paths,
                operation: "edit",
                input: null,
              },
            };
      if (settled === null)
        this.requests.push(
          chatRequestSchema.parse({
            id: requestId,
            blockId,
            responders: "owner",
            settlement: null,
            kind: "permission",
            payload: {
              approval,
              allowScopes: ["once", "chat", "always"],
              linkedRequestId: null,
            },
          }),
        );
      return subject.kind === "command"
        ? [
            block(blockId, at, {
              type: "approval",
              toolName: "Bash",
              description: subject.command,
              inputSummary: subject.command,
              inputDetail: { kind: "command", command: subject.command },
              decision: {
                approved: false,
                reason: PERMISSION_WAITING_REASON_OPENING,
              },
              request,
            }),
          ]
        : subject.paths.map((filePath, index) =>
            block(index === 0 ? blockId : `${blockId}-${index}`, at, {
              type: "file_change",
              filePath,
              operation: "edit",
              diffSource: "none",
              reason: "not_intercepted",
              request: index === 0 ? request : null,
            }),
          );
    });
  }
}

const colour: ChatRequestInput = {
  title: "Which header should the settings page use?",
  fields: [
    {
      fieldId: "header",
      label: "Header",
      details:
        "Both keep the **Back** button. The large one collapses when you scroll.",
      type: "choice",
      options: [
        {
          id: "large",
          label: "Large title",
          description: "Matches the other pages of the app",
          preview: "# Settings\n\nAccount, Notifications, Appearance",
        },
        {
          id: "small",
          label: "Small title",
          description: "Shows one more row at the top",
          preview: null,
        },
      ],
      allowsCustomAnswer: true,
      pick: { optionIds: ["large"], text: null },
    },
  ],
};

const release: ChatRequestInput = {
  title: "Before I prepare the release",
  fields: [
    {
      fieldId: "platforms",
      label: "Which platforms does it go to?",
      details: null,
      type: "multiChoice",
      options: ["iPhone", "iPad", "Mac"].map((label) => ({
        id: label,
        label,
        description: null,
        preview: null,
      })),
      allowsCustomAnswer: true,
      pick: { optionIds: ["iPhone", "iPad"], text: null },
    },
    {
      fieldId: "when",
      label: "When should it go out?",
      details: null,
      type: "choice",
      options: [
        {
          id: "today",
          label: "Today",
          description: null,
          preview: null,
        },
        {
          id: "monday",
          label: "Monday morning",
          description: "Leaves the weekend for testing",
          preview: null,
        },
      ],
      allowsCustomAnswer: false,
      pick: null,
    },
    {
      fieldId: "notes",
      label: "Anything to say in the release notes?",
      details: null,
      type: "text",
      options: [],
      allowsCustomAnswer: true,
      pick: null,
    },
  ],
};

const byOwner: Omit<ChatRequestSettlement, "at" | "outcome"> = {
  by: "owner",
  answers: [],
  note: null,
};

function questions(pages: Pages): void {
  pages.question("Tidy up the settings page.", colour, {
    ...byOwner,
    outcome: "answered",
    answers: [
      { fieldId: "header", value: { optionIds: ["large"], text: null } },
    ],
  });
  pages.question("And the account page?", colour, {
    ...byOwner,
    outcome: "answered",
    answers: [
      {
        fieldId: "header",
        value: { optionIds: [], text: "Whichever loads faster" },
      },
    ],
  });
  pages.question("Do the same for alerts.", colour, {
    ...byOwner,
    outcome: "skipped",
  });
  pages.question("Leave the usage page for now.", colour, {
    ...byOwner,
    by: "agent",
    outcome: "withdrawn",
  });
  pages.question("Start on the appearance page.", colour, null);
  pages.question("Get the release ready.", release, null);
}

function permissions(pages: Pages): void {
  const push = {
    kind: "command",
    command: "git push origin release",
    reason: null,
  } as const;
  pages.permission("Push the release branch.", push, {
    ...byOwner,
    outcome: "allowedOnce",
  });
  pages.permission("Push it again after the fix.", push, {
    ...byOwner,
    outcome: "allowedAlways",
  });
  pages.permission(
    "Clean the build folder.",
    { kind: "command", command: "rm -rf build", reason: null },
    { ...byOwner, outcome: "denied", note: "Keep the last build." },
  );
  pages.permission(
    "Update the versions.",
    { kind: "edit", paths: ["/work/sample/package.json"] },
    { ...byOwner, outcome: "allowedInChat" },
  );
  pages.permission(
    "Publish the package.",
    {
      kind: "command",
      command: "npm publish --access public",
      reason: {
        rule: "Publish a package",
        text: "Publishing cannot be undone, and you did not ask for it in this chat.",
        tier: "soft",
      },
    },
    null,
  );
  pages.permission(
    "Rename the settings files.",
    {
      kind: "edit",
      paths: [
        "/work/sample/src/settings/account.tsx",
        "/work/sample/src/settings/alerts.tsx",
        "/work/sample/src/settings/appearance.tsx",
        "/work/sample/src/settings/usage.tsx",
        "/work/sample/src/settings/index.tsx",
      ],
    },
    null,
  );
  pages.turn("Connect the test database.", null, (key, at) => {
    const requestId = `${key}-request`;
    const blockId = `${key}-secret`;
    pages.requests.push(
      chatRequestSchema.parse({
        id: requestId,
        blockId,
        responders: "owner",
        settlement: null,
        kind: "secret",
        payload: { name: "SAMPLE_DATABASE_PASSWORD" },
      }),
    );
    return [
      tool(blockId, at, {
        request: {
          requestId,
          input: null,
          secret: {
            name: "SAMPLE_DATABASE_PASSWORD",
            reason: "The tests sign in to the sample database with it.",
          },
          settlement: null,
        },
      }),
    ];
  });
}

function testsQuestion(question: string, multiSelect: boolean) {
  return {
    questionId: "tests",
    question,
    header: "Tests",
    options: ["Unit", "Browser", "None"].map((label) => ({
      label,
      description: null,
      preview: null,
    })),
    multiSelect,
    allowsCustomAnswer: true,
  };
}

function others(pages: Pages, now: number): void {
  pages.turn("Write the plan down.", "The plan is ready.", (key, at) => [
    block(`${key}-artifact`, at, {
      type: "artifact_operation",
      operation: "create",
      kind: "spec",
      artifactId: `${key}-plan`,
      title: "Release plan",
    }),
  ]);
  pages.turn("Which tests failed?", null, (key, at) => [
    block(`${key}-interview`, at, {
      type: "interview",
      toolName: "AskUserQuestion",
      title: null,
      description: null,
      questions: [testsQuestion("Which tests ran?", false)],
      answers: [
        {
          questionId: "tests",
          question: "Which tests ran?",
          values: ["Unit"],
          notes: null,
          selection: {
            questionIndex: 0,
            optionIndices: [0],
            optionLabels: ["Unit"],
            customText: null,
          },
        },
      ],
      error: null,
      metadata: null,
      outcome: "answered",
    }),
  ]);
  pages.turn(
    "Tell me when an issue is filed.",
    "Connect Linear first.",
    (key, at) => [
      tool(`${key}-connector`, at, {
        connectorProposal: {
          catalogueId: "linear",
          reason: "To read the issues you mention.",
          dismissed: false,
        },
      }),
    ],
  );
  pages.turn(
    "Send the tool feedback.",
    "The draft is in the Detailed view.",
    (key, at) => [
      tool(`${key}-feedback`, at, {
        feedbackDraft: {
          category: "suggestion",
          toolName: null,
          goal: "Compare two builds of the sample project.",
          observed: "The two logs open in separate places.",
          suggestion: "Show both logs side by side.",
          suggestDiagnostics: false,
          state: "pending",
          decidedAt: null,
          failureReason: null,
        },
      }),
    ],
  );
  pages.turn(
    "Use the larger model.",
    "It is busy, so I used the usual one.",
    (key, at) => [
      block(`${key}-notice`, at, {
        type: "text",
        text: "",
        providerNotice: {
          harnessId: "claude",
          noticeKind: "harness_message",
          tone: "warning",
          title: "The larger model is busy",
          message: "This turn continues on the usual model.",
          details: [],
          metadata: null,
        },
      }),
    ],
  );
  pages.turn("Run the whole suite.", null, (key, at) => [
    block(`${key}-limit`, at, {
      type: "error",
      status: "errored",
      message: "You have reached the usage limit of this account.",
      recoverable: true,
      code: "rate_limit",
      failure: {
        reason: "rate_limit",
        resetsAt: now + 90 * minute,
        resetsAtSource: "provider",
      },
    }),
  ]);
  pages.turn("Try again.", null, (key, at) => [
    block(`${key}-error`, at, {
      type: "error",
      status: "errored",
      message: "The agent stopped before it answered.",
      recoverable: true,
      code: null,
    }),
  ]);
  pages.turn("What is next?", null, (key, at) => [
    tool(`${key}-next`, at, {
      toolName: sendTool,
      agentMessageSend: personMessage("The suite passes. Two things are left."),
      nextSteps: ["Prepare the release", "Write the release notes"],
    }),
  ]);
}

/** Every kind of card the sample can hold, open and settled. */
export function cardSample(now: number): CardSample {
  const pages = new Pages("cards", now, 21);
  others(pages, now);
  permissions(pages);
  questions(pages);
  return {
    history: pages.history,
    open: {
      requests: pages.requests,
      approvals: [],
      fileEdits: [],
      interviews: [],
    },
  };
}

/** What a turn stops for, drawn over the message field. */
export function blockedSample(now: number): CardSample {
  const pages = new Pages("blocked", now, 1);
  const requestedAt = now - minute;
  const commands = ["bun install", "bun run build"].map((command, index) => ({
    approvalId: `blocked-command-${index}`,
    command,
  }));
  const editId = "blocked-edit";
  const questionId = "blocked-question";
  pages.turn("Set up the sample project.", null, (_key, at) => [
    ...commands.map(({ approvalId, command }) =>
      block(approvalId, at, {
        type: "approval",
        status: "streaming",
        toolName: "Bash",
        description: command,
        inputSummary: command,
        inputDetail: { kind: "command", command },
        decision: null,
      }),
    ),
    block(editId, at, {
      type: "file_change",
      status: "streaming",
      filePath: "/work/sample/README.md",
      operation: "edit",
      diffSource: "none",
      reason: "not_intercepted",
    }),
    block(questionId, at, {
      type: "interview",
      status: "streaming",
      toolName: "AskUserQuestion",
      title: null,
      description: null,
      questions: [testsQuestion("Which tests should I add?", true)],
      answers: [],
      error: null,
      metadata: null,
    }),
  ]);
  return {
    history: pages.history,
    open: {
      requests: [],
      approvals: commands.map(({ approvalId, command }) =>
        chatApprovalStateSchema.parse({
          approvalId,
          toolName: "Bash",
          description: command,
          input: { command },
          requestedAt,
        }),
      ),
      fileEdits: [
        chatFileEditApprovalStateSchema.parse({
          approvalId: editId,
          toolName: "Edit",
          description: "Edit README.md",
          paths: ["/work/sample/README.md"],
          operation: "edit",
          input: null,
          requestedAt,
        }),
      ],
      interviews: [{ blockId: questionId, requestedAt }],
    },
  };
}
