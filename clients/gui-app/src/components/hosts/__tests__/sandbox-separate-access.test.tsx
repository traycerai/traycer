import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  sandboxGrantsSummarySchema,
  type SandboxGrantsSummary,
} from "@traycer/protocol/host/sandbox-secrets";
import type {
  SandboxAccessRevokeFetchResult,
  SnowflakeSessionEndFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-secrets";
import type { SnowflakeBrowserSessionResult } from "@traycer-clients/shared/host-client/snowflake-browser-session";

type RevokeSandboxAccess = (
  environmentId: string | null,
  accessId: string,
) => Promise<SandboxAccessRevokeFetchResult>;
type OpenSnowflakeBrowserSession = (
  environmentId: string | null,
  hostId: string,
  route: string,
) => Promise<SnowflakeBrowserSessionResult>;
type EndSnowflakeSession = (
  environmentId: string | null,
  hostId: string,
  route: string,
) => Promise<SnowflakeSessionEndFetchResult>;

interface FakeBinding {
  readonly auth: {
    readonly revokeSandboxAccess: Mock<RevokeSandboxAccess>;
    readonly openSnowflakeBrowserSession: Mock<OpenSnowflakeBrowserSession>;
    readonly endSnowflakeSession: Mock<EndSnowflakeSession>;
  };
}

const mocks = vi.hoisted(() => ({ binding: null as FakeBinding | null }));

vi.mock("@/lib/auth-error-toast", () => ({ toastFromAuthError: vi.fn() }));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => mocks.binding,
}));

import { SandboxSeparateAccess } from "@/components/hosts/sandbox-separate-access";
import { toastFromAuthError } from "@/lib/auth-error-toast";

const V6A_SENTENCE =
  "Azure access is approved and verified for this sandbox on its own, with no extra key and the same Azure charges.";
const V6B_SENTENCE =
  "A separate Snowflake session is approved in your own browser and charged to the Snowflake account you pick.";

function summaryOf(options: {
  readonly capabilities: readonly string[];
  readonly session: {
    readonly loginName: string | null;
    readonly expiresAt: number;
  } | null;
}): SandboxGrantsSummary {
  return sandboxGrantsSummarySchema.parse({
    version: 1,
    github: null,
    capabilities: options.capabilities,
    independentAccess: [
      {
        id: "acc-1",
        access: "azure_independent",
        destination: "mystore.blob.core.windows.net",
        approvedAt: 1_700_000_000_000,
      },
    ],
    grants: [
      {
        secretName: "SYNTH",
        kind: "password",
        protocol: "snowflake",
        source: "approved",
        connectorName: null,
        rotation: null,
        routes: [
          {
            route: "route-1",
            destination: "acme.snowflakecomputing.com",
            snowflakeSession: options.session,
          },
        ],
      },
    ],
  });
}

const WITH_CAPABILITY = ["snowflake_browser_session"];

function renderAccess(summary: SandboxGrantsSummary): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SandboxSeparateAccess
        environmentId="env-1"
        hostId="host-1"
        summary={summary}
      />
    </QueryClientProvider>,
  );
}

let binding: FakeBinding;

beforeEach(() => {
  binding = {
    auth: {
      revokeSandboxAccess: vi.fn<RevokeSandboxAccess>(() =>
        Promise.resolve({ kind: "ok", status: "revoked" }),
      ),
      openSnowflakeBrowserSession: vi.fn<OpenSnowflakeBrowserSession>(() =>
        Promise.resolve({ kind: "cancelled" }),
      ),
      endSnowflakeSession: vi.fn<EndSnowflakeSession>(() =>
        Promise.resolve({ kind: "ok", ended: true }),
      ),
    },
  };
  mocks.binding = binding;
  vi.mocked(toastFromAuthError).mockClear();
});
afterEach(() => {
  cleanup();
  mocks.binding = null;
});

