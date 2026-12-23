// The page names its environment through the surface's client and the viewer;
// its secrets are read and written through the sign-in's own calls.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

// What a link asks the app to open. The page under test does not open one, but
// its Add dialog reads the hook.
const openLinkMock = vi.hoisted(() => vi.fn<OpenLink>());
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => openLinkMock,
}));

// The computers holding a copy are covered by `secret-remove-preview-computers`;
// here Remove's preview is read with none.
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: [],
      state: "ready",
      collisions: [],
      retry: () => undefined,
    }),
  }),
);

import type { QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  EnvironmentSecretV12,
  EnvironmentSecretsDestroyRequest,
  EnvironmentSecretsDestroyResponse,
  EnvironmentSecretsReplaceValueRequest,
  EnvironmentSecretsReplaceValueResponse,
  EnvironmentSecretsRotationRequestV11,
  EnvironmentSecretsRotationResponse,
  EnvironmentSecretsUndoRequest,
  EnvironmentSecretsUndoResponse,
  EnvironmentSecretRemovalV12,
  SecretVersion,
} from "@traycer/protocol/host/environment-schemas";
import {
  mountTeamPage,
  personalPoolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { dashboardRunnerHost } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { SecretsPage } from "@/components/settings/secrets/secrets-page";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import type { OpenLink } from "@/lib/links/open-link";
import {
  SECRET_CUSTODY_SENTENCE,
  SECRETS_EMPTY_TEXT,
} from "@/lib/sandboxes/secrets-page-copy";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";

const HOST_ID = "host-secrets";
const PERSONAL_ENV = "env-personal";

/** The day and month a version is dated by, as the page formats them. */
function dayMonth(at: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
  }).format(at);
}
const TYPED_VALUE = "sk_live_REPLACEMENT_VALUE_4d1e8b";

type Rotation = EnvironmentSecretsRotationResponse["rotation"];
type LiveRotation = NonNullable<Rotation>;

interface RotationHostState {
  secrets: EnvironmentSecretV12[];
  rotation: Rotation;
  versions: SecretVersion[];
  removal: EnvironmentSecretRemovalV12 | null;
  replaceAnswer: EnvironmentSecretsReplaceValueResponse;
  undoAnswer: EnvironmentSecretsUndoResponse;
  destroyAnswer: EnvironmentSecretsDestroyResponse;
}

interface RotationHost {
  readonly state: RotationHostState;
  readonly client: HostClient<HostRpcRegistry>;
  readonly harness: TeamPageHarness;
  readonly reads: {
    list: number;
    rotation: number;
    versions: number;
    rotationRequests: EnvironmentSecretsRotationRequestV11[];
  };
  readonly replaceRequests: EnvironmentSecretsReplaceValueRequest[];
  readonly undoRequests: EnvironmentSecretsUndoRequest[];
  readonly destroyRequests: EnvironmentSecretsDestroyRequest[];
}

function secretFixture(
  overrides: Partial<EnvironmentSecretV12>,
): EnvironmentSecretV12 {
  return {
    ...RETIRED_SECRET_ROW_FIELDS,
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    secretId: "sec-1",
    name: "STRIPE_KEY",
    kind: "api_key",
    protocol: "https",
    destinations: ["api.stripe.com"],
    currentVersionId: "ver-3",
    revoked: false,
    updatedAt: 1,
    variables: [],
    ...overrides,
  };
}

function versionFixture(overrides: Partial<SecretVersion>): SecretVersion {
  return {
    versionId: "ver-1",
    ordinal: 1,
    createdAt: Date.UTC(2026, 9, 1, 12),
    supersededAt: null,
    destroyedAt: null,
    current: false,
    rotationState: null,
    ...overrides,
  };
}

function revokedRemovalFixture(): EnvironmentSecretRemovalV12 {
  return {
    outcome: "revoked",
    revokedAt: 1,
    destroyedAt: null,
    targets: [],
  };
}

