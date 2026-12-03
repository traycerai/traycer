import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Toaster, toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ReviewHeldEntry } from "@traycer-clients/shared/environment/environment-review";
import type {
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentMovePersonalProfile,
  EnvironmentMoveStopResponseV11,
} from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import { providerState } from "@/components/providers/__tests__/profile-pin-fixtures";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { RetrospectiveSession } from "@/components/settings/move/retrospective-session";
import { reviewEntryFixture } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { onSettingsDate } from "@/lib/settings/settings-date";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import {
  mountTeamPage,
  personalPoolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  setTeamEnvironmentCloudOverride,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));

vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-1",
}));

// Whose computer the window's host is: the registry's answer, as the app reads it.
vi.mock("@/hooks/environment/use-window-host-is-team-computer", () => ({
  useWindowHostOwnership: () => "not-team",
}));

vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: vi.fn(),
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useMoveSheetStore.setState({ target: null });
  useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  toast.dismiss();
});

/** Every method the host serves, as a host of this build advertises it. */
function fullHostManifest(): Record<string, { major: number; minor: number }> {
  return Object.fromEntries(
    Object.entries(
      buildConnectionManifest(hostRpcRegistry, SERVES_EVERY_INSTALLED_MAJOR),
    ).map(([method, version]) => [
      method,
      { major: version.major, minor: version.minor },
    ]),
  );
}

/** The computer a hold came from, when it is not the one reading. */
const SOURCE_HOST_ID = "source-computer";
const COMMAND_DETAIL_TAIL =
  "Once approved, it runs on every computer and sandbox running Personal.";
const REVISION_CONFLICT_ANSWER: EnvironmentTransportAnswer = {
  status: 409,
  text: JSON.stringify({ code: "revision_conflict", current: null }),
};

function applyRequests(
  requests: readonly CapturedReviewRequest[],
): CapturedReviewRequest[] {
  return requests.filter(
    ({ method, url }) => method === "POST" && url.includes("/review/held/"),
  );
}

function reviewReads(
  requests: readonly CapturedReviewRequest[],
): CapturedReviewRequest[] {
  return requests.filter(
    ({ method, url }) =>
      method === "GET" && new URL(url).pathname.endsWith("/review"),
  );
}

