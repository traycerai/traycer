import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SandboxCostsFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { SandboxCardOffer } from "@/lib/sandboxes/sandbox-status-row";
import { leaveFailedSandboxOperation } from "@/hooks/sandboxes/__tests__/sandbox-operation-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { LiveSandboxStatusRow } from "@/components/sandboxes/live-sandbox-status-row";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { systemTabModalApiFixture } from "@/stores/tabs/__tests__/system-tab-modal-api-fixture";

import type { IAppStorefrontHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
  SAYS_OF_BUYING,
} from "../../../../__tests__/buying-cases";

const fake = vi.hoisted(() => ({
  getSandboxCosts: vi.fn<() => Promise<SandboxCostsFetchResult>>(),
  runSandboxVerb: vi.fn(),
  destroySandbox: vi.fn(),
}));
const shell = vi.hoisted(() => ({
  appStorefront: null as IAppStorefrontHost | null,
  configuration: null as { readonly kind: "personal" } | null,
}));
/** An offer table that gives a pod Stop and Destroy, which today's does not. */
const offer = vi.hoisted(() => ({
  override: null as SandboxCardOffer | null,
}));
vi.mock("@/lib/sandboxes/sandbox-status-row", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/lib/sandboxes/sandbox-status-row")>();
  return {
    ...original,
    sandboxCardOffer: (
      summary: SandboxSummary,
      frozenOffersAddCredits: boolean,
    ): SandboxCardOffer =>
      offer.override ??
      original.sandboxCardOffer(summary, frozenOffersAddCredits),
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => ({ auth: fake }),
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ refreshHostFleet: vi.fn() }),
  useRunnerHostOrNull: () => shell,
}));
vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-list-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-sandbox-list-query")
  >()),
  useSandboxReadsEnabled: () => false,
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-sandbox-configurations")
    >()),
    useSandboxConfigurations: () => ({ configurations: [] }),
    sandboxConfigurationOf: () => shell.configuration,
    useSandboxWakeString: () => null,
  }),
);
vi.mock("@/components/host/host-restart-sessions", () => ({
  KnownHostSessionsList: () => null,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-session-report", () => ({
  useSandboxSessionReport: () => ({
    report: { kind: "unknown" },
    failed: false,
  }),
}));
vi.mock("@/hooks/sandboxes/use-team-billing-admin", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/sandboxes/use-team-billing-admin")
  >()),
  useTeamBillingAdmin: () => false,
  useOffersAddCredits: () => false,
}));

const VIEWER = "viewer-1";

beforeEach(() => {
  shell.appStorefront = null;
  shell.configuration = null;
  fake.getSandboxCosts.mockReset();
  fake.runSandboxVerb.mockReset();
  fake.destroySandbox.mockReset();
  offer.override = null;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "Viewer" },
  });
});
afterEach(() => {
  cleanup();
  leaveBuyingCase();
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
});

/** Mounts the row; `show` renders the same mounted row read-only or not. */
function renderRow(
  client: QueryClient,
  kind: "agent" | "automation",
): { readonly show: (readOnly: boolean) => void } {
  const summary = sandboxSummaryFixture({
    id: "sbx-live",
    displayName: "build-box",
    kind,
    state: "awake",
  });
  const element = (readOnly: boolean) => (
    <QueryClientProvider client={client}>
      <LiveSandboxStatusRow
        summary={summary}
        readOnly={readOnly}
        className={undefined}
        testId={undefined}
      />
    </QueryClientProvider>
  );
  const view = render(element(false));
  return { show: (readOnly) => view.rerender(element(readOnly)) };
}

it("shows a lost payer in the frozen status pill", () => {
  const summary = sandboxSummaryFixture({
    state: "suspended",
    frozen: true,
    frozenAt: 1,
    payerTeamId: "former",
  });
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <LiveSandboxStatusRow
        summary={summary}
        readOnly
        className={undefined}
        testId={undefined}
      />
    </QueryClientProvider>,
  );
  expect(view.container.textContent).toContain("The team no longer pays");
  expect(view.container.textContent).not.toMatch(/out of credits/i);
});

it.each(BUYING_CASES)(
  "holds a frozen sandbox's Resume back only where there is a link: $name",
  (buyingCase) => {
    shell.appStorefront = enterBuyingCase(buyingCase);
    shell.configuration = { kind: "personal" };
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <LiveSandboxStatusRow
          summary={sandboxSummaryFixture({
            state: "suspended",
            frozen: true,
            frozenAt: 1,
          })}
          readOnly={false}
          className={undefined}
          testId={undefined}
        />
      </QueryClientProvider>,
    );

    fireEvent.keyDown(
      view.getByRole("button", { name: "Actions for build-box" }),
      { key: "Enter" },
    );

    // With a link the top-up is the way out, so a wake is not offered.
    expect(
      view.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual(
      buyingCase.offer === "link" ? ["Destroy"] : ["Resume", "Destroy"],
    );
    if (buyingCase.offer === "nothing") {
      expect(document.body.textContent).not.toMatch(SAYS_OF_BUYING);
    }
  },
);

