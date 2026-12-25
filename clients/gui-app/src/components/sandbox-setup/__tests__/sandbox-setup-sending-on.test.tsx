import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coolAllEpics } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { warmTask } from "@/components/task-bots/__tests__/chat-mark-fixture";
import {
  __resetEpicDraftGuardForTests,
  epicHoldsUnsavedDraft,
} from "@/lib/epics/epic-draft-guard";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { sandboxSetupProposalStamp } from "@traycer/protocol/host/__tests__/__fixtures__/sandbox-setup";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxSetupSettings } from "../sandbox-setup-account";
import { SandboxSetupProposalCard } from "../sandbox-setup-proposal-card";
import { SandboxSetupSettingsSection } from "../sandbox-setup-settings";
import { useSandboxSetupTab } from "@/hooks/sandbox-setup/use-sandbox-setup-tab";
import { StampedSandboxSetupProposal } from "../stamped-sandbox-setup-proposal";

interface AuthSnapshot {
  readonly contextMetadata: { readonly userId: string };
  readonly status: string;
}

const state = vi.hoisted(() => ({
  auth: null as object | null,
  userId: "",
  client: {},
  answers: new Map<
    string,
    { readonly status: number; readonly body: unknown }
  >(),
  /** Operations whose reply never arrives. */
  held: new Set<string>(),
  calls: [] as Array<{ readonly operation: string; readonly body: unknown }>,
  builds: [] as SandboxSetupBuild[],
  sandboxes: [] as SandboxSummary[],
  chatTitle: vi.fn(),
  openPeer: vi.fn(),
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => ({ auth: state.auth }),
  useOptionalHostClient: () => state.client,
}));

vi.mock("@/stores/auth/auth-store", () => {
  const snapshot = (): AuthSnapshot => ({
    contextMetadata: { userId: state.userId },
    status: "signed-in",
  });
  return {
    useAuthStore: Object.assign(
      (selector: (value: AuthSnapshot) => unknown) => selector(snapshot()),
      { getState: snapshot, subscribe: () => () => undefined },
    ),
    authorizesCloudCapability: (status: string) => status === "signed-in",
  };
});

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({
    isSuccess: true,
    data: { environments: [] },
  }),
}));

vi.mock("@/hooks/chats/use-epic-chat-title-query", () => ({
  useEpicChatTitleQuery: state.chatTitle,
}));

vi.mock("@/hooks/agent/use-open-a2a-message-peer", () => ({
  useOpenA2AMessagePeer: () => state.openPeer,
}));

const { environmentId, versionId, repositories } = sandboxSetupProposalStamp;
const viewer = {
  userId: "55555555-5555-4555-8555-555555555555",
  displayName: "Jo Park",
};
const alex = {
  userId: "22222222-2222-4222-8222-222222222222",
  displayName: "Alex Kim",
};
const savers: SandboxSetupSettings["savers"] = [
  { displayName: "Alex Kim" },
  { displayName: "Sam Lee" },
  { displayName: "Robin Osei" },
  { displayName: null },
];
const newer = {
  versionId: "44444444-4444-4444-8444-444444444444",
  versionNumber: 5,
};
const toSavers = "Alex Kim, Sam Lee and 2 others";
const press = { environmentId, versionId, turnOnCount: 4 };
const sourceChat = {
  sourceTaskId: "source-task",
  sourceChatId: "source-chat",
  sourceHostId: "66666666-6666-4666-8666-666666666666",
};
const baseStatus = {
  versionId,
  versionNumber: 4,
  os: "linux" as const,
  state: "ready",
  current: true,
  replaced: false,
  sender: viewer,
  approver: null,
  discarder: null,
};

/** Two Sends of one version, a day apart. */
const FIRST_SEND = "2026-12-01T00:00:00.000Z";
const LATER_SEND = "2026-12-02T00:00:00.000Z";

const threeHoursAgo = () =>
  new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString();
const sent = () => ({ state: "sent", sentAt: threeHoursAgo() });
const discarded = () => ({
  state: "discarded",
  current: false,
  discarder: viewer,
  discardedAt: threeHoursAgo(),
});

function settingsFor(
  canEdit: boolean,
  whoSaves: SandboxSetupSettings["savers"],
): SandboxSetupSettings {
  return {
    setup: { enabled: true, turnOnCount: 4 },
    canEdit,
    waiting: [],
    approved: null,
    running: null,
    history: [],
    savers: whoSaves,
  };
}

function serve(operation: string, status: number, body: unknown): void {
  state.answers.set(operation, { status, body });
}