describe("<SandboxSeparateAccess /> Azure", () => {
  it("shows the account and service with the terms, and Withdraw revokes that access", async () => {
    renderAccess(summaryOf({ capabilities: [], session: null }));

    const row = screen.getByTestId("sandbox-card-azure-access");
    expect(row.textContent).toContain("mystore · blob");
    expect(row.textContent).toContain(V6A_SENTENCE);

    fireEvent.click(screen.getByText("Withdraw"));

    await waitFor(() =>
      expect(binding.auth.revokeSandboxAccess).toHaveBeenCalledWith(
        "env-1",
        "acc-1",
      ),
    );
  });

  it("tells the person they can't withdraw an approval they cannot see", async () => {
    binding.auth.revokeSandboxAccess.mockResolvedValue({ kind: "not-found" });
    renderAccess(summaryOf({ capabilities: [], session: null }));

    fireEvent.click(screen.getByText("Withdraw"));

    await waitFor(() =>
      expect(vi.mocked(toastFromAuthError)).toHaveBeenCalledWith(
        new Error("You can't withdraw this access."),
        "Couldn't withdraw this access.",
      ),
    );
  });
});

describe("<SandboxSeparateAccess /> Snowflake", () => {
  it("renders no Snowflake action without the capability", () => {
    renderAccess(summaryOf({ capabilities: [], session: null }));

    expect(screen.queryByText("Separate browser session")).toBeNull();
    expect(screen.queryByText("End separate session")).toBeNull();
    expect(screen.queryByTestId("sandbox-card-snowflake-terms")).toBeNull();
  });

  it("shows the terms and opens a session for the route", async () => {
    renderAccess(summaryOf({ capabilities: WITH_CAPABILITY, session: null }));

    expect(screen.getByTestId("sandbox-card-snowflake-terms").textContent).toBe(
      V6B_SENTENCE,
    );
    fireEvent.click(screen.getByText("Separate browser session"));

    await waitFor(() =>
      expect(binding.auth.openSnowflakeBrowserSession).toHaveBeenCalledWith(
        "env-1",
        "host-1",
        "route-1",
      ),
    );
  });

  it.each([
    [
      "unsupported",
      { kind: "unsupported" },
      "Approve this in Traycer on your computer, where it can open your browser.",
    ],
    [
      "cancelled",
      { kind: "cancelled" },
      "Nothing came back from your browser. Nothing was approved.",
    ],
    [
      "refused",
      { kind: "refused", status: 400, code: "snowflake_sign_in_refused" },
      "Snowflake didn't accept the sign-in. Nothing was approved.",
    ],
  ] satisfies readonly (readonly [
    string,
    SnowflakeBrowserSessionResult,
    string,
  ])[])("words a %s outcome", async (_name, result, line) => {
    binding.auth.openSnowflakeBrowserSession.mockResolvedValue(result);
    renderAccess(summaryOf({ capabilities: WITH_CAPABILITY, session: null }));

    fireEvent.click(screen.getByText("Separate browser session"));

    await waitFor(() =>
      expect(
        screen.getByTestId("sandbox-card-snowflake-outcome").textContent,
      ).toBe(line),
    );
  });

  it("shows an open session and ends it", async () => {
    renderAccess(
      summaryOf({
        capabilities: WITH_CAPABILITY,
        session: { loginName: "SYNTH", expiresAt: 1_700_000_900_000 },
      }),
    );

    expect(
      screen.getByTestId("sandbox-card-snowflake-session").textContent,
    ).toMatch(/^Separate session open until .+, signed in as SYNTH\.$/u);
    expect(screen.queryByText("Separate browser session")).toBeNull();

    fireEvent.click(screen.getByText("End separate session"));

    await waitFor(() =>
      expect(binding.auth.endSnowflakeSession).toHaveBeenCalledWith(
        "env-1",
        "host-1",
        "route-1",
      ),
    );
  });
});
