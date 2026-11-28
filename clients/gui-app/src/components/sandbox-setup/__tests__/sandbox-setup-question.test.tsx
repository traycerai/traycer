import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  sandboxSetupPanel,
  sandboxSetupQuestions,
} from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import { SandboxSetupQuestion } from "../sandbox-setup-question";

const state = vi.hoisted(() => ({
  canEdit: true,
  panel: null as unknown,
  environments: [] as unknown[],
  openSettingsCalls: [] as unknown[],
}));

type SandboxSetupQuestionFixture =
  typeof sandboxSetupQuestions[keyof typeof sandboxSetupQuestions];

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-reads", () => ({
  useChatSandboxTarget: (_hostId: string, canAct: boolean) =>
    canAct ? { environmentId: "env-1", os: "linux" } : null,
  useSandboxSetupData: (target: unknown) =>
    target === null
      ? { kind: "idle" }
      : {
          kind: "active",
          target: { environmentId: "env-1", os: "linux" },
          settings: { setup: { enabled: true, turnOnCount: 4 }, canEdit: state.canEdit, waiting: [], approved: null, running: null, history: [] },
          builds: [],
        },
}));

vi.mock("@/hooks/sandbox-setup/use-sandbox-setup-subscription", () => ({
  useSandboxSetupSubscription: () => ({
    lastEvent: { kind: "setup", hasBinaryPayload: false, state: state.panel },
    originatingVersion: null,
    sendRefresh: vi.fn(),
  }),
}));

vi.mock("@/hooks/bots/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: { environments: state.environments } }),
}));

vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({
    openSettings: (input: unknown) => state.openSettingsCalls.push(input),
  }),
}));

function renderQuestion(input: {
  readonly question: SandboxSetupQuestionFixture;
  readonly canEdit: boolean;
}) {
  state.canEdit = input.canEdit;
  state.panel = {
    ...sandboxSetupPanel,
    card: {
      ...sandboxSetupPanel.card,
      progress: {
        ...sandboxSetupPanel.card.progress,
        question: input.question,
      },
    },
  };
  const answers: unknown[] = [];
  const skips: unknown[] = [];
  render(
    <SandboxSetupQuestion
      hostId="host-1"
      epicId="epic-1"
      chatId="setup-chat-1"
      blockId={input.question.blockId}
      disabled={false}
      canAct
      onAnswer={(blockId, value) => { answers.push({ blockId, value }); return null; }}
      onSkip={(blockId, reason, draft) => { skips.push({ blockId, reason, draft }); return null; }}
    >
      <p>Transcript content</p>
    </SandboxSetupQuestion>,
  );
  return { answers, skips };
}

beforeEach(() => {
  state.canEdit = true;
  state.panel = null;
  state.environments = [{ environmentId: "env-1", ownerKind: "organization" }];
  state.openSettingsCalls.length = 0;
});

afterEach(() => cleanup());

describe("sandbox setup interview questions", () => {
  it("offers Add secret to editors and opens that environment's secret settings", () => {
    renderQuestion({ question: sandboxSetupQuestions.secret, canEdit: true });
    fireEvent.click(screen.getByRole("button", { name: "Add secret" }));
    expect(state.openSettingsCalls).toEqual([{
      section: "secrets",
      tab: null,
      hostId: null,
      draft: null,
      resetToGeneral: false,
    }]);
  });

  it("shows Skip for a secret with no options and transports the skipped block", () => {
    const secretWithoutOptions: typeof sandboxSetupQuestions.secret = {
      ...sandboxSetupQuestions.secret,
      question: { ...sandboxSetupQuestions.secret.question, options: [] },
    };
    const { skips } = renderQuestion({ question: secretWithoutOptions, canEdit: false });
    expect(screen.queryByRole("button", { name: "Add secret" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(skips).toEqual([{
      blockId: secretWithoutOptions.blockId,
      reason: "Skipped by user",
      draft: [],
    }]);
  });

  it("transports the selected tool-version answer with its wire question identity", () => {
    const { answers } = renderQuestion({ question: sandboxSetupQuestions.toolVersion, canEdit: true });
    fireEvent.click(screen.getByRole("button", { name: "stable" }));
    expect(answers).toEqual([{
      blockId: "question-tool-version",
      value: [{
        questionId: "question-1",
        question: "Which package should be installed?",
        values: ["stable"],
        notes: null,
        selection: null,
      }],
    }]);
  });
});
