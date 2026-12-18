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
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentMovePersonalProfile,
  EnvironmentMoveStopResponseV11,
} from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import { providerState } from "@/components/providers/__tests__/profile-pin-fixtures";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { RetrospectiveSession } from "@/components/settings/move/retrospective-session";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { onSettingsDate } from "@/lib/settings/settings-date";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import {
  mountTeamPage,
  personalPoolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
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
  usePhysicalHostOwnership: () => "not-team",
}));

vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: vi.fn(),
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  useOnePlanMoveStore.setState({
    request: null,
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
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

interface SessionHarness {
  readonly rerender: (open: boolean) => void;
  /** Answers what the computer's held `environment.status` read waits on. */
  readonly releaseStatus: () => void;
  /** What the computer's status reads from now on, once a read is made. */
  readonly setStatus: (status: EnvironmentStatusResponseV14) => void;
  /** Reads every active query again, as a poll or an invalidation does. */
  readonly rereadAll: () => Promise<void>;
  readonly statusReads: () => number;
  /** How many times the computer's own review was read. */
  readonly reviewReads: () => number;
}

function renderSession(
  status: EnvironmentStatusResponseV14,
  recorded: string[],
): SessionHarness {
  return renderSessionWith(status, recorded, { onOpenChange: vi.fn() });
}

function renderSessionWith(
  status: EnvironmentStatusResponseV14,
  recorded: string[],
  session: {
    readonly onOpenChange: (open: boolean) => void;
    /** The date the computer's own review gives for the upload; null reads none. */
    readonly evidenceAt?: number | null;
    /** The computer's review cannot be read. */
    readonly reviewFails?: boolean;
    /** `environment.status` is not answered until released. */
    readonly holdStatus?: boolean;
    /** Host methods beyond the review's, and the whole host's manifest. */
    readonly extraHandlers?: MockHandlerMap<HostRpcRegistry>;
    readonly fullManifest?: boolean;
    readonly toaster?: boolean;
  },
): SessionHarness {
  let currentStatus = status;
  let statusReads = 0;
  let reviewReads = 0;
  let releaseStatus: () => void = () => undefined;
  const statusGate =
    session.holdStatus === true
      ? new Promise<void>((resolve) => {
          releaseStatus = resolve;
        })
      : null;
  const handlers: MockHandlerMap<HostRpcRegistry> = {
    "environment.status": async () => {
      statusReads += 1;
      if (statusGate !== null) await statusGate;
      return currentStatus;
    },
    "environment.review": () => {
      reviewReads += 1;
      if (session.reviewFails === true)
        throw new Error("the review cannot be read");
      return {
        shownAt: null,
        acknowledgedAt: null,
        evidence: { version: null, at: session.evidenceAt ?? null },
        entries: [],
      };
    },
    "environment.list": () => ({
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
    }),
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
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "environment.status": { major: 1, minor: 1 },
    "environment.review": { major: 1, minor: 2 },
    "environment.review.record": { major: 1, minor: 0 },
    "environment.list": { major: 1, minor: 1 },
  });
  if (session.fullManifest === true)
    recordNegotiatedHostManifest(mockLocalHostEntry.hostId, fullHostManifest());
  harness.queryClient.setDefaultOptions({
    queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false },
    mutations: { retry: false },
  });
  const ui = (open: boolean) => (
    <harness.Wrapper>
      {session.toaster === true ? <Toaster /> : null}
      <RetrospectiveSession
        client={client}
        hostId={mockLocalHostEntry.hostId}
        hostName="Old laptop"
        open={open}
        onOpenChange={session.onOpenChange}
      />
    </harness.Wrapper>
  );
  const view = render(ui(true));
  return {
    rerender: (open) => view.rerender(ui(open)),
    releaseStatus: () => {
      releaseStatus();
    },
    setStatus: (next) => {
      currentStatus = next;
    },
    rereadAll: () => harness.queryClient.invalidateQueries(),
    statusReads: () => statusReads,
    reviewReads: () => reviewReads,
  };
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
      );

      fireEvent.click(
        await screen.findByTestId("retrospective-move-to-personal"),
      );
      expect(useOnePlanMoveStore.getState().request).toEqual({
        hostId: mockLocalHostEntry.hostId,
        from: "local",
        to: { kind: "personal" },
        picked: null,
        opening: 1,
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
    );

    expect(
      (await screen.findByTestId("retrospective-stop-sharing")).textContent,
    ).toBe("Stop using Personal on this computer");
  });
});

