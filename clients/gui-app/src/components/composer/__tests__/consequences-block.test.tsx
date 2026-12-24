import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { ConsequencesBlock } from "@/components/composer/consequences-block";
import { renderWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import { SandboxBillingRuntime } from "@/hooks/sandboxes/__tests__/sandbox-billing-runtime-fixture";
import {
  consequencesShownSubject,
  type ConsequencesInput,
} from "@/lib/sandboxes/sandbox-stage-model";
import { CONSEQUENCES_WORDING_VERSION } from "@/lib/sandboxes/sandbox-strings";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  consequencesShown,
  consequencesShownKey,
  useTeamHostDisclosureSeenStore,
} from "@/stores/hosts/team-host-disclosure-seen-store";
import { pressSeenOffer } from "@/components/sandboxes/__tests__/press-priced";

const WINDOWS_SANDBOX_LIMITATION =
  "Windows sandboxes have no desktop or Computer Use.";

const mocks = vi.hoisted(() => ({
  openLink: vi.fn<(url: string, kind: string) => void>(),
}));

vi.mock("@/hooks/sandboxes/use-configuration-billing-url", () => ({
  useConfigurationBillingUrl: () => "https://billing.test/acme",
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => (url: string, kind: string) => {
    mocks.openLink(url, kind);
    return Promise.resolve();
  },
}));

const VIEWER = "user-me";
const ACME = { kind: "team", teamId: "team-acme", teamName: "Acme" } as const;

function input(overrides: Partial<ConsequencesInput>): ConsequencesInput {
  return {
    configuration: ACME,
    price: {
      awakeMcPerHour: 120,
      suspendedMcPerHour: 4,
      stoppedMcPerHour: 2,
      exact: true,
      offer: null,
    },
    needsCredits: false,
    billingStarted: false,
    audience: "shared",
    reachHost: null,
    unmovedComputer: null,
    ...overrides,
  };
}

function block(value: ConsequencesInput) {
  return (
    <ConsequencesBlock
      input={value}
      onMoveFirst={null}
      onOpenTerminalInstead={null}
      chooseAnotherHostLabel="Use This computer"
    />
  );
}

function subjectOf(value: ConsequencesInput): string {
  return consequencesShownSubject(
    value.configuration,
    value.audience,
    CONSEQUENCES_WORDING_VERSION,
  );
}

beforeEach(() => {
  localStorage.clear();
  useTeamHostDisclosureSeenStore.setState({ seen: {} });
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "me" },
  });
  mocks.openLink.mockClear();
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