/** Version 3 is current, 2 was replaced, 1 was destroyed. */
function threeVersions(): SecretVersion[] {
  return [
    versionFixture({ versionId: "ver-3", ordinal: 3, current: true }),
    versionFixture({
      versionId: "ver-2",
      ordinal: 2,
      supersededAt: Date.UTC(2026, 9, 3, 12),
    }),
    versionFixture({
      versionId: "ver-1",
      ordinal: 1,
      supersededAt: Date.UTC(2026, 9, 2, 12),
      destroyedAt: Date.UTC(2026, 9, 4, 12),
    }),
  ];
}

function enforcingRotation(): LiveRotation {
  return {
    rotationId: "rot-1",
    fromVersionId: "ver-3",
    toVersionId: "ver-4",
    state: "enforcing",
    issuedAt: 1_791_000_000_000,
    producers: [
      {
        producer: "worker",
        workerClass: "https",
        incarnation: "inc-1",
        status: "missing",
        evidence: null,
      },
    ],
  };
}

function stalledRotation(): LiveRotation {
  return {
    ...enforcingRotation(),
    state: "stalled",
    producers: [],
  };
}

function enforcedRotation(): LiveRotation {
  return {
    rotationId: "rot-1",
    fromVersionId: "ver-3",
    toVersionId: "ver-4",
    state: "enforced",
    issuedAt: 1_791_000_000_000,
    producers: [
      {
        producer: "worker",
        workerClass: "https",
        incarnation: "inc-1",
        status: "acknowledged",
        evidence: [{ kind: "session_closed", count: 3 }],
      },
    ],
  };
}

function failedRotation(): LiveRotation {
  return {
    ...enforcingRotation(),
    state: "failed",
  };
}

function enforcedRotationWithOldHostProducer(): LiveRotation {
  return {
    ...enforcedRotation(),
    producers: [
      ...enforcedRotation().producers,
      {
        producer: "host",
        hostId: "host-old-answer",
        incarnation: "proc-1",
        status: "missing",
        evidence: null,
      },
    ],
  };
}

function mountRotationHost(
  overrides: Partial<RotationHostState>,
  source: ConfigurationSource,
): RotationHost {
  const state: RotationHostState = {
    secrets: [secretFixture({})],
    rotation: null,
    versions: threeVersions(),
    removal: null,
    replaceAnswer: {
      outcome: "accepted",
      rotationId: "rot-1",
      versionId: "ver-4",
    },
    undoAnswer: {
      outcome: "accepted",
      rotationId: "rot-2",
      versionId: "ver-2",
    },
    destroyAnswer: { outcome: "destroyed", destroyedAt: 1_791_000_000_000 },
    ...overrides,
  };
  const reads: RotationHost["reads"] = {
    list: 0,
    rotation: 0,
    versions: 0,
    rotationRequests: [],
  };
  const replaceRequests: EnvironmentSecretsReplaceValueRequest[] = [];
  const undoRequests: EnvironmentSecretsUndoRequest[] = [];
  const destroyRequests: EnvironmentSecretsDestroyRequest[] = [];
  const harness = mountTeamPage(source, {
    "environment.status": () =>
      environmentStatusFixture({ principal: { kind: "personal" } }),
    "environment.list": () => ({
      environments: [
        {
          environmentId: PERSONAL_ENV,
          ownerKind: "user" as const,
          ownerId: "user-me",
          roomId: "room-personal",
          label: "Personal",
          effectiveRole: "owner" as const,
          kind: "personal" as const,
          hostCount: 1,
          providerHandle: null,
        },
      ],
    }),
    "environment.history": () => ({
      readerScope: "full" as const,
      entries: [],
      hostStates: [],
    }),
    "environment.secrets.list": () => {
      reads.list += 1;
      return { removed: [], secrets: [...state.secrets] };
    },
    "environment.secrets.rotation": (request) => {
      reads.rotation += 1;
      reads.rotationRequests.push(request);
      return { rotation: state.rotation, lastVerify: null };
    },
    "environment.secrets.versions": () => {
      reads.versions += 1;
      return { versions: [...state.versions], removal: state.removal };
    },
    "environment.secrets.replaceValue": (request) => {
      replaceRequests.push(request);
      if (state.replaceAnswer.outcome === "accepted") {
        const { versionId } = state.replaceAnswer;
        state.secrets = state.secrets.map((secret) =>
          secret.secretId === request.secretId
            ? { ...secret, currentVersionId: versionId }
            : secret,
        );
      }
      return state.replaceAnswer;
    },
    "environment.secrets.undo": (request) => {
      undoRequests.push(request);
      return state.undoAnswer;
    },
    "environment.secrets.destroy": (request) => {
      destroyRequests.push(request);
      return state.destroyAnswer;
    },
  });
  return {
    state,
    client: requireTeamHostClient(),
    harness,
    reads,
    replaceRequests,
    undoRequests,
    destroyRequests,
  };
}

