import { stagedStartCost } from "@/lib/sandboxes/sandbox-wake-cost";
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
import { QueryClientProvider } from "@tanstack/react-query";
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
import {
  composerSurfaceKey,
  tabSurfaceKey,
  useSurfaceHostSelectionStore,
} from "@/stores/host/surface-host-selection-store";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import {
  readTerminalRequest,
  swapTerminalRequest,
} from "@/lib/sandboxes/pending-stage-storage";
import { openLandingStagedTerminal } from "@/components/composer/use-staged-sandbox-send";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useLandingDraftStore } from "@/stores/home/landing-draft-store";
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
  WINDOW_SURFACE_KEY,
} from "@/lib/sandboxes/__tests__/staged-sandbox-run-harness";

/**
 * The one scenario the server's shared fixture and the GUI's rendering must
 * agree on end to end: a real `runStagedSandbox`, driving the real staged
 * sandbox store, with a real `SandboxSetupLine` subscribed to it and
 * rendering live — no handcrafted `rateLimit` prop, and the same
 * `SANDBOX_RATE_LIMIT_FIXTURE` the server's real-chain test asserts the
 * adapter persisted. A drift between what the server actually serializes and
 * what this component is built to read fails here, not only in a unit test
 * that already assumes they agree.
 */

vi.mock("@/hooks/sandboxes/use-configuration-billing-url", () => ({
  useConfigurationBillingUrl: () => "https://example.test/billing",
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => vi.fn(),
}));

afterEach(cleanup);

