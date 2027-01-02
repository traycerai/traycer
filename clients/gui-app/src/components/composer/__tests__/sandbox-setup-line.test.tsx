import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import { toast } from "sonner";
import {
  SandboxReadyLineRoom,
  SandboxSetupLine,
  type SandboxSetupLineActions,
  type SandboxSetupLineFacts,
} from "@/components/composer/sandbox-setup-line";
import { sandboxSettingsStepsLine } from "@traycer/protocol/host/sandbox-settings";
import type { StageConfiguration } from "@/lib/sandboxes/sandbox-stage-model";
import {
  CANCEL_AND_KEEP_THE_DRAFT,
  STARTING_SANDBOX,
  STARTING_TAKING_LONGER,
} from "@/lib/sandboxes/sandbox-strings";
import { formatMessageTimeWithSeconds } from "@/lib/relative-time";
import type {
  StagedSandbox,
  StagedSandboxFailure,
} from "@/stores/composer/staged-sandbox-store";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { RunnerHostContext } from "@/providers/runner-host-context";
import {
  BUYING_CASES,
  SAYS_OF_BUYING,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

vi.mock("@/hooks/sandboxes/use-configuration-billing-url", () => ({
  useConfigurationBillingUrl: () => "https://example.test/billing",
}));
const links = vi.hoisted(() => ({
  open: vi.fn<(url: string) => Promise<void>>(() => Promise.resolve()),
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => links.open,
}));

const computers = vi.hoisted(() => ({ noOwn: false, connect: vi.fn() }));
vi.mock("@/hooks/host/use-no-own-computer", () => ({
  useNoOwnComputer: () => computers.noOwn,
}));
vi.mock("@/hooks/host/use-open-connect-computer", () => ({
  useOpenConnectComputer: () => computers.connect,
}));

beforeEach(() => {
  vi.clearAllMocks();
  computers.noOwn = false;
  clearSandboxPageRequest();
});

const clipboardDescriptor = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);

afterEach(() => {
  cleanup();
  leaveBuyingCase();
  clearSandboxPageRequest();
  if (clipboardDescriptor === undefined) {
    Reflect.deleteProperty(navigator, "clipboard");
  } else {
    Object.defineProperty(navigator, "clipboard", clipboardDescriptor);
  }
});

const onStop = vi.fn();

const ACTIONS: SandboxSetupLineActions = {
  onKeepWaiting: vi.fn(),
  onCancel: vi.fn(),
  onWaitCancelled: null,
  onChooseAnotherHost: vi.fn(),
  chooseAnotherHostLabel: "Use This computer",
  onRetryCreation: vi.fn(),
  onRetry: vi.fn(),
  onSendAgain: vi.fn(),
  onChangeShape: vi.fn(),
  onRetryApplying: vi.fn(),
  onRepairSetup: null,
  onStop,
  onOpenTerminal: null,
};

function facts(smallerShapeAffordable: boolean): SandboxSetupLineFacts {
  return {
    regionLabel: "US East",
    shapeLabel: "2 vCPU · 4 GB",
    smallerShapeAffordable,
    sandboxAwake: null,
    sandboxStoppable: true,
    sandboxResting: false,
    sandboxWakeRefusalMessage: null,
    terminalOnly: false,
    credits: { kind: "personal" },
  };
}

function refused(
  configuration: StageConfiguration,
  failure: StagedSandboxFailure,
): StagedSandbox {
  return {
    target: {
      kind: "new",
      configuration,
      shape: {
        os: "linux",
        cpus: 2,
        memoryMb: 4096,
        diskMb: null,
        region: "us-east",
        idleMinutes: 30,
        destroyAfterRestingMinutes: 10_080,
      },
      name: "api-refactor",
      wakeString: null,
    },
    phase: "creating",
    clientRequestId: "req-1",
    ownerId: null,
    createdSandboxId: null,
    createdHostId: null,
    startedAt: 1,
    step: "creating",
    stepAt: 1,
    failure,
    openTerminal: false,
    sendTaken: true,
    handedOffSandboxId: null,
  };
}

function created(): StagedSandbox {
  const now = Date.now();
  return {
    ...refused(
      { kind: "personal" },
      { kind: "failed", code: "create", step: "creating" },
    ),
    createdSandboxId: "sbx_made_1",
    createdHostId: "host-1",
    failure: null,
    startedAt: now,
    stepAt: now,
  };
}

function mountRefusal(
  configuration: StageConfiguration,
  failure: StagedSandboxFailure,
  smallerShapeAffordable: boolean,
  actions: SandboxSetupLineActions,
): HTMLElement {
  renderWithQueryClient(
    <SandboxSetupLine
      stage={refused(configuration, failure)}
      name="api-refactor"
      harnessId="traycer"
      facts={{ ...facts(smallerShapeAffordable), credits: configuration }}
      actions={actions}
    />,
  );
  return screen.getByTestId("sandbox-refusal-line");
}

