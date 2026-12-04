const hoisted = vi.hoisted(() => ({
  recover: vi.fn<(recovery: { kind: string; hostId: string }) => void>(),
  saved: [] as { blob: Blob; name: string }[],
  /** The computer this app runs on, as the host directory reports it. */
  ownHostId: null as string | null,
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => hoisted.ownHostId,
}));
const cloudViewer = vi.hoisted(() => ({ current: "user-me" }));
const signInReadSubscriptions: Array<() => void> = [];
vi.mock("@/components/settings/details/use-details-recovery", () => ({
  useDetailsRecovery: () => ({ recover: hoisted.recover, pending: false }),
}));
vi.mock("@/lib/files/save-blob-to-disk", () => ({
  saveBlobToDisk: (blob: Blob, name: string) => {
    hoisted.saved.push({ blob, name });
    return Promise.resolve({ name, path: null });
  },
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/host/use-host-client-for-host-id")
  >()),
  useHostClientForHostId: (hostId: string | null) =>
    requireTeamHostClient().createRequesterForHostId(hostId),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => cloudViewer.current,
}));

import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EnvironmentHistoryResponse } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  ConfigurationHostAnswer,
  type ConfigurationHostRecord,
} from "@traycer-clients/shared/environment/configuration-hosts";
import type {
  EnvironmentSecretRemovalV12,
  EnvironmentSecretsListResponseV12,
  EnvironmentSecretsVersionsResponseV11,
} from "@traycer/protocol/host/environment-schemas";
import { SettingsDetailsDialog } from "@/components/settings/details/settings-details-button";
import { expectFocusRingInset } from "@/components/ui/__tests__/dialog-scroll-layout-assertions";
import type { DetailsSubject } from "@/lib/settings-details-entry";
import {
  mountTeamPage,
  mountVerifiedTeamProvidersPage,
  poolSource,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { subscribeSignInReadsReask } from "@/lib/auth/sign-in-moves";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { useAuthStore } from "@/stores/auth/auth-store";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostQueryKeys } from "@/lib/query-keys";
import { formatSettingsDate } from "@/lib/settings/settings-date";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";

const AT = Date.UTC(2026, 9, 20, 9, 30);
const DAY = 24 * 60 * 60 * 1_000;

// The Settings date rule itself is pinned in settings-date.test.ts.
function formatted(at: number): string {
  return formatSettingsDate(at, true);
}

beforeEach(() => {
  hoisted.saved.length = 0;
  useAuthStore.setState({
    contextMetadata: { userId: "user-me", username: "me" },
  });
});

afterEach(() => {
  cleanup();
  for (const unsubscribe of signInReadSubscriptions.splice(0)) unsubscribe();
  resetNegotiatedManifests();
  resetTeamPageHarness();
  useAuthStore.setState({ contextMetadata: null });
  cloudViewer.current = "user-me";
  hoisted.recover.mockReset();
  hoisted.ownHostId = null;
});

function history(
  overrides: Partial<EnvironmentHistoryResponse>,
): EnvironmentHistoryResponse {
  return {
    readerScope: "full",
    entries: [],
    hostStates: [],
    ...overrides,
  };
}

const brokenHost = {
  hostId: "host-a",
  hostName: "dev-box",
  state: "not_applied",
  reason: "permission_denied",
  at: AT,
  lastReportedAt: AT,
};

// Not fresh literals: a host that over-delivers is what the export must survive.
const LEAKY_ENTRY = {
  at: AT,
  actor: { label: "Ada", tombstoned: true, email: "ada@example.com" },
  operation: "set",
  outcome: "applied",
  value: "sk_live_SECRET_VALUE",
};
const LEAKY_HOST = { ...brokenHost, token: "tok_SECRET" };

function openDrawer(
  harness: TeamPageHarness,
  subject: Omit<DetailsSubject, "environmentId">,
  title: string,
): void {
  render(
    <SettingsDetailsDialog
      subject={{ environmentId: "env-a", ...subject }}
      title={title}
      controls={null}
      open
      onOpenChange={() => undefined}
      initialTab="status"
    />,
    { wrapper: harness.Wrapper },
  );
}

async function savedExport(): Promise<Record<string, unknown>> {
  await waitFor(() => {
    expect(hoisted.saved).toHaveLength(1);
  });
  const { blob } = hoisted.saved[0];
  const text = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("could not read the saved file"));
    reader.readAsText(blob);
  });
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null)
    throw new Error("the saved file is not an object");
  return Object.fromEntries(Object.entries(parsed));
}