function buildRotationHost(
  overrides: Partial<RotationHostState>,
): RotationHost {
  return mountRotationHost(overrides, personalPoolSource());
}

function buildLocalRotationHost(
  overrides: Partial<RotationHostState>,
): RotationHost {
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "local", hostId: HOST_ID, hostName: "dev-box" },
  });
  const host = mountRotationHost(overrides, { kind: "host" });
  const hostId = host.client.getActiveHostId();
  if (hostId === null) {
    throw new Error("the Local Secrets fixture has no selected host");
  }
  recordNegotiatedHostMethods(hostId, ["environment.status"]);
  return host;
}

function renderPage(host: RotationHost): QueryClient {
  render(
    <RunnerHostContext.Provider value={dashboardRunnerHost()}>
      <SecretsPage
        client={host.client}
        hostId={HOST_ID}
        emptyText={SECRETS_EMPTY_TEXT}
        hostName={(hostId) => (hostId === "host-2" ? "dev-box" : hostId)}
        onHeaderActionChange={() => undefined}
      />
    </RunnerHostContext.Provider>,
    { wrapper: host.harness.Wrapper },
  );
  return host.harness.queryClient;
}

beforeEach(() => {
  resetNegotiatedManifests();
  useSettingsEnvironmentPickStore.setState({
    defaultPick: { kind: "personal" },
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 9, 25, 12, 0));
  openLinkMock.mockResolvedValue(undefined);
  useAuthStore.setState({ status: "signed-in" });
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useAuthStore.setState({ status: "signed-out" });
  openLinkMock.mockReset();
});

function buttonOf(element: HTMLElement): HTMLButtonElement {
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error("the element is not a button");
  }
  return element;
}

async function openReplaceDialog(): Promise<void> {
  fireEvent.click(await screen.findByTestId("secret-row-replace"));
  await screen.findByTestId("replace-secret-value");
}

async function typeAndReplace(): Promise<void> {
  await openReplaceDialog();
  fireEvent.change(screen.getByTestId("replace-secret-value"), {
    target: { value: TYPED_VALUE },
  });
  fireEvent.click(buttonOf(screen.getByTestId("replace-secret-confirm")));
}

/** Opens the row's Details, where the versions are listed. */
async function openVersions(): Promise<HTMLElement[]> {
  fireEvent.click(await screen.findByRole("button", { name: "Details" }));
  await screen.findByTestId("secret-details-controls");
  return screen.findAllByTestId("secret-version");
}

// `environment.secrets.rotation`'s fixed poll cadence, from the host method
// policy table. A rotation read owed to a row comes at mount or on a tick of
// this, so a negative claim about it is made after the clock has passed it.
const ROTATION_POLL_MS = 3_000;

/** Puts the timers on the fake clock, so only an advance moves them. */
function useRotationClock(): void {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
    ],
  });
  vi.setSystemTime(new Date(2026, 9, 25, 12, 0));
}