describe("<ConsequencesBlock />", () => {
  it("renders every clause in full the first time and records it as shown", () => {
    const value = input({ reachHost: "Build box" });
    renderWithQueryClient(block(value));

    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "$0.12 an hour while awake · uses Acme's credits",
    );
    for (const kind of ["audience", "reach", "team", "resting-storage"]) {
      expect(screen.getByTestId(`consequences-clause-${kind}`)).toBeDefined();
    }
    expect(screen.queryByTestId("consequences-what-this-means")).toBeNull();
    expect(screen.queryByTestId("consequences-show-less")).toBeNull();
    expect(
      consequencesShown(
        useTeamHostDisclosureSeenStore.getState().seen,
        VIEWER,
        subjectOf(value),
      ),
    ).toBe(true);
  });

  it("collapses an unchanged repeat to the price and What this means, which expands", () => {
    const value = input({});
    const first = renderWithQueryClient(block(value));
    first.unmount();

    renderWithQueryClient(block(value));

    expect(screen.getByTestId("consequences-price")).toBeDefined();
    expect(screen.queryByTestId("consequences-clause-team")).toBeNull();
    fireEvent.click(screen.getByTestId("consequences-what-this-means"));
    expect(screen.getByTestId("consequences-clause-team")).toBeDefined();
    expect(screen.queryByTestId("consequences-what-this-means")).toBeNull();

    fireEvent.click(screen.getByTestId("consequences-show-less"));
    expect(screen.queryByTestId("consequences-clause-team")).toBeNull();
  });

  it("keeps team price and payer once in the summary, then shows rate, use, payer, access and storage once in full", () => {
    const value = input({});
    const first = renderWithQueryClient(block(value));
    first.unmount();

    renderWithQueryClient(block(value));
    const summaryPrice = screen.getByTestId("consequences-price").textContent;
    expect(summaryPrice).toBe(
      "$0.12 an hour while awake · uses Acme's credits",
    );
    const summaryText = screen.getByTestId("consequences-block").textContent;
    expect(summaryText.match(/\$0\.12 an hour/g)).toHaveLength(1);
    expect(summaryText.match(/Acme's credits/g)).toHaveLength(1);
    expect(summaryText).not.toContain("your Acme");

    fireEvent.click(screen.getByTestId("consequences-what-this-means"));
    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "$0.12 an hour while awake · uses Acme's credits",
    );
    const fullText = screen.getByTestId("consequences-block").textContent;
    const team = screen.getByTestId("consequences-clause-team").textContent;
    expect(team).toBe(
      "Everyone in Acme can use it; another member's agent can read what yours can.",
    );
    expect(team).not.toMatch(/pay|credit|Paid/);
    expect(fullText.match(/\$0\.12 an hour/g)).toHaveLength(1);
    expect(fullText.match(/Everyone in Acme can use it/g)).toHaveLength(1);
    expect(fullText).not.toContain("pay from your team credits");
    expect(fullText.match(/another member's agent can read/g)).toHaveLength(1);
    const storage = screen.getByTestId(
      "consequences-clause-resting-storage",
    ).textContent;
    expect(storage).toBe(
      "Storage while it's suspended or stopped, on the same credits.",
    );
    expect(
      fullText.match(/Storage while it's suspended or stopped/g),
    ).toHaveLength(1);
  });

  it("keeps the Personal rate and payer once in both full and summary copy", () => {
    const value = input({
      configuration: { kind: "personal" },
      audience: "shared",
    });
    const full = renderWithQueryClient(block(value));

    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "$0.12 an hour while awake · uses your credits",
    );
    const fullText = screen.getByTestId("consequences-block").textContent;
    expect(fullText.match(/\$0\.12 an hour/g)).toHaveLength(1);
    expect(fullText.match(/uses your credits/g)).toHaveLength(1);
    full.unmount();
    renderWithQueryClient(block(value));
    const summaryPrice = screen.getByTestId("consequences-price").textContent;
    expect(summaryPrice).toBe("$0.12 an hour while awake · uses your credits");
    const summaryText = screen.getByTestId("consequences-block").textContent;
    expect(summaryText.match(/\$0\.12 an hour/g)).toHaveLength(1);
    expect(summaryText.match(/uses your credits/g)).toHaveLength(1);
  });

  it("states what a setup is charged for in full on the first render and on a collapsed repeat, beside the price rather than instead of it", () => {
    const value = input({});
    const expected =
      "Running the sandbox is charged separately from build work. Build work is charged once, even if the build fails. Keeping the result is charged as storage for as long as you keep it.";
    const first = renderWithQueryClient(block(value));
    expect(screen.getByTestId("consequences-setup-charges").textContent).toBe(
      expected,
    );
    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "$0.12 an hour while awake · uses Acme's credits",
    );
    first.unmount();

    renderWithQueryClient(block(value));
    expect(screen.getByTestId("consequences-what-this-means")).toBeDefined();
    expect(screen.queryByTestId("consequences-clause-team")).toBeNull();
    expect(screen.getByTestId("consequences-setup-charges").textContent).toBe(
      expected,
    );
    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "$0.12 an hour while awake · uses Acme's credits",
    );
  });

  it("keeps the Windows limitation in view on a collapsed repeat, and says nothing of it for Linux", () => {
    const windows = input({ os: "windows" });
    const first = renderWithQueryClient(block(windows));
    expect(screen.getByText(WINDOWS_SANDBOX_LIMITATION)).toBeDefined();
    first.unmount();

    const collapsed = renderWithQueryClient(block(windows));
    expect(screen.queryByTestId("consequences-clause-team")).toBeNull();
    expect(screen.getByTestId("consequences-what-this-means")).toBeDefined();
    expect(screen.getByText(WINDOWS_SANDBOX_LIMITATION)).toBeDefined();
    collapsed.unmount();

    renderWithQueryClient(block(input({ os: "linux" })));
    expect(screen.queryByText(WINDOWS_SANDBOX_LIMITATION)).toBeNull();
    cleanup();

    renderWithQueryClient(block(input({})));
    expect(screen.queryByText(WINDOWS_SANDBOX_LIMITATION)).toBeNull();
  });

  it("renders in full again for a different audience", () => {
    renderWithQueryClient(block(input({ audience: "private" }))).unmount();
    expect(
      consequencesShown(
        useTeamHostDisclosureSeenStore.getState().seen,
        VIEWER,
        subjectOf(input({ audience: "shared" })),
      ),
    ).toBe(false);

    renderWithQueryClient(block(input({ audience: "shared" })));

    expect(screen.getByTestId("consequences-clause-audience")).toBeDefined();
    expect(screen.getByTestId("consequences-clause-team")).toBeDefined();
  });

  it("renders in full again for a different configuration", () => {
    renderWithQueryClient(block(input({}))).unmount();

    const globex = input({
      configuration: {
        kind: "team",
        teamId: "team-globex",
        teamName: "Globex",
      },
    });
    expect(
      consequencesShown(
        useTeamHostDisclosureSeenStore.getState().seen,
        VIEWER,
        subjectOf(globex),
      ),
    ).toBe(false);

    renderWithQueryClient(block(globex));

    expect(screen.getByTestId("consequences-clause-team").textContent).toBe(
      "Everyone in Globex can use it; another member's agent can read what yours can.",
    );
    expect(
      consequencesShown(
        useTeamHostDisclosureSeenStore.getState().seen,
        VIEWER,
        subjectOf(globex),
      ),
    ).toBe(true);
  });

  it("renders in full and collapses nothing for a signed-out viewer, recording nothing", () => {
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    renderWithQueryClient(block(input({}))).unmount();

    renderWithQueryClient(block(input({})));

    expect(screen.getByTestId("consequences-clause-team")).toBeDefined();
    expect(useTeamHostDisclosureSeenStore.getState().seen).toEqual({});
  });

  it("is the price alone, with no What this means, when nothing else applies", () => {
    renderWithQueryClient(
      block(
        input({ configuration: { kind: "personal" }, audience: "private" }),
      ),
    );

    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "$0.12 an hour while awake · uses your credits",
    );
    expect(screen.queryByTestId("consequences-what-this-means")).toBeNull();
  });

  it("at a short balance names the team's credits and offers a reader not known to be its Admin no top-up", () => {
    renderWithQueryClient(
      block(input({ needsCredits: true, shortfallMc: 120 })),
    );

    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "Acme's credits are short $0.12. $0.12 more starts this sandbox for an hour.",
    );
    expect(
      within(screen.getByTestId("consequences-block")).queryByRole("button", {
        name: "Add credits ↗",
      }),
    ).toBeNull();
  });

  it("at a short balance links the team's billing page for the team's Admin", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <SandboxBillingRuntime
        answer={{ kind: "ready", role: "admin" }}
        hostId="billing-host"
        environmentId="env-acme"
        queryClient={queryClient}
        onBinding={(binding) => {
          vi.spyOn(binding.auth, "getTeamEnvironment").mockResolvedValue({
            kind: "ok",
            environmentId: "env-acme",
          });
        }}
        onEnvironmentListRead={null}
      >
        {block(input({ needsCredits: true, shortfallMc: 120 }))}
      </SandboxBillingRuntime>,
    );

    const link = await screen.findByRole("button", { name: "Add credits ↗" });
    fireEvent.click(link);
    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://billing.test/acme",
      "account",
    );
  });

  it("at a short balance on Personal asks for credits, without a team's name", () => {
    renderWithQueryClient(
      block(
        input({
          configuration: { kind: "personal" },
          audience: "private",
          needsCredits: true,
          shortfallMc: 120,
        }),
      ),
    );

    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "Not enough credits. $0.12 more starts this sandbox for an hour.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Add credits ↗" }));
    expect(mocks.openLink).toHaveBeenCalledWith(
      "https://billing.test/acme",
      "account",
    );
  });

  it("offers another host instead of a terminal at a short allowance", () => {
    const choose = vi.fn<() => void>();
    renderWithQueryClient(
      <ConsequencesBlock
        input={input({ needsCredits: true, shortfallMc: 210 })}
        onMoveFirst={null}
        onOpenTerminalInstead={vi.fn()}
        chooseAnotherHostLabel="Use This computer"
        onChooseAnotherHost={choose}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Use This computer" }));
    expect(choose).toHaveBeenCalledOnce();
    expect(
      screen.queryByRole("button", { name: "Open terminal instead" }),
    ).toBeNull();
  });

  it("opens no terminal on the first press where the price isn't known", () => {
    const open = vi.fn<() => void>();
    renderWithQueryClient(
      <ConsequencesBlock
        input={input({ price: null })}
        onMoveFirst={null}
        onOpenTerminalInstead={open}
        chooseAnotherHostLabel="Use This computer"
      />,
    );
    const terminal = () =>
      screen.getByRole("button", { name: "Open terminal instead" });

    fireEvent.click(terminal());

    expect(open).not.toHaveBeenCalled();
    expect(screen.getByTestId("sandbox-wake-offer").textContent).toContain(
      "Nothing has started. Press again to start it anyway.",
    );

    pressSeenOffer(terminal);

    expect(open).toHaveBeenCalledOnce();
  });

  it("names the team's credits and known hourly rate before a task wakes a team sandbox", () => {
    renderWithQueryClient(block(input({ wakingName: "e2e-sbx-t1" })));
    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "Waking e2e-sbx-t1 uses Acme's credits. $0.12 an hour while awake.",
    );
  });

  it("does not invent a price when waking an unpriced existing team sandbox", () => {
    renderWithQueryClient(
      block(input({ wakingName: "e2e-sbx-t1", price: null })),
    );
    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "Waking e2e-sbx-t1 uses Acme's credits. Billed by the hour while awake.",
    );
  });

  it("formats an existing team wake offer range with a lower-bound prefix", () => {
    renderWithQueryClient(
      block(
        input({
          wakingName: "e2e-sbx-t1",
          price: {
            awakeMcPerHour: 140,
            suspendedMcPerHour: 4,
            stoppedMcPerHour: 2,
            exact: false,
            offer: { startAwakeMc: 140, ceilingAwakeMc: 1440 },
          },
        }),
      ),
    );
    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "Waking e2e-sbx-t1 uses Acme's credits. from $0.14–$1.44 an hour while awake.",
    );
  });

  it("keeps the shortfall message alongside the available rate when waking a short-balance team sandbox", () => {
    renderWithQueryClient(
      block(
        input({
          wakingName: "e2e-sbx-t1",
          needsCredits: true,
          shortfallMc: 120,
        }),
      ),
    );
    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "Acme's credits are short $0.12. $0.12 more starts this sandbox for an hour. $0.12 an hour while awake.",
    );
  });

  it("does not offer Add credits at a covered balance", () => {
    renderWithQueryClient(block(input({})));
    expect(screen.queryByTestId("consequences-add-credits")).toBeNull();
  });

  it("prefixes `from ` for a price that is only a lower bound", () => {
    renderWithQueryClient(
      block(
        input({
          price: {
            awakeMcPerHour: 120,
            suspendedMcPerHour: 4,
            stoppedMcPerHour: 2,
            exact: false,
            offer: null,
          },
        }),
      ),
    );
    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "from $0.12 an hour while awake · uses Acme's credits",
    );
  });

  it("stays expanded when a seen receipt was recorded at wording version 3", () => {
    const value = input({});
    const older = consequencesShownSubject(
      value.configuration,
      value.audience,
      3,
    );
    useTeamHostDisclosureSeenStore
      .getState()
      .markSeen(VIEWER, consequencesShownKey(older));

    renderWithQueryClient(block(value));

    expect(screen.getByTestId("consequences-clause-team").textContent).toBe(
      "Everyone in Acme can use it; another member's agent can read what yours can.",
    );
    expect(screen.queryByTestId("consequences-what-this-means")).toBeNull();
    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "$0.12 an hour while awake · uses Acme's credits",
    );
  });

  it("shows the hourly rate with its funding context once billing has started", () => {
    renderWithQueryClient(
      block(
        input({
          needsCredits: true,
          billingStarted: true,
          shortfallMc: 120,
        }),
      ),
    );

    expect(screen.getByTestId("consequences-price").textContent).toBe(
      "$0.12 an hour while awake · uses Acme's credits",
    );
    expect(
      screen.queryByText(
        /allowance is short|credits are short|Not enough credits/,
      ),
    ).toBeNull();
  });

  it("offers Move them first beside the move clause only when the surface can move them", () => {
    const onMoveFirst = vi.fn<() => void>();
    const withMove = input({
      configuration: { kind: "personal" },
      audience: "private",
      unmovedComputer: "MacBook",
    });
    renderWithQueryClient(
      <ConsequencesBlock
        input={withMove}
        onMoveFirst={onMoveFirst}
        onOpenTerminalInstead={null}
        chooseAnotherHostLabel="Use This computer"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Move them first" }));
    expect(onMoveFirst).toHaveBeenCalledTimes(1);
    cleanup();
    useTeamHostDisclosureSeenStore.setState({ seen: {} });

    renderWithQueryClient(block(withMove));
    expect(
      screen.getByTestId("consequences-clause-move").textContent,
    ).toContain("MacBook");
    expect(
      screen.queryByRole("button", { name: "Move them first" }),
    ).toBeNull();
  });
});