describe("the drawer's reader scopes", () => {
  it("draws no History tab for status_only, and still shows the host status", async () => {
    const harness = mountTeamPage(poolSource("viewer"), {
      "environment.history": () =>
        history({ readerScope: "status_only", hostStates: [brokenHost] }),
    });
    // A setting, not a member: a member's `Now` names no host at all, so it
    // could not carry this case's host status.
    openDrawer(harness, { kind: "host_settings", key: "k-1" }, "Settings");

    expect(
      await screen.findByRole("button", { name: "Open dev-box" }),
    ).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Status" })).toBeTruthy();
    expect(
      screen.getByRole("tab", { name: "Export diagnostics" }),
    ).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "History" })).toBeNull();
  });

  it("shows a reader's own history under a scope note", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.history": () =>
        history({
          readerScope: "own",
          entries: [
            {
              at: AT,
              actor: { label: "Me", tombstoned: false },
              operation: "set",
              outcome: "applied",
            },
          ],
          hostStates: [brokenHost],
        }),
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "variable", key: "FOO" }, "FOO");

    await user.click(await screen.findByRole("tab", { name: "History" }));

    expect(
      screen.getByText("Your changes and their current status."),
    ).toBeTruthy();
    expect(screen.getByText("set · applied")).toBeTruthy();
    expect(screen.getByText(`Me · ${formatted(AT)}`)).toBeTruthy();
  });

  it("shows the full history with no scope note, newest status as the change line", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({
          entries: [
            {
              at: AT,
              actor: { label: "Ada", tombstoned: false },
              operation: "set",
              outcome: "applied",
            },
            {
              at: AT - DAY,
              actor: null,
              operation: "sync",
              outcome: "applied",
            },
          ],
        }),
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "variable", key: "FOO" }, "FOO");

    expect(
      await screen.findByText(`Last change ${formatted(AT)}`),
    ).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "History" }));

    expect(screen.queryByText(/Your changes/)).toBeNull();
    expect(screen.getByText("sync · applied")).toBeTruthy();
    expect(screen.getByText(`Traycer · ${formatted(AT - DAY)}`)).toBeTruthy();
  });

  it("prints no Unknown or unknown for an actor or a time the app does not have", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({
          entries: [
            {
              at: AT,
              actor: null,
              operation: "sync",
              outcome: "applied",
            },
          ],
          hostStates: [
            {
              ...brokenHost,
              state: "applied",
              reason: null,
              at: null,
              lastReportedAt: null,
            },
          ],
        }),
    });
    openDrawer(harness, { kind: "variable", key: "FOO" }, "FOO");

    expect(await screen.findByText("Applied on 1 host")).toBeTruthy();
    expect(screen.getByText(`Last change ${formatted(AT)}`)).toBeTruthy();
    expect(screen.getByText("Applied")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/unknown/i);
  });

  // NEW-145-20: the line under "Now" read "windows-test-machine · 15:06" — a
  // host name and a time with nothing to say which they were.
  it("labels the change line and leaves out a time the app does not have", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({
          entries: [
            {
              at: AT,
              actor: { label: "windows-test-machine", tombstoned: false },
              operation: "set",
              outcome: "applied",
            },
          ],
        }),
    });
    openDrawer(harness, { kind: "variable", key: "FOO" }, "FOO");

    expect(
      await screen.findByText(`Last change ${formatted(AT)}`),
    ).toBeTruthy();
    expect(
      screen.queryByText(`windows-test-machine · ${formatted(AT)}`),
    ).toBeNull();
    cleanup();

    const noHistory = mountTeamPage(poolSource("admin"), {
      "environment.history": () => history({}),
    });
    openDrawer(noHistory, { kind: "variable", key: "FOO" }, "FOO");
    await screen.findByRole("tab", { name: "Status" });
    expect(screen.queryByText(/Last change/)).toBeNull();
  });

  it("offers Retry for a failed setup script, and no raw code for a failed setting", async () => {
    const failedHost = { ...brokenHost, reason: "apply_failed" };
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () => history({ hostStates: [failedHost] }),
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "variable", key: "FOO" }, "FOO");

    // A raw applier code is for Export diagnostics only.
    expect(
      await screen.findByText(`Not applied · ${formatted(AT)}`),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain("apply_failed");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    cleanup();
    openDrawer(harness, { kind: "setup_script", key: "macos" }, "Setup");
    const retry = await screen.findByRole("button", { name: "Retry" });
    const recoveryList = retry.closest("ul");
    if (recoveryList === null) throw new Error("expected the recovery list");
    expectFocusRingInset(recoveryList, ["-m-1", "p-1"]);
    await user.click(retry);
    expect(hoisted.recover.mock.calls).toEqual([
      [{ kind: "retry", hostId: "host-a" }],
    ]);
  });

  it("sends the subject, or null when it names no key, to environment.history", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () => history({}),
    });
    openDrawer(harness, { kind: "host_settings", key: "" }, "Settings");
    await screen.findByRole("tab", { name: "Status" });

    expect(harness.paramsOf("environment.history")).toEqual([
      { environmentId: "env-a", subject: null },
    ]);
  });
});

function cachedHostRow(
  hostId: string,
  kind: "personal" | "sandbox",
  hostLabel: string,
): ConfigurationHostRecord {
  return {
    hostId,
    hostLabel,
    hostPlatform: null,
    enrolledByUserId: null,
    kind,
    boundAt: null,
    reachable: true,
    lastReportedAt: null,
    hasLocalRow: null,
    remoteAccess: null,
    applied: [],
  };
}

