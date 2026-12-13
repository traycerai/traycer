import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  SandboxControlFailure,
  SandboxHandoffFetchResult,
  SandboxHandoffRequest,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type {
  SandboxHandoffKind,
  SandboxHandoffOffer,
  SandboxHandoffPhase,
  SandboxHandoffStatus,
} from "@traycer/protocol/host/sandbox-handoff";
import { SandboxHandoffDialog } from "@/components/hosts/sandbox-handoff-dialog";
import { SandboxRowActions } from "@/components/settings/panels/sandbox-row-actions";
import { refusal } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";

const OPERATION_KEY = "01JF5Z8Q3W4X5Y6Z7A8B9C0D1E";
const BINDING_HASH = "b".repeat(64);
const PERSONAL_ENV = "env_personal";
const ACME_ENV = "env_acme";
const BETA_ENV = "env_beta";
const NOW = 1_791_000_000_000;

/** The runner is the network boundary: every handoff step the dialog sends lands here. */
const runner = vi.hoisted(() => ({
  runSandboxHandoff:
    vi.fn<
      (request: SandboxHandoffRequest) => Promise<SandboxHandoffFetchResult>
    >(),
}));

const teams: readonly SandboxPageConfiguration[] = [
  { kind: "personal" },
  { kind: "team", teamId: "t1", teamName: "Acme", environmentId: ACME_ENV },
  { kind: "team", teamId: "t2", teamName: "Beta", environmentId: BETA_ENV },
];

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({
    auth: runner,
    directory: { refresh: vi.fn() },
  }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({
      configurations: teams,
      teamEnvironmentIds: new Set([ACME_ENV, BETA_ENV]),
      complete: true,
      personalEnvironmentId: PERSONAL_ENV,
    }),
  }),
);
// The row's other controls are not under test: their mutations and the
// router are the boundaries the row reaches before it renders.
vi.mock("@/hooks/sandboxes/use-sandbox-verb-mutation", () => ({
  useSandboxVerb: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-destroy-mutation", () => ({
  useSandboxDestroy: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-patch-mutation", () => ({
  useSandboxPatch: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-repair-guest-configuration-mutation",
  () => ({
    useSandboxRepairGuestConfigurationOnHost: () => ({
      mutate: vi.fn(),
      isPending: false,
    }),
    useSandboxRepairGuestSetupOnHost: () => ({
      mutate: vi.fn(),
      isPending: false,
    }),
    useSandboxRetryApplyingSupported: () => false,
    useSandboxGuestSetupRepairSupported: () => false,
    useSandboxSettingsOperation: () => null,
  }),
);
vi.mock("@/components/hosts/sandbox-confirm-dialogs", () => ({
  SandboxDestroyDialog: () => null,
  SandboxIdleSettingsDialog: () => null,
  SandboxKeepDialog: () => null,
  SandboxRenameDialog: () => null,
  SandboxStopDialog: () => null,
  SandboxSuspendDialog: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxList: () => ({ data: undefined }),
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-composer",
  useDerivedEffectiveHostId: () => "host-composer",
}));
vi.mock("@/hooks/host/use-composer-surface-host-pin", () => ({
  useComposerSurfaceHostKey: () => "composer:window-test",
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://example.test" }),
  useRunnerHostOrNull: () => ({ signInUrl: "https://example.test" }),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ close: vi.fn() }),
}));

/** What the server holds for the one operation these tests drive. */
interface ServerOperation {
  kind: SandboxHandoffKind;
  phase: SandboxHandoffPhase;
  destinationMode: SandboxHandoffStatus["destinationMode"];
  approvals: { source: boolean; destination: boolean };
  failure: SandboxHandoffStatus["failure"];
  quote: SandboxHandoffStatus["quote"];
}

let operation: ServerOperation;
/** A scripted refusal for one accept side, as the server answers a person who lacks that seat. */
let refuseAccept: {
  side: "source" | "destination";
  failure: SandboxControlFailure;
} | null;

function statusOf(): SandboxHandoffStatus {
  return {
    operationKey: OPERATION_KEY,
    kind: operation.kind,
    phase: operation.phase,
    allocationId: "alloc_1",
    revision: 3,
    bindingHash: BINDING_HASH,
    quote: operation.quote,
    expiresAt: NOW + 600_000,
    destinationMode: operation.destinationMode,
    approvals: operation.approvals,
    sourceSandboxId: "sbx_1",
    destinationSandboxId: null,
    failure: operation.failure,
    updatedAt: NOW,
  };
}

function answer(accepted: boolean): SandboxHandoffFetchResult {
  return { kind: "ok", status: statusOf(), accepted };
}