async function advanceClock(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Lets the fake clock pass two rotation polls, so a read still owed was made. */
function passRotationPolls(): Promise<void> {
  return advanceClock(2 * ROTATION_POLL_MS);
}

describe("the Replace dialog's copy", () => {
  it("says where a secret's value is used", async () => {
    renderPage(buildRotationHost({ rotation: enforcingRotation() }));
    await openReplaceDialog();

    expect(screen.getByTestId("secret-replace-custody").textContent).toBe(
      SECRET_CUSTODY_SENTENCE,
    );
    expect(screen.queryByTestId("secret-replace-restart")).toBeNull();
  });
});

describe("Remove", () => {
  it("previews what Remove does: who added it, when, and the current version", async () => {
    renderPage(buildRotationHost({ rotation: enforcingRotation() }));

    fireEvent.click(await screen.findByTestId("secret-row-remove"));

    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    const first = dayMonth(Date.UTC(2026, 9, 1, 12));
    await waitFor(() => {
      expect(dialog.textContent).toContain(
        `Added by you on ${first}. Version 3.`,
      );
    });
    expect(dialog.textContent).not.toMatch(/unknown|Came from|Held on/);
    expect(dialog.textContent).not.toMatch(/on the web|dashboard/i);
  });

  it("leaves out the added clause when the first version is not in the list", async () => {
    const host = buildRotationHost({
      versions: [
        versionFixture({ versionId: "ver-3", ordinal: 3, current: true }),
      ],
    });
    renderPage(host);

    fireEvent.click(await screen.findByTestId("secret-row-remove"));

    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    await waitFor(() => {
      expect(dialog.textContent).toContain("Version 3.");
    });
    expect(dialog.textContent).not.toContain("Added");
  });
});

describe("Replace", () => {
  it("requires running turns and shells to finish or be stopped before stopping the sandbox", async () => {
    const host = buildRotationHost({ rotation: enforcingRotation() });
    const queryClient = renderPage(host);
    await typeAndReplace();
    await screen.findByTestId("secret-rotation-headline");

    host.state.rotation = stalledRotation();
    await queryClient.invalidateQueries();

    expect(
      (await screen.findByTestId("secret-rotation-headline")).textContent,
    ).toBe(
      "Not confirmed after a minute. Finish or stop running agent turns and shells before stopping the sandbox to end old sessions.",
    );
  });

  it.each(["github", "harness", "mcp_credential", "newer_kind"])(
    "says no sandbox sentence on a %s row, however its rotation stands",
    async (kind) => {
      const host = buildRotationHost({
        secrets: [secretFixture({ kind, name: "SYNTHETIC_SECRET" })],
        rotation: stalledRotation(),
      });
      useRotationClock();
      renderPage(host);
      await advanceClock(1_000);
      fireEvent.click(screen.getByRole("button", { name: "Details" }));
      await advanceClock(1_000);
      expect(screen.getByTestId("secret-details-controls")).toBeTruthy();
      await passRotationPolls();

      expect(host.reads.versions).toBeGreaterThan(0);
      expect(host.reads.rotation).toBe(0);
      expect(screen.queryByTestId("secret-rotation-status")).toBeNull();
      expect(screen.queryByTestId("secret-rotation-headline")).toBeNull();
    },
  );

  it("sends the typed value against the listed version, then shows worker rotation status", async () => {
    const host = buildRotationHost({ rotation: enforcingRotation() });
    renderPage(host);

    await typeAndReplace();

    await waitFor(() => {
      expect(screen.queryByTestId("replace-secret-dialog")).toBeNull();
    });
    expect(host.replaceRequests).toEqual([
      {
        secretId: "sec-1",
        value: TYPED_VALUE,
        expectedVersionId: "ver-3",
        environmentId: PERSONAL_ENV,
      },
    ]);
    const headline = await screen.findByTestId("secret-rotation-headline");
    expect(headline.textContent).toBe(
      "New value accepted, closing old sessions.",
    );
    expect(screen.queryByTestId("secret-restart-line")).toBeNull();
    expect(
      screen
        .getAllByTestId("secret-rotation-producer")
        .map((line) => line.textContent),
    ).toEqual(["https: not confirmed yet"]);
    expect(host.reads.rotationRequests).toContainEqual({
      secretId: "sec-1",
      environmentId: PERSONAL_ENV,
    });
  });

  it("shows no rotation status before a value has been replaced", async () => {
    useRotationClock();
    renderPage(buildRotationHost({}));
    await advanceClock(1_000);
    expect(screen.getByTestId("secret-row")).toBeTruthy();
    await passRotationPolls();

    expect(screen.queryByTestId("secret-restart-line")).toBeNull();
    expect(screen.queryByTestId("secret-rotation-status")).toBeNull();
  });

  it("reads enforced once each worker class has proved the old value out of use", async () => {
    const host = buildRotationHost({ rotation: enforcingRotation() });
    const queryClient = renderPage(host);
    await typeAndReplace();
    expect(
      (await screen.findByTestId("secret-rotation-headline")).textContent,
    ).toBe("New value accepted, closing old sessions.");

    host.state.rotation = enforcedRotation();
    await queryClient.invalidateQueries();

    await waitFor(() => {
      expect(screen.getByTestId("secret-rotation-headline").textContent).toBe(
        "New value enforced.",
      );
    });
    expect(
      screen
        .getAllByTestId("secret-rotation-producer")
        .map((line) => line.textContent),
    ).toEqual(["https: 3 sessions closed"]);
  });

  it("shows a failed replacement with its worker line after the real rotation read", async () => {
    const host = buildRotationHost({ rotation: failedRotation() });
    renderPage(host);
    await typeAndReplace();
    await waitFor(() => {
      expect(screen.queryByTestId("replace-secret-dialog")).toBeNull();
    });

    expect(
      (await screen.findByTestId("secret-rotation-headline")).textContent,
    ).toBe("Replacing the value failed. The old value may still be in use.");
    expect(
      screen
        .getAllByTestId("secret-rotation-producer")
        .map((line) => line.textContent),
    ).toEqual(["https: not confirmed yet"]);
  });

  it("shows an old host producer on neither the Personal row nor its polling state", async () => {
    const host = buildRotationHost({
      rotation: enforcedRotationWithOldHostProducer(),
    });
    const queryClient = renderPage(host);
    await typeAndReplace();
    await waitFor(() => {
      expect(screen.queryByTestId("replace-secret-dialog")).toBeNull();
    });

    expect(
      (await screen.findByTestId("secret-rotation-headline")).textContent,
    ).toBe("New value enforced.");
    expect(
      screen
        .getAllByTestId("secret-rotation-producer")
        .map((line) => line.textContent),
    ).toEqual(["https: 3 sessions closed"]);
    const rotationQuery = queryClient
      .getQueryCache()
      .getAll()
      .find((query) => query.queryKey.includes("environment.secrets.rotation"));
    expect(Reflect.get(rotationQuery?.options ?? {}, "refetchInterval")).toBe(
      false,
    );
  });

  it("keeps saying accepted when the host reports enforced but a producer proved nothing", async () => {
    const host = buildRotationHost({ rotation: enforcingRotation() });
    const queryClient = renderPage(host);
    await typeAndReplace();
    await screen.findByTestId("secret-rotation-headline");

    const unproven: LiveRotation = {
      ...enforcedRotation(),
      producers: [
        {
          producer: "worker",
          workerClass: "https",
          incarnation: "inc-1",
          status: "acknowledged",
          evidence: [{ kind: "session_closed", count: 0 }],
        },
      ],
    };
    host.state.rotation = unproven;
    const readsBefore = host.reads.rotation;
    await queryClient.invalidateQueries();

    await waitFor(() => {
      expect(host.reads.rotation).toBeGreaterThan(readsBefore);
    });
    expect(screen.getByTestId("secret-rotation-headline").textContent).toBe(
      "New value accepted, closing old sessions.",
    );
  });

  it("asks to look again when the value was changed somewhere else, and re-reads the list", async () => {
    const host = buildRotationHost({
      replaceAnswer: {
        outcome: "stale",
        currentVersionId: "ver-9",
        changedBy: { kind: "dashboard" },
      },
    });
    renderPage(host);
    await screen.findByTestId("secret-row");
    const listReadsBefore = host.reads.list;

    await typeAndReplace();

    const note = await screen.findByTestId("replace-secret-note");
    expect(note.textContent).toBe(
      "Changed somewhere else just now. Look again before you replace it.",
    );
    expect(screen.getByTestId("replace-secret-dialog")).toBeTruthy();
    expect(screen.queryByTestId("secret-rotation-status")).toBeNull();
    expect(screen.queryByTestId("secret-restart-line")).toBeNull();
    await waitFor(() => {
      expect(host.reads.list).toBeGreaterThan(listReadsBefore);
    });
  });

  it("offers no Replace on a revoked secret", async () => {
    renderPage(buildLocalRotationHost({ removal: revokedRemovalFixture() }));

    await screen.findByTestId("secret-row");
    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-replace")).toBeNull();
    });

    expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
  });

  it("holds the typed value in no query or mutation cache", async () => {
    const host = buildRotationHost({ rotation: enforcingRotation() });
    const queryClient = renderPage(host);

    await typeAndReplace();
    await screen.findByTestId("secret-rotation-headline");
    await waitFor(() => {
      expect(screen.queryByTestId("replace-secret-dialog")).toBeNull();
    });

    const queries = queryClient.getQueryCache().getAll();
    const mutations = queryClient.getMutationCache().getAll();
    expect(queries.length).toBeGreaterThan(0);
    const cached = JSON.stringify([
      ...queries.map((query) => ({
        key: query.queryKey,
        state: query.state,
      })),
      ...mutations.map((mutation) => ({
        key: mutation.options.mutationKey,
        state: mutation.state,
      })),
    ]);
    expect(cached).not.toContain(TYPED_VALUE);

    // Closing dropped the typed value: the dialog opens empty.
    await openReplaceDialog();
    const input = screen.getByTestId("replace-secret-value");
    if (!(input instanceof HTMLInputElement)) {
      throw new Error("the value field is not an input");
    }
    expect(input.value).toBe("");
  });
});