const SHARED_UNRECORDED = environmentStatusFixture({
  planes: { records: "shared_unrecorded", broker: "local", room: "local" },
});
const EVIDENCE_AT = Date.UTC(2026, 8, 14, 12);

describe("<RetrospectiveSession /> a computer that records no unasked upload", () => {
  it.each([
    [
      "moved",
      environmentStatusFixture({
        planes: { records: "moved", broker: "moved", room: "moved" },
      }),
    ],
    [
      "local",
      environmentStatusFixture({
        planes: { records: "local", broker: "local", room: "local" },
      }),
    ],
    [
      "stopped",
      environmentStatusFixture({
        planes: { records: "stopped", broker: "stopped", room: "stopped" },
        stoppedAt: Date.UTC(2026, 9, 21, 12),
      }),
    ],
  ])(
    "draws nothing and reads no review when its planes read %s",
    async (_reading, status) => {
      const recorded: string[] = [];
      const view = renderSession(status, recorded);

      await waitFor(() => expect(view.statusReads()).toBeGreaterThan(0));
      await act(() => view.rereadAll());

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByTestId("retrospective-sheet")).toBeNull();
      expect(view.reviewReads()).toBe(0);
      expect(recorded).toEqual([]);
    },
  );

  it("draws nothing when its status cannot be read", async () => {
    const recorded: string[] = [];
    const view = renderSessionWith(environmentStatusFixture({}), recorded, {
      onOpenChange: vi.fn(),
      extraHandlers: {
        "environment.status": () => {
          throw new Error("the status cannot be read");
        },
      },
    });

    await act(() => view.rereadAll());

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view.reviewReads()).toBe(0);
    expect(recorded).toEqual([]);
  });
});

describe("<RetrospectiveSession /> an upload no person accepted", () => {
  it("opens the retrospective with the evidence line, with no held row, and records that it was shown", async () => {
    const recorded: string[] = [];
    renderSessionWith(SHARED_UNRECORDED, recorded, {
      onOpenChange: vi.fn(),
      evidenceAt: EVIDENCE_AT,
    });

    const sheet = await screen.findByTestId("retrospective-sheet");
    expect(within(sheet).getByText(/What an earlier version/)).toBeTruthy();
    expect(
      await within(sheet).findByText(
        `An earlier version of Traycer shared this computer's settings into Personal ${onSettingsDate(EVIDENCE_AT)} without asking.`,
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId("retrospective-held-commands")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Review" })).toBeNull();
    await waitFor(() => expect(recorded).toEqual(["shown"]));
  });

  it("says the date wasn't recorded when the computer's own review reads none or cannot be read", async () => {
    renderSessionWith(SHARED_UNRECORDED, [], {
      onOpenChange: vi.fn(),
      evidenceAt: null,
    });

    const sheet = await screen.findByTestId("retrospective-sheet");
    const line = await within(sheet).findByText(/the date wasn't recorded/);
    expect(line.textContent).toBe(
      "An earlier version of Traycer shared this computer's settings into Personal without asking; the date wasn't recorded.",
    );
  });
});

describe("<RetrospectiveSession /> before the computer's planes are known", () => {
  it("draws nothing while its status is unanswered, then the retrospective once it reads shared_unrecorded", async () => {
    const view = renderSessionWith(SHARED_UNRECORDED, [], {
      onOpenChange: vi.fn(),
      holdStatus: true,
    });
    await waitFor(() => expect(view.statusReads()).toBeGreaterThan(0));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view.reviewReads()).toBe(0);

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
      acceptsCode: null,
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
  renderSessionWith(SHARED_UNRECORDED, [], {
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
    const view = renderSessionWith(SHARED_UNRECORDED, [], {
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