function buttonLabels(line: HTMLElement): string[] {
  return within(line)
    .getAllByRole("button")
    .map((button) => button.textContent);
}

it.each([true, false])(
  "keeps Stop on a held setup and offers withdrawal only for a message (terminalOnly=%s)",
  (terminalOnly) => {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={created()}
        name="api-refactor"
        facts={{ ...facts(false), setupHeld: "held", terminalOnly }}
        actions={{ ...ACTIONS, onOpenTerminal: vi.fn() }}
        withdrawalAllowed
      />,
    );

    const line = screen.getByTestId("sandbox-setup-line");
    expect(buttonLabels(line)).toEqual([
      "Stop",
      "Use This computer",
      ...(terminalOnly ? [] : ["Cancel the message"]),
      "Details",
    ]);
    fireEvent.click(within(line).getByRole("button", { name: "Stop" }));
    expect(onStop).toHaveBeenCalledTimes(1);
  },
);

describe("withdrawing a message from every refusal or failure", () => {
  const failures: readonly StagedSandboxFailure[] = [
    { kind: "credits", shortfallMc: 120 },
    { kind: "unverified" },
    { kind: "shape" },
    { kind: "unavailable" },
    { kind: "refused", message: "Try another region" },
    { kind: "no-provider" },
    { kind: "traycer-off" },
    { kind: "agent-setup-failed", detail: "Install failed" },
    { kind: "not-sent" },
    { kind: "settings", code: "settings" },
    { kind: "failed", code: "create", step: "creating" },
    { kind: "timed-out", step: "booting" },
  ];
  it.each(
    failures.flatMap((failure) =>
      [false, true].map((resuming) => ({ failure, resuming })),
    ),
  )(
    "$failure.kind with resuming=$resuming keeps Cancel between host choice and Details",
    ({ failure, resuming }) => {
      const stage = created();
      const onCancel = vi.fn();
      const onOpenTerminal = vi.fn();
      renderWithQueryClient(
        <SandboxSetupLine
          stage={{
            ...stage,
            failure,
            target: resuming
              ? {
                  kind: "existing",
                  configuration: { kind: "personal" },
                  name: "api-refactor",
                  sandboxId: "sbx_made_1",
                  hostId: "host-1",
                  verb: "resume",
                }
              : stage.target,
          }}
          name="api-refactor"
          facts={facts(false)}
          actions={{
            ...ACTIONS,
            onCancel,
            onOpenTerminal,
            onChooseModel: vi.fn(),
          }}
          withdrawalAllowed
        />,
      );
      const line =
        screen.queryByTestId("sandbox-refusal-line") ??
        screen.getByTestId("sandbox-setup-line-detail");
      const labels = buttonLabels(line);
      const terminalLabel =
        failure.kind === "settings" ? "Open terminal" : "Open terminal instead";
      const exits = [
        ...(failure.kind === "credits" ? [] : [terminalLabel]),
        "Use This computer",
        "Cancel the message",
        "Details",
      ];
      expect(labels.filter((label) => exits.includes(label))).toEqual(exits);
      fireEvent.click(
        within(line).getByRole("button", { name: "Cancel the message" }),
      );
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(onOpenTerminal).not.toHaveBeenCalled();
      if (!resuming && failure.kind !== "settings") {
        fireEvent.click(within(line).getByRole("button", { name: "Details" }));
        expect(useSandboxPageRequestStore.getState().request).toEqual({
          sandboxId: "sbx_made_1",
          created: null,
          returnTo: null,
        });
      }
    },
  );
});