describe("the drawer after a sign-in move", () => {
  it("loads the history again under the refreshed bearer", async () => {
    let reads = 0;
    const harness = mountVerifiedTeamProvidersPage(poolSource("editor"), {
      "environment.list": () => ({ environments: [] }),
      "environment.history": () => {
        reads += 1;
        if (reads === 1) throw new Error("The history read was refused.");
        return history({
          entries: [
            {
              at: AT,
              actor: { label: "Me", tombstoned: false },
              operation: "set",
              outcome: "applied",
            },
          ],
        });
      },
    });
    await waitFor(() =>
      expect(harness.auth.currentAuthEra().identity).toBe("team-test-user"),
    );
    const fixture = createAuthenticatedUserFixture(undefined);
    const user = {
      ...fixture,
      user: { ...fixture.user, id: "team-test-user" },
      userSubscription: {
        ...fixture.userSubscription,
        userID: "team-test-user",
      },
    };
    const refreshBearer = (token: string): void =>
      harness.auth.applyExternalSession({
        status: "signed-in",
        token,
        profile: {
          userId: "team-test-user",
          userName: "Team Test User",
          email: "team-test@example.invalid",
          avatarUrl: null,
        },
        user,
      });
    refreshBearer("token-a");
    cloudViewer.current = "team-test-user";
    signInReadSubscriptions.push(
      subscribeSignInReadsReask({
        auth: harness.auth,
        queryClient: harness.queryClient,
      }),
    );

    openDrawer(harness, { kind: "variable", key: "RECOVERED" }, "Recovered");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Couldn't load details.",
    );
    refreshBearer("token-a2");

    await userEvent
      .setup()
      .click(await screen.findByRole("tab", { name: "History" }));
    expect(await screen.findByText(`Me · ${formatted(AT)}`)).toBeTruthy();
    const historyRequests = harness.cloudRequests.filter((request) =>
      new URL(request.url).pathname.endsWith("/history"),
    );
    expect(
      historyRequests.map((request) => request.headers.authorization),
    ).toEqual(["Bearer token-a", "Bearer token-a2"]);
  });
});

describe("the all-secrets drawer", () => {
  it("counts and lists only sandboxes using the cached host kinds", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({
          hostStates: [
            {
              ...brokenHost,
              hostId: "computer-1",
              hostName: "dev-box",
              state: "applied",
              reason: null,
            },
            {
              ...brokenHost,
              hostId: "sandbox-1",
              hostName: "worker",
              state: "applied",
              reason: null,
            },
          ],
        }),
      "environment.secrets.list": () => ({ secrets: [], removed: [] }),
    });
    harness.queryClient.setQueryData(
      [
        ...hostQueryKeys.method(null, "environment.host.list", {
          environmentId: "env-a",
        }),
        "user-me",
      ],
      new ConfigurationHostAnswer([
        cachedHostRow("computer-1", "personal", "dev-box"),
        cachedHostRow("sandbox-1", "sandbox", "worker"),
      ]),
    );
    openDrawer(harness, { kind: "secret", key: "" }, "Secrets");

    expect(await screen.findByText("Applied on 1 host")).toBeTruthy();
    expect(screen.getByText("worker")).toBeTruthy();
    expect(screen.queryByText("dev-box")).toBeNull();
  });

  it("shows no summary or host rows before the host list is cached", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({
          hostStates: [{ ...brokenHost, state: "applied", reason: null }],
        }),
      "environment.secrets.list": () => ({ secrets: [], removed: [] }),
    });
    openDrawer(harness, { kind: "secret", key: "" }, "Secrets");

    await screen.findByRole("tab", { name: "Status" });
    expect(
      screen.queryByText(
        /Applied on|Not applied on|Applying on|Not on any host/,
      ),
    ).toBeNull();
    expect(screen.queryByText("dev-box")).toBeNull();
  });
});

describe("the subject's own controls", () => {
  function openWithControls(
    harness: TeamPageHarness,
    controls: ReactNode,
  ): void {
    render(
      <SettingsDetailsDialog
        subject={{ environmentId: "env-a", kind: "variable", key: "FOO" }}
        title="FOO"
        controls={controls}
        open
        onOpenChange={() => undefined}
        initialTab="status"
      />,
      { wrapper: harness.Wrapper },
    );
  }

  it("shows them under the status, in the Status tab", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.history": () => history({ hostStates: [brokenHost] }),
    });
    openWithControls(harness, <p data-testid="own-controls">Verify here</p>);

    // The controls show before the status is read; they sit under it once it is.
    const repair = await screen.findByRole("button", {
      name: "Open dev-box",
    });
    const controls = screen.getByTestId("own-controls");
    expect(
      repair.compareDocumentPosition(controls) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows them beside the failure line when the details cannot be read", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.history": () => history({}),
      "environment.secrets.list": () => ({ removed: [], secrets: [] }),
    });
    render(
      <SettingsDetailsDialog
        subject={{
          environmentId: "env-a",
          kind: "secret",
          key: "sec-unknown",
        }}
        title="Gone"
        controls={<p data-testid="own-controls">Verify here</p>}
        open
        onOpenChange={() => undefined}
        initialTab="status"
      />,
      { wrapper: harness.Wrapper },
    );

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't load details.Retry",
    );
    expect(screen.getByTestId("own-controls")).toBeTruthy();
  });

  it("shows nothing extra when the subject has none", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.history": () => history({ hostStates: [brokenHost] }),
    });
    openWithControls(harness, null);

    await screen.findByRole("button", { name: "Open dev-box" });
    expect(screen.queryByTestId("own-controls")).toBeNull();
  });
});