/** What a proposal holds, with `card` over an empty one. */
function contentWith(card: object): object {
  return {
    script: "#!/bin/sh\n",
    needsSecrets: false,
    repositories: [{ owner: "org", repo: "web", path: "/workspace/web" }],
    repositoryVersions: [],
    card: {
      summary: "Install tools",
      installed: [],
      checks: [],
      toCommit: [],
      updates: [],
      downloadUrls: [],
      ...card,
    },
  };
}

function serveVersionAt(turnOnCount: number, changes: object): void {
  serve("version", 200, {
    setup: { enabled: true, turnOnCount },
    version: {
      ...baseStatus,
      baseVersionId: null,
      sourceHostId: null,
      author: viewer,
      proposalRepositories: [{ owner: "org", repo: "web" }],
      baseScript: null,
      content: contentWith({}),
      ...changes,
    },
  });
}

const serveVersion = (changes: object): void => serveVersionAt(4, changes);

function posted(operation: string): unknown[] {
  return state.calls
    .filter((call) => call.operation === operation)
    .map((call) => call.body);
}

const cloud: EnvironmentCloud = {
  authnBaseUrl: "https://auth.example.test",
  bearer: { kind: "cloud", getBearerToken: () => "token" },
  onOriginSignIn: () => true,
  transport: (request) => {
    const operation = new URL(request.url).pathname.split("/").at(-1) ?? "";
    // As it goes over the wire, where an unset field is no key.
    const body: unknown = JSON.parse(JSON.stringify(request.body));
    state.calls.push({ operation, body });
    if (state.held.has(operation)) return new Promise(() => undefined);
    // Windows can be answered apart, under "windows-settings".
    const windows =
      typeof body === "object" &&
      body !== null &&
      "os" in body &&
      body.os === "windows";
    const answer =
      (windows ? state.answers.get(`windows-${operation}`) : undefined) ??
      state.answers.get(operation);
    if (answer === undefined) throw new Error(`No answer for ${operation}`);
    return Promise.resolve({
      status: answer.status,
      text: JSON.stringify(answer.body),
    });
  },
};

function renderWithClient(children: React.ReactNode): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  render(<QueryClientProvider client={client}>{children}</QueryClientProvider>);
  return client;
}

const renderSender = () =>
  renderWithClient(
    <StampedSandboxSetupProposal
      stamp={sandboxSetupProposalStamp}
      nextStepActions={null}
      findUnitId="proposal-unit"
    />,
  );

const renderReceiver = (onDecided: () => void) =>
  renderWithClient(
    <SandboxSetupProposalCard
      environmentId={environmentId}
      versionId={versionId}
      repositories={repositories}
      source={{
        kind: "review",
        settings: settingsFor(true, undefined),
        onDecided,
      }}
    />,
  );

const button = (name: string) => screen.queryByRole("button", { name });

async function pressButton(name: string): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name }));
}

function type(words: string): void {
  fireEvent.change(screen.getByRole("textbox"), { target: { value: words } });
}

/** The whole line that says `verdict`, without the control beside it. */
async function lineElement(verdict: string): Promise<HTMLElement | null> {
  return (await screen.findByText(verdict)).parentElement;
}

beforeEach(() => {
  state.userId = viewer.userId;
  state.answers.clear();
  state.held.clear();
  state.calls.length = 0;
  state.builds = [];
  state.sandboxes = [];
  state.chatTitle.mockReset();
  state.openPeer.mockReset();
  state.auth = {
    environmentCloud: () => cloud,
    listSandboxSetupBuilds: () =>
      Promise.resolve({ kind: "ok", value: { builds: state.builds } }),
    listSandboxes: () =>
      Promise.resolve({
        kind: "ok",
        response: { sandboxes: state.sandboxes },
      }),
  };
});

afterEach(() => {
  cleanup();
  __resetEpicDraftGuardForTests();
  coolAllEpics();
});