describe("SandboxSetupLine's refusal for credits", () => {
  it.each<{
    creditSource: "personal" | "team-allowance" | "team" | null;
    shortfallMc: number | null;
    expected: string;
  }>([
    {
      creditSource: null,
      shortfallMc: null,
      expected: "Not enough credits to wake this sandbox for an hour.",
    },
    {
      creditSource: null,
      shortfallMc: 120,
      expected: "Not enough credits. $0.12 more wakes it for an hour.",
    },
    {
      creditSource: "personal",
      shortfallMc: null,
      expected: "Your credits don't cover an hour of this sandbox.",
    },
    {
      creditSource: "personal",
      shortfallMc: 120,
      expected:
        "Your credits are short $0.12. $0.12 more wakes it for an hour.",
    },
    {
      creditSource: "team-allowance",
      shortfallMc: null,
      expected: "Your acme allowance doesn't cover an hour of this sandbox.",
    },
    {
      creditSource: "team-allowance",
      shortfallMc: 120,
      expected:
        "Your acme allowance is short $0.12. $0.12 more wakes it for an hour.",
    },
    {
      creditSource: "team",
      shortfallMc: null,
      expected: "acme's credits don't cover an hour of this sandbox.",
    },
    {
      creditSource: "team",
      shortfallMc: 120,
      expected:
        "acme's credits are short $0.12. $0.12 more wakes it for an hour.",
    },
  ])(
    "capitalizes a resumed sandbox's $creditSource refusal with shortfall $shortfallMc",
    ({ creditSource, shortfallMc, expected }) => {
      const configuration: StageConfiguration = {
        kind: "team",
        teamId: "team-1",
        teamName: "acme",
      };
      renderWithQueryClient(
        <SandboxSetupLine
          stage={{
            ...refused(configuration, {
              kind: "credits",
              creditSource,
              shortfallMc,
            }),
            target: {
              kind: "existing",
              configuration,
              name: "api-refactor",
              sandboxId: "sbx_made_1",
              hostId: "host-1",
              verb: "resume",
            },
          }}
          name="api-refactor"
          facts={{ ...facts(false), credits: configuration }}
          actions={ACTIONS}
        />,
      );

      const line = screen.getByRole("alert");
      expect(within(line).getByText(expected)).toBeDefined();
    },
  );

  it("offers Add credits, host choice and Cancel on Personal", () => {
    const line = mountRefusal(
      { kind: "personal" },
      { kind: "credits", shortfallMc: 120 },
      false,
      ACTIONS,
    );

    expect(line.textContent).toContain("Not enough credits.");
    expect(buttonLabels(line)).toEqual([
      "Add credits ↗",
      "Use This computer",
      "Cancel the message",
    ]);
  });

  it("offers host choice and Cancel, and no Add credits to a reader not known to be the team's Admin, on a team's allowance", () => {
    const line = mountRefusal(
      { kind: "team", teamId: "team-1", teamName: "acme" },
      { kind: "credits", creditSource: "team-allowance", shortfallMc: 120 },
      false,
      ACTIONS,
    );

    expect(
      within(line).getByText(
        "Your acme allowance is short $0.12. $0.12 more starts this sandbox for an hour.",
      ),
    ).toBeDefined();
    expect(buttonLabels(line)).toEqual([
      "Use This computer",
      "Cancel the message",
    ]);
  });

  it("offers Choose a smaller shape only when a smaller shape is affordable", () => {
    const line = mountRefusal(
      { kind: "personal" },
      { kind: "credits", shortfallMc: 120 },
      true,
      ACTIONS,
    );

    expect(buttonLabels(line)).toEqual([
      "Add credits ↗",
      "Choose a smaller shape",
      "Use This computer",
      "Cancel the message",
    ]);
  });

  const SHORT = {
    link: "Not enough credits. $0.12 more starts this sandbox for an hour.",
    words:
      "Not enough credits. $0.12 more starts this sandbox for an hour. You can add credit on our website.",
    nothing: "Not enough credits to start this sandbox for an hour.",
  } as const;

  it.each(BUYING_CASES)(
    "says and offers on $name only what that place may about buying",
    (buyingCase) => {
      const runnerHost = createFakeRunnerHost({
        appStorefront: enterBuyingCase(buyingCase),
      });
      renderWithQueryClient(
        <RunnerHostContext value={runnerHost}>
          <SandboxSetupLine
            stage={refused(
              { kind: "personal" },
              { kind: "credits", shortfallMc: 120 },
            )}
            name="api-refactor"
            harnessId="traycer"
            facts={facts(false)}
            actions={ACTIONS}
          />
        </RunnerHostContext>,
      );
      const line = screen.getByTestId("sandbox-refusal-line");

      expect(within(line).getByText(SHORT[buyingCase.offer])).toBeDefined();
      expect(buttonLabels(line)).toEqual([
        ...(buyingCase.offer === "link" ? ["Add credits ↗"] : []),
        "Use This computer",
        "Cancel the message",
      ]);
      if (buyingCase.offer === "nothing") {
        expect(line.textContent).not.toMatch(SAYS_OF_BUYING);
      }
      if (buyingCase.offer === "link") {
        fireEvent.click(
          within(line).getByRole("button", { name: "Add credits ↗" }),
        );
        expect(links.open).toHaveBeenCalledWith(
          "https://example.test/billing",
          "account",
          null,
        );
      }
    },
  );
});

describe("SandboxSetupLine's refusal whose answer never came", () => {
  it("keeps Retry beside Use This computer", () => {
    const line = mountRefusal(
      { kind: "personal" },
      { kind: "unverified" },
      false,
      ACTIONS,
    );

    expect(line.textContent).toContain("Couldn't verify your balance.");
    expect(buttonLabels(line)).toEqual([
      "Retry",
      "Use This computer",
      "Cancel the message",
    ]);
  });
});