describe("Export diagnostics", () => {
  it("shows the connection refusal when the export reread cannot reach authn", async () => {
    let reads = 0;
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () => {
        reads += 1;
        if (reads > 1) throw new Error("Couldn't reach the history.");
        return history({ hostStates: [LEAKY_HOST] });
      },
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "variable", key: "FOO" }, "FOO");
    await user.click(
      await screen.findByRole("tab", { name: "Export diagnostics" }),
    );
    await user.click(screen.getByRole("button", { name: "Save diagnostics" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Connect to manage settings.");
    expect(alert.textContent).not.toContain("Couldn't load details.");
  });

  it("saves a sanitized export from a fresh, re-authorized read", async () => {
    let scope: EnvironmentHistoryResponse["readerScope"] = "full";
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () => ({
        ...history({
          readerScope: scope,
          entries: scope === "full" ? [LEAKY_ENTRY] : [],
          hostStates: [LEAKY_HOST],
        }),
      }),
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "variable", key: "FOO" }, "FOO");
    await user.click(
      await screen.findByRole("tab", { name: "Export diagnostics" }),
    );
    expect(harness.paramsOf("environment.history")).toHaveLength(1);

    // The reader lost History rights while the drawer stayed open.
    scope = "status_only";
    await user.click(screen.getByRole("button", { name: "Save diagnostics" }));
    const exported = await savedExport();

    expect(harness.paramsOf("environment.history")).toHaveLength(2);
    expect(hoisted.saved[0].name).toBe("traycer-settings-diagnostics.json");
    const { exportedAt, ...rest } = exported;
    expect(typeof exportedAt).toBe("number");
    expect(rest).toEqual({
      subject: { environmentId: "env-a", kind: "variable", key: "FOO" },
      title: "Settings",
      status: {
        summary: "1 not applied on dev-box",
        currentVersion: null,
        changedBy: null,
        changedAt: null,
        reason: null,
        hosts: [
          {
            hostId: "host-a",
            name: "dev-box",
            item: null,
            state: "not_applied",
            reason: "permission_denied",
            at: AT,
            lastReportedAt: AT,
            recovery: { kind: "repair", hostId: "host-a" },
          },
        ],
      },
      history: { readerScope: "status_only", entries: [] },
    });
    expect(JSON.stringify(exported)).not.toMatch(
      /SECRET|ada@example|email|token|value/,
    );
  });

  it("keeps a destroyed host out of the export's changed-by slot", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({
          entries: [
            // The newest event is a lifecycle one: its actor is the host the
            // cleanup ran against, not a person who changed anything.
            {
              at: AT,
              actor: { label: "dev-box", tombstoned: false },
              operation: "secret_cleanup_confirmed",
              outcome: "host_destroyed",
            },
            {
              at: AT - DAY,
              actor: { label: "Ada", tombstoned: false },
              operation: "set",
              outcome: "applied",
            },
          ],
        }),
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "variable", key: "FOO" }, "FOO");

    // The export is where the provenance is asserted: the drawer's Now is
    // on its way to reading the time alone, with the actor in History, so a
    // negative on the rendered line would stop being able to fail.
    await user.click(
      await screen.findByRole("tab", { name: "Export diagnostics" }),
    );
    await user.click(screen.getByRole("button", { name: "Save diagnostics" }));

    const exported = await savedExport();
    expect(exported).toMatchObject({
      status: { changedBy: null, changedAt: AT },
      // The event itself is not hidden, and a person's own label is not
      // touched: only the provenance slot is.
      history: {
        entries: [
          { at: AT, outcome: "host_destroyed", actor: { label: "dev-box" } },
          { at: AT - DAY, outcome: "applied", actor: { label: "Ada" } },
        ],
      },
    });
  });

  it("projects a full history to metadata only", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () => ({
        ...history({
          entries: [LEAKY_ENTRY],
        }),
      }),
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "variable", key: "FOO" }, "FOO");
    await user.click(
      await screen.findByRole("tab", { name: "Export diagnostics" }),
    );
    await user.click(screen.getByRole("button", { name: "Save diagnostics" }));

    const exported = await savedExport();
    expect(exported).toMatchObject({
      history: {
        readerScope: "full",
        entries: [
          {
            at: AT,
            actor: { label: "Ada", tombstoned: true },
            operation: "set",
            outcome: "applied",
            hosts: [],
          },
        ],
      },
    });
    expect(JSON.stringify(exported)).not.toMatch(/SECRET|ada@example/);
  });
});

function removal(
  overrides: Partial<EnvironmentSecretRemovalV12>,
): EnvironmentSecretRemovalV12 {
  return {
    outcome: "revoked",
    revokedAt: AT,
    destroyedAt: null,
    targets: [],
    ...overrides,
  };
}

