import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT } from "@traycer/protocol/host/sandbox-control";
import { startSandboxWake } from "@/lib/sandboxes/sandbox-wake";
import { sandboxOperationFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { fireEvent } from "@testing-library/react";
import { appliedSettings } from "@/lib/sandboxes/__tests__/applied-settings";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { SANDBOX_RATE_LIMIT_FIXTURE } from "@traycer/protocol/host/__tests__/sandbox-rate-limit-fixture";
import { sandboxSummarySchema } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxListFetchResult,
  SandboxWakeOutcome,
} from "@traycer-clients/shared/host-client/sandbox-control";
import {
  runStagedSandbox,
  type StagedSandboxRunDeps,
} from "@/lib/sandboxes/staged-sandbox-run";
import {
  holdHandoffOwner,
  ownerGoneOnUnmount,
  readStagedSandbox,
  useStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
  type StagedSandboxTarget,
} from "@/stores/composer/staged-sandbox-store";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { useLandingPanelStore } from "@/stores/home/landing-panel-store";
import {
  SandboxSetupLine,
  type SandboxSetupLineActions,
  type SandboxSetupLineFacts,
} from "@/components/composer/sandbox-setup-line";
import {
  harness as baseHarness,
  listOf,
  NEW_HOST_ID,
  PERSONAL_NEW,
  row,
  SANDBOX_ID,
  type ScriptedDirectory,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";

vi.mock("@/hooks/sandboxes/use-configuration-billing-url", () => ({
  useConfigurationBillingUrl: () => "https://example.test/billing",
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(),
}));

afterEach(cleanup);

const ACTIONS: SandboxSetupLineActions = {
  onCancel: () => undefined,
  onChooseAnotherHost: null,
  chooseAnotherHostLabel: "Use This computer",
  onRetryCreation: () => undefined,
  onRetry: () => undefined,
  onSendAgain: () => undefined,
  onChangeShape: null,
  onRetryApplying: null,
  onRepairSetup: null,
  onStop: () => undefined,
  onOpenTerminal: null,
};

const FACTS: SandboxSetupLineFacts = {
  costLine: "",
  regionLabel: "US East",
  shapeLabel: "2 vCPU · 4 GB",
  smallerShapeAffordable: false,
  sandboxAwake: null,
  sandboxStoppable: false,
  sandboxResting: false,
  sandboxWakeRefusalMessage: null,
  sandboxWakeVerb: null,
};

function RenderedSetupLine(props: {
  readonly surfaceKey: string;
  readonly onRetry: () => void;
}) {
  const stage = useStagedSandbox(props.surfaceKey);
  if (stage === null) return null;
  return (
    <SandboxSetupLine
      stage={stage}
      name="api-refactor"
      facts={FACTS}
      actions={{ ...ACTIONS, onRetry: props.onRetry }}
    />
  );
}

let surfaceCount = 0;
let surfaceKey = "";
let directory: ScriptedDirectory | null = null;

beforeEach(() => {
  surfaceCount += 1;
  surfaceKey = `landing:setup-line-integration-${surfaceCount}`;
  useStagedSandboxStore.setState({ bySurface: {} });
  useSurfaceHostSelectionStore.setState({ selections: {} });
  useLandingPanelStore.getState().resetForTests();
});

afterEach(() => {
  directory?.dispose();
  directory = null;
});

describe("SandboxSetupLine, rendered live against a real runStagedSandbox", () => {
  it.each([
    {
      state: "suspended",
      verb: "resume",
      cause: "network",
      proved: "Couldn't resume api-refactor. The connection to it is down.",
      message:
        "The connection to api-refactor is down. We can't confirm whether api-refactor resumed.",
    },
    {
      state: "stopped",
      verb: "start",
      cause: "disk",
      proved: "Couldn't start api-refactor. Its disk is unavailable.",
      message:
        "api-refactor's disk is unavailable. We can't confirm whether api-refactor started.",
    },
    {
      state: "suspended",
      verb: "resume",
      cause: "machine",
      proved:
        "Couldn't resume api-refactor. The machine running it is unavailable.",
      message:
        "The machine running api-refactor is unavailable. We can't confirm whether api-refactor resumed.",
    },
    {
      state: "stopped",
      verb: "start",
      cause: null,
      proved: "Couldn't start api-refactor",
      message: "Cannot confirm yet",
    },
  ] as const)(
    "checks an unproved $verb ($cause) on Open terminal without sending the verb",
    async ({ state, verb, cause, message, proved }) => {
      const held = row({
        state,
        operation: sandboxOperationFixture({
          state,
          evidence: { result: "unproved", verb, cause },
        }),
      });
      const closed = row({
        state,
        operation: sandboxOperationFixture({
          state,
          evidence: { result: "failed", verb, cause },
        }),
      });
      const built = baseHarness(
        { lists: [listOf(held), listOf(held), listOf(closed)] },
        true,
        Date.now(),
      );
      directory = built.directory;
      const store = useStagedSandboxStore.getState();
      store.stage(surfaceKey, {
        kind: "existing",
        configuration: { kind: "personal" },
        name: "api-refactor",
        hostId: NEW_HOST_ID,
        sandboxId: SANDBOX_ID,
        verb,
      });
      store.report(surfaceKey, { openTerminal: true });
      const run = () =>
        runStagedSandbox(
          surfaceKey,
          false,
          { taskId: null, resume: false },
          {
            ...built.deps,
            wake: (host, gesture, signal) =>
              startSandboxWake(
                { client: built.deps.queryClient, signal },
                built,
                host,
                gesture,
              ),
          },
        );
      // The line's Check again and Retry run the stage; the test awaits that run.
      let pending: Promise<void> = Promise.resolve();
      render(
        <RenderedSetupLine
          surfaceKey={surfaceKey}
          onRetry={() => {
            pending = run();
          }}
        />,
      );
      await act(run);
      expect(screen.getByText(message)).toBeDefined();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
      const reads = built.auth.listReads;
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await act(() => pending);
      expect(built.auth.listReads).toBeGreaterThan(reads);
      expect(screen.getByText(message)).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: "Check again" }));
      await act(() => pending);
      expect(screen.getByText(proved)).toBeDefined();
      expect(
        screen.getByText(verb === "resume" ? "SBX-0507" : "SBX-0508"),
      ).toBeDefined();
      expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
      expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
      expect(built.auth.verbs).toHaveLength(0);
    },
  );

  it.each([
    { problem: "unreadable list", sent: false, detail: "offline" },
    {
      problem: "answered HTTP 500",
      sent: true,
      detail: "the control plane answered HTTP 500 without a typed refusal",
    },
    {
      problem: "invalid sandbox id",
      sent: true,
      detail: "the sandbox id is not one the control plane mints",
    },
  ])(
    "offers Retry after $problem instead of checking a lost answer",
    async ({ sent, detail }) => {
      const resting = listOf(row({ state: "suspended", operation: null }));
      const built = baseHarness(
        {
          lists: [sent ? resting : { kind: "network-error", detail }, resting],
          verbs: [{ kind: "network-error", detail }],
        },
        true,
        Date.now(),
      );
      directory = built.directory;
      const store = useStagedSandboxStore.getState();
      store.stage(surfaceKey, {
        kind: "existing",
        configuration: { kind: "personal" },
        name: "api-refactor",
        hostId: NEW_HOST_ID,
        sandboxId: SANDBOX_ID,
        verb: "resume",
      });
      store.report(surfaceKey, { openTerminal: true });
      const run = () =>
        runStagedSandbox(
          surfaceKey,
          false,
          { taskId: null, resume: false },
          {
            ...built.deps,
            wake: (host, gesture, signal) =>
              startSandboxWake(
                { client: built.deps.queryClient, signal },
                built,
                host,
                gesture,
              ),
          },
        );
      let pending: Promise<void> = Promise.resolve();
      render(
        <RenderedSetupLine
          surfaceKey={surfaceKey}
          onRetry={() => {
            pending = run();
          }}
        />,
      );
      await act(run);
      expect(screen.queryByText("Cannot confirm yet")).toBeNull();
      expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
      expect(built.auth.verbs).toHaveLength(sent ? 1 : 0);
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await act(() => pending);
      expect(built.auth.verbs).toHaveLength(sent ? 2 : 1);
    },
  );

  it("cancels the shared wake poll with the stage", async () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const built = baseHarness(
      {
        lists: [listOf(row({ state: "suspended", operation: null }))],
        verbs: [{ kind: "ok", settled: false, state: "resuming" }],
      },
      true,
      Date.now(),
    );
    directory = built.directory;
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, {
      kind: "existing",
      configuration: { kind: "personal" },
      name: "api-refactor",
      hostId: NEW_HOST_ID,
      sandboxId: SANDBOX_ID,
      verb: "resume",
    });
    store.report(surfaceKey, { openTerminal: true });
    const run = runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      {
        ...built.deps,
        wake: (host, gesture, signal) =>
          startSandboxWake(
            { client: built.deps.queryClient, signal },
            built,
            host,
            gesture,
          ),
      },
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(built.auth.listReads).toBe(2);
    store.cancel(surfaceKey);
    await run;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(built.auth.listReads).toBe(2);
    expect(readStagedSandbox(surfaceKey)).toMatchObject({
      phase: "staged",
      failure: null,
    });
  });

  it("retains a timed-out Resume across another open and repeats it only on the first unchanged check", async () => {
    const resting = row({
      state: "suspended",
      operation: sandboxOperationFixture({ state: "suspended", at: 100 }),
    });
    const built = baseHarness(
      {
        lists: [
          listOf(resting),
          listOf(resting),
          listOf(resting),
          listOf(resting),
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
        verbs: [
          {
            kind: "network-error",
            detail: "the request never completed (AbortError)",
          },
        ],
      },
      true,
      Date.now(),
    );
    directory = built.directory;
    const store = useStagedSandboxStore.getState();
    store.stage(surfaceKey, {
      kind: "existing",
      configuration: { kind: "personal" },
      name: "api-refactor",
      hostId: NEW_HOST_ID,
      sandboxId: SANDBOX_ID,
      verb: "resume",
    });
    store.report(surfaceKey, { sendTaken: true });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    const run = () =>
      runStagedSandbox(
        surfaceKey,
        false,
        { taskId: null, resume: false },
        {
          ...built.deps,
          wake: (host, gesture, signal) =>
            startSandboxWake(
              { client: built.deps.queryClient, signal },
              built,
              host,
              gesture,
            ),
        },
      );
    let pending: Promise<void> = Promise.resolve();
    render(
      <RenderedSetupLine
        surfaceKey={surfaceKey}
        onRetry={() => {
          pending = run();
        }}
      />,
    );
    await act(run);
    expect(screen.getByText("Cannot confirm yet")).toBeDefined();
    expect(
      screen.getByText("We can't confirm whether api-refactor resumed yet."),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Details" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await startSandboxWake(
      { client: built.deps.queryClient, signal: new AbortController().signal },
      built,
      NEW_HOST_ID,
      "open-terminal",
    );
    expect(built.auth.verbs).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await act(() => pending);
    expect(built.auth.listReads).toBe(3);
    expect(screen.getByText("Cannot confirm yet")).toBeDefined();
    expect(built.auth.verbs).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await act(() => pending);
    expect(screen.getByText("Cannot confirm yet")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await act(() => pending);
    expect(readStagedSandbox(surfaceKey)?.phase).toBe("handoff");
    expect(built.auth.verbs).toEqual([
      { sandboxId: SANDBOX_ID, verb: "resume" },
      { sandboxId: SANDBOX_ID, verb: "resume" },
    ]);
  });

  it("preserves the balance sentence and Retry on a typed unverified response", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    const built = baseHarness(
      {
        createSandbox: () => ({
          ...refusal(402, SANDBOX_REFUSAL_CODE_INSUFFICIENT_CREDIT),
          reason: "unverified",
        }),
      },
      true,
      Date.now(),
    );
    directory = built.directory;
    render(
      <RenderedSetupLine surfaceKey={surfaceKey} onRetry={ACTIONS.onRetry} />,
    );
    await act(() =>
      runStagedSandbox(
        surfaceKey,
        false,
        { taskId: null, resume: false },
        built.deps,
      ),
    );
    expect(screen.getByText("Couldn't verify your balance.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it.each([
    { answer: refusal(503, "BACKEND_PRESSURE"), confirmed: false },
    { answer: refusal(500, "INTERNAL_ERROR"), confirmed: false },
    { answer: refusal(422, "create_window_closed"), confirmed: true },
  ])(
    "never reads a bare refusal for a create answered $answer.status $answer.code",
    async ({ answer, confirmed }) => {
      useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
      const built = baseHarness(
        { createSandbox: () => answer },
        true,
        Date.now(),
      );
      directory = built.directory;
      render(
        <RenderedSetupLine surfaceKey={surfaceKey} onRetry={ACTIONS.onRetry} />,
      );
      await act(() =>
        runStagedSandbox(
          surfaceKey,
          false,
          { taskId: null, resume: false },
          built.deps,
        ),
      );

      const line = screen.getByTestId("sandbox-refusal-line");
      if (confirmed) {
        expect(line.textContent).toContain("Traycer refused that request.");
        expect(line.textContent).toContain("create_window_closed");
        expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
        expect(
          screen.queryByRole("button", { name: "Check again" }),
        ).toBeNull();
      } else {
        expect(line.textContent).toContain("Cannot confirm yet");
        expect(line.textContent).toContain(
          "We can't confirm whether api-refactor started yet.",
        );
        expect(
          screen.getByRole("button", { name: "Check again" }),
        ).toBeDefined();
        expect(line.textContent).not.toContain("refused");
      }
    },
  );

  it("waits through rate limits and only says Applying during a running application", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    render(
      <RenderedSetupLine surfaceKey={surfaceKey} onRetry={ACTIONS.onRetry} />,
    );

    // Parsed through the real wire schema, not only TS-typed: a drift
    // between the fixture's shape and what the client actually accepts
    // off the wire fails this parse, not only the type checker.
    const queuedSummary = sandboxSummarySchema.parse(
      row({ state: "creating", ...SANDBOX_RATE_LIMIT_FIXTURE }),
    );
    const built = baseHarness(
      {
        createSandbox: () => ({
          kind: "ok",
          accepted: {
            sandboxId: "sbx_new",
            hostId: "host-new",
            sandbox: queuedSummary,
          },
        }),
        lists: [
          listOf(queuedSummary),
          listOf(row({ state: "awake", guestConfigured: true })),
        ],
      },
      true,
      Date.now(),
    );
    directory = built.directory;
    const sleep = built.deps.sleep;
    const seen: string[] = [];
    const reports = [
      { ...appliedSettings, receivedRevision: null },
      { ...appliedSettings, setup: { stage: "applying", state: "running" } },
      null,
      appliedSettings,
    ];
    const observing: StagedSandboxRunDeps = {
      ...built.deps,
      readSettings: () => Promise.resolve(reports.shift() ?? null),
      sleep: async (ms) => {
        const expected =
          seen.length === 2 ? "Applying settings…" : "Waiting for the sandbox…";
        await waitFor(() => {
          const line = screen.getByTestId("sandbox-setup-line").textContent;
          expect(line).toContain(expected);
          expect(line).not.toMatch(/Queued|Retrying at|taking longer/);
          if (seen.length !== 2) expect(line).not.toContain("Applying");
          if (seen.length === 0) {
            expect(screen.getByTestId("sandbox-setup-cancel").textContent).toBe(
              "Cancel and keep the draft",
            );
            expect(line).not.toMatch(/\d+:\d+/);
          }
        });
        seen.push(expected);
        return sleep(ms);
      },
    };

    useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    await act(async () => {
      await runStagedSandbox(
        surfaceKey,
        false,
        { taskId: null, resume: false },
        observing,
      );
    });

    expect(seen).toHaveLength(4);
    expect(readStagedSandbox(surfaceKey)?.phase).toBe("handoff");
  });
});