describe("SandboxSetupLine's agent refusals", () => {
  it("names the selected agent and offers model, terminal, and host remedies", () => {
    const onChooseModel = vi.fn();
    const onOpenTerminal = vi.fn();
    const onChooseAnotherHost = vi.fn();
    const line = mountRefusal(
      { kind: "personal" },
      { kind: "no-provider" },
      false,
      {
        ...ACTIONS,
        onChooseModel,
        onOpenTerminal,
        onChooseAnotherHost,
      },
    );

    expect(line.textContent).toContain(
      "Traycer Inference can't run on api-refactor.",
    );
    expect(buttonLabels(line)).toEqual([
      "Choose a model",
      "Open terminal instead",
      "Use This computer",
      "Cancel the message",
    ]);
    fireEvent.click(
      within(line).getByRole("button", { name: "Choose a model" }),
    );
    expect(onChooseModel).toHaveBeenCalledOnce();
  });

  it("hides Choose a model when the caller explicitly withholds it", () => {
    const line = mountRefusal(
      { kind: "personal" },
      { kind: "no-provider" },
      false,
      { ...ACTIONS, onChooseModel: null },
    );

    expect(
      within(line).queryByRole("button", { name: "Choose a model" }),
    ).toBeNull();
  });

  // Traycer Inference is the sandbox's own switch, which no Settings page
  // reaches: the line names it and links no Providers, on a team's sandbox as
  // on Personal's. Choose a model leads every agent refusal.
  it.each([
    [
      "its Traycer Inference is off",
      { kind: "traycer-off" },
      "Traycer Inference is off on api-refactor.",
    ],
    [
      "Traycer Inference is on but unavailable",
      { kind: "no-provider" },
      "Traycer Inference can't run on api-refactor.",
    ],
    [
      "the agent's install failed",
      { kind: "agent-setup-failed", detail: "Install failed" },
      "Install failed",
    ],
  ] as const)(
    "names the sandbox when %s, choosing a model before the exits, with no Providers link",
    (_label, failure, sentence) => {
      for (const configuration of [
        { kind: "personal" },
        { kind: "team", teamId: "team-9", teamName: "Acme" },
      ] as const) {
        const onChooseModel = vi.fn();
        const line = mountRefusal(configuration, failure, false, {
          ...ACTIONS,
          onOpenTerminal: vi.fn(),
          onChooseModel,
        });

        expect(line.textContent).toContain(sentence);
        expect(line.textContent).not.toContain("Providers");
        expect(buttonLabels(line)).toEqual([
          "Choose a model",
          "Open terminal instead",
          "Use This computer",
          "Cancel the message",
        ]);
        fireEvent.click(
          within(line).getByRole("button", { name: "Choose a model" }),
        );
        expect(onChooseModel).toHaveBeenCalledOnce();
        cleanup();
      }
    },
  );
});

describe("SandboxSetupLine's failed start", () => {
  const RAW_CODE = "create:kube-create-service-account";

  it("keeps a slow opening chat compact until a failure needs attention", () => {
    const stage = { ...created(), startedAt: Date.now() - 200_000 };
    const view = (failure: StagedSandboxFailure | null) => (
      <SandboxReadyLineRoom>
        <SandboxSetupLine
          stage={{ ...stage, failure }}
          name="api-refactor"
          facts={facts(false)}
          actions={ACTIONS}
        />
      </SandboxReadyLineRoom>
    );
    const { rerender } = renderWithQueryClient(view(null));
    expect(screen.queryByTestId("sandbox-setup-line-detail")).toBeNull();
    const toggle = screen.getByTestId("sandbox-setup-line-toggle");
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    rerender(view({ kind: "failed", code: RAW_CODE, step: "creating" }));
    expect(screen.getByTestId("sandbox-setup-line-detail")).toBeTruthy();
  });

  function mountFailed(): void {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={{
          ...refused(
            { kind: "personal" },
            { kind: "failed", code: RAW_CODE, step: "creating" },
          ),
          createdSandboxId: "sbx_made_1",
        }}
        name="api-refactor"
        facts={facts(false)}
        actions={ACTIONS}
      />,
    );
  }

  it("shows the failed-create support code in the heading even when collapsed", () => {
    mountFailed();

    const toggle = screen.getByTestId("sandbox-setup-line-toggle");
    expect(toggle.textContent).toContain("SBX-0412");
    expect(screen.getByTestId("sandbox-setup-line").textContent).not.toContain(
      RAW_CODE,
    );
    expect(screen.queryByText("Support reference")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Copy support reference" }),
    ).toBeTruthy();

    fireEvent.click(toggle);

    expect(toggle.textContent).toContain("SBX-0412");
    expect(screen.queryByTestId("sandbox-setup-line-detail")).toBeNull();
  });

  it("keeps the generic resume heading when no matching stopped-row fact is present", () => {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={{
          ...created(),
          failure: { kind: "failed", code: "wake", step: "booting" },
        }}
        name="api-refactor"
        facts={facts(false)}
        actions={ACTIONS}
      />,
    );

    expect(screen.getByTestId("sandbox-setup-line").textContent).toContain(
      "Couldn't resume api-refactor",
    );
  });

  it("shows and copies a pre-create failure's reference before a sandbox id exists", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    renderWithQueryClient(
      <SandboxSetupLine
        stage={refused(
          { kind: "personal" },
          { kind: "failed", code: RAW_CODE, step: "creating" },
        )}
        name="api-refactor"
        facts={facts(false)}
        actions={ACTIONS}
      />,
    );

    expect(
      screen.getByTestId("sandbox-setup-line-toggle").textContent,
    ).toContain("SBX-0412");
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Copy support reference" }),
    );
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("SBX-0412");
    });
  });

  it("copies the support reference with the created sandbox's id", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    mountFailed();

    fireEvent.click(await screen.findByTestId("sandbox-setup-copy-reference"));

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("SBX-0412 · sbx_made_1");
    });
  });

  it("shows an error toast when copying the support reference is rejected", async () => {
    const writeText = vi.fn(() => Promise.reject(new Error("denied")));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const errorToast = vi.spyOn(toast, "error").mockReturnValue(0);
    try {
      mountFailed();
      fireEvent.click(
        await screen.findByTestId("sandbox-setup-copy-reference"),
      );
      await waitFor(() => {
        expect(errorToast).toHaveBeenCalledWith(
          "Couldn't copy the diagnostics.",
        );
      });
      expect(writeText).toHaveBeenCalledWith("SBX-0412 · sbx_made_1");
    } finally {
      errorToast.mockRestore();
    }
  });
});