describe("the Secrets header's Details", () => {
  const secretsList: EnvironmentSecretsListResponseV12 = {
    secrets: [
      {
        ...RETIRED_SECRET_ROW_FIELDS,
        providerVariables: [...RETIRED_PROVIDER_VARIABLES],
        secretId: "sec-live",
        name: "STRIPE_KEY",
        kind: "api_key",
        protocol: null,
        destinations: [],
        currentVersionId: "ver-1",
        revoked: false,
        updatedAt: AT,
        variables: [],
      },
      {
        ...RETIRED_SECRET_ROW_FIELDS,
        providerVariables: [...RETIRED_PROVIDER_VARIABLES],
        secretId: "sec-revoked",
        name: "REVOKED_KEY",
        kind: "api_key",
        protocol: null,
        destinations: [],
        currentVersionId: null,
        revoked: true,
        updatedAt: AT,
        variables: [],
      },
    ],
    removed: [
      { id: "sec-revoked", name: "REVOKED_KEY", removal: removal({}) },
      {
        id: "sec-cleanup",
        name: "CLEANUP_KEY",
        removal: removal({ outcome: "cleanup_requested" }),
      },
      {
        id: "sec-recent",
        name: "RECENT_DESTROYED",
        removal: removal({
          outcome: "destroyed",
          destroyedAt: Date.now() - 2 * DAY,
        }),
      },
      {
        id: "sec-old",
        name: "OLD_DESTROYED",
        removal: removal({
          outcome: "destroyed",
          destroyedAt: Date.now() - 31 * DAY,
        }),
      },
    ],
  };

  it("lists secrets and the last 30 days of removals, each with its outcome", async () => {
    const harness = mountTeamPage(poolSource("viewer"), {
      "environment.history": () => history({}),
      "environment.secrets.list": () => secretsList,
    });
    openDrawer(harness, { kind: "secret", key: "" }, "Secrets");

    await screen.findByRole("tab", { name: "Status" });
    expect(screen.queryByText("Not on any host")).toBeNull();
    const items = screen.getAllByRole("listitem").map((row) => row.textContent);
    expect(items).toEqual([
      expect.stringContaining("STRIPE_KEY"),
      expect.stringContaining("REVOKED_KEY"),
      expect.stringContaining("CLEANUP_KEY"),
      expect.stringContaining("RECENT_DESTROYED"),
    ]);
    expect(items[1]).toContain("Access revoked");
    expect(items[2]).toContain("Cleanup requested");
    expect(items[3]).toContain("Destroyed");
    // Only a removal still under way can be retried.
    expect(items.map((item) => item.includes("Retry"))).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(screen.queryByText("OLD_DESTROYED")).toBeNull();
    expect(
      harness.cloudRequests
        .filter(
          (request) =>
            request.method === "GET" &&
            new URL(request.url).pathname ===
              "/api/v3/environments/env-a/secrets",
        )
        .map((request) => new URL(request.url).searchParams.get("include")),
    ).toEqual(["cleanup_failure"]);
  });

  it("shows only sandbox status for one removed secret and retries its cleanup", async () => {
    const targets = [
      {
        target: "host" as const,
        hostId: "sandbox-a",
        hostName: "worker",
        state: "requested" as const,
        at: AT,
        failedAt: AT,
      },
      {
        target: "broker_current" as const,
        hostId: null,
        hostName: null,
        state: "requested" as const,
        at: AT,
        failedAt: null,
      },
    ];
    const versions: EnvironmentSecretsVersionsResponseV11 = {
      versions: [
        {
          versionId: "ver-2",
          ordinal: 2,
          createdAt: AT,
          supersededAt: null,
          destroyedAt: null,
          current: true,
          rotationState: null,
        },
      ],
      removal: removal({
        outcome: "cleanup_requested",
        targets,
      }),
    };
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.history": () =>
        history({
          hostStates: [
            {
              ...brokenHost,
              hostId: "sandbox-a",
              hostName: "worker",
              state: "not_applied",
              reason: "permission_denied",
            },
          ],
        }),
      "environment.secrets.list": () => ({
        ...secretsList,
        removed: [
          {
            id: "sec-cleanup",
            name: "CLEANUP_KEY",
            removal: removal({ outcome: "cleanup_requested", targets }),
          },
        ],
      }),
      "environment.secrets.versions": () => versions,
      "environment.secrets.destroy": () => ({ outcome: "revoked" as const }),
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "secret", key: "" }, "Secrets");
    const row = (await screen.findByText("CLEANUP_KEY")).closest("li");
    await user.click(
      within(row as HTMLElement).getByRole("button", { name: "Details" }),
    );

    expect(
      await screen.findByText(/worker couldn't delete its copy/),
    ).toBeTruthy();
    expect(screen.getByText("Version 2")).toBeTruthy();
    expect(screen.getByText("Removed from 0 hosts")).toBeTruthy();
    expect(screen.getByText("worker")).toBeTruthy();
    expect(screen.queryByText("dev-box")).toBeNull();
    expect(screen.queryByText("laptop")).toBeNull();
    expect(harness.paramsOf("environment.history")).toContainEqual({
      environmentId: "env-a",
      subject: { kind: "secret", key: "sec-cleanup" },
    });
    expect(harness.paramsOf("environment.secrets.versions")).toEqual([
      { environmentId: "env-a", secretId: "sec-cleanup" },
    ]);
    expect(
      harness.cloudRequests
        .filter(
          (request) =>
            request.method === "GET" &&
            new URL(request.url).pathname.endsWith(
              "/secrets/sec-cleanup/versions",
            ),
        )
        .map((request) => new URL(request.url).pathname),
    ).toEqual(["/api/v3/environments/env-a/secrets/sec-cleanup/versions"]);

    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(harness.paramsOf("environment.secrets.destroy")).toEqual([
        { environmentId: "env-a", secretId: "sec-cleanup", versionId: "ver-2" },
      ]);
    });
  });

  it("shows the summary and no host row for a secret with no sandbox status", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.history": () => history({ hostStates: [] }),
      "environment.secrets.list": () => ({
        secrets: [],
        removed: [
          {
            id: "sec-cleanup",
            name: "CLEANUP_KEY",
            removal: removal({ outcome: "cleanup_requested" }),
          },
        ],
      }),
      "environment.secrets.versions": () => ({
        versions: [
          {
            versionId: "ver-2",
            ordinal: 2,
            createdAt: AT,
            supersededAt: null,
            destroyedAt: null,
            current: true,
            rotationState: null,
          },
        ],
        removal: null,
      }),
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "secret", key: "" }, "Secrets");
    const row = (await screen.findByText("CLEANUP_KEY")).closest("li");
    await user.click(
      within(row as HTMLElement).getByRole("button", { name: "Details" }),
    );

    expect(await screen.findByText(/Cleanup requested/)).toBeTruthy();
    expect(screen.getByText("Removed from 0 hosts")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Open / })).toBeNull();
  });

  it("retries a removal still under way by removing its current version again", async () => {
    const harness = mountTeamPage(poolSource("editor"), {
      "environment.history": () => history({}),
      "environment.secrets.list": () => secretsList,
      "environment.secrets.versions": () => ({
        versions: [
          {
            versionId: "ver-2",
            ordinal: 2,
            createdAt: AT,
            supersededAt: null,
            destroyedAt: null,
            current: true,
            rotationState: null,
          },
        ],
        removal: null,
      }),
      "environment.secrets.destroy": () => ({ outcome: "revoked" as const }),
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "secret", key: "" }, "Secrets");
    const row = (await screen.findByText("CLEANUP_KEY")).closest("li");
    await user.click(
      within(row as HTMLElement).getByRole("button", { name: "Retry" }),
    );

    await waitFor(() => {
      expect(harness.paramsOf("environment.secrets.destroy")).toEqual([
        { environmentId: "env-a", secretId: "sec-cleanup", versionId: "ver-2" },
      ]);
    });
    expect(harness.paramsOf("environment.secrets.versions")).toEqual([
      { environmentId: "env-a", secretId: "sec-cleanup" },
    ]);
  });

  it("reads a destroyed secret from the list alone, without a versions read", async () => {
    const harness = mountTeamPage(poolSource("viewer"), {
      "environment.history": () => history({}),
      "environment.secrets.list": () => secretsList,
    });
    openDrawer(harness, { kind: "secret", key: "sec-recent" }, "RECENT");

    expect(await screen.findByText("Destroyed")).toBeTruthy();
    expect(harness.paramsOf("environment.secrets.versions")).toEqual([]);
  });

  it("reads a details failure as one line with a Retry link, and re-reads on Retry", async () => {
    const harness = mountTeamPage(poolSource("viewer"), {
      "environment.history": () => history({}),
      "environment.secrets.list": () => secretsList,
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "secret", key: "sec-unknown" }, "Gone");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Couldn't load details.Retry");
    const reads = harness.paramsOf("environment.secrets.list").length;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(
        harness.paramsOf("environment.secrets.list").length,
      ).toBeGreaterThan(reads);
    });
  });
});