const ACTIONS: SandboxSetupLineActions = {
  onKeepWaiting: () => undefined,
  onCancel: () => undefined,
  onWaitCancelled: null,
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

/** Never stoppable, never resting: the title order's queued branch decides. */
const FACTS: SandboxSetupLineFacts = {
  costLine: "",
  startCost: stagedStartCost("stage", { kind: "personal" }, null, ""),
  regionLabel: "US East",
  shapeLabel: "2 vCPU · 4 GB",
  smallerShapeAffordable: false,
  sandboxAwake: null,
  sandboxStoppable: false,
  sandboxResting: false,
  sandboxWakeRefusalMessage: null,
  terminalOnly: false,
};

function RenderedSetupLine(props: { readonly surfaceKey: string }) {
  const stage = useStagedSandbox(props.surfaceKey);
  if (stage === null) return null;
  return (
    <SandboxSetupLine
      stage={stage}
      name="api-refactor"
      facts={FACTS}
      actions={ACTIONS}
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
  it("shows Queued with the shared fixture's retry time while the real run is still waiting on the vendor's quota, well before the elapsed taking-longer threshold, then clears it once a fresh poll reports none", async () => {
    useStagedSandboxStore.getState().stage(surfaceKey, PERSONAL_NEW);
    render(<RenderedSetupLine surfaceKey={surfaceKey} />);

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
          listOf(
            row({ state: "awake", guestConfigured: true, phase: "ready" }),
          ),
        ],
      },
      true,
      // The component's elapsed counter reads real `Date.now()`: anchor the
      // stage's `startedAt` there too, so it reads as freshly started rather
      // than astronomically old against a fixed test epoch.
      Date.now(),
    );
    directory = built.directory;
    const sleep = built.deps.sleep;
    let observedQueued = false;
    const observing: StagedSandboxRunDeps = {
      ...built.deps,
      sleep: async (ms) => {
        // The run is about to poll again: the stage's `rateLimit` (the row's,
        // not a prop we set) is already on the store, so the rendered line
        // must already say so before this poll proceeds.
        await waitFor(() => {
          const line = screen.getByTestId("sandbox-setup-line");
          expect(line.textContent).toContain("Queued");
          expect(line.textContent).toContain("Retrying at");
        });
        observedQueued = true;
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

    expect(observedQueued).toBe(true);
    expect(readStagedSandbox(surfaceKey)?.phase).toBe("handoff");
    expect(readStagedSandbox(surfaceKey)?.rateLimit ?? null).toBeNull();
    await waitFor(() => {
      expect(
        screen.getByTestId("sandbox-setup-line").textContent,
      ).not.toContain("Queued");
    });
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

  it("keeps Retry for an existing sandbox whose wake timed out", async () => {
    const stage = await runToFailure(EXISTING, [MISSING], {
      kind: "failed",
      detail: "the wake timed out",
    });

    expect(readLine(stage).buttons).toContain("Retry");
  });
});

describe("a terminal press declined because another request is saved", () => {
  it.each(["task", "draft"] as const)(
    "%s: says it couldn't start, keeps its key, and a repeat sends that key once the other request is retired",
    async (kind) => {
      const previousAuth = useAuthStore.getState();
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "user-a", username: "A" },
      });
      onTestFinished(() =>
        useAuthStore.setState({
          status: previousAuth.status,
          profile: previousAuth.profile,
          contextMetadata: previousAuth.contextMetadata,
        }),
      );
      const locks = installFakeWebLocks();
      onTestFinished(() => {
        locks.releaseAll();
        locks.restore();
      });
      const draftId = "draft-declined-press";
      const task = kind === "task";
      const key = task
        ? tabSurfaceKey("new-terminal", "tab-declined-press")
        : composerSurfaceKey("declined-press");
      const anchor = task ? key : draftId;
      if (!task) {
        const previousDrafts = useLandingDraftStore.getState();
        previousDrafts.createDraftWithId(draftId, null);
        onTestFinished(() => {
          useLandingDraftStore.setState({
            drafts: previousDrafts.drafts,
            activeDraftId: previousDrafts.activeDraftId,
          });
        });
      }
      const target = { ...PERSONAL_NEW, name: `${kind}-terminal` };
      const built = baseHarness(
        {
          createSandbox: () => ({
            kind: "network-error",
            detail: "reply lost",
          }),
        },
        true,
        1_000_000,
      );
      directory = built.directory;
      const deps = { ...built.deps, userId: "user-a" };
      const press = async (): Promise<void> => {
        if (task) {
          useStagedSandboxStore.getState().report(key, { sendTaken: true });
          await runStagedSandbox(
            key,
            false,
            { taskId: "task-declined-press", resume: false },
            deps,
          );
          return;
        }
        let run = Promise.resolve();
        const ask = openLandingStagedTerminal(
          key,
          WINDOW_SURFACE_KEY,
          (surface, fresh, request) => {
            run = runStagedSandbox(surface, fresh, request, deps);
          },
        );
        expect(ask.kind).toBe("taken");
        await run;
      };

      // This stage's press ran and its answer was lost: it holds key K.
      useStagedSandboxStore.getState().stage(key, target);
      await press();
      const held = readTerminalRequest("user-a", anchor);
      const heldKey = built.auth.requests[0]?.clientRequestId;
      if (held === null || !heldKey) throw new Error("expected a held key");
      expect(held.clientRequestId).toBe(heldKey);

      // Another window replaced the saved request with its own.
      const other = {
        target: { ...target, name: "other-window" },
        clientRequestId: "key-of-the-other-window",
        userId: "user-a",
      };
      expect(await swapTerminalRequest("user-a", anchor, held, other)).toBe(
        true,
      );
      await press();

      expect(built.auth.requests).toHaveLength(1);
      expect(readStagedSandbox(key)).toMatchObject({
        phase: "staged",
        clientRequestId: heldKey,
        failure: {
          kind: "refused",
          message: `Couldn't start ${target.name}`,
          freshCreateKey: false,
        },
      });
      const { container } = render(
        <QueryClientProvider client={built.deps.queryClient}>
          <RenderedSetupLine surfaceKey={key} />
        </QueryClientProvider>,
      );
      const line = container.querySelector('[data-refusal="refused"]');
      expect(line?.textContent).toContain(`Couldn't start ${target.name}`);
      expect(screen.queryByText(/SBX-/)).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Copy support reference/ }),
      ).toBeNull();

      // The other window's handoff retires its request; pressing again goes through.
      expect(await swapTerminalRequest("user-a", anchor, other, null)).toBe(
        true,
      );
      await press();

      expect(
        built.auth.requests.map((request) => request.clientRequestId),
      ).toEqual([heldKey, heldKey]);
    },
  );
});