interface CapturedReviewRequest {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

function heldValue(entry: ReviewHeldEntry): unknown {
  switch (entry.kind) {
    case "mcp_server":
      return {
        definition: {
          transport: "stdio",
          command: entry.command ?? "run-server",
          args: [],
        },
      };
    case "shell":
      return { path: entry.command ?? "/bin/zsh", args: [] };
    case "setup_script":
      return { text: entry.command ?? "setup" };
    case "variable":
    case "env_override":
      return { value: entry.value ?? "setting" };
    default:
      return {};
  }
}

function authnHeldEntry(entry: ReviewHeldEntry): Record<string, unknown> {
  return {
    type: "held",
    heldId: entry.entryId,
    revision: entry.heldRevision,
    kind: entry.kind,
    key: entry.key,
    os: entry.os === "any" ? null : entry.os,
    hostId: entry.hostId ?? mockLocalHostEntry.hostId,
    sharingGeneration: null,
    hostName: "Old laptop",
    heldAt: entry.heldAt,
    op: entry.op,
    value: entry.op === "delete" ? null : heldValue(entry),
    live:
      entry.liveRevision === null
        ? null
        : { revision: entry.liveRevision, value: {} },
  };
}

interface SessionHarness {
  readonly rerender: (open: boolean) => void;
  readonly requests: readonly CapturedReviewRequest[];
  /** The base authn's requests are sent to, as the binding's sign-in has it. */
  readonly authnBaseUrl: string;
  readonly resolveApply: (answer: EnvironmentTransportAnswer) => void;
  readonly answerReads: () => void;
  /** What authn holds and its configuration revision, as another device left them. */
  readonly decideElsewhere: (
    entries: readonly ReviewHeldEntry[],
    revision: string,
  ) => void;
  /** Answers what the source computer's held `environment.status` read waits on. */
  readonly releaseStatus: () => void;
  /** What the source computer's status reads from now on, once a read is made. */
  readonly setStatus: (status: EnvironmentStatusResponseV13) => void;
  /** Reads every active query again, as a poll or an invalidation does. */
  readonly rereadAll: () => Promise<void>;
  /** Whether `environment.list` answers a Personal row, or fails. */
  readonly setListAnswering: (answering: boolean) => void;
  readonly statusReads: () => number;
  readonly listReads: () => number;
  readonly sourceStatusReads: () => number;
}

/** A held entry with the facts the review sheet displays. */
function entryOf(overrides: Partial<ReviewHeldEntry>): ReviewHeldEntry {
  return {
    ...reviewEntryFixture({}),
    command: null,
    event: null,
    description: null,
    harness: null,
    value: null,
    op: "put",
    heldRevision: 1,
    liveRevision: 1,
    ...overrides,
  };
}

function renderSession(
  status: EnvironmentStatusResponseV13,
  entries: readonly ReviewHeldEntry[],
  recorded: string[],
): void {
  renderSessionWith(status, entries, recorded, {
    onOpenChange: vi.fn(),
  });
}

function renderSessionWith(
  status: EnvironmentStatusResponseV13,
  entries: readonly ReviewHeldEntry[],
  recorded: string[],
  session: {
    readonly onOpenChange: (open: boolean) => void;
    readonly applyAnswer?: EnvironmentTransportAnswer;
    readonly deferApply?: boolean;
    /** Review reads fail until `answerReads` is called. */
    readonly readsFail?: boolean;
    /** The date the host's review gives for the upload; null reads none. */
    readonly evidenceAt?: number;
    /** The computer's status cannot be read. */
    readonly statusFails?: boolean;
    /**
     * The hold's source is another computer than the one reading: its own
     * `environment.review` dates the upload, or fails.
     */
    readonly source?:
      | { readonly evidenceAt: number | null }
      | "review-fails"
      | "no-manifest";
    /** The source computer's `environment.status` is not answered until released. */
    readonly holdStatus?: boolean;
    /** `environment.list` fails until the harness is told it answers. */
    readonly listFails?: boolean;
    /** Host methods beyond the review's, and the whole host's manifest. */
    readonly extraHandlers?: MockHandlerMap<HostRpcRegistry>;
    readonly fullManifest?: boolean;
    readonly toaster?: boolean;
  },
): SessionHarness {
  let currentStatus = status;
  let statusReads = 0;
  let releaseStatus: () => void = () => undefined;
  const statusGate =
    session.holdStatus === true
      ? new Promise<void>((resolve) => {
          releaseStatus = resolve;
        })
      : null;
  let listAnswering = session.listFails !== true;
  let listReads = 0;
  let configurationRevision = "1";
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "environment.configuration.revision": () => ({
      revision: configurationRevision,
    }),
    "environment.status": async () => {
      statusReads += 1;
      if (session.statusFails === true)
        throw new Error("the status cannot be read");
      if (statusGate !== null) await statusGate;
      return currentStatus;
    },
    "environment.review": () => ({
      shownAt: null,
      acknowledgedAt: null,
      evidence: { version: null, at: session.evidenceAt ?? null },
      entries: [],
    }),
    "environment.list": () => {
      listReads += 1;
      if (!listAnswering) throw new Error("the list cannot be read");
      return {
        environments: [
          {
            environmentId: "env-personal",
            ownerKind: "user",
            ownerId: "user-1",
            roomId: "room-personal",
            label: "Personal",
            effectiveRole: "owner",
            kind: "personal",
            hostCount: 1,
            providerHandle: null,
          },
        ],
      };
    },
    "environment.review.record": (request) => {
      recorded.push(request.event);
      return { outcome: "recorded" };
    },
    ...session.extraHandlers,
  };
  const harness = mountTeamPage(personalPoolSource(), handlers);
  const client = requireTeamHostClient();
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
  });
  const source = session.source;
  let sourceStatusReads = 0;
  const sourceClient =
    source === undefined
      ? client
      : buildEnvironmentClient({
          hostId: SOURCE_HOST_ID,
          handlers: {
            "environment.status": () => {
              sourceStatusReads += 1;
              return status;
            },
            "environment.review": () => {
              if (source === "review-fails" || source === "no-manifest")
                throw new Error("the source's review cannot be read");
              return {
                shownAt: null,
                acknowledgedAt: null,
                evidence: { version: null, at: source.evidenceAt },
                entries: [],
              };
            },
          },
        }).client;
  let readsFail = session.readsFail ?? false;
  let currentEntries = entries;
  const requests: CapturedReviewRequest[] = [];
  let applyResolver: ((answer: EnvironmentTransportAnswer) => void) | null =
    null;
  const cloud = requireTeamEnvironmentAuthnBinding().auth.environmentCloud();
  setTeamEnvironmentCloudOverride({
    ...cloud,
    transport: async (request: EnvironmentTransportRequest) => {
      const path = new URL(request.url).pathname;
      requests.push({
        method: request.method,
        url: request.url,
        body: request.body,
      });
      if (request.method === "GET" && path.endsWith("/review")) {
        if (readsFail) {
          return {
            status: 503,
            text: JSON.stringify({ error: "unavailable" }),
          };
        }
        return {
          status: 200,
          text: JSON.stringify({
            review: { hosts: [], needsYou: currentEntries.map(authnHeldEntry) },
          }),
        };
      }
      if (request.method === "POST" && path.includes("/review/held/")) {
        if (session.deferApply === true) {
          return new Promise((resolve) => {
            applyResolver = resolve;
          });
        }
        const answer = session.applyAnswer ?? { status: 200, text: "{}" };
        if (path.endsWith("/discard") && answer.status === 200) {
          const heldId = path.split("/").at(-2);
          currentEntries = currentEntries.filter(
            (entry) => entry.entryId !== heldId,
          );
        }
        return answer;
      }
      return cloud.transport(request);
    },
  });
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "environment.status": { major: 1, minor: 1 },
    "environment.review": { major: 1, minor: 2 },
    "environment.review.record": { major: 1, minor: 0 },
    "environment.list": { major: 1, minor: 1 },
  });
  if (session.fullManifest === true)
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, fullHostManifest());
  // A source with no manifest answers no method: nothing is asked of it.
  if (source !== undefined && source !== "no-manifest")
    recordNegotiatedHostManifest(SOURCE_HOST_ID, {
      "environment.status": { major: 1, minor: 1 },
      "environment.review": { major: 1, minor: 2 },
    });
  harness.queryClient.setDefaultOptions({
    queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false },
    mutations: { retry: false },
  });
  const ui = (open: boolean) => (
    <harness.Wrapper>
      {session.toaster === true ? <Toaster /> : null}
      <RetrospectiveSession
        client={client}
        reviewHostId={mockLocalHostEntry.hostId}
        stopClient={sourceClient}
        stopHostId={
          source === undefined ? mockLocalHostEntry.hostId : SOURCE_HOST_ID
        }
        hostName="Old laptop"
        open={open}
        held={null}
        onOpenChange={session.onOpenChange}
      />
    </harness.Wrapper>
  );
  const view = render(ui(true));
  return {
    rerender: (open) => view.rerender(ui(open)),
    requests,
    authnBaseUrl: cloud.authnBaseUrl,
    resolveApply: (answer) => {
      if (applyResolver === null) throw new Error("Apply did not start");
      const resolve = applyResolver;
      applyResolver = null;
      resolve(answer);
    },
    answerReads: () => {
      readsFail = false;
    },
    decideElsewhere: (nextEntries, revision) => {
      currentEntries = nextEntries;
      configurationRevision = revision;
    },
    releaseStatus: () => {
      releaseStatus();
    },
    setStatus: (next) => {
      currentStatus = next;
    },
    rereadAll: () => harness.queryClient.invalidateQueries(),
    setListAnswering: (answering) => {
      listAnswering = answering;
    },
    statusReads: () => statusReads,
    listReads: () => listReads,
    sourceStatusReads: () => sourceStatusReads,
  };
}