describe("a history-reported unused setting", () => {
  const unusedHost = (reason: string | null) => ({
    hostId: "host-sbx",
    hostName: "Build box",
    state: "not_used",
    reason,
    at: AT,
    lastReportedAt: AT,
  });

  function mountUnused(reason: string | null): TeamPageHarness {
    return mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({ hostStates: [unusedHost(reason)] }),
    });
  }

  it("names a known harness key by its product, never by the raw key", async () => {
    const harness = mountUnused("claude:ANTHROPIC_API_KEY");
    openDrawer(harness, { kind: "host_settings", key: "" }, "Settings");

    const row = await screen.findByText(/not used on sandboxes/);
    expect(row.textContent).toBe("Claude Code key · not used on sandboxes");
    expect(document.body.textContent).not.toMatch(/ANTHROPIC_API_KEY|claude:/);
  });

  it("keeps an already-friendly label as it is", async () => {
    const harness = mountUnused("Claude Code key");
    openDrawer(harness, { kind: "host_settings", key: "" }, "Settings");

    const row = await screen.findByText(/not used on sandboxes/);
    expect(row.textContent).toBe("Claude Code key · not used on sandboxes");
  });

  it("uses a generic label for an unknown harness instead of exposing its key", async () => {
    const harness = mountUnused("future_harness:PRIVATE_KEY");
    openDrawer(harness, { kind: "host_settings", key: "" }, "Settings");

    const row = await screen.findByText(/not used on sandboxes/);
    expect(row.textContent).toBe("Agent key · not used on sandboxes");
    expect(document.body.textContent).not.toMatch(/future_harness|PRIVATE_KEY/);
  });

  it("falls back to a generic key label when the host names no setting, never printing null", async () => {
    const harness = mountUnused(null);
    openDrawer(harness, { kind: "host_settings", key: "" }, "Settings");

    const row = await screen.findByText(/not used on sandboxes/);
    expect(row.textContent).toBe("Agent key · not used on sandboxes");
    expect(document.body.textContent).not.toMatch(/\bnull\b/);
  });

  it("keeps the raw key in the diagnostics export for support", async () => {
    const harness = mountUnused("claude:ANTHROPIC_API_KEY");
    const user = userEvent.setup();
    openDrawer(harness, { kind: "host_settings", key: "" }, "Settings");
    await screen.findByText(/not used on sandboxes/);

    await user.click(
      await screen.findByRole("tab", { name: "Export diagnostics" }),
    );
    await user.click(screen.getByRole("button", { name: "Save diagnostics" }));
    const exported = await savedExport();

    expect(exported).toMatchObject({
      status: {
        hosts: [
          {
            item: "Claude Code key",
            reason: "claude:ANTHROPIC_API_KEY",
          },
        ],
      },
    });
  });
});