describe("SandboxSetupLine when the sandbox rested on its own", () => {
  const RESTING_FACTS = { ...facts(false), sandboxResting: true };

  it.each([
    ["applying", null],
    ["delivering", null],
    ["applying", { kind: "timed-out", step: "applying" } as const],
  ] as const)(
    "draws nothing for a stage at step %s with failure %j",
    (step, failure) => {
      const { container } = renderWithQueryClient(
        <SandboxSetupLine
          stage={{ ...created(), step, failure }}
          name="api-refactor"
          facts={RESTING_FACTS}
          actions={ACTIONS}
        />,
      );

      expect(container.textContent).toBe("");
    },
  );

  it.each([true, undefined])(
    "draws nothing for a rested stage whose send can go back (withdrawalAllowed %s)",
    (withdrawalAllowed) => {
      const { container } = renderWithQueryClient(
        <SandboxSetupLine
          stage={{ ...created(), step: "applying" }}
          name="api-refactor"
          facts={RESTING_FACTS}
          actions={ACTIONS}
          withdrawalAllowed={withdrawalAllowed}
        />,
      );

      expect(container.textContent).toBe("");
    },
  );

  it("says the message is still pending, with Retry, when this window can't give it back", () => {
    const onRetry = vi.fn();
    renderWithQueryClient(
      <SandboxSetupLine
        stage={{ ...created(), step: "applying" }}
        name="api-refactor"
        facts={RESTING_FACTS}
        actions={{ ...ACTIONS, onRetry }}
        withdrawalAllowed={false}
      />,
    );

    const line = screen.getByTestId("sandbox-rested-held-line");
    expect(line.textContent).toContain("Your message is still pending.");
    expect(screen.queryByTestId("sandbox-setup-line")).toBeNull();
    fireEvent.click(within(line).getByTestId("sandbox-rested-held-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("keeps waiting on the progress line, not an alert, for a recorded rest once the row no longer rests", () => {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={{
          ...created(),
          step: "booting",
          failure: { kind: "rested" },
        }}
        name="api-refactor"
        facts={{ ...RESTING_FACTS, sandboxResting: false }}
        actions={ACTIONS}
      />,
    );

    expect(screen.getByTestId("sandbox-setup-line")).toBeDefined();
    expect(screen.getByTestId("sandbox-setup-keep-waiting")).toBeDefined();
    expect(screen.getByTestId("sandbox-setup-cancel")).toBeDefined();
    expect(
      screen.getByTestId("sandbox-setup-choose-another-host"),
    ).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByTestId("sandbox-refusal-line")).toBeNull();
  });

  it("still draws the settings failure's own line", () => {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={{
          ...created(),
          step: "applying",
          failure: {
            kind: "settings",
            code: "SBX-0520",
            steps: { applied: [], notApplied: ["Providers"] },
          },
        }}
        name="api-refactor"
        facts={RESTING_FACTS}
        actions={ACTIONS}
      />,
    );

    expect(screen.getByTestId("sandbox-setup-line")).toBeDefined();
  });

  it("still says Resuming for a wake under way at the booting step", () => {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={{
          ...created(),
          step: "booting",
          target: {
            kind: "existing",
            hostId: "host-1",
            sandboxId: "sbx_made_1",
            name: "api-refactor",
            configuration: { kind: "personal" },
            verb: "resume",
          },
        }}
        name="api-refactor"
        facts={{ ...RESTING_FACTS, sandboxStoppable: false }}
        actions={ACTIONS}
      />,
    );

    expect(screen.getByTestId("sandbox-setup-line").textContent).toContain(
      "Resuming",
    );
  });
});