function heldChoiceEntries(): readonly ReviewHeldEntry[] {
  return [
    entryOf({
      entryId: "hook-1",
      reason: "executable_entry",
      kind: "hook",
      key: "notify",
    }),
    entryOf({
      entryId: "hook-2",
      reason: "executable_entry",
      kind: "hook",
      key: "format",
    }),
  ];
}

describe("<RetrospectiveSession /> Stop using Personal", () => {
  it("keeps the local settings list but hides Move to Personal for a team-owned computer", async () => {
    renderSession(
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Designers" },
        planes: {
          records: "shared_unrecorded",
          broker: "local",
          room: "local",
        },
      }),
      [],
      [],
    );

    expect(await screen.findByTestId("retrospective-still-local")).toBeTruthy();
    expect(screen.queryByTestId("retrospective-move-to-personal")).toBeNull();
  });

  it.each([null, { kind: "personal" } as const])(
    "offers Move to Personal for a non-team principal",
    async (principal) => {
      renderSession(
        environmentStatusFixture({
          principal,
          planes: {
            records: "shared_unrecorded",
            broker: "local",
            room: "local",
          },
        }),
        [],
        [],
      );

      fireEvent.click(
        await screen.findByTestId("retrospective-move-to-personal"),
      );
      expect(useMoveSheetStore.getState().target).toEqual({
        hostId: mockLocalHostEntry.hostId,
        hostName: "Old laptop",
      });
    },
  );

  it("offers it while a plane is still shared by an earlier version", async () => {
    renderSession(
      environmentStatusFixture({
        planes: {
          records: "shared_unrecorded",
          broker: "local",
          room: "local",
        },
      }),
      [],
      [],
    );

    expect(
      (await screen.findByTestId("retrospective-stop-sharing")).textContent,
    ).toBe("Stop using Personal on this computer");
  });
});

/** Held rows Personal's review can read and answer. */
function readableHeldEntries(): readonly ReviewHeldEntry[] {
  return ["var-1", "var-2"].map((entryId) =>
    entryOf({
      entryId,
      reason: "executable_entry",
      kind: "variable",
      key: entryId.toUpperCase().replace("-", "_"),
      value: "on",
      liveRevision: null,
    }),
  );
}

const SHARED_UNRECORDED = environmentStatusFixture({
  planes: { records: "shared_unrecorded", broker: "local", room: "local" },
});
const EVIDENCE_AT = Date.UTC(2026, 8, 14, 12);
const SOURCE_AT = Date.UTC(2026, 5, 2, 12);
const READER_AT = Date.UTC(2026, 10, 20, 12);
const RETROSPECTIVE_WORDS = [
  /What an earlier version/,
  /without asking/,
  /never approved/,
];

/** Personal's review: the dialog titled Review for Personal, rows from the account. */
async function findPersonalReview(): Promise<HTMLElement> {
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("heading", { name: "Review" })).toBeTruthy();
  expect(within(dialog).getByText("Personal")).toBeTruthy();
  return dialog;
}

function expectNoRetrospective(dialog: HTMLElement): void {
  expect(screen.queryByTestId("retrospective-sheet")).toBeNull();
  for (const words of RETROSPECTIVE_WORDS)
    expect(dialog.textContent).not.toMatch(words);
}