describe("SandboxSetupLine after a real runStagedSandbox settles on a failure", () => {
  const EXISTING: StagedSandboxTarget = {
    kind: "existing",
    configuration: { kind: "personal" },
    name: "api-refactor",
    sandboxId: SANDBOX_ID,
    hostId: NEW_HOST_ID,
    verb: "resume",
  };
  const MISSING: SandboxListFetchResult = {
    kind: "ok",
    response: { sandboxes: [] },
  };
  const AWAKE: SandboxWakeOutcome = { kind: "awake" };

  async function runToFailure(
    target: StagedSandboxTarget,
    lists: SandboxListFetchResult[],
    wake: SandboxWakeOutcome,
  ): Promise<StagedSandbox> {
    useStagedSandboxStore.getState().stage(surfaceKey, target);
    useStagedSandboxStore.getState().report(surfaceKey, { sendTaken: true });
    onTestFinished(holdHandoffOwner(surfaceKey, null, ownerGoneOnUnmount));
    const built = baseHarness({ lists }, true, Date.now());
    directory = built.directory;
    await runStagedSandbox(
      surfaceKey,
      false,
      { taskId: null, resume: false },
      { ...built.deps, wake: () => Promise.resolve(wake) },
    );
    const stage = readStagedSandbox(surfaceKey);
    if (stage?.failure?.kind !== "failed")
      throw new Error("the run did not settle on a failed sandbox");
    return stage;
  }

  /** The same failure, read before any list proved the sandbox gone. */
  function unproved(stage: StagedSandbox): StagedSandbox {
    const failure = stage.failure;
    if (failure?.kind !== "failed") throw new Error("expected a failed stage");
    return { ...stage, failure: { ...failure, gone: false } };
  }

  function readLine(stage: StagedSandbox) {
    const { container } = render(
      <SandboxSetupLine
        stage={stage}
        name="api-refactor"
        facts={FACTS}
        actions={ACTIONS}
      />,
    );
    const line = within(container);
    const detail = line.getByTestId("sandbox-setup-line-detail");
    return {
      heading: line.getByTestId("sandbox-setup-line-toggle").textContent,
      sentences: Array.from(detail.querySelectorAll("p"), (p) => p.textContent),
      buttons: line.getAllByRole("button").map((button) => button.textContent),
    };
  }

  it.each([
    {
      label: "an existing sandbox absent from a current list",
      target: EXISTING,
      lists: [MISSING],
      retry: "Retry",
    },
    {
      label: "an existing sandbox destroyed, its state behind a failure code",
      target: EXISTING,
      lists: [
        listOf(row({ state: "destroyed", failureCode: "PROVIDER_GONE" })),
      ],
      retry: "Retry",
    },
    {
      label: "a new sandbox a fresh list no longer holds",
      target: PERSONAL_NEW,
      lists: [listOf(row({ state: "creating" })), MISSING],
      retry: "Retry creation",
    },
    {
      label: "a new sandbox destroyed, its state behind a failure code",
      target: PERSONAL_NEW,
      lists: [
        listOf(row({ state: "destroyed", failureCode: "PROVIDER_GONE" })),
      ],
      retry: "Retry creation",
    },
  ])(
    "offers no $retry for $label, and keeps its text and Cancel",
    async ({ target, lists, retry }) => {
      const stage = await runToFailure(target, lists, AWAKE);
      const gone = readLine(stage);
      const before = readLine(unproved(stage));

      expect(before.buttons).toContain(retry);
      expect(gone.heading).toBe(before.heading);
      expect(gone.sentences).toEqual(before.sentences);
      expect(gone.buttons).toEqual(
        before.buttons.filter((label) => label !== retry),
      );
      expect(gone.buttons).toContain("Cancel the message");
    },
  );

  it.each([
    {
      label: "Retry for an existing sandbox whose row failed with a code",
      target: EXISTING,
      state: "failed",
      button: "Retry",
    },
    {
      label: "Retry creation for a new sandbox whose row failed with a code",
      target: PERSONAL_NEW,
      state: "failed",
      button: "Retry creation",
    },
    {
      label: "Retry for an existing sandbox whose deletion is unconfirmed",
      target: EXISTING,
      state: "destroying",
      button: "Retry",
    },
    {
      label: "Retry creation for a new sandbox whose deletion is unconfirmed",
      target: PERSONAL_NEW,
      state: "destroying",
      button: "Retry creation",
    },
  ] as const)("keeps $label", async ({ target, state, button }) => {
    const stage = await runToFailure(
      target,
      [listOf(row({ state, failureCode: "PROVIDER_CREATE_FAILED" }))],
      AWAKE,
    );

    expect(readLine(stage).buttons).toContain(button);
  });

  it.each([
    { state: null, lists: [MISSING], retry: false },
    {
      state: "destroyed",
      lists: [listOf(row({ state: "destroyed" }))],
      retry: false,
    },
    {
      state: "destroying",
      lists: [listOf(row({ state: "destroying" }))],
      retry: true,
    },
    {
      state: "failed",
      lists: [listOf(row({ state: "failed" }))],
      retry: true,
    },
    // A joined wake's answer can predate the action; the fresh read decides.
    {
      state: null,
      lists: [listOf(row({ state: "stopped" }))],
      retry: true,
    },
  ] as const)(
    "offers Retry for an existing sandbox whose wake found it not wakeable ($state) unless a fresh read proves it gone",
    async ({ state, lists, retry }) => {
      const stage = await runToFailure(EXISTING, [...lists], {
        kind: "not-wakeable",
        state,
      });
      const line = readLine(stage);

      expect(line.buttons.includes("Retry")).toBe(retry);
      expect(line.heading).toContain("Couldn't resume api-refactor");
      expect(line.buttons).toContain("Cancel the message");
    },
  );

  it.each([
    {
      state: "suspended",
      verb: "resume",
      heading: "Couldn't resume api-refactor",
    },
    { state: "stopped", verb: "start", heading: "Couldn't start api-refactor" },
  ] as const)(
    "names the $verb a $state sandbox's failed wake sent",
    async ({ verb, heading }) => {
      const stage = await runToFailure(
        { ...EXISTING, verb },
        [listOf(row({ state: "stopped" }))],
        {
          kind: "failed",
          detail: "The sandbox stopped after a failed wake",
          failureCode: "provider_failed",
        },
      );
      const line = readLine(stage);

      expect(stage.failure).toMatchObject({ code: "wake", verb });
      expect(line.heading).toContain(heading);
      expect(line.buttons).toContain("Retry");
    },
  );

  it("keeps Retry for an existing sandbox whose wake timed out", async () => {
    const stage = await runToFailure(EXISTING, [MISSING], {
      kind: "failed",
      detail: "the wake timed out",
    });

    expect(readLine(stage).buttons).toContain("Retry");
  });
});