/** The server in the fake runner: it changes the operation and answers each verb as the routes do. */
function serve(
  request: SandboxHandoffRequest,
): Promise<SandboxHandoffFetchResult> {
  switch (request.verb) {
    case "plan":
      operation.kind = request.body.kind;
      operation.destinationMode = request.body.destination.mode;
      return Promise.resolve(answer(false));
    case "accept":
      if (refuseAccept !== null && refuseAccept.side === request.body.side) {
        return Promise.resolve(refuseAccept.failure);
      }
      operation.approvals = {
        ...operation.approvals,
        [request.body.side]: true,
      };
      return Promise.resolve(answer(false));
    case "execute":
      operation.phase = "accepted";
      return Promise.resolve(answer(true));
    case "cancel":
      operation.phase = "rolled-back";
      return Promise.resolve(answer(false));
    case "status":
      return Promise.resolve(answer(false));
  }
}

function stepsSent(): readonly string[] {
  return runner.runSandboxHandoff.mock.calls
    .map(([request]) =>
      request.verb === "accept" ? `accept:${request.body.side}` : request.verb,
    )
    .filter((step) => step !== "status");
}

function requestsOf(
  verb: SandboxHandoffRequest["verb"],
): SandboxHandoffRequest[] {
  return runner.runSandboxHandoff.mock.calls
    .map(([request]) => request)
    .filter((request) => request.verb === verb);
}

const MINTED_KEY =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The plans sent, each request key checked as minted and set to one stand-in. */
function plansSent(): SandboxHandoffRequest[] {
  return requestsOf("plan").map((request) => {
    if (request.verb !== "plan") return request;
    expect(request.body.requestKey).toMatch(MINTED_KEY);
    return { ...request, body: { ...request.body, requestKey: "minted" } };
  });
}

beforeEach(() => {
  operation = {
    kind: "give",
    phase: "planned",
    destinationMode: "fresh",
    approvals: { source: false, destination: false },
    failure: null,
    quote: {
      sourceRetainedMcPerHour: 2,
      destinationStartAwakeMcPerHour: 120,
      destinationCeilingAwakeMcPerHour: 120,
      retentionDays: 7,
    },
  };
  refuseAccept = null;
  runner.runSandboxHandoff.mockReset();
  runner.runSandboxHandoff.mockImplementation(serve);
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "u1", username: "ada" },
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

function renderIn(element: ReactElement): void {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      {element}
    </QueryClientProvider>,
  );
}

function renderDialog(
  sandbox: SandboxSummary,
  kind: SandboxHandoffKind,
  side: "source" | "destination",
): void {
  renderIn(
    <SandboxHandoffDialog
      sandbox={sandbox}
      kind={kind}
      side={side}
      open
      onOpenChange={vi.fn()}
    />,
  );
}

const GIVE_OFFER: SandboxHandoffOffer = {
  allocationId: "alloc_1",
  revision: 3,
  tenure: "active",
  retainedUntil: null,
  offer: "give",
  returnTo: null,
  pendingOperationKey: null,
};

/** A personal row never given: no allocation yet, so it is its own card at revision 0. */
const PERSONAL_ROW = sandboxSummaryFixture({
  environmentId: PERSONAL_ENV,
  handoff: { ...GIVE_OFFER, allocationId: null, revision: 0 },
});

const TEAM_ROW = sandboxSummaryFixture({
  environmentId: ACME_ENV,
  createdBy: { userId: "u2", displayName: "Ada" },
  handoff: { ...GIVE_OFFER, offer: "return", returnTo: { displayName: "Ada" } },
});

describe("<SandboxHandoffDialog /> Give", () => {
  it("plans the picked team, shows the quote, then accepts both sides and executes in order", async () => {
    renderDialog(PERSONAL_ROW, "give", "source");

    await userEvent.click(screen.getByTestId("sandbox-handoff-team"));
    await userEvent.click(await screen.findByRole("option", { name: "Acme" }));
    await userEvent.click(screen.getByTestId("sandbox-handoff-review"));

    expect(
      await screen.findByText(
        "New use, paid by Acme: $0.12 an hour while awake.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Private copy left behind, paid by you: under $0.01 an hour for 7 days.",
      ),
    ).toBeTruthy();

    await userEvent.click(screen.getByTestId("sandbox-handoff-accept"));
    expect(await screen.findByText("Moving build-box to Acme…")).toBeTruthy();

    expect(stepsSent()).toEqual([
      "plan",
      "accept:source",
      "accept:destination",
      "execute",
    ]);
    expect(plansSent()).toStrictEqual([
      {
        verb: "plan",
        sandboxId: "sbx_1",
        body: {
          kind: "give",
          destinationEnvironmentId: ACME_ENV,
          destination: { mode: "fresh" },
          retentionDays: 7,
          requestKey: "minted",
        },
      },
    ]);
    expect(requestsOf("execute")).toEqual([
      {
        verb: "execute",
        operationKey: OPERATION_KEY,
        body: { expectedRevision: 3, bindingHash: BINDING_HASH },
      },
    ]);
  });

  it("waits for the other party and shows the approval code when the destination refuses the seat, without executing", async () => {
    refuseAccept = {
      side: "destination",
      failure: {
        ...refusal(403, "handoff_refused"),
        reason: "seat-required",
      },
    };
    renderDialog(PERSONAL_ROW, "give", "source");

    await userEvent.click(screen.getByTestId("sandbox-handoff-team"));
    await userEvent.click(await screen.findByRole("option", { name: "Beta" }));
    await userEvent.click(screen.getByTestId("sandbox-handoff-review"));
    await userEvent.click(await screen.findByTestId("sandbox-handoff-accept"));

    const share = await screen.findByTestId("sandbox-handoff-share");
    expect(share.textContent).toContain(OPERATION_KEY);
    expect(stepsSent()).toEqual([
      "plan",
      "accept:source",
      "accept:destination",
    ]);
    expect(requestsOf("execute")).toEqual([]);
  });
});