describe("the sender's card", () => {
  beforeEach(() => {
    serve("settings", 200, settingsFor(false, savers));
    serveVersion({});
  });

  it("says who can save it and offers to send it or discard it", async () => {
    renderSender();

    expect(
      await screen.findByRole("button", { name: "Send for saving" }),
    ).toBeTruthy();
    expect(screen.getByText("Needs someone who can save")).toBeTruthy();
    expect(screen.getByText(`to ${toSavers}`)).toBeTruthy();
    expect(button("Discard")).not.toBeNull();
    expect(button("Save")).toBeNull();
  });

  it.each([
    [
      "  Needs gcloud  ",
      { ...press, expectedState: "ready", note: "Needs gcloud" },
    ],
    ["   ", { ...press, expectedState: "ready" }],
  ])(
    "asks for a note, sends '%s' and stands as a line",
    async (typed, body) => {
      serve("send", 200, { versionId, state: "sent" });
      renderSender();
      await pressButton("Send for saving");
      expect(
        screen.getByRole("textbox", {
          name: `Note to ${toSavers} (optional)`,
        }),
      ).toBeTruthy();
      const note = screen.getByRole("textbox");
      expect(document.activeElement).toBe(note);
      expect(note.getAttribute("aria-required")).toBe("false");
      expect(posted("send")).toEqual([]);
      type(typed);
      serveVersion(sent());

      await pressButton("Send");

      expect(
        (await lineElement("Setup v4 · sent for saving"))?.textContent,
      ).toBe(`Setup v4 · sent for saving · to ${toSavers} · 3h ago`);
      expect(button("Take back")).not.toBeNull();
      expect(posted("send")).toStrictEqual([body]);
    },
  );

  it("sends nothing on Cancel and gives the focus back, once", async () => {
    const client = renderWithClient(
      <>
        <input aria-label="Composer" />
        <StampedSandboxSetupProposal
          stamp={sandboxSetupProposalStamp}
          nextStepActions={null}
          findUnitId="proposal-unit"
        />
      </>,
    );
    await pressButton("Send for saving");

    await pressButton("Cancel");

    expect(document.activeElement).toBe(button("Send for saving"));
    expect(button("Discard")).not.toBeNull();
    expect(posted("send")).toEqual([]);

    const composer = screen.getByRole("textbox", { name: "Composer" });
    composer.focus();
    serve("settings", 200, {
      ...settingsFor(false, savers),
      setup: { enabled: true, turnOnCount: 5 },
    });
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(button("Send for saving")).toBeNull());
    serve("settings", 200, settingsFor(false, savers));
    await act(() => client.invalidateQueries());
    await screen.findByRole("button", { name: "Send for saving" });
    expect(document.activeElement).toBe(composer);
  });

  it.each([
    [
      409,
      "setup_waiting",
      "Not sent. Another proposal is already waiting for an editor. Nothing changed.",
    ],
    [500, undefined, "Could not send the setup."],
  ])("keeps the note and says why after a %i", async (status, code, said) => {
    serve("send", status, { code });
    renderSender();
    await pressButton("Send for saving");
    type("Needs gcloud ");

    await pressButton("Send");

    expect((await screen.findByRole("alert")).textContent).toBe(said);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(
      "Needs gcloud ",
    );
  });

  it("holds the open task's draft guard while typing a note and releases it on clear, cancel, or send", async () => {
    const EPIC_ID = "epic-setup-form";
    const handle = warmTask(EPIC_ID, []);
    serve("send", 200, { versionId, state: "sent" });
    renderWithClient(
      <EpicSessionContext.Provider value={handle}>
        <StampedSandboxSetupProposal
          stamp={sandboxSetupProposalStamp}
          nextStepActions={null}
          findUnitId="proposal-unit"
        />
      </EpicSessionContext.Provider>,
    );

    await pressButton("Send for saving");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    type("Needs gcloud");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);

    type("");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    type("Needs gcloud");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);
    await pressButton("Cancel");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);

    await pressButton("Send for saving");
    type("Needs gcloud");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(true);
    serveVersion(sent());
    await pressButton("Send");

    await lineElement("Setup v4 · sent for saving");
    expect(epicHoldsUnsavedDraft(EPIC_ID)).toBe(false);
  });
});

describe("a sent proposal nobody can save any more, in the chat", () => {
  it.each([
    { who: "its sender", sender: viewer, discards: true },
    { who: "a member who did not send it", sender: alex, discards: false },
  ])("tells $who the setup changed", async ({ sender, discards }) => {
    serve("settings", 200, {
      ...settingsFor(false, savers),
      approved: {
        versionId: newer.versionId,
        repositories,
        approvalNumber: 2,
        approvedAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        approver: alex,
        script: null,
      },
    });
    serveVersion({ ...sent(), sender, current: false });
    renderSender();

    expect(
      await screen.findByText(
        "Alex Kim saved a different setup 2h ago. v4 was written before that, so it cannot be saved as it is.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Setup changed")).toBeTruthy();
    expect(button("Discard") !== null).toBe(discards);
    expect(button("Take back")).toBeNull();
    expect(screen.queryByText(/sent for saving/)).toBeNull();
  });
});