describe("SandboxProgressLine's queued state", () => {
  const NOW = Date.now();
  // Beyond STAGED_TAKING_LONGER_MS (90 s): the ordinary rule alone would
  // already be showing "taking longer" by this point.
  const PAST_THRESHOLD_STARTED_AT = NOW - 120_000;
  const NOT_STOPPABLE = { ...facts(false), sandboxStoppable: false };

  it("says Queued, with the retry time, while the vendor's quota wait is still ahead, even past the ordinary taking-longer threshold", () => {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={{
          ...created(),
          startedAt: PAST_THRESHOLD_STARTED_AT,
          rateLimit: { limited: true, retryAfterAt: NOW + 30_000 },
        }}
        name="api-refactor"
        facts={NOT_STOPPABLE}
        actions={ACTIONS}
      />,
    );

    const line = screen.getByTestId("sandbox-setup-line");
    expect(line.textContent).toContain("Queued");
    expect(line.textContent).toContain("Retrying at");
    expect(line.textContent).not.toContain(STARTING_TAKING_LONGER);
  });

  it.each([
    [
      "an expired quota wait",
      { limited: true, retryAfterAt: NOW - 5_000 } as const,
    ],
    ["no recorded quota wait", undefined],
  ])(
    "falls back to the ordinary elapsed rule for %s, taking longer past the threshold exactly as before",
    (_label, rateLimit) => {
      renderWithQueryClient(
        <SandboxSetupLine
          stage={{
            ...created(),
            startedAt: PAST_THRESHOLD_STARTED_AT,
            rateLimit,
          }}
          name="api-refactor"
          facts={NOT_STOPPABLE}
          actions={ACTIONS}
        />,
      );

      const line = screen.getByTestId("sandbox-setup-line");
      expect(line.textContent).not.toContain("Queued");
      expect(line.textContent).not.toContain("Retrying at");
      expect(line.textContent).toContain(STARTING_TAKING_LONGER);
    },
  );

  it("stays on the ordinary not-yet-taking-longer line for an expired quota wait before the elapsed threshold", () => {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={{
          ...created(),
          startedAt: NOW - 5_000,
          rateLimit: { limited: true, retryAfterAt: NOW - 2_000 },
        }}
        name="api-refactor"
        facts={NOT_STOPPABLE}
        actions={ACTIONS}
      />,
    );

    const line = screen.getByTestId("sandbox-setup-line");
    expect(line.textContent).not.toContain("Queued");
    expect(line.textContent).toContain(STARTING_SANDBOX);
  });

  it("stays Queued past the elapsed threshold, and expanding it by hand still offers Cancel and keep the draft and Choose another host", () => {
    const onCancel = vi.fn();
    const onChooseAnotherHost = vi.fn();
    renderWithQueryClient(
      <SandboxSetupLine
        stage={{
          ...created(),
          startedAt: PAST_THRESHOLD_STARTED_AT,
          rateLimit: { limited: true, retryAfterAt: NOW + 30_000 },
        }}
        name="api-refactor"
        facts={NOT_STOPPABLE}
        actions={{ ...ACTIONS, onCancel, onChooseAnotherHost }}
      />,
    );

    const line = screen.getByTestId("sandbox-setup-line");
    expect(line.textContent).toContain("Queued");
    expect(line.textContent).not.toContain(STARTING_TAKING_LONGER);

    fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));
    const detail = screen.getByTestId("sandbox-setup-line-detail");
    fireEvent.click(
      within(detail).getByRole("button", { name: CANCEL_AND_KEEP_THE_DRAFT }),
    );
    expect(onCancel).toHaveBeenCalledTimes(1);
    fireEvent.click(
      within(detail).getByRole("button", {
        name: ACTIONS.chooseAnotherHostLabel,
      }),
    );
    expect(onChooseAnotherHost).toHaveBeenCalledTimes(1);
  });
});