/**
 * NEW-154-25: the member subject used to reuse the host-apply summary, so a
 * member's drawer read "No hosts yet" — a host claim about a person. Q3 takes
 * the host out of a pending removal's line.
 */
describe("a member's Now", () => {
  it("names the role, since when and who changed it, not what hosts did", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({
          // A member's role change is a `put`, as authn commits it.
          entries: [
            {
              at: AT,
              actor: { label: "Ada", tombstoned: false },
              operation: "put",
              outcome: "live",
            },
          ],
          hostStates: [{ ...brokenHost, state: "applied", reason: null }],
        }),
    });
    openDrawer(
      harness,
      { kind: "member", key: "u-2", roleLabel: "Editor" },
      "Member details",
    );

    expect(
      await screen.findByText(`Editor since ${formatted(AT)}, changed by Ada`),
    ).toBeTruthy();
    expect(screen.queryByText("No hosts yet")).toBeNull();
    expect(screen.queryByText("Applied on 1 host")).toBeNull();
    // The summary already carries the time and the actor.
    expect(screen.queryByText(/Last change/)).toBeNull();
  });

  // A reader the server answers with `status_only` gets no entries at all, so
  // there is nothing to say about the role or who set it. The delivery summary
  // is what that reader has always had, and it stays: a "Now" heading with an
  // empty line under it reads as a broken panel.
  it("keeps the delivery summary for a reader the history is closed to", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({
          readerScope: "status_only",
          hostStates: [{ ...brokenHost, state: "applied", reason: null }],
        }),
    });
    openDrawer(
      harness,
      { kind: "member", key: "u-2", roleLabel: "Editor" },
      "Member details",
    );

    expect(await screen.findByText("Applied on 1 host")).toBeTruthy();
    expect(screen.queryByText(/since/)).toBeNull();
  });

  it("claims no role the row did not name", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({
          entries: [
            {
              at: AT,
              actor: { label: "Ada", tombstoned: false },
              operation: "put",
              outcome: "live",
            },
          ],
        }),
    });
    openDrawer(harness, { kind: "member", key: "u-2" }, "Member details");

    await screen.findByRole("tab", { name: "Status" });
    expect(screen.queryByText(/since/)).toBeNull();
    expect(screen.queryByText("No hosts yet")).toBeNull();
  });

  it("reads Removing while a removal is pending, and names no host", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({
          entries: [
            {
              at: AT,
              actor: { label: "Ada", tombstoned: false },
              operation: "delete",
              outcome: "live",
            },
          ],
          hostStates: [{ ...brokenHost, state: "offline" }],
        }),
    });
    openDrawer(harness, { kind: "member", key: "u-2" }, "Member details");

    expect(await screen.findByText("Removing")).toBeTruthy();
    expect(screen.queryByText(/waiting for/)).toBeNull();
    expect(screen.queryByText("No hosts yet")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open dev-box" })).toBeNull();
  });

  it("says nothing it has not read when the member has no history", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () => history({}),
    });
    openDrawer(harness, { kind: "member", key: "u-2" }, "Member details");

    await screen.findByRole("tab", { name: "Status" });
    expect(screen.queryByText("No hosts yet")).toBeNull();
    expect(document.body.textContent).not.toMatch(/unknown/i);
  });

  // The roles notice opens the drawer with no member named, so
  // `environment.history` answers for the whole configuration. A secret
  // removed there is the newest `delete` in that answer, and it says nothing
  // about anyone's membership.
  it("reads another item's removal as no person's, when the subject names none", async () => {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({
          entries: [
            // The configuration's newest change: a secret was removed.
            {
              at: AT,
              actor: { label: "Ada", tombstoned: false },
              operation: "delete",
              outcome: "live",
            },
          ],
          hostStates: [{ ...brokenHost, state: "applied", reason: null }],
        }),
    });
    openDrawer(
      harness,
      { kind: "member", key: "", roleLabel: null },
      "Member details",
    );

    // The delivery summary, as every keyless subject reads, and no claim that
    // a person is on their way out.
    expect(await screen.findByText("Applied on 1 host")).toBeTruthy();
    expect(screen.queryByText("Removing")).toBeNull();
    expect(document.body.textContent).not.toContain("since");
  });
});