describe("<LiveSandboxStatusRow /> a failure from another surface", () => {
  it.each(["destroy", "stop"] as const)(
    "shows a pod's failed %s with no notice and no Retry",
    async (operation) => {
      const client = new QueryClient();
      await leaveFailedSandboxOperation(client, "sbx-live", operation, VIEWER);
      renderRow(client, "automation");
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    },
  );
});

describe("<LiveSandboxStatusRow /> a Retry where the row offers its action", () => {
  it.each([
    ["stop", "Stop build-box?"],
    ["destroy", "Destroy build-box?"],
  ] as const)(
    "asks again in a pod's %s confirmation and sends nothing",
    async (operation, title) => {
      offer.override = { open: true, rest: "stop", wake: null, destroy: true };
      const client = new QueryClient();
      await leaveFailedSandboxOperation(client, "sbx-live", operation, VIEWER);
      renderRow(client, "automation");
      await userEvent.click(
        await screen.findByRole("button", { name: "Retry" }),
      );
      expect((await screen.findByRole("dialog")).textContent).toContain(title);
      expect(fake.runSandboxVerb).not.toHaveBeenCalled();
      expect(fake.destroySandbox).not.toHaveBeenCalled();
    },
  );

  it("asks again for an ordinary sandbox's failed Destroy, and sends it only once confirmed", async () => {
    fake.destroySandbox.mockResolvedValue({ kind: "ok", settled: false });
    const client = new QueryClient();
    await leaveFailedSandboxOperation(client, "sbx-live", "destroy", VIEWER);
    renderRow(client, "agent");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't destroy build-box",
    );
    const retry = screen.getByRole("button", { name: "Retry" });

    await userEvent.click(retry);
    const asked = await screen.findByRole("dialog", {
      name: "Destroy build-box?",
    });
    expect(fake.destroySandbox).not.toHaveBeenCalled();
    await userEvent.click(
      within(asked).getByRole("button", { name: "Cancel" }),
    );
    await waitFor(() => expect(document.activeElement).toBe(retry));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fake.destroySandbox).not.toHaveBeenCalled();

    await userEvent.click(retry);
    const dialog = await screen.findByRole("dialog", {
      name: "Destroy build-box?",
    });
    await userEvent.type(
      within(dialog).getByRole("textbox", { name: "Type the name to confirm" }),
      "build-box",
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Destroy" }),
    );
    await waitFor(() =>
      expect(fake.destroySandbox).toHaveBeenCalledExactlyOnceWith(
        "sbx-live",
        false,
        true,
      ),
    );
  });
});

describe("<LiveSandboxStatusRow /> a failure's Details", () => {
  beforeEach(() => {
    offer.override = { open: true, rest: "stop", wake: null, destroy: true };
  });
  afterEach(() => {
    clearSandboxPageRequest();
    act(() => setSystemTabModalApi(null));
  });

  it("asks for a pod's page, and is gone while Settings cannot open", async () => {
    const client = new QueryClient();
    await leaveFailedSandboxOperation(client, "sbx-live", "stop", VIEWER);
    renderRow(client, "automation");
    const alert = await screen.findByRole("alert");
    expect(within(alert).queryByRole("button", { name: "Details" })).toBeNull();

    act(() => setSystemTabModalApi(systemTabModalApiFixture(() => undefined)));
    await userEvent.click(
      within(alert).getByRole("button", { name: "Details" }),
    );
    expect(useSandboxPageRequestStore.getState().request).toEqual({
      sandboxId: "sbx-live",
      created: null,
      returnTo: null,
    });
  });
});

describe("<LiveSandboxStatusRow /> a confirmation across a read-only spell", () => {
  it("closes an open confirmation when the row turns read-only, and does not reopen it when the row can act again", async () => {
    const row = renderRow(new QueryClient(), "agent");
    await userEvent.click(
      screen.getByRole("button", { name: "Actions for build-box" }),
    );
    await userEvent.click(
      await screen.findByRole("menuitem", { name: "Destroy" }),
    );
    expect((await screen.findByRole("dialog")).textContent).toContain(
      "Destroy build-box?",
    );

    row.show(true);
    expect(screen.queryByRole("dialog")).toBeNull();

    row.show(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Actions for build-box" }),
    ).toBeDefined();
    expect(fake.destroySandbox).not.toHaveBeenCalled();
  });
});