describe("SandboxProgressLine's queued retry label across a local midnight", () => {
  // A fixed instant, not `Date.now()`: the retry time must land on the NEXT
  // local day relative to it, which only a controlled clock can guarantee
  // regardless of when this suite happens to run.
  const FIXED_NOW = new Date(2026, 0, 15, 23, 0, 0).getTime();
  const NEXT_LOCAL_DAY_RETRY = new Date(2026, 0, 16, 0, 30, 0).getTime();
  const NOT_STOPPABLE = { ...facts(false), sandboxStoppable: false };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(FIXED_NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("includes the date, not only the time, when the recorded retry falls on a different local day", () => {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={{
          ...created(),
          startedAt: FIXED_NOW,
          rateLimit: { limited: true, retryAfterAt: NEXT_LOCAL_DAY_RETRY },
        }}
        name="api-refactor"
        facts={NOT_STOPPABLE}
        actions={ACTIONS}
      />,
    );

    const expectedLabel = `Retrying at ${formatMessageTimeWithSeconds(NEXT_LOCAL_DAY_RETRY, FIXED_NOW)}`;
    expect(screen.getByTestId("sandbox-setup-line").textContent).toContain(
      expectedLabel,
    );
  });
});

describe("SandboxSetupLine's Stop action", () => {
  it("stays available while the created sandbox's line is collapsed or expanded", () => {
    onStop.mockClear();
    renderWithQueryClient(
      <SandboxSetupLine
        stage={created()}
        name="api-refactor"
        facts={facts(false)}
        actions={ACTIONS}
      />,
    );

    const line = screen.getByTestId("sandbox-setup-line");
    expect(within(line).getByRole("button", { name: "Stop" })).toBeDefined();

    fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));

    expect(screen.getByTestId("sandbox-setup-line-detail")).toBeDefined();
    const stop = within(line).getByRole("button", { name: "Stop" });
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it("hides Stop in both line states when withdrawal is unavailable", () => {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={created()}
        name="api-refactor"
        facts={facts(false)}
        actions={ACTIONS}
        withdrawalAllowed={false}
      />,
    );

    expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
    fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));
    expect(screen.queryByTestId("sandbox-setup-stop")).toBeNull();
  });
});