describe("an ask the chat confirms first", () => {
  it.each([
    { answer: "taken" as const, held: true },
    { answer: "elsewhere" as const, held: false },
  ])(
    "holds the button only once the message is $answer",
    async ({ answer, held }) => {
      serve("settings", 200, settingsFor(false, savers));
      serveVersion({ current: false });
      let settle: () => void = () => undefined;
      const confirmed = new Promise<typeof answer>((resolve) => {
        settle = () => resolve(answer);
      });
      const send = vi.fn(() => confirmed);
      renderWithClient(
        <SandboxSetupProposalCard
          environmentId={environmentId}
          versionId={versionId}
          repositories={repositories}
          source={{
            kind: "transcript",
            askFor: () => ({ offReason: null, send }),
          }}
        />,
      );
      const ask = await screen.findByRole<HTMLButtonElement>("button", {
        name: "Ask the bot to update",
      });
      fireEvent.click(ask);
      expect(send).toHaveBeenCalledTimes(1);

      await act(async () => {
        settle();
        await confirmed;
      });

      expect(ask.disabled).toBe(held);
    },
  );
});

describe("the sent line", () => {
  beforeEach(() => {
    serve("settings", 200, settingsFor(false, savers));
    serveVersion(sent());
  });

  it("takes the proposal back to the card", async () => {
    serve("take-back", 200, { versionId, state: "ready" });
    renderSender();
    await screen.findByRole("button", { name: "Take back" });
    serveVersion({});

    await pressButton("Take back");

    expect(
      await screen.findByRole("button", { name: "Send for saving" }),
    ).toBeTruthy();
    expect(posted("take-back")).toStrictEqual([press]);
  });

  it.each([
    {
      outcome: "the chat had since replaced it",
      status: 200,
      body: { versionId, state: "discarded" },
      next: () => ({
        state: "discarded",
        current: false,
        discardedAt: threeHoursAgo(),
        replacedBy: newer,
      }),
      shown: { line: "Setup v4 · replaced by v5", alert: null },
    },
    {
      // No read answers after the press, so only the refusal can say it.
      outcome: "somebody had saved it",
      status: 409,
      body: {
        statusCode: 409,
        error: "Conflict",
        code: "setup_wrong_state",
        versionStatus: {
          ...baseStatus,
          sentAt: "2026-12-01T00:00:00.000Z",
          state: "approved",
          approver: alex,
          approvedAt: "2026-12-01T00:00:00.000Z",
        },
      },
      next: null,
      shown: { line: "Setup v4 · saved by Alex Kim", alert: null },
    },
    {
      outcome: "it fails",
      status: 500,
      body: {},
      next: sent,
      shown: {
        line: "Setup v4 · sent for saving",
        alert: "Could not take the setup back.",
        takeBack: true,
      },
    },
    {
      outcome: "its answer fails although it happened",
      status: 500,
      body: {},
      next: () => ({}),
      shown: { alert: null, send: true, discard: true },
    },
  ])(
    "answers Take back truthfully when $outcome",
    async ({ status, body, next, shown }) => {
      serve("take-back", status, body);
      renderSender();
      await screen.findByRole("button", { name: "Take back" });
      if (next === null) state.held.add("version");
      else serveVersion(next());

      await pressButton("Take back");

      await waitFor(() =>
        expect({
          line: screen.queryByText(/^Setup v4 · /)?.textContent,
          alert: screen.queryByRole("alert")?.textContent ?? null,
          takeBack: button("Take back") !== null,
          send: button("Send for saving") !== null,
          discard: button("Discard") !== null,
        }).toEqual({
          line: undefined,
          takeBack: false,
          send: false,
          discard: false,
          ...shown,
        }),
      );
    },
  );

  it.each([
    {
      then: "it is sent again",
      next: { state: "sent", sentAt: LATER_SEND },
      shown: { takeBack: true, changed: false },
    },
    {
      then: "the setup changes",
      next: { state: "sent", sentAt: FIRST_SEND, current: false },
      shown: { takeBack: false, changed: true },
    },
  ])(
    "drops a failed Take back's message once $then",
    async ({ next, shown }) => {
      serveVersion({ state: "sent", sentAt: FIRST_SEND });
      serve("take-back", 500, {});
      const client = renderSender();
      await pressButton("Take back");
      await screen.findByRole("alert");

      serveVersion(next);
      await act(() => client.invalidateQueries());

      await waitFor(() =>
        expect({
          takeBack: button("Take back") !== null,
          changed: screen.queryByText("Setup changed") !== null,
        }).toEqual(shown),
      );
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("names the sender to somebody else, with nothing to take back", async () => {
    serveVersion({ ...sent(), sender: alex });
    renderSender();

    expect(
      await screen.findByText("Setup v4 · sent for saving by Alex Kim"),
    ).toBeTruthy();
    expect(button("Take back")).toBeNull();
  });

  const reason = `${"The image would be far too large to build. ".repeat(5)}\nPin gcloud instead.`;

  const queued: SandboxSetupBuild = {
    buildId: "queued",
    versionId,
    os: "linux",
    state: "queued",
    failureKind: null,
    failedStep: null,
    buildNumber: 1,
    reason: "approved",
    turnOnCount: 4,
    approvalNumber: 2,
    startedAt: null,
    endedAt: null,
    imageCreatedAt: null,
    costMillicredits: 0,
    payer: null,
    stage: null,
  };
  const savedByAlex = () => ({
    state: "approved",
    approver: alex,
    approvedAt: threeHoursAgo(),
  });

  it.each([
    {
      when: "once declined with a reason",
      savedNow: null,
      verdict: "Setup v4 · declined by Alex Kim",
      subject: `· 3h ago · ${reason}`,
      wraps: true,
      next: () => ({
        state: "discarded",
        declined: true,
        discarder: alex,
        discardedAt: threeHoursAgo(),
        declineReason: reason,
      }),
    },
    {
      when: "once declined and replaced",
      savedNow: null,
      verdict: "Setup v4 · declined by you",
      subject: "· 3h ago",
      wraps: true,
      next: () => ({
        state: "discarded",
        declined: true,
        discarder: viewer,
        discardedAt: threeHoursAgo(),
        replacedBy: newer,
      }),
    },
    {
      when: "while its image is being made",
      savedNow: versionId,
      verdict: "Setup v4 · saved by Alex Kim",
      subject: "· 3h ago Image: queued",
      wraps: false,
      next: savedByAlex,
    },
    {
      when: "once a newer setup is saved",
      savedNow: newer.versionId,
      verdict: "Setup v4 · saved by Alex Kim",
      subject: "· 3h ago",
      wraps: false,
      next: savedByAlex,
    },
  ])(
    "turns into '$verdict' $when",
    async ({ savedNow, verdict, subject, wraps, next }) => {
      state.builds = [queued];
      const client = renderSender();
      await screen.findByRole("button", { name: "Take back" });
      serveVersion({ ...sent(), ...next() });
      if (savedNow !== null)
        serve("settings", 200, {
          ...settingsFor(false, savers),
          approved: {
            versionId: savedNow,
            repositories,
            approvalNumber: 2,
            approvedAt: threeHoursAgo(),
            approver: alex,
            script: null,
          },
        });

      await act(() => client.invalidateQueries());

      const line = await lineElement(verdict);
      if (savedNow !== null) {
        // The card's image row is drawn only once the builds read has answered.
        fireEvent.click(screen.getByText(verdict));
        const card = await screen.findByRole("region", { name: /^Setup for / });
        expect(await within(card).findByText(/^Image/)).toBeTruthy();
      }
      await waitFor(() =>
        expect(line?.textContent).toBe(`${verdict} ${subject}`),
      );
      expect(line?.className.includes("whitespace-pre-line")).toBe(wraps);
      expect(button("Undo")).toBeNull();
    },
  );
});

describe("a line's press after setup is turned off and on", () => {
  it.each([
    { label: "Take back", operation: "take-back", standing: sent },
    { label: "Undo", operation: "restore", standing: discarded },
  ])(
    "offers $label only once both reads agree that setup is on again",
    async ({ label, operation, standing }) => {
      serveVersion(standing());
      serve(operation, 200, { versionId, state: "ready" });
      serve("settings", 200, {
        ...settingsFor(false, savers),
        setup: { enabled: true, turnOnCount: 5 },
      });
      const client = renderSender();
      const action = await screen.findByRole<HTMLButtonElement>("button", {
        name: label,
      });
      expect(action.disabled).toBe(true);

      serveVersionAt(5, standing());
      await act(() => client.invalidateQueries());
      await waitFor(() => expect(action.disabled).toBe(false));
      fireEvent.click(action);

      await waitFor(() =>
        expect(posted(operation)).toStrictEqual([{ ...press, turnOnCount: 5 }]),
      );
    },
  );
});

describe("what a line's own press leaves behind", () => {
  beforeEach(() => {
    serve("settings", 200, settingsFor(false, savers));
  });

  it("does not call the card changed for a refused Undo", async () => {
    serveVersion(discarded());
    serve("restore", 409, { statusCode: 409, code: "setup_out_of_date" });
    renderSender();
    await screen.findByRole("button", { name: "Undo" });
    // Somebody else undid it meanwhile.
    serveVersion({});

    await pressButton("Undo");

    const send = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Send for saving",
    });
    await waitFor(() => expect(send.disabled).toBe(false));
    expect(screen.queryByText("Setup changed")).toBeNull();
  });

  it("says nothing of Undo after a Discard that failed but took effect", async () => {
    serveVersion({});
    serve("discard", 500, {});
    renderSender();
    await screen.findByRole("button", { name: "Discard" });
    serveVersion(discarded());

    await pressButton("Discard");

    const undo = await screen.findByRole<HTMLButtonElement>("button", {
      name: "Undo",
    });
    await waitFor(() => expect(undo.disabled).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("the receiver's card", () => {
  const sentByAlex = () => ({
    ...sent(),
    ...sourceChat,
    sender: alex,
    note: "Needs gcloud",
  });

  beforeEach(() => {
    state.chatTitle.mockReturnValue({ data: { chat: null } });
    serveVersion(sentByAlex());
  });

  it.each([
    {
      from: "a chat the viewer can read",
      readable: true,
      opens: true,
      sourceChatId: sourceChat.sourceChatId,
      words: "Sent by Alex Kim 3h ago, from Set up gcloud: Needs gcloud",
    },
    {
      from: "a chat the viewer may not read",
      readable: false,
      opens: false,
      sourceChatId: sourceChat.sourceChatId,
      words: "Sent by Alex Kim 3h ago: Needs gcloud",
    },
    {
      from: "no named chat",
      readable: true,
      opens: false,
      sourceChatId: undefined,
      words: "Sent by Alex Kim 3h ago: Needs gcloud",
    },
  ])(
    "says who sent it from $from",
    async ({ readable, opens, sourceChatId, words }) => {
      state.chatTitle.mockImplementation(
        (asked: { taskId: string; chatId: string }) => ({
          data: {
            chat:
              readable &&
              asked.taskId === sourceChat.sourceTaskId &&
              asked.chatId === sourceChat.sourceChatId
                ? { title: "Set up gcloud" }
                : null,
          },
        }),
      );
      serveVersion({ ...sentByAlex(), sourceChatId });
      renderReceiver(vi.fn());

      expect(await screen.findByText(words)).toBeTruthy();
      expect(button("Save")).not.toBeNull();
      expect(button("Decline")).not.toBeNull();
      expect(button("Discard")).toBeNull();
      const open = button("Open the chat");
      expect(open !== null).toBe(opens);
      if (open !== null) fireEvent.click(open);
      expect(state.openPeer.mock.calls).toEqual(
        opens
          ? [
              [
                {
                  epicId: sourceChat.sourceTaskId,
                  agentId: sourceChat.sourceChatId,
                  hostId: sourceChat.sourceHostId,
                  title: "Set up gcloud",
                  surface: "gui",
                  bot: null,
                },
                "Set up gcloud",
              ],
            ]
          : [],
      );
    },
  );

  const moved = "from node 26.14.0 to 24.20.0";
  const SWITCH = "Commands already running keep their versions.";
  const REPLACED =
    "get the OS packages only when they are replaced by new ones.";

  it.each([
    {
      when: "is running",
      theirs: "awake" as const,
      displayName: "Alex Kim",
      said: `(2) switch tools when it is ready, Alex Kim's ${moved}. ${SWITCH} The other running sandboxes ${REPLACED}`,
    },
    {
      when: "is suspended",
      theirs: "suspended" as const,
      displayName: "Alex Kim",
      said: `(1) switch tools when it is ready. ${SWITCH} They ${REPLACED}`,
    },
    {
      when: "is running, its sender unnamed",
      theirs: "awake" as const,
      displayName: null,
      said: `(2) switch tools when it is ready, the sender's ${moved}. ${SWITCH} The other running sandboxes ${REPLACED}`,
    },
  ])(
    "says what saving does when the sandbox it was written on $when",
    async ({ theirs, displayName, said }) => {
      state.sandboxes = [
        sandboxSummaryFixture({
          id: "theirs",
          hostId: sourceChat.sourceHostId,
          environmentId,
          state: theirs,
        }),
        sandboxSummaryFixture({
          id: "other",
          hostId: "other-host",
          environmentId,
        }),
      ];
      serveVersion({
        ...sentByAlex(),
        sender: { ...alex, displayName },
        content: contentWith({
          installed: [
            {
              tool: "node",
              version: "24.20.0",
              onSandbox: "26.14.0",
              unpinned: false,
            },
          ],
          systemPackages: ["ffmpeg"],
        }),
      });
      renderReceiver(vi.fn());

      await waitFor(() =>
        expect(
          screen.getByText(/^Running sandboxes/).closest("p")?.textContent,
        ).toBe(`Running sandboxes ${said}`),
      );
    },
  );

  it("keeps decline, the chat and the sender's note once the setup changed", async () => {
    state.chatTitle.mockReturnValue({
      data: { chat: { title: "Set up gcloud" } },
    });
    serveVersion({ ...sentByAlex(), current: false });
    renderReceiver(vi.fn());

    // Two lines in one paragraph, which the query reads as one.
    expect(
      await screen.findByText(
        "The setup changed since this was written, so it cannot be saved as it is. Sent by Alex Kim 3h ago, from Set up gcloud: Needs gcloud",
      ),
    ).toBeTruthy();
    expect(button("Decline")).not.toBeNull();
    expect(button("Open the chat")).not.toBeNull();
    expect(button("Save")).toBeNull();
  });

  it("does not greet a new Send with an old Decline's failure", async () => {
    serve("decline-version", 500, {});
    const client = renderReceiver(vi.fn());
    await pressButton("Decline");
    type("Too large");
    await pressButton("Decline");
    await screen.findByRole("alert");

    serveVersion({});
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(button("Decline")).toBeNull());
    const sentAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    serveVersion({ ...sentByAlex(), sentAt });
    await act(() => client.invalidateQueries());

    await screen.findByText("Sent by Alex Kim 1h ago: Needs gcloud");
    expect(button("Save")).not.toBeNull();
    expect(button("Decline")).not.toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("declines only with a reason, sent trimmed", async () => {
    serve("decline-version", 200, { versionId, state: "discarded" });
    const onDecided = vi.fn();
    renderReceiver(onDecided);
    await pressButton("Decline");
    const submit = screen.getByRole<HTMLButtonElement>("button", {
      name: "Decline",
    });
    expect(submit.disabled).toBe(true);
    expect(screen.getByRole("textbox").getAttribute("aria-required")).toBe(
      "true",
    );
    type("   ");
    expect(submit.disabled).toBe(true);
    type("  Too large  ");

    fireEvent.click(submit);

    await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
    expect(posted("decline-version")).toStrictEqual([
      { ...press, reason: "Too large" },
    ]);
  });

  it.each([
    [
      403,
      "setup_editor_required",
      "Not declined. You cannot edit this setup. Nothing changed.",
    ],
    [
      404,
      "setup_version_unavailable",
      "Not declined. This proposal is no longer available. Nothing changed.",
    ],
    [500, undefined, "Could not decline the setup."],
  ])("keeps the reason and says why after a %i", async (status, code, said) => {
    serve("decline-version", status, { code });
    const onDecided = vi.fn();
    renderReceiver(onDecided);
    await pressButton("Decline");
    type("Too large ");

    await pressButton("Decline");

    expect((await screen.findByRole("alert")).textContent).toBe(said);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe(
      "Too large ",
    );
    expect(onDecided).not.toHaveBeenCalled();
  });
});

function SettingsPage() {
  const setup = useSandboxSetupTab(environmentId);
  return (
    <SandboxSetupSettingsSection
      environmentId={environmentId}
      setup={setup}
      onNewTask={{ linux: null, windows: null }}
      beforeFixOpen={null}
    />
  );
}

describe("a proposal waiting in Settings", () => {
  function serveWaiting(author: typeof viewer, sentAt: string): void {
    serve("settings", 200, {
      ...settingsFor(true, undefined),
      waiting: [{ versionId, author, repositories, sentAt }],
    });
    serve("windows-settings", 200, settingsFor(true, undefined));
    serve("discard", 500, {});
  }

  /** Declines from the row's Review, which fails, and closes the dialog. */
  async function failDeclineInReview(): Promise<void> {
    serve("decline-version", 500, {});
    await pressButton("Review");
    await pressButton("Decline");
    type("Too large");
    await pressButton("Decline");
    await screen.findByRole("alert");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }

  it("offers only Review on somebody else's, also after their Decline failed", async () => {
    serveWaiting(alex, FIRST_SEND);
    serveVersion({ state: "sent", sentAt: FIRST_SEND, sender: alex });
    const client = renderWithClient(<SettingsPage />);
    await screen.findByRole("button", { name: "Review" });
    // Without its answer the row has no Discard either.
    await waitFor(() =>
      expect(
        client
          .getQueryCache()
          .findAll()
          .find(({ queryKey }) => queryKey.includes(versionId))?.state.status,
      ).toBe("success"),
    );
    expect(button("Discard")).toBeNull();
    await failDeclineInReview();

    expect(screen.queryByText("Could not save setup.")).toBeNull();
    expect(button("Discard")).toBeNull();
  });

  it("discards the viewer's own from its row, which reads no version", async () => {
    serveWaiting(viewer, FIRST_SEND);
    const client = renderWithClient(<SettingsPage />);
    expect(await screen.findByRole("button", { name: "Review" })).toBeTruthy();

    await pressButton("Discard");

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not save setup.",
    );
    expect(posted("discard")).toStrictEqual([
      { ...press, expectedState: "sent" },
    ]);
    expect(posted("version")).toEqual([]);

    serveWaiting(viewer, LATER_SEND);
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("says no save failed on the viewer's own row after their Decline failed", async () => {
    serveWaiting(viewer, FIRST_SEND);
    serveVersion({ state: "sent", sentAt: FIRST_SEND });
    renderWithClient(<SettingsPage />);

    await failDeclineInReview();

    expect(button("Discard")).not.toBeNull();
    expect(screen.queryByText("Could not save setup.")).toBeNull();
  });

  /** Saves from the row's Review, which is refused, and closes the dialog. */
  async function refuseSaveInReview(): Promise<void> {
    serve("approve", 409, { statusCode: 409, code: "setup_waiting" });
    await pressButton("Review");
    await pressButton("Save");
    await screen.findByRole("alert");
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  }

  it("keeps a refused Save on the row where the service names no Send", async () => {
    serveWaiting(alex, FIRST_SEND);
    serveVersion({ state: "sent", sender: alex });
    renderWithClient(<SettingsPage />);

    await refuseSaveInReview();

    expect(screen.getByText("Waiting for an editor")).toBeTruthy();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Review" })
        .disabled,
    ).toBe(true);
  });

  it("forgets a refused Save on the row once the version is sent again", async () => {
    serveWaiting(alex, FIRST_SEND);
    serveVersion({ state: "sent", sentAt: FIRST_SEND, sender: alex });
    const client = renderWithClient(<SettingsPage />);
    await refuseSaveInReview();
    const review = screen.getByRole<HTMLButtonElement>("button", {
      name: "Review",
    });
    expect(screen.getByText("Waiting for an editor")).toBeTruthy();
    expect(review.disabled).toBe(true);

    serveWaiting(alex, LATER_SEND);
    serveVersion({ state: "sent", sentAt: LATER_SEND, sender: alex });
    await act(() => client.invalidateQueries());

    await waitFor(() => expect(review.disabled).toBe(false));
    expect(screen.queryByText("Waiting for an editor")).toBeNull();
  });

  it("keeps Discard on somebody else's where the service has no Decline", async () => {
    serveWaiting(alex, FIRST_SEND);
    serveVersion({ state: "sent", sender: alex });
    renderWithClient(<SettingsPage />);

    expect(await screen.findByRole("button", { name: "Discard" })).toBeTruthy();
  });
});

describe("an account service that sends none of the new fields", () => {
  it("sends at once, with no note asked and nobody named", async () => {
    serve("settings", 200, settingsFor(false, undefined));
    serveVersion({});
    serve("send", 200, { versionId, state: "sent" });
    renderSender();

    await pressButton("Send");

    await waitFor(() =>
      expect(posted("send")).toStrictEqual([
        { ...press, expectedState: "ready" },
      ]),
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText(/^to /)).toBeNull();
  });

  it("gives the sender of a sent proposal nothing to take back", async () => {
    serve("settings", 200, settingsFor(false, undefined));
    serveVersion({ state: "sent" });
    renderSender();

    expect(await screen.findByText("Waiting for an editor")).toBeTruthy();
    expect(button("Take back")).toBeNull();
  });

  it("lets the receiver save or discard it, not decline it", async () => {
    serveVersion({ state: "sent", sender: alex });
    renderReceiver(vi.fn());

    expect(await screen.findByRole("button", { name: "Save" })).toBeTruthy();
    expect(button("Discard")).not.toBeNull();
    expect(button("Decline")).toBeNull();
  });
});