describe("<RetrospectiveSession /> a computer whose upload a person accepted", () => {
  const MOVED = environmentStatusFixture({
    planes: { records: "moved", broker: "moved", room: "moved" },
  });

  it("opens Personal's review of what is on hold, not the retrospective", async () => {
    const recorded: string[] = [];
    renderSessionWith(MOVED, readableHeldEntries(), recorded, {
      onOpenChange: vi.fn(),
      evidenceAt: EVIDENCE_AT,
    });

    const dialog = await findPersonalReview();
    expect(within(dialog).getByText("Commands on hold")).toBeTruthy();
    expect(
      await within(dialog).findByTestId("retrospective-held-var-1"),
    ).toBeTruthy();
    expect(within(dialog).getByTestId("retrospective-held-var-2")).toBeTruthy();
    expectNoRetrospective(dialog);
    expect(recorded).toEqual([]);
  });

  it("answers Approve through the account's review, and records nothing", async () => {
    const recorded: string[] = [];
    const view = renderSessionWith(MOVED, readableHeldEntries(), recorded, {
      onOpenChange: vi.fn(),
      evidenceAt: EVIDENCE_AT,
    });

    const dialog = await findPersonalReview();
    fireEvent.click(
      await within(dialog).findByTestId("retrospective-held-var-1-approve"),
    );

    await waitFor(() => expect(applyRequests(view.requests)).toHaveLength(1));
    expect(applyRequests(view.requests)[0]).toMatchObject({
      method: "POST",
      url: `${view.authnBaseUrl}/api/v3/environments/env-personal/review/held/var-1/apply`,
    });
    expect(recorded).toEqual([]);
  });

  it.each([
    [
      "reads local",
      environmentStatusFixture({
        planes: { records: "local", broker: "local", room: "local" },
      }),
      false,
    ],
    [
      "has stopped sharing",
      environmentStatusFixture({
        planes: { records: "stopped", broker: "stopped", room: "stopped" },
        stoppedAt: Date.UTC(2026, 9, 21, 12),
      }),
      false,
    ],
    ["cannot be read", environmentStatusFixture({}), true],
  ])(
    "opens Personal's review for a computer that %s",
    async (_reading, status, statusFails) => {
      const recorded: string[] = [];
      renderSessionWith(status, readableHeldEntries(), recorded, {
        onOpenChange: vi.fn(),
        evidenceAt: EVIDENCE_AT,
        statusFails,
      });

      const dialog = await findPersonalReview();
      expect(
        await within(dialog).findByTestId("retrospective-held-var-1"),
      ).toBeTruthy();
      expectNoRetrospective(dialog);
      expect(recorded).toEqual([]);
    },
  );
});