describe("SandboxSetupLine when the settings did not apply", () => {
  const STEPS = { applied: ["Secrets"], notApplied: ["Providers"] };

  function mountSettings(sendTaken: boolean, actions: SandboxSetupLineActions) {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={{
          ...created(),
          sendTaken,
          failure: {
            kind: "settings",
            code: "SBX-0520",
            steps: STEPS,
          },
        }}
        name="api-refactor"
        facts={facts(false)}
        actions={actions}
      />,
    );
    return screen.getByTestId("sandbox-setup-line-detail");
  }

  it("shows the shared failure sentence and applied-step line", () => {
    const detail = mountSettings(false, ACTIONS);

    expect(
      within(screen.getByTestId("sandbox-setup-line-toggle")).getByText(
        "api-refactor is awake, but Personal's settings didn't apply",
      ),
    ).toBeTruthy();
    const lines = within(detail)
      .getAllByText(/./, { selector: "p" })
      .map((line) => line.textContent);
    expect(lines).not.toContain("You pay while it is awake.");
    expect(lines).toContain(sandboxSettingsStepsLine(STEPS));
    expect(detail.textContent).not.toMatch(
      /permission_denied|ANTHROPIC_API_KEY|envelope-delivery/,
    );
  });

  it("shows and copies the fallback settings reference inline", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const detail = mountSettings(false, ACTIONS);
    expect(
      screen.getByTestId("sandbox-setup-line-toggle").textContent,
    ).toContain("SBX-0520");
    expect(within(detail).queryByText("Support reference")).toBeNull();

    fireEvent.click(
      within(detail).getByRole("button", { name: "Copy support reference" }),
    );

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("SBX-0520 · sbx_made_1");
    });
  });

  it("says the message waits only when the send was taken", () => {
    const waiting = mountSettings(true, ACTIONS);
    expect(waiting.textContent).toContain(
      "Your message waits until they apply.",
    );
    cleanup();

    const idle = mountSettings(false, ACTIONS);
    expect(idle.textContent).not.toContain("waits until they apply");
  });

  it("shows all applicable remedies inline and dispatches each once", () => {
    const onRetryApplying = vi.fn();
    const onRepairSetup = vi.fn();
    const onOpenTerminal = vi.fn();
    const onStop = vi.fn();
    const onChooseAnotherHost = vi.fn();
    const onCancel = vi.fn();
    const detail = mountSettings(true, {
      ...ACTIONS,
      onRetryApplying,
      onRepairSetup,
      onOpenTerminal,
      onStop,
      onChooseAnotherHost,
      onCancel,
    });

    expect(buttonLabels(detail)).toEqual([
      "Retry applying",
      "Repair setup",
      "Open terminal",
      "Stop",
      "Use This computer",
      "Cancel the message",
      "Details",
      "Copy support reference",
    ]);
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
    for (const label of [
      "Retry applying",
      "Repair setup",
      "Open terminal",
      "Stop",
      "Use This computer",
      "Cancel the message",
      "Details",
    ]) {
      const button = within(detail).getByRole("button", { name: label });
      fireEvent.click(button);
    }

    expect(onRetryApplying).toHaveBeenCalledOnce();
    expect(onRepairSetup).toHaveBeenCalledOnce();
    expect(onOpenTerminal).toHaveBeenCalledOnce();
    expect(onStop).toHaveBeenCalledOnce();
    expect(onChooseAnotherHost).toHaveBeenCalledOnce();
    expect(onCancel).toHaveBeenCalledOnce();
    expect(useSandboxPageRequestStore.getState().request).toEqual({
      sandboxId: "sbx_made_1",
      created: null,
      returnTo: null,
    });
  });

  it("keeps Stop reachable once whether the person collapses the failure or leaves it expanded", () => {
    const onStopHere = vi.fn();
    const detail = mountSettings(true, { ...ACTIONS, onStop: onStopHere });

    expect(screen.getAllByRole("button", { name: "Stop" })).toHaveLength(1);
    expect(within(detail).getByRole("button", { name: "Stop" })).toBeTruthy();
    fireEvent.click(screen.getByTestId("sandbox-setup-stop"));
    expect(onStopHere).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("sandbox-setup-line-toggle"));

    expect(screen.queryByTestId("sandbox-setup-line-detail")).toBeNull();
    const stop = screen.getByTestId("sandbox-setup-stop");
    expect(stop.hasAttribute("disabled")).toBe(false);
    fireEvent.click(stop);
    expect(onStopHere).toHaveBeenCalledTimes(2);
  });

  it("hides Retry applying when the host offers no combined retry", () => {
    const detail = mountSettings(true, { ...ACTIONS, onRetryApplying: null });

    expect(
      within(detail).queryByTestId("sandbox-setup-retry-applying"),
    ).toBeNull();
    expect(screen.getByTestId("sandbox-setup-stop")).toBeTruthy();
  });

  it("offers Repair setup instead of Retry applying when only the older repair is available", () => {
    const onRepairSetup = vi.fn();
    const detail = mountSettings(true, {
      ...ACTIONS,
      onRetryApplying: null,
      onRepairSetup,
    });

    fireEvent.click(screen.getByTestId("sandbox-setup-repair-setup"));

    expect(onRepairSetup).toHaveBeenCalledTimes(1);
    expect(
      within(detail).queryByTestId("sandbox-setup-retry-applying"),
    ).toBeNull();
  });

  it("disables Retry applying while a retry is pending", () => {
    const onRetryApplying = vi.fn();
    const onRepairSetup = vi.fn();
    const detail = mountSettings(true, {
      ...ACTIONS,
      onRetryApplying,
      onRepairSetup,
      applyingPending: true,
      repairSetupPending: true,
    });

    const retry = within(detail).getByTestId("sandbox-setup-retry-applying");
    expect(retry.hasAttribute("disabled")).toBe(true);
    const repair = screen.getByTestId("sandbox-setup-repair-setup");
    expect(repair.hasAttribute("disabled")).toBe(true);
    fireEvent.click(repair);
    fireEvent.click(retry);
    expect(onRepairSetup).not.toHaveBeenCalled();
    expect(onRetryApplying).not.toHaveBeenCalled();
    const stop = within(detail).getByRole("button", { name: "Stop" });
    expect(stop.hasAttribute("disabled")).toBe(false);
    fireEvent.click(stop);
    expect(onStop).toHaveBeenCalledOnce();
  });
});

describe("SandboxSetupLine for a person with no computer", () => {
  beforeEach(() => {
    computers.noOwn = true;
  });

  it("offers their own computer at a refusal for credits", () => {
    const line = mountRefusal(
      { kind: "personal" },
      { kind: "credits", shortfallMc: 120 },
      false,
      ACTIONS,
    );

    fireEvent.click(
      within(line).getByRole("button", { name: "Use your own computer, free" }),
    );

    expect(computers.connect).toHaveBeenCalledTimes(1);
    expect(ACTIONS.onChooseAnotherHost).not.toHaveBeenCalled();
  });

  it("keeps the usual words at any other failure", () => {
    renderWithQueryClient(
      <SandboxSetupLine
        stage={refused(
          { kind: "personal" },
          { kind: "failed", code: "create", step: "creating" },
        )}
        name="api-refactor"
        harnessId="traycer"
        facts={facts(false)}
        actions={ACTIONS}
      />,
    );

    expect(
      screen.getByRole("button", { name: "Use This computer" }),
    ).toBeDefined();
    expect(
      screen.queryByRole("button", { name: "Use your own computer, free" }),
    ).toBeNull();
  });
});