/**
 * NEW-154-21's History sentence. A host destroyed with a cleanup outstanding
 * has no copy left to delete, and the server says so on the event itself:
 * `outcome: "host_destroyed"` with the host as the event's actor (G8's #7382).
 * An older server sends no such outcome, and its events read as they always
 * did.
 */
describe("a destroyed host in History", () => {
  /** The one entry's row in History, where the event's own line is drawn. */
  async function openHistory(
    entry: EnvironmentHistoryResponse["entries"][number],
  ): Promise<HTMLElement> {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () =>
        history({ entries: [entry], hostStates: [brokenHost] }),
      "environment.secrets.list": () => ({ secrets: [], removed: [] }),
    });
    const user = userEvent.setup();
    openDrawer(harness, { kind: "secret", key: "" }, "Secrets");
    await user.click(await screen.findByRole("tab", { name: "History" }));
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(1);
    return rows[0];
  }

  // The entry authn emits, verbatim from the agreed contract.
  const DESTROYED = {
    at: AT,
    actor: { label: "e2e-sbx-t1", tombstoned: true },
    operation: "secret_cleanup_confirmed",
    outcome: "host_destroyed",
  };

  it("says the destroyed host's copy is gone, in place of the event's codes", async () => {
    const row = await openHistory(DESTROYED);

    expect(row.textContent).toContain(
      "e2e-sbx-t1 was destroyed, so its copy is gone.",
    );
    expect(row.textContent).toContain(formatted(AT));
    // No raw code, and the host is named once: by the sentence, not again
    // on the line under it.
    expect(row.textContent).not.toContain("host_destroyed");
    expect(row.textContent).not.toContain("secret_cleanup_confirmed");
    expect(row.textContent.match(/e2e-sbx-t1/g)).toHaveLength(1);
  });

  it("keeps the generic event for a server that reports no destruction", async () => {
    const row = await openHistory({ ...DESTROYED, outcome: "succeeded" });

    expect(row.textContent).toContain("secret_cleanup_confirmed · succeeded");
    expect(row.textContent).not.toContain("was destroyed");
    expect(row.textContent).toContain(`e2e-sbx-t1 · ${formatted(AT)}`);
  });

  it("names no host when the outcome arrives with no actor to name", async () => {
    const row = await openHistory({ ...DESTROYED, actor: null });

    expect(row.textContent).not.toContain("was destroyed");
    expect(row.textContent).toContain(
      "secret_cleanup_confirmed · host_destroyed",
    );
    expect(row.textContent).toContain("Traycer");
  });
});

interface RemoteAccessHostState {
  readonly hostId: string;
  readonly hostName: string;
  readonly state: string;
  readonly reason: string | null;
  readonly at: number;
  readonly lastReportedAt: number;
  readonly remoteAccess?: { readonly enabled: boolean } | null;
}

describe("the drawer and a computer with Remote access off", () => {
  const hostState = (
    hostId: string,
    hostName: string,
    state: "applied" | "not_applied",
    remoteAccess: { enabled: boolean } | null | undefined,
  ): RemoteAccessHostState => ({
    hostId,
    hostName,
    state,
    reason: state === "applied" ? null : "permission_denied",
    at: AT,
    lastReportedAt: AT,
    ...(remoteAccess === undefined ? {} : { remoteAccess }),
  });
  // `garage-pc` has not applied it: it is what the summary would name.
  const REMOTE_OFF_HOSTS = [
    hostState("host-a", "dev-box", "applied", { enabled: true }),
    hostState("host-c", "garage-pc", "not_applied", { enabled: false }),
  ];

  function openHistoryOf(
    hostStates: readonly RemoteAccessHostState[],
  ): TeamPageHarness {
    const harness = mountTeamPage(poolSource("admin"), {
      "environment.history": () => history({ hostStates: [...hostStates] }),
    });
    openDrawer(harness, { kind: "variable", key: "FOO" }, "FOO");
    return harness;
  }

  it("names and counts it on no other device, and reads no hosts route for it", async () => {
    hoisted.ownHostId = "host-b";
    const harness = openHistoryOf(REMOTE_OFF_HOSTS);

    expect(await screen.findByText("Applied on 1 host")).toBeTruthy();
    expect(document.body.textContent).not.toContain("garage-pc");
    expect(
      harness.cloudRequests.filter((request) =>
        new URL(request.url).pathname.endsWith("/hosts"),
      ),
    ).toEqual([]);
  });

  it("names it on that computer itself", async () => {
    hoisted.ownHostId = "host-c";
    openHistoryOf(REMOTE_OFF_HOSTS);

    expect(await screen.findByText("1 not applied on garage-pc")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open garage-pc" })).toBeTruthy();
  });

  it("names a host whose answer says nothing of its Remote access, as an older sign-in service sends", async () => {
    hoisted.ownHostId = "host-b";
    openHistoryOf([hostState("host-d", "old-box", "not_applied", undefined)]);

    expect(await screen.findByText("1 not applied on old-box")).toBeTruthy();
  });
});