describe("<RetrospectiveSession /> an upload no person accepted", () => {
  it("opens the retrospective with the evidence line and records that it was shown", async () => {
    const recorded: string[] = [];
    renderSessionWith(SHARED_UNRECORDED, heldChoiceEntries(), recorded, {
      onOpenChange: vi.fn(),
      evidenceAt: EVIDENCE_AT,
    });

    const sheet = await screen.findByTestId("retrospective-sheet");
    expect(within(sheet).getByText(/What an earlier version/)).toBeTruthy();
    expect(
      await within(sheet).findByText(
        /shared this computer's settings into Personal .+ without asking\./,
      ),
    ).toBeTruthy();
    await waitFor(() => expect(recorded).toEqual(["shown"]));
  });

  it("dates the upload from the computer it came from, never the one reading", async () => {
    renderSessionWith(SHARED_UNRECORDED, heldChoiceEntries(), [], {
      onOpenChange: vi.fn(),
      evidenceAt: READER_AT,
      source: { evidenceAt: SOURCE_AT },
    });

    const sheet = await screen.findByTestId("retrospective-sheet");
    const line = await within(sheet).findByText(
      /shared this computer's settings into Personal .+ without asking\./,
    );
    expect(line.textContent).toBe(
      `An earlier version of Traycer shared this computer's settings into Personal ${onSettingsDate(SOURCE_AT)} without asking.`,
    );
  });

  it.each([
    ["reads no date", { evidenceAt: null }],
    ["cannot be read", "review-fails" as const],
  ])(
    "says the date wasn't recorded when the computer it came from %s, though the reader has one",
    async (_reading, source) => {
      renderSessionWith(SHARED_UNRECORDED, heldChoiceEntries(), [], {
        onOpenChange: vi.fn(),
        evidenceAt: READER_AT,
        source,
      });

      const sheet = await screen.findByTestId("retrospective-sheet");
      const line = await within(sheet).findByText(/the date wasn't recorded/);
      expect(line.textContent).toBe(
        "An earlier version of Traycer shared this computer's settings into Personal without asking; the date wasn't recorded.",
      );
    },
  );
});

describe("<RetrospectiveSession /> before the source computer's planes are known", () => {
  it("draws nothing while its status is unanswered, then the retrospective once it reads shared_unrecorded", async () => {
    const view = renderSessionWith(SHARED_UNRECORDED, heldChoiceEntries(), [], {
      onOpenChange: vi.fn(),
      holdStatus: true,
    });
    await waitFor(() => expect(view.statusReads()).toBeGreaterThan(0));

    // Neither sheet draws: Personal's review would have started its list
    // read in the same render that read the status.
    expect(view.listReads()).toBe(0);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(reviewReads(view.requests)).toEqual([]);

    view.releaseStatus();

    expect(await screen.findByTestId("retrospective-sheet")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Review" })).toBeNull();
  });
});

const LEAVE_PROFILE: EnvironmentMovePersonalProfile = {
  providerId: "codex",
  profileId: "folder-one",
  label: "Work",
  signIn: "offered",
  shared: false,
};

/** The leave's provider metadata and a sign-in that stages for the Stop. */
function leaveSignInHandlers(
  stop: () => Promise<EnvironmentMoveStopResponseV11>,
): MockHandlerMap<HostRpcRegistry> {
  const providers: ResponseOfMethod<HostRpcRegistry, "providers.list"> = {
    providers: [
      {
        ...providerState({
          providerId: "codex",
          authStatus: "unauthenticated",
          profiles: [],
        }),
        cliBinaryResolved: true,
        candidates: [
          {
            kind: "bundled",
            path: "/usr/bin/codex",
            version: "1.0.0",
            available: true,
            versionPending: false,
          },
        ],
      },
    ],
    native: null,
    shownCopy: null,
    shownRows: null,
    removedProfiles: [],
  };
  return {
    "environment.move.stopPreview": () => ({
      managed: [],
      needsChoice: [],
      personalProfiles: [LEAVE_PROFILE],
    }),
    "providers.list": () => providers,
    "providers.startLogin": () => ({
      url: null,
      started: true,
      profileId: "held-admission",
      userCode: null,
      failure: null,
      pending: null,
      pack: null,
      targetRefusal: null,
    }),
    "providers.awaitLogin": () => ({
      state: null,
      existingProfileId: null,
      codeRejected: false,
      refusal: null,
      installation: null,
      profileOutcome: { kind: "staged-for-leave", profileId: "folder-one" },
    }),
    "environment.move.stop": stop,
  };
}

/** A Stop pressed with a sign-in kept, then its sheet closed by X while the Stop is out. */
async function closeStopSheetWhilePending(): Promise<{
  readonly answer: PromiseWithResolvers<EnvironmentMoveStopResponseV11>;
}> {
  const answer = Promise.withResolvers<EnvironmentMoveStopResponseV11>();
  const requested = Promise.withResolvers<void>();
  renderSessionWith(SHARED_UNRECORDED, [], [], {
    onOpenChange: vi.fn(),
    fullManifest: true,
    toaster: true,
    extraHandlers: leaveSignInHandlers(() => {
      requested.resolve();
      return answer.promise;
    }),
  });

  fireEvent.click(await screen.findByTestId("retrospective-stop-sharing"));
  const row = await screen.findByTestId("personal-leave-codex-folder-one");
  fireEvent.click(within(row).getByRole("button", { name: "Sign in" }));
  fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
  expect(await screen.findByText("Signed in")).toBeTruthy();
  fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
  await requested.promise;

  const sheet = screen.getByTestId("stop-sharing-sheet");
  fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
  await waitFor(() =>
    expect(screen.queryByTestId("stop-sharing-sheet")).toBeNull(),
  );
  return { answer };
}

describe("<RetrospectiveSession /> a Stop pressed on the retrospective", () => {
  it("still reports a sign-in it could not keep after the Stop turns the computer's planes to stopped", async () => {
    let answerStop: (answer: EnvironmentMoveStopResponseV11) => void = () =>
      undefined;
    let stopPressed = false;
    const view = renderSessionWith(SHARED_UNRECORDED, [], [], {
      onOpenChange: vi.fn(),
      fullManifest: true,
      toaster: true,
      extraHandlers: leaveSignInHandlers(
        () =>
          new Promise((resolve) => {
            stopPressed = true;
            answerStop = resolve;
          }),
      ),
    });

    fireEvent.click(await screen.findByTestId("retrospective-stop-sharing"));
    const row = await screen.findByTestId("personal-leave-codex-folder-one");
    fireEvent.click(within(row).getByRole("button", { name: "Sign in" }));
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("Signed in")).toBeTruthy();
    fireEvent.click(screen.getByTestId("stop-sharing-confirm"));
    await waitFor(() => expect(stopPressed).toBe(true));

    // The Stop turns the planes to stopped while its answer is on the way.
    view.setStatus(
      environmentStatusFixture({
        planes: { records: "stopped", broker: "stopped", room: "stopped" },
        stoppedAt: Date.UTC(2026, 9, 21, 12),
      }),
    );
    await act(() => view.rereadAll());
    await waitFor(() =>
      expect(screen.queryByTestId("retrospective-sheet")).toBeNull(),
    );

    answerStop({
      outcome: "stopped",
      profileResults: [
        {
          providerId: "codex",
          profileId: "folder-one",
          signIn: "installation-failed",
        },
      ],
    });

    expect(
      await screen.findByText(
        "The sign-in for Work wasn't kept. It works until Codex asks for a new sign-in.",
      ),
    ).toBeTruthy();
  });

  it("reports a sign-in it could not keep after its closed sheet's Stop succeeds", async () => {
    const { answer } = await closeStopSheetWhilePending();

    await act(async () => {
      answer.resolve({
        outcome: "stopped",
        profileResults: [
          {
            providerId: "codex",
            profileId: "folder-one",
            signIn: "installation-failed",
          },
        ],
      });
      await answer.promise;
    });

    const line =
      "The sign-in for Work wasn't kept. It works until Codex asks for a new sign-in.";
    expect(await screen.findByText(line)).toBeTruthy();
    expect(screen.getAllByText(line)).toHaveLength(1);
  });

  it("keeps the stop failure toast when its sheet closes while Stop is pending", async () => {
    const { answer } = await closeStopSheetWhilePending();

    await act(async () => {
      answer.reject(new Error("The computer refused to stop sharing."));
      await answer.promise.catch(() => undefined);
    });

    const failure = "Couldn't stop using Personal on this computer.";
    expect(await screen.findByText(failure)).toBeTruthy();
    expect(screen.getAllByText(failure)).toHaveLength(1);
  });
});

describe("<RetrospectiveSession /> a source computer the window cannot reach", () => {
  it("opens Personal's review without asking the computer for its status", async () => {
    const recorded: string[] = [];
    const view = renderSessionWith(
      SHARED_UNRECORDED,
      readableHeldEntries(),
      recorded,
      {
        onOpenChange: vi.fn(),
        evidenceAt: EVIDENCE_AT,
        source: "no-manifest",
      },
    );

    const dialog = await findPersonalReview();
    expect(
      await within(dialog).findByTestId("retrospective-held-var-1"),
    ).toBeTruthy();
    expectNoRetrospective(dialog);
    expect(view.sourceStatusReads()).toBe(0);
    expect(recorded).toEqual([]);
  });
});

describe("<RetrospectiveSession /> a Personal that could not be found", () => {
  const MOVED = environmentStatusFixture({
    planes: { records: "moved", broker: "moved", room: "moved" },
  });

  it("says the settings could not be read, and Retry opens Personal's review once the list answers", async () => {
    const view = renderSessionWith(MOVED, readableHeldEntries(), [], {
      onOpenChange: vi.fn(),
      listFails: true,
    });

    const unread = await findPersonalReview();
    expect(
      within(unread).getByText("Couldn't read these settings."),
    ).toBeTruthy();
    expect(within(unread).queryByTestId("retrospective-held-var-1")).toBeNull();

    view.setListAnswering(true);
    fireEvent.click(within(unread).getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(unread.isConnected).toBe(false));
    const dialog = await findPersonalReview();
    expect(
      await within(dialog).findByTestId("retrospective-held-var-1"),
    ).toBeTruthy();
    expect(
      within(dialog).queryByText("Couldn't read these settings."),
    ).toBeNull();
  });
});

describe("<RetrospectiveSession /> commands on hold", () => {
  const SHARED = environmentStatusFixture({
    planes: { records: "shared_unrecorded", broker: "local", room: "local" },
  });

  it("lists held commands under Commands on hold with available details", async () => {
    renderSession(
      SHARED,
      [
        entryOf({
          entryId: "mcp-1",
          reason: "executable_entry",
          kind: "mcp_server",
          key: "github",
          command: "npx -y @acme/github-mcp --readonly",
        }),
        entryOf({
          entryId: "mcp-2",
          reason: "executable_entry",
          kind: "mcp_server",
          key: "legacy",
          command: "node ./legacy",
        }),
      ],
      [],
    );

    const commands = await screen.findByTestId("retrospective-held-commands");
    expect(within(commands).getByText("Commands on hold")).toBeTruthy();
    const rowLine = (id: string): string => {
      const line = within(commands)
        .getByTestId(`retrospective-held-${id}`)
        .querySelector("p");
      if (line === null) throw new Error(`Missing held row line for ${id}`);
      return line.textContent;
    };
    expect(rowLine("mcp-1")).toBe(
      `github (MCP server) runs npx -y @acme/github-mcp --readonly. ${COMMAND_DETAIL_TAIL}`,
    );
    expect(rowLine("mcp-2")).toBe(
      `legacy (MCP server) runs node ./legacy. ${COMMAND_DETAIL_TAIL}`,
    );
  });

  it.each([
    ["managed_profile", "claude:work", null, "claude:work (managed profile)"],
    ["pack_policy", "pack-a", null, "pack-a (pack policy)"],
    [
      "variable",
      "NODE_ENV",
      "production",
      "NODE_ENV (variable) changes how programs start: NODE_ENV=production. Once approved, every computer and sandbox running Personal starts programs with it.",
    ],
  ])(
    "words a held %s by what it is and what approving it does",
    async (kind, key, value, line) => {
      renderSession(
        SHARED,
        [
          entryOf({
            entryId: "held-1",
            reason: "executable_entry",
            kind,
            key,
            value,
          }),
        ],
        [],
      );

      const row = await screen.findByTestId("retrospective-held-held-1");
      expect(row.querySelector("p")?.textContent).toBe(line);
    },
  );

  it("draws the masked held values from authn's review response", async () => {
    const EVERYWHERE = "every computer and sandbox running Personal";
    const cases: readonly {
      readonly entry: ReviewHeldEntry;
      readonly line: string;
    }[] = [
      {
        entry: entryOf({
          entryId: "future-1",
          kind: "future_widget",
          key: "review",
        }),
        line: "review (future widget)",
      },
      {
        entry: entryOf({
          entryId: "shell-1",
          kind: "shell",
          key: "shell",
          os: "macos",
          command: "/bin/zsh -l",
        }),
        line: "shell (shell for macOS) is what terminals and agents start in: /bin/zsh -l. Once approved, every macOS computer and sandbox running Personal uses it.",
      },
      {
        entry: entryOf({
          entryId: "shell-2",
          kind: "shell",
          key: "shell",
          os: "any",
        }),
        line: "shell (shell) is what terminals and agents start in: /bin/zsh. Once approved, every computer and sandbox running Personal uses it.",
      },
      {
        entry: entryOf({
          entryId: "setup-1",
          kind: "setup_script",
          key: "setup",
          command: "brew bundle",
        }),
        line: "setup (setup script) runs brew bundle when a sandbox first gets it or it changes. Once approved, it runs on every sandbox running Personal, never on a computer.",
      },
      {
        entry: entryOf({
          entryId: "setup-secret-1",
          kind: "setup_script",
          key: "setup-secret",
          command: "export API_KEY=abc123\nnpm ci",
        }),
        line: "setup-secret (setup script) runs export API_KEY=•••; npm ci when a sandbox first gets it or it changes. Once approved, it runs on every sandbox running Personal, never on a computer.",
      },
      {
        entry: entryOf({
          entryId: "agent-1",
          kind: "agent_definition",
          key: "reviewer",
        }),
        line: `reviewer (agent definition) describes an agent a provider can start. Once approved, ${EVERYWHERE} gets it.`,
      },
      {
        entry: entryOf({
          entryId: "env-1",
          kind: "env_override",
          key: "claude:NODE_OPTIONS",
          harness: "claude",
          value: "--inspect",
        }),
        line: `NODE_OPTIONS (variable) changes how Claude Code starts: NODE_OPTIONS=--inspect. Once approved, ${EVERYWHERE} starts Claude Code with it.`,
      },
      {
        entry: entryOf({
          entryId: "var-1",
          kind: "variable",
          key: "PATH_EXTRA",
        }),
        line: `PATH_EXTRA (variable) changes how programs start: PATH_EXTRA=setting. Once approved, ${EVERYWHERE} starts programs with it.`,
      },
    ];
    renderSession(
      SHARED,
      cases.map(({ entry }) => ({ ...entry, reason: "executable_entry" })),
      [],
    );

    const commands = await screen.findByTestId("retrospective-held-commands");
    for (const { entry, line } of cases) {
      const rowLine = within(commands)
        .getByTestId(`retrospective-held-${entry.entryId}`)
        .querySelector("p");
      expect(rowLine).not.toBeNull();
      expect(rowLine?.textContent).toBe(line);
    }
  });
});

describe("<RetrospectiveSession /> an authn refusal for a held choice", () => {
  it("discards a held choice through authn with its hold revision", async () => {
    const view = renderSessionWith(
      environmentStatusFixture({
        planes: {
          records: "shared_unrecorded",
          broker: "local",
          room: "local",
        },
      }),
      [
        entryOf({
          entryId: "hook-1",
          reason: "executable_entry",
          kind: "hook",
          key: "notify",
          heldRevision: 8,
          liveRevision: 3,
        }),
      ],
      [],
      { onOpenChange: vi.fn() },
    );

    fireEvent.click(
      await screen.findByTestId("retrospective-held-hook-1-discard"),
    );

    await waitFor(() => {
      expect(applyRequests(view.requests)).toHaveLength(1);
      expect(screen.queryByTestId("retrospective-held-hook-1")).toBeNull();
    });
    expect(reviewReads(view.requests)[0]).toEqual({
      method: "GET",
      url: `${view.authnBaseUrl}/api/v3/environments/env-personal/review?include=operation`,
      body: null,
    });
    expect(applyRequests(view.requests)).toEqual([
      {
        method: "POST",
        url: `${view.authnBaseUrl}/api/v3/environments/env-personal/review/held/hook-1/discard`,
        body: { revision: 8 },
      },
    ]);
  });

  it("says the person no longer has access, and keeps the sheet open", async () => {
    const onOpenChange = vi.fn<(open: boolean) => void>();
    const view = renderSessionWith(
      environmentStatusFixture({
        planes: {
          records: "shared_unrecorded",
          broker: "local",
          room: "local",
        },
      }),
      [
        entryOf({
          entryId: "hook-1",
          reason: "executable_entry",
          kind: "hook",
          key: "notify",
          heldRevision: 8,
          liveRevision: 3,
        }),
      ],
      [],
      {
        onOpenChange,
        applyAnswer: {
          status: 403,
          text: JSON.stringify({ error: "This change needs permission." }),
        },
      },
    );

    const row = await screen.findByTestId("retrospective-held-hook-1");
    fireEvent.click(within(row).getByRole("button", { name: "Approve" }));

    await waitFor(() => expect(applyRequests(view.requests)).toHaveLength(1));
    expect(applyRequests(view.requests)).toEqual([
      {
        method: "POST",
        url: `${view.authnBaseUrl}/api/v3/environments/env-personal/review/held/hook-1/apply`,
        body: { revision: 8, expectedLiveRevision: 3 },
      },
    ]);
    expect((await screen.findByRole("status")).textContent).toBe(
      "You no longer have access to change these settings.",
    );
    expect(screen.getByTestId("retrospective-sheet")).toBeTruthy();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("<RetrospectiveSession /> an inventory that cannot be read", () => {
  it("says where the settings could not be read, and Retry brings the rows", async () => {
    const entries = [
      entryOf({
        entryId: "hook-1",
        reason: "executable_entry",
        kind: "hook",
        key: "notify",
      }),
    ];
    const view = renderSessionWith(
      environmentStatusFixture({
        planes: {
          records: "shared_unrecorded",
          broker: "local",
          room: "local",
        },
      }),
      entries,
      [],
      {
        onOpenChange: vi.fn(),
        readsFail: true,
      },
    );
    const sheet = await screen.findByTestId("retrospective-sheet");
    expect((await within(sheet).findByRole("status")).textContent).toBe(
      "Couldn't read Old laptop's settings.Retry",
    );
    expect(screen.queryByTestId("retrospective-held-hook-1")).toBeNull();

    view.answerReads();
    fireEvent.click(within(sheet).getByRole("button", { name: "Retry" }));

    expect(await screen.findByTestId("retrospective-held-hook-1")).toBeTruthy();
  });
});

describe("<RetrospectiveSession /> a held Approve that conflicts", () => {
  const SHARED = environmentStatusFixture({
    planes: { records: "shared_unrecorded", broker: "local", room: "local" },
  });

  it("disables only that row's Approve and sends nothing on another press", async () => {
    const view = renderSessionWith(SHARED, heldChoiceEntries(), [], {
      onOpenChange: vi.fn(),
      applyAnswer: REVISION_CONFLICT_ANSWER,
    });
    const approve = await screen.findByTestId(
      "retrospective-held-hook-1-approve",
    );
    await screen.findByTestId("retrospective-held-hook-2-approve");

    fireEvent.click(approve);

    await waitFor(() => expect(applyRequests(view.requests)).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen
          .getByTestId("retrospective-held-hook-1-approve")
          .hasAttribute("disabled"),
      ).toBe(true),
    );
    expect(
      screen
        .getByTestId("retrospective-held-hook-1-discard")
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(
      screen
        .getByTestId("retrospective-held-hook-2-approve")
        .hasAttribute("disabled"),
    ).toBe(false);

    fireEvent.click(screen.getByTestId("retrospective-held-hook-1-approve"));

    expect(applyRequests(view.requests)).toHaveLength(1);
  });

  it("offers Approve again after the sheet closes and opens", async () => {
    const view = renderSessionWith(SHARED, heldChoiceEntries(), [], {
      onOpenChange: vi.fn(),
      applyAnswer: REVISION_CONFLICT_ANSWER,
    });
    const approve = await screen.findByTestId(
      "retrospective-held-hook-1-approve",
    );
    fireEvent.click(approve);
    await waitFor(() => expect(applyRequests(view.requests)).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen
          .getByTestId("retrospective-held-hook-1-approve")
          .hasAttribute("disabled"),
      ).toBe(true),
    );

    act(() => view.rerender(false));
    await waitFor(() =>
      expect(
        screen.queryByTestId("retrospective-held-hook-1-approve"),
      ).toBeNull(),
    );
    act(() => view.rerender(true));

    await waitFor(() =>
      expect(
        screen
          .getByTestId("retrospective-held-hook-1-approve")
          .hasAttribute("disabled"),
      ).toBe(false),
    );
  });

  it("keeps Approve enabled when the held choice is gone", async () => {
    const view = renderSessionWith(SHARED, heldChoiceEntries(), [], {
      onOpenChange: vi.fn(),
      applyAnswer: { status: 404, text: JSON.stringify({ error: "gone" }) },
    });
    const approve = await screen.findByTestId(
      "retrospective-held-hook-1-approve",
    );

    fireEvent.click(approve);

    await waitFor(() => expect(applyRequests(view.requests)).toHaveLength(1));
    await waitFor(() => expect(approve.hasAttribute("disabled")).toBe(false));
  });

  it("keeps Approve enabled when a 409 does not name a live-item conflict", async () => {
    const view = renderSessionWith(SHARED, heldChoiceEntries(), [], {
      onOpenChange: vi.fn(),
      applyAnswer: {
        status: 409,
        text: JSON.stringify({ code: "hold_revision_conflict" }),
      },
    });
    const approve = await screen.findByTestId(
      "retrospective-held-hook-1-approve",
    );

    fireEvent.click(approve);

    await waitFor(() => expect(applyRequests(view.requests)).toHaveLength(1));
    expect(applyRequests(view.requests)[0]).toMatchObject({
      method: "POST",
      url: `${view.authnBaseUrl}/api/v3/environments/env-personal/review/held/hook-1/apply`,
      body: { revision: 1, expectedLiveRevision: 1 },
    });
    await waitFor(() => expect(approve.hasAttribute("disabled")).toBe(false));
  });

  it("does not apply a late conflict to the next opening", async () => {
    const view = renderSessionWith(SHARED, heldChoiceEntries(), [], {
      onOpenChange: vi.fn(),
      deferApply: true,
    });
    const approve = await screen.findByTestId(
      "retrospective-held-hook-1-approve",
    );
    fireEvent.click(approve);
    await waitFor(() => expect(applyRequests(view.requests)).toHaveLength(1));

    act(() => view.rerender(false));
    await waitFor(() =>
      expect(
        screen.queryByTestId("retrospective-held-hook-1-approve"),
      ).toBeNull(),
    );
    act(() => view.rerender(true));
    await screen.findByTestId("retrospective-held-hook-1-approve");

    act(() => view.resolveApply(REVISION_CONFLICT_ANSWER));

    await waitFor(() =>
      expect(
        screen
          .getByTestId("retrospective-held-hook-1-approve")
          .hasAttribute("disabled"),
      ).toBe(false),
    );
  });
});

describe("<RetrospectiveSession /> a hold decided on another device", () => {
  const SHARED = environmentStatusFixture({
    planes: { records: "shared_unrecorded", broker: "local", room: "local" },
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("drops a hold applied elsewhere on the next configuration revision while it stays open and focused", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const [applied, kept] = heldChoiceEntries();
    const view = renderSessionWith(SHARED, [applied, kept], [], {
      onOpenChange: vi.fn(),
    });
    await screen.findByTestId("retrospective-held-hook-1-approve");
    const readsBefore = reviewReads(view.requests).length;

    view.decideElsewhere([kept], "2");
    await act(() => vi.advanceTimersByTimeAsync(5_000));

    await waitFor(() =>
      expect(screen.queryByTestId("retrospective-held-hook-1")).toBeNull(),
    );
    expect(screen.getByTestId("retrospective-held-hook-2")).toBeTruthy();
    expect(reviewReads(view.requests).length).toBeGreaterThan(readsBefore);
  });

  it("drops a hold discarded elsewhere, which moves no revision, at the first press on it", async () => {
    const [discarded, kept] = heldChoiceEntries();
    const view = renderSessionWith(SHARED, [discarded, kept], [], {
      onOpenChange: vi.fn(),
      applyAnswer: {
        status: 404,
        text: JSON.stringify({ code: "held_entry_not_found" }),
      },
    });
    const approve = await screen.findByTestId(
      "retrospective-held-hook-1-approve",
    );

    view.decideElsewhere([kept], "1");
    fireEvent.click(approve);

    await waitFor(() =>
      expect(screen.queryByTestId("retrospective-held-hook-1")).toBeNull(),
    );
    expect(applyRequests(view.requests)).toHaveLength(1);
    expect(screen.getByTestId("retrospective-held-hook-2")).toBeTruthy();
  });
});