describe("<SandboxHandoffDialog /> cancel", () => {
  it("cancels a planned move with only the revision it read", async () => {
    renderDialog(PERSONAL_ROW, "give", "source");

    await userEvent.click(screen.getByTestId("sandbox-handoff-team"));
    await userEvent.click(await screen.findByRole("option", { name: "Acme" }));
    await userEvent.click(screen.getByTestId("sandbox-handoff-review"));
    await userEvent.click(await screen.findByTestId("sandbox-handoff-cancel"));
    expect(
      await screen.findByText("build-box didn't move and is back as it was."),
    ).toBeTruthy();

    expect(requestsOf("cancel")).toStrictEqual([
      {
        verb: "cancel",
        operationKey: OPERATION_KEY,
        body: { expectedRevision: 3 },
      },
    ]);
  });
});

describe("<SandboxHandoffDialog /> Return", () => {
  it("plans with no destination environment and reopens the giver's private copy by default", async () => {
    renderDialog(TEAM_ROW, "return", "source");

    await userEvent.click(screen.getByTestId("sandbox-handoff-review"));
    await screen.findByTestId("sandbox-handoff-progress");

    expect(
      screen.getByText(/who gets their own private copy back\./),
    ).toBeTruthy();
    const [plan] = plansSent();
    expect(plan).toStrictEqual({
      verb: "plan",
      sandboxId: "sbx_1",
      body: {
        kind: "return",
        destination: { mode: "reopen-retained" },
        retentionDays: 7,
        requestKey: "minted",
      },
    });
  });

  it("plans a clean workspace when the person chooses one", async () => {
    renderDialog(TEAM_ROW, "return", "source");

    await userEvent.click(screen.getByTestId("sandbox-handoff-mode"));
    await userEvent.click(
      await screen.findByRole("option", { name: "A clean workspace" }),
    );
    await userEvent.click(screen.getByTestId("sandbox-handoff-review"));
    await screen.findByTestId("sandbox-handoff-progress");

    const [plan] = plansSent();
    expect(plan).toMatchObject({
      body: { kind: "return", destination: { mode: "fresh" } },
    });
  });
});

describe("<SandboxHandoffDialog /> a move under way", () => {
  it("opens on a rolled-back move and says why it did not move", async () => {
    operation.phase = "rolled-back";
    operation.failure = { code: "stop-failed", at: NOW };
    renderDialog(
      sandboxSummaryFixture({
        environmentId: PERSONAL_ENV,
        handoff: { ...GIVE_OFFER, pendingOperationKey: OPERATION_KEY },
      }),
      "give",
      "source",
    );

    expect(
      await screen.findByText("build-box didn't move and is back as it was."),
    ).toBeTruthy();
    expect(
      screen.getByText("The sandbox couldn't be stopped, so it didn't move."),
    ).toBeTruthy();
    expect(stepsSent()).toEqual([]);
  });
});

describe("<SandboxRowActions /> Give and Return", () => {
  const rowProps = {
    configuration: { kind: "personal" } as const,
    credits: { kind: "personal" } as const,
    unreachable: false,
    frozenOffersAddCredits: false,
    settingsFailed: false,
  };

  it.each([
    {
      name: "no handoff",
      summary: sandboxSummaryFixture({ environmentId: PERSONAL_ENV }),
    },
    {
      name: "a handoff with no offer",
      summary: sandboxSummaryFixture({
        environmentId: PERSONAL_ENV,
        handoff: { ...GIVE_OFFER, offer: null },
      }),
    },
  ])("shows no Give or Return button for a row with $name", ({ summary }) => {
    renderIn(<SandboxRowActions summary={summary} {...rowProps} />);

    expect(screen.queryByTestId("sandbox-row-handoff")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Give to a team/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^Return/ })).toBeNull();
  });

  it("shows Give to a team… for an offer of give", () => {
    renderIn(<SandboxRowActions summary={PERSONAL_ROW} {...rowProps} />);

    expect(
      screen.getByRole("button", { name: "Give to a team…" }),
    ).toBeTruthy();
  });

  it("shows Return… for an offer of return", () => {
    renderIn(<SandboxRowActions summary={TEAM_ROW} {...rowProps} />);

    expect(screen.getByRole("button", { name: "Return…" })).toBeTruthy();
  });
});