describe("a secret's versions", () => {
  it("lists each version with its state, and offers Undo and Destroy only where they apply", async () => {
    renderPage(buildRotationHost({}));

    const rows = await openVersions();

    expect(rows.map((row) => row.getAttribute("data-version-state"))).toEqual([
      "current",
      "replaced",
      "destroyed",
    ]);
    expect(rows[0].textContent).toContain("Version 3");
    // The current version leaves through the row's Remove, never from here.
    expect(within(rows[0]).queryByTestId("secret-version-undo")).toBeNull();
    expect(within(rows[0]).queryByTestId("secret-version-destroy")).toBeNull();
    expect(within(rows[1]).getByTestId("secret-version-undo").textContent).toBe(
      "Undo",
    );
    expect(within(rows[1]).getByTestId("secret-version-destroy")).toBeTruthy();
    expect(within(rows[2]).queryByTestId("secret-version-undo")).toBeNull();
    expect(within(rows[2]).queryByTestId("secret-version-destroy")).toBeNull();
  });

  it("shows the recovery order in four steps", async () => {
    renderPage(buildRotationHost({}));
    await openVersions();

    const recovery = screen.getByTestId("secret-recovery");
    expect(within(recovery).queryByText("Secret leaked?")).toBeNull();
    const steps = within(recovery).getAllByRole("listitem");
    expect(steps.map((step) => step.textContent)).toEqual([
      "Remove it first: every sandbox stops using the old value.",
      "Rotate the credential at the service it belongs to.",
      "Replace the value here.",
      "Grant it again.",
    ]);
    expect(recovery.textContent).toContain("If this secret leaked");
    expect(recovery.textContent).toContain(
      "If Traycer can't be reached, finish or stop running agent turns and shells before stopping the sandbox to end its sessions.",
    );
  });

  it("undoes a replaced version without re-granting, and re-reads the list and versions", async () => {
    const host = buildRotationHost({});
    renderPage(host);
    const rows = await openVersions();
    const listReadsBefore = host.reads.list;
    const versionReadsBefore = host.reads.versions;

    fireEvent.click(within(rows[1]).getByTestId("secret-version-undo"));

    await waitFor(() => {
      expect(host.undoRequests).toEqual([
        {
          secretId: "sec-1",
          versionId: "ver-2",
          regrant: false,
          environmentId: PERSONAL_ENV,
        },
      ]);
    });
    await waitFor(() => {
      expect(host.reads.list).toBeGreaterThan(listReadsBefore);
      expect(host.reads.versions).toBeGreaterThan(versionReadsBefore);
    });
  });

  it("restores a revoked secret's version with the re-grant, under the label Restore", async () => {
    const host = buildLocalRotationHost({
      removal: revokedRemovalFixture(),
    });
    renderPage(host);
    const rows = await openVersions();

    const restore = within(rows[1]).getByTestId("secret-version-undo");
    expect(restore.textContent).toBe("Restore");
    fireEvent.click(restore);

    await waitFor(() => {
      expect(host.undoRequests).toEqual([
        {
          secretId: "sec-1",
          versionId: "ver-2",
          regrant: true,
          environmentId: PERSONAL_ENV,
        },
      ]);
    });
  });

  it("says a destroyed value cannot be restored when the host refuses the undo", async () => {
    const host = buildRotationHost({
      undoAnswer: { outcome: "refused", code: "version_destroyed" },
    });
    renderPage(host);
    const rows = await openVersions();

    fireEvent.click(within(rows[1]).getByTestId("secret-version-undo"));

    expect(
      (await within(rows[1]).findByTestId("secret-version-note")).textContent,
    ).toBe("That value was destroyed, so it cannot be restored.");
  });

  it("asks before it destroys, then sends the destroy for that version", async () => {
    const host = buildRotationHost({});
    renderPage(host);
    const rows = await openVersions();

    fireEvent.click(within(rows[1]).getByTestId("secret-version-destroy"));

    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    expect(dialog.textContent).toContain("Destroy version 2 of STRIPE_KEY?");
    expect(host.destroyRequests).toEqual([]);

    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    await waitFor(() => {
      expect(host.destroyRequests).toEqual([
        { secretId: "sec-1", versionId: "ver-2", environmentId: PERSONAL_ENV },
      ]);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
  });

  it("sends nothing when the destroy is cancelled", async () => {
    const host = buildRotationHost({});
    renderPage(host);
    const rows = await openVersions();

    fireEvent.click(within(rows[1]).getByTestId("secret-version-destroy"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(within(dialog).getByTestId("confirm-cancel"));

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
    });
    expect(host.destroyRequests).toEqual([]);
  });

  it("says the current value cannot be destroyed when the host refuses", async () => {
    // An Undo landed between render and click: the replaced version is now current.
    const host = buildRotationHost({
      destroyAnswer: { outcome: "refused", code: "version_current" },
    });
    renderPage(host);
    const rows = await openVersions();

    fireEvent.click(within(rows[1]).getByTestId("secret-version-destroy"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    fireEvent.click(within(dialog).getByTestId("confirm-action"));

    expect(
      (await within(rows[1]).findByTestId("secret-version-note")).textContent,
    ).toBe("This is the current value. Replace or revoke it first.");
  });
});
