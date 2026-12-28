import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  render,
  screen,
  type RenderResult,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  environmentA2aScreeningPolicyChangeSchema,
  type EnvironmentA2aScreeningPolicy,
  type EnvironmentA2aScreeningPolicyChange,
} from "@traycer/protocol/host/environment/configuration-contracts";
import {
  notifyManager,
  QueryObserver,
  type Query,
} from "@tanstack/react-query";
import { hostQueryKeys } from "@/lib/query-keys";
import type { A2aScreeningPolicyRead } from "@/hooks/environment/team/use-a2a-screening-policy-query";
import { useA2aReviewQueueStore } from "@/stores/a2a-review/a2a-review-queue-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import type { A2aReviewScreeningStatusResponse } from "@traycer/protocol/host/a2a-review/schemas";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { invalidateEnvironmentReads } from "@/hooks/environment/use-environment-cloud";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { useDiscardChanges } from "@/components/ui/use-discard-changes";
import { leaveSettings } from "@/lib/settings-leave";
import { useSettingsSectionStore } from "@/stores/tabs/settings-section-store";
import { TeamMessageReview } from "@/components/settings/environment/team-message-review";
import { accountsOn } from "@/lib/auth/__tests__/sign-in-accounts-test-support";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  mountSignedInTeamPage,
  personalPoolSource,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  TEAM_TEST_VIEWER,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "./team-configuration-test-support";

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));

// The status contract validates the id's shape.
const ENV_A = "env_AAAAAAAAAAAAAAAAAAAAAAAAAA";
const ENV_B = "env_BBBBBBBBBBBBBBBBBBBBBBBBBB";

function teamSource(
  role: "owner" | "admin" | "editor" | "viewer",
): Extract<ConfigurationSource, { kind: "pool" }> {
  const source = poolSource(role);
  if (source.kind !== "pool") throw new Error("Expected a team pool");
  return { ...source, environmentId: ENV_A };
}

const STATUS_HOST_ID = "22222222-2222-4222-8222-222222222222";
/** The host the editor asks for the Auto status: the app's effective host. */
const statusHost = vi.hoisted(() => ({
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => statusHost.client,
}));

afterEach(() => {
  statusHost.client = null;
  cleanup();
  vi.unstubAllEnvs();
  useA2aReviewQueueStore.getState().close();
  resetTeamPageHarness();
  resetNegotiatedManifests();
  screeningStatus.answer = () => ({ status: "ok", autoAvailable: true });
  screeningStatus.negotiated = true;
  screeningStatus.asked.length = 0;
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

const GET_METHOD = "environment.configuration.a2aScreeningPolicy.get";
const HUMAN_COPY =
  "Admins approve or reject messages from other environments before the bot sees them.";
const AUTO_COPY =
  "Auto checks messages from other environments, counting toward your team's usual AI usage. Admins review any message Auto flags, is unsure about, or can't check.";
const UNAVAILABLE = "Message review is unavailable right now.";

const putBodySchema = z.object({
  revision: z.string(),
  change: environmentA2aScreeningPolicyChangeSchema,
});

/** What the host answers `a2aReview.screening.status`, changed per test. */
const screeningStatus: {
  answer: (
    environmentId: string,
  ) =>
    | A2aReviewScreeningStatusResponse
    | Promise<A2aReviewScreeningStatusResponse>;
  /** Whether the host advertises the method. */
  negotiated: boolean;
  /** Every environment the host was asked about, in order. */
  readonly asked: string[];
  arrival: ArrivalSignal;
} = {
  answer: () => ({ status: "ok", autoAvailable: true }),
  negotiated: true,
  asked: [],
  arrival: deferred(),
};

/**
 * The page, with a host that negotiates `a2aReview.screening.status` and
 * answers it through the real contract, as the review queue's tests do.
 */
function mountWithStatus(source: ConfigurationSource): TeamPageHarness {
  const { client } = buildEnvironmentClient({
    hostId: STATUS_HOST_ID,
    handlers: {
      "a2aReview.screening.status": (request) => {
        screeningStatus.asked.push(request.environmentId);
        screeningStatus.arrival.resolve();
        screeningStatus.arrival = deferred();
        return screeningStatus.answer(request.environmentId);
      },
    },
  });
  statusHost.client = client;
  if (screeningStatus.negotiated)
    recordNegotiatedHostMethods(STATUS_HOST_ID, ["a2aReview.screening.status"]);
  return mountSignedInTeamPage(source, {});
}

function policyPath(environmentId: string): string {
  return `/api/v3/environments/${environmentId}/a2a-screening-policy`;
}

interface FakeAuthn {
  policy: EnvironmentA2aScreeningPolicy;
  /** Every body a PUT carried, in order. */
  readonly puts: z.infer<typeof putBodySchema>[];
  /** When set, the next PUT answers this instead of applying the change. */
  nextPut: { readonly status: number; readonly body: unknown } | null;
  /** When set, the next PUT is held until it resolves, then answered as usual. */
  holdNextPut: Promise<void> | null;
  /** Resolves with the next PUT's arrival; a fresh one is set when it does. */
  putArrived: Promise<void>;
  /** When set, the next GET is held until it resolves, answering the policy it found. */
  holdNextGet: Promise<void> | null;
  /** Resolves with the next GET's arrival; a fresh one is set when it does. */
  getArrived: Promise<void>;
  /** When set, every GET answers this. */
  failGets: { readonly status: number; readonly body: unknown } | null;
  /** What the held GET answers when released: a status, or a transport throw. */
  heldGetAnswer:
    | { readonly status: number; readonly body: unknown }
    | "throw"
    | null;
  gets: number;
}

interface ArrivalSignal {
  promise: Promise<void>;
  resolve: () => void;
}
function deferred(): ArrivalSignal {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function withChange(
  policy: EnvironmentA2aScreeningPolicy,
  change: EnvironmentA2aScreeningPolicyChange,
): EnvironmentA2aScreeningPolicy {
  switch (change.kind) {
    case "mode":
      return { ...policy, mode: change.mode };
    case "guide":
      return { ...policy, guide: change.guide };
    case "reset_guide":
      return { ...policy, guide: null };
  }
}

/**
 * authn's route for one environment's policy: a read of what is held, and a
 * write that refuses a revision other than the held one with `stale`, moves
 * the revision only when a change alters the policy, and answers the policy.
 */
function holdPolicy(
  harness: TeamPageHarness,
  environmentId: string,
  initial: EnvironmentA2aScreeningPolicy,
): FakeAuthn {
  let arrival = deferred();
  let getArrival = deferred();
  const authn: FakeAuthn = {
    policy: initial,
    puts: [],
    nextPut: null,
    holdNextPut: null,
    putArrived: arrival.promise,
    holdNextGet: null,
    getArrived: getArrival.promise,
    failGets: null,
    heldGetAnswer: null,
    gets: 0,
  };
  const json = (status: number, body: unknown) => ({
    status,
    text: JSON.stringify(body),
  });
  harness.cloudResponses.set(`GET ${policyPath(environmentId)}`, async () => {
    authn.gets += 1;
    const found = authn.policy;
    getArrival.resolve();
    getArrival = deferred();
    authn.getArrived = getArrival.promise;
    if (authn.holdNextGet !== null) {
      const held = authn.holdNextGet;
      authn.holdNextGet = null;
      await held;
      const answer = authn.heldGetAnswer;
      authn.heldGetAnswer = null;
      if (answer === "throw") throw new Error("The transport did not answer.");
      if (answer !== null) return json(answer.status, answer.body);
      return json(200, found);
    }
    if (authn.failGets !== null)
      return json(authn.failGets.status, authn.failGets.body);
    return json(200, found);
  });
  harness.cloudResponses.set(
    `PUT ${policyPath(environmentId)}`,
    async (request) => {
      const body = putBodySchema.parse(request.body);
      authn.puts.push(body);
      arrival.resolve();
      arrival = deferred();
      authn.putArrived = arrival.promise;
      if (authn.holdNextPut !== null) {
        const held = authn.holdNextPut;
        authn.holdNextPut = null;
        await held;
      }
      if (authn.nextPut !== null) {
        const answer = authn.nextPut;
        authn.nextPut = null;
        return json(answer.status, answer.body);
      }
      if (body.revision !== authn.policy.revision) {
        return json(409, {
          code: "a2a_screening_policy_stale",
          current: authn.policy,
        });
      }
      const next = withChange(authn.policy, body.change);
      if (
        next.mode !== authn.policy.mode ||
        next.guide !== authn.policy.guide
      ) {
        authn.policy = {
          ...next,
          revision: String(BigInt(authn.policy.revision) + 1n),
        };
      }
      return json(200, authn.policy);
    },
  );
  return authn;
}

const SAVED: EnvironmentA2aScreeningPolicy = {
  mode: "human",
  guide: "No customer data.",
  revision: "3",
};

function mountReview(
  source: ConfigurationSource,
  policy: EnvironmentA2aScreeningPolicy,
): { harness: TeamPageHarness; authn: FakeAuthn; view: RenderResult } {
  const harness = mountWithStatus(source);
  const authn = holdPolicy(harness, ENV_A, policy);
  const view = render(<TeamMessageReview />, { wrapper: harness.Wrapper });
  return { harness, authn, view };
}

function expectNoEditor(): void {
  expect(screen.queryByTestId("team-message-review-instructions")).toBeNull();
  expect(screen.queryByRole("button", { name: "Auto" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Human review" })).toBeNull();
}

/** Resolves once no read is in flight. */
async function readsIdle(harness: TeamPageHarness): Promise<void> {
  const client = harness.queryClient;
  await act(async () => {
    if (client.isFetching() !== 0) {
      await new Promise<void>((resolve) => {
        const stop = client.getQueryCache().subscribe(() => {
          if (client.isFetching() !== 0) return;
          stop();
          resolve();
        });
      });
    }
    await new Promise<void>((resolve) => notifyManager.schedule(resolve));
  });
}

/** A draft kept by a refused save, then a newer one: the state a loss must drop. */
async function conflictedDraft(authn: FakeAuthn): Promise<void> {
  await replaceInstructions("Mine, refused.");
  authn.policy = { ...SAVED, guide: "Theirs.", revision: "4" };
  await userEvent.click(save());
  await screen.findByTestId("team-message-review-unsaved");
  await replaceInstructions("A newer draft.");
}

/**
 * After the block hid itself: a 503, and a remount, bring nothing back; a
 * fresh 200 shows the server's value with nothing of the old editor.
 */
async function expectHiddenUntilFreshRead(
  harness: TeamPageHarness,
  authn: FakeAuthn,
  remount: () => void,
): Promise<void> {
  const heading = (): HTMLElement | null =>
    screen.queryByRole("heading", { name: "Message review" });
  await waitFor(() => {
    expect(heading()).toBeNull();
  });
  authn.failGets = { status: 503, body: {} };
  await refetchPolicy(harness);
  await readsIdle(harness);
  expect(heading()).toBeNull();

  remount();
  await readsIdle(harness);
  expectNoEditor();

  authn.failGets = null;
  await refetchPolicy(harness);
  await waitFor(() => {
    expect(instructionsValue()).toBe("Theirs.");
  });
  expect(screen.queryByDisplayValue("A newer draft.")).toBeNull();
  expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();
  expect(screen.queryByText(/Changed by/u)).toBeNull();
}

function instructions(): Promise<HTMLTextAreaElement> {
  return screen.findByTestId("team-message-review-instructions");
}

async function replaceInstructions(text: string): Promise<void> {
  const field = await instructions();
  await userEvent.clear(field);
  await userEvent.type(field, text);
}

function save(): HTMLElement {
  return screen.getByRole("button", { name: "Save" });
}

function pressed(name: string): boolean {
  return (
    screen.getByRole("button", { name }).getAttribute("aria-pressed") === "true"
  );
}

async function refetchPolicy(harness: TeamPageHarness): Promise<void> {
  const before = harness.cloudRequests.length;
  await act(() =>
    invalidateEnvironmentReads(harness.queryClient, [GET_METHOD]),
  );
  await readsIdle(harness);
  expect(harness.cloudRequests.length).toBeGreaterThan(before);
}

/**
 * Resolves once no write is in flight. A write's own callbacks run before the
 * mutation cache reports it settled, so anything it would draw has been drawn.
 */
async function writesSettled(harness: TeamPageHarness): Promise<void> {
  const { queryClient } = harness;
  const cache = queryClient.getMutationCache();
  await act(
    () =>
      new Promise<void>((resolve) => {
        if (queryClient.isMutating() === 0) {
          resolve();
          return;
        }
        const unsubscribe = cache.subscribe(() => {
          if (queryClient.isMutating() !== 0) return;
          unsubscribe();
          resolve();
        });
      }),
  );
}

const originOf =
  (environmentId: string) =>
  (query: Query): boolean => {
    const key = JSON.stringify(query.queryKey);
    return (
      key.includes(GET_METHOD) &&
      key.includes(`"environmentId":"${environmentId}"`)
    );
  };

function heldReads(
  harness: TeamPageHarness,
  environmentId: string,
): A2aScreeningPolicyRead[] {
  return harness.queryClient
    .getQueriesData<A2aScreeningPolicyRead>({
      predicate: originOf(environmentId),
    })
    .flatMap(([, data]) => (data === undefined ? [] : [data]));
}

function twoEnvironments(harness: TeamPageHarness) {
  const view = (source: ConfigurationSource) => (
    <ConfigurationSourceContext.Provider value={source}>
      <TeamMessageReview />
    </ConfigurationSourceContext.Provider>
  );
  const a = teamSource("admin");
  const b: ConfigurationSource = {
    ...a,
    environmentId: ENV_B,
    roomId: "room-b",
  };
  return {
    view,
    a,
    b,
    render: () => render(view(a), { wrapper: harness.Wrapper }),
  };
}

/** The queries that read the Auto status. */
function statusQueries(harness: TeamPageHarness): Query[] {
  return harness.queryClient
    .getQueryCache()
    .getAll()
    .filter((query) =>
      JSON.stringify(query.queryKey).includes("a2aReview.screening.status"),
    );
}

/** The Auto segment, once the status read has made it choosable. */
async function enabledAuto(): Promise<HTMLElement> {
  await waitFor(() => {
    expect(
      screen.getByRole("button", { name: "Auto" }).hasAttribute("disabled"),
    ).toBe(false);
  });
  return screen.getByRole("button", { name: "Auto" });
}

const AUTO_UNAVAILABLE = /Auto isn.t available to turn on right now\./u;

describe("TeamMessageReview", () => {
  it("asks once on close with a pending Rules edit and unsaved Judge instructions", async () => {
    const harness = mountWithStatus(teamSource("admin"));
    holdPolicy(harness, ENV_A, SAVED);
    function SettingsWithDirtyRules() {
      const { question } = useDiscardChanges("rules");
      return (
        <>
          {question}
          <TeamMessageReview />
        </>
      );
    }
    const view = render(<SettingsWithDirtyRules />, {
      wrapper: harness.Wrapper,
    });
    await replaceInstructions("My unsaved instructions");
    const close = vi.fn(view.unmount);
    act(() => leaveSettings("settings", close));
    expect(screen.getAllByTestId("confirm-destructive-dialog")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(close).not.toHaveBeenCalled();
    expect(instructionsValue()).toBe("My unsaved instructions");
    act(() => leaveSettings("settings", close));
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(close).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
  });

  it("asks before discarding typed text when leaving the review section", async () => {
    const harness = mountWithStatus(teamSource("admin"));
    holdPolicy(harness, ENV_A, SAVED);
    function ReviewSection() {
      const section = useSettingsSectionStore((state) => state.section);
      return section === "appearance" ? (
        <p>Appearance</p>
      ) : (
        <TeamMessageReview />
      );
    }
    const settings = useSettingsSectionStore.getState();
    const view = render(<ReviewSection />, { wrapper: harness.Wrapper });
    await replaceInstructions("My unsaved instructions");
    act(() => settings.setSection("appearance"));
    await userEvent.click(
      await screen.findByRole("button", { name: "Keep editing" }),
    );
    expect(instructionsValue()).toBe("My unsaved instructions");
    await replaceInstructions("No customer data.");
    act(() => settings.setSection("appearance"));
    expect(screen.getByText("Appearance")).toBeTruthy();
    view.unmount();
    settings.setSection(settings.section);
  });

  describe("saving", () => {
    it("saves the mode against the revision read and shows the new mode's copy", async () => {
      const { authn } = mountReview(teamSource("admin"), SAVED);
      expect(await screen.findByText(HUMAN_COPY)).toBeTruthy();
      expect(pressed("Human review")).toBe(true);

      await userEvent.click(await enabledAuto());

      expect(await screen.findByText(AUTO_COPY)).toBeTruthy();
      expect(pressed("Auto")).toBe(true);
      expect(authn.puts).toEqual([
        { revision: "3", change: { kind: "mode", mode: "auto" } },
      ]);
    });

    it("saves the instructions and shows them as saved", async () => {
      const { authn } = mountReview(teamSource("admin"), SAVED);
      await replaceInstructions("Never share secrets.");

      await userEvent.click(save());

      await waitFor(() => {
        expect(authn.policy.guide).toBe("Never share secrets.");
      });
      expect(authn.puts).toEqual([
        {
          revision: "3",
          change: { kind: "guide", guide: "Never share secrets." },
        },
      ]);
      await waitFor(() => {
        expect(save().hasAttribute("disabled")).toBe(true);
      });
      expect((await instructions()).value).toBe("Never share secrets.");
      const settings = useSettingsSectionStore.getState();
      const next = settings.section === "appearance" ? "general" : "appearance";
      act(() => settings.setSection(next));
      expect(useSettingsSectionStore.getState().section).toBe(next);
      act(() => settings.setSection(settings.section));
      expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();
    });

    it("resets only the instructions, through the confirm dialog", async () => {
      const { authn } = mountReview(teamSource("admin"), {
        ...SAVED,
        mode: "auto",
      });
      await instructions();

      await userEvent.click(screen.getByRole("button", { name: "Reset" }));
      expect(authn.puts).toEqual([]);
      await userEvent.click(
        within(
          await screen.findByTestId("confirm-destructive-dialog"),
        ).getByRole("button", { name: "Reset" }),
      );

      await waitFor(() => {
        expect(authn.policy.guide).toBeNull();
      });
      expect(authn.puts).toEqual([
        { revision: "3", change: { kind: "reset_guide" } },
      ]);
      expect(authn.policy.mode).toBe("auto");
      await waitFor(() => {
        expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
      });
      expect(pressed("Auto")).toBe(true);
      expect((await instructions()).value).toBe("");
    });

    it.each([
      ["empty", ""],
      ["only spaces", "  "],
    ])(
      "saves an emptied field (%s) as a reset, through the confirm dialog",
      async (_, text) => {
        const { authn } = mountReview(teamSource("admin"), SAVED);
        await userEvent.clear(await instructions());
        if (text !== "") await userEvent.type(await instructions(), text);

        await userEvent.click(save());
        const dialog = await screen.findByTestId("confirm-destructive-dialog");
        expect(authn.puts).toEqual([]);
        await userEvent.click(
          within(dialog).getByRole("button", { name: "Reset" }),
        );

        await waitFor(() => {
          expect(authn.policy.guide).toBeNull();
        });
        expect(authn.puts).toEqual([
          { revision: "3", change: { kind: "reset_guide" } },
        ]);
        await waitFor(() => {
          expect(instructionsValue()).toBe("");
        });
        expect(save().hasAttribute("disabled")).toBe(true);
      },
    );

    it("leaves Reset disabled while no instructions are saved, even with a draft", async () => {
      mountReview(teamSource("admin"), { ...SAVED, guide: null });
      await replaceInstructions("A draft.");

      expect(
        screen.getByRole("button", { name: "Reset" }).hasAttribute("disabled"),
      ).toBe(true);
      expect(save().hasAttribute("disabled")).toBe(false);
    });

    it("reads a save that changed nothing as saved, not as a conflict or a failure", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await replaceInstructions("No customer data. ");
      // authn normalizes the text back to what it holds: the revision stays.
      authn.nextPut = { status: 200, body: SAVED };
      const arrived = authn.putArrived;

      await userEvent.click(save());
      await arrived;
      await writesSettled(harness);

      expect(save().hasAttribute("disabled")).toBe(true);
      expect(instructionsValue()).toBe("No customer data.");
      expect(screen.queryByText(/Changed by/u)).toBeNull();
      expect(screen.queryByText(UNAVAILABLE)).toBeNull();
      expect(authn.puts).toHaveLength(1);
    });
  });

  describe("instructions across mode changes", () => {
    it("keeps saved instructions through Human review and Auto", async () => {
      mountReview(teamSource("admin"), SAVED);
      expect((await instructions()).value).toBe("No customer data.");

      await userEvent.click(await enabledAuto());
      await waitFor(() => {
        expect(pressed("Auto")).toBe(true);
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Human review" }),
      );
      await waitFor(() => {
        expect(pressed("Human review")).toBe(true);
      });

      expect((await instructions()).value).toBe("No customer data.");
    });

    it("keeps a dirty draft through this person's own mode change and saves it without a conflict", async () => {
      const { authn } = mountReview(teamSource("admin"), SAVED);
      await replaceInstructions("Draft in progress.");

      await userEvent.click(await enabledAuto());
      await waitFor(() => {
        expect(pressed("Auto")).toBe(true);
      });
      expect((await instructions()).value).toBe("Draft in progress.");
      expect(authn.policy.revision).toBe("4");

      await userEvent.click(save());

      await waitFor(() => {
        expect(authn.policy.guide).toBe("Draft in progress.");
      });
      expect(authn.puts).toEqual([
        { revision: "3", change: { kind: "mode", mode: "auto" } },
        {
          revision: "4",
          change: { kind: "guide", guide: "Draft in progress." },
        },
      ]);
      expect(screen.queryByText(/Changed by/u)).toBeNull();
      expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();
    });
  });

  describe("another Admin's change", () => {
    it("shows the conflict and the held instructions on a stale save, keeps the person's text read-only and sends nothing again", async () => {
      const { authn } = mountReview(teamSource("admin"), SAVED);
      await replaceInstructions("My version.");
      const theirs: EnvironmentA2aScreeningPolicy = {
        mode: "human",
        guide: "Their version.",
        revision: "4",
      };
      authn.policy = theirs;

      await userEvent.click(save());

      expect(
        await screen.findByText(/Changed by another member/u),
      ).toBeTruthy();
      await waitFor(() => {
        expect(instructionsValue()).toBe("Their version.");
      });
      const unsaved = await screen.findByTestId("team-message-review-unsaved");
      expect((unsaved as HTMLTextAreaElement).value).toBe("My version.");
      expect(unsaved.hasAttribute("readonly")).toBe(true);
      expect(authn.puts).toEqual([
        { revision: "3", change: { kind: "guide", guide: "My version." } },
      ]);
      expect(authn.policy).toEqual(theirs);
    });

    it("keeps unsaved text when their save arrives by refetch, and a save then meets stale", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await replaceInstructions("My version.");

      authn.policy = {
        mode: "human",
        guide: "Their version.",
        revision: "4",
      };
      await refetchPolicy(harness);

      expect(instructionsValue()).toBe("My version.");
      expect(screen.queryByText(/Changed by/u)).toBeNull();

      await userEvent.click(save());

      expect(
        await screen.findByText(/Changed by another member/u),
      ).toBeTruthy();
      expect(authn.puts).toEqual([
        { revision: "3", change: { kind: "guide", guide: "My version." } },
      ]);
      await waitFor(() => {
        expect(instructionsValue()).toBe("Their version.");
      });
      expect(authn.policy.guide).toBe("Their version.");
    });
  });

  describe("losing standing", () => {
    it("hides the block when a write answers forbidden", async () => {
      const { authn } = mountReview(teamSource("admin"), SAVED);
      await screen.findByText(HUMAN_COPY);
      authn.nextPut = { status: 403, body: {} };
      authn.failGets = { status: 403, body: {} };

      await userEvent.click(await enabledAuto());

      await waitFor(() => {
        expect(
          screen.queryByRole("heading", { name: "Message review" }),
        ).toBeNull();
      });
      expect(authn.puts).toHaveLength(1);
    });

    it("hides the block when the read answers 403", async () => {
      const harness = mountWithStatus(teamSource("admin"));
      let reads = 0;
      harness.cloudResponses.set(`GET ${policyPath(ENV_A)}`, () => {
        reads += 1;
        return { status: 403, text: "{}" };
      });
      render(<TeamMessageReview />, { wrapper: harness.Wrapper });

      await waitFor(() => {
        expect(reads).toBeGreaterThan(0);
      });
      await waitFor(() => {
        expect(
          screen.queryByRole("heading", { name: "Message review" }),
        ).toBeNull();
      });
    });

    it.each([
      ["environment_not_found", 404, { code: "environment_not_found" }],
      ["a 401", 401, {}],
    ])(
      "says message review is unavailable, not a conflict, when a write answers %s",
      async (_name, status, body) => {
        const { authn } = mountReview(teamSource("admin"), SAVED);
        await screen.findByText(HUMAN_COPY);
        authn.nextPut = { status, body };
        authn.failGets = { status, body };

        await userEvent.click(await enabledAuto());

        expect(await screen.findByText(UNAVAILABLE)).toBeTruthy();
        expect(screen.queryByText(/Changed by/u)).toBeNull();
        expect(
          screen.getByRole("heading", { name: "Message review" }),
        ).toBeTruthy();
      },
    );
  });

  describe("switching environments", () => {
    it("drops the draft and shows the other environment's policy", async () => {
      const harness = mountWithStatus(teamSource("admin"));
      holdPolicy(harness, ENV_A, SAVED);
      holdPolicy(harness, ENV_B, {
        mode: "auto",
        guide: "Other team's guide.",
        revision: "9",
      });
      const view = (source: ConfigurationSource) => (
        <ConfigurationSourceContext.Provider value={source}>
          <TeamMessageReview />
        </ConfigurationSourceContext.Provider>
      );
      const first = teamSource("admin");
      const second: ConfigurationSource = {
        ...first,
        environmentId: ENV_B,
        roomId: "room-b",
      };
      const { rerender } = render(view(first), { wrapper: harness.Wrapper });
      await replaceInstructions("Unsaved on the first team.");

      rerender(view(second));

      await waitFor(() => {
        expect(instructionsValue()).toBe("Other team's guide.");
      });
      expect(pressed("Auto")).toBe(true);
      expect(save().hasAttribute("disabled")).toBe(true);
    });
  });

  describe("a sign-in that ends", () => {
    async function dirtyState(authn: FakeAuthn): Promise<void> {
      await conflictedDraft(authn);
      await userEvent.click(screen.getByRole("button", { name: "Reset" }));
      await screen.findByTestId("confirm-destructive-dialog");
    }

    async function expectStartedClean(): Promise<void> {
      await waitFor(() => {
        expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
      });
      await waitFor(() => {
        expect(instructionsValue()).toBe("Theirs.");
      });
      expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();
      expect(screen.queryByText(/Changed by/u)).toBeNull();
    }

    it("starts another account clean", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      const accounts = accountsOn(harness);
      await dirtyState(authn);

      await accounts.signInAs("account-b", "family-b", "1");

      await expectStartedClean();
      expect(authn.puts).toHaveLength(1);
    });

    it("starts the same account clean when it signs out and in again", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      const accounts = accountsOn(harness);
      await dirtyState(authn);

      await accounts.signOut();
      await waitFor(() => {
        expect(
          screen.queryByRole("heading", { name: "Message review" }),
        ).toBeNull();
      });
      await accounts.signInAs(TEAM_TEST_VIEWER, "family-a", "1");

      await expectStartedClean();
    });

    it("starts clean when the same account signs in again with a new session family", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      const accounts = accountsOn(harness);
      await accounts.signInAs(TEAM_TEST_VIEWER, "family-a", "1");
      await dirtyState(authn);

      await accounts.signInAs(TEAM_TEST_VIEWER, "family-b", "1");

      await expectStartedClean();
    });

    it("keeps the draft through a token refresh of the same session", async () => {
      const { harness } = mountReview(teamSource("admin"), SAVED);
      const accounts = accountsOn(harness);
      await accounts.signInAs(TEAM_TEST_VIEWER, "family-a", "1");
      await replaceInstructions("Still mine.");

      await accounts.signInAs(TEAM_TEST_VIEWER, "family-a", "2");

      expect(instructionsValue()).toBe("Still mine.");
      expect(save().hasAttribute("disabled")).toBe(false);
    });

    it("keeps the draft through a notifications reset", async () => {
      mountReview(teamSource("admin"), SAVED);
      await replaceInstructions("Still mine.");

      act(() => {
        useCloudNotificationsStore.getState().reset();
      });

      expect(instructionsValue()).toBe("Still mine.");
      expect(save().hasAttribute("disabled")).toBe(false);
    });

    it.each([
      ["stale", "Theirs.", "4"],
      ["saved", "No customer data.", "3"],
    ])(
      "shows the next account nothing of a save that answers %s after the switch",
      async (_outcome, heldGuide, heldRevision) => {
        const { harness, authn } = mountReview(teamSource("admin"), SAVED);
        const accounts = accountsOn(harness);
        await replaceInstructions("Mine, in flight.");
        const release = deferred();
        authn.holdNextPut = release.promise;
        const arrived = authn.putArrived;
        await userEvent.click(save());
        await arrived;

        await accounts.signInAs("account-b", "family-b", "1");
        await replaceInstructions("B's own draft.");
        authn.policy = { ...SAVED, guide: heldGuide, revision: heldRevision };
        release.resolve();
        await writesSettled(harness);
        await refetchPolicy(harness);

        expect(screen.queryByText(/Changed by/u)).toBeNull();
        expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();
        expect(instructionsValue()).toBe("B's own draft.");
        expect(authn.puts).toHaveLength(1);
      },
    );
  });

  describe("whose read a guide came from", () => {
    it("shows no guide or control before the first read answers", async () => {
      const harness = mountWithStatus(teamSource("admin"));
      const authn = holdPolicy(harness, ENV_A, SAVED);
      const release = deferred();
      authn.holdNextGet = release.promise;
      const arrived = authn.getArrived;
      render(<TeamMessageReview />, { wrapper: harness.Wrapper });
      await arrived;

      expect(
        screen.getByRole("heading", { name: "Message review" }),
      ).toBeTruthy();
      expectNoEditor();

      release.resolve();

      expect(await instructions()).toBeTruthy();
    });

    it("never shows one account's guide to the next, nor to the first again, before a fresh read answers", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      const accounts = accountsOn(harness);
      expect(await instructions()).toBeTruthy();
      let previous = "No customer data.";

      for (const [userId, guide] of [
        ["account-b", "B's guide."],
        [TEAM_TEST_VIEWER, "A again."],
      ] as const) {
        const release = deferred();
        authn.policy = { ...SAVED, guide, revision: "9" };
        authn.holdNextGet = release.promise;
        const arrived = authn.getArrived;
        await accounts.signInAs(userId, `family-${userId}`, "1");
        await arrived;

        expectNoEditor();
        expect(screen.queryByDisplayValue(previous)).toBeNull();

        release.resolve();
        await waitFor(() => {
          expect(instructionsValue()).toBe(guide);
        });
        previous = guide;
      }
    });

    it("drops an old read of the first account that answers after the next one's", async () => {
      const harness = mountWithStatus(teamSource("admin"));
      const authn = holdPolicy(harness, ENV_A, SAVED);
      const accounts = accountsOn(harness);
      const release = deferred();
      authn.holdNextGet = release.promise;
      const arrived = authn.getArrived;
      render(<TeamMessageReview />, { wrapper: harness.Wrapper });
      await arrived;

      authn.policy = { mode: "auto", guide: "B's guide.", revision: "7" };
      await accounts.signInAs("account-b", "family-b", "1");
      await waitFor(() => {
        expect(instructionsValue()).toBe("B's guide.");
      });
      release.resolve();
      await refetchPolicy(harness);

      expect(instructionsValue()).toBe("B's guide.");
      expect(screen.queryByDisplayValue("No customer data.")).toBeNull();
      expect(pressed("Auto")).toBe(true);
    });
  });

  describe("the Reset confirmation", () => {
    async function openReset(): Promise<void> {
      await userEvent.click(screen.getByRole("button", { name: "Reset" }));
      await screen.findByTestId("confirm-destructive-dialog");
    }

    async function confirmReset(): Promise<void> {
      await userEvent.click(
        within(screen.getByTestId("confirm-destructive-dialog")).getByRole(
          "button",
          { name: "Reset" },
        ),
      );
    }

    it("is refused as stale when another Admin changed the instructions after it opened, and keeps a dirty draft", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await replaceInstructions("My draft.");
      await openReset();
      authn.policy = { ...SAVED, guide: "Theirs.", revision: "4" };
      await refetchPolicy(harness);

      await confirmReset();

      expect(
        await screen.findByText(/Changed by another member/u),
      ).toBeTruthy();
      expect(authn.puts).toEqual([
        { revision: "3", change: { kind: "reset_guide" } },
      ]);
      expect(authn.policy.guide).toBe("Theirs.");
      expect(instructionsValue()).toBe("My draft.");
      expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();
    });

    it("shows another Admin's instructions when they refuse the save of an emptied field", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await userEvent.clear(await instructions());
      authn.policy = { ...SAVED, guide: "Theirs.", revision: "4" };
      await refetchPolicy(harness);

      await userEvent.click(save());
      await screen.findByTestId("confirm-destructive-dialog");
      await confirmReset();

      expect(
        await screen.findByText(/Changed by another member/u),
      ).toBeTruthy();
      expect(authn.puts).toEqual([
        { revision: "3", change: { kind: "reset_guide" } },
      ]);
      expect(authn.policy.guide).toBe("Theirs.");
      expect(instructionsValue()).toBe("Theirs.");
      expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();
    });

    it("saves with no conflict when only the mode moved after it opened", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await instructions();
      await openReset();
      authn.policy = { ...SAVED, mode: "auto", revision: "4" };
      await refetchPolicy(harness);

      await confirmReset();

      await waitFor(() => {
        expect(authn.policy.guide).toBeNull();
      });
      expect(authn.puts).toEqual([
        { revision: "4", change: { kind: "reset_guide" } },
      ]);
      await waitFor(() => {
        expect(instructionsValue()).toBe("");
      });
      expect(screen.queryByText(/Changed by/u)).toBeNull();
    });
  });

  describe("a draft edited back to the saved text", () => {
    it("ends, so the next read of another Admin's save shows in the field", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      const field = await instructions();
      await userEvent.type(field, "x");
      expect(instructionsValue()).toBe("No customer data.x");
      await userEvent.type(field, "{Backspace}");
      expect(instructionsValue()).toBe("No customer data.");
      expect(save().hasAttribute("disabled")).toBe(true);

      authn.policy = { ...SAVED, guide: "Theirs.", revision: "4" };
      await refetchPolicy(harness);

      await waitFor(() => {
        expect(instructionsValue()).toBe("Theirs.");
      });
    });
  });

  describe("a write that retires what is held", () => {
    it.each([
      {
        name: "a 401 and a read that answers 401",
        put: { status: 401, body: {} },
        get: { status: 401, body: {} },
      },
      {
        name: "environment_not_found and a read that answers 500",
        put: { status: 404, body: { code: "environment_not_found" } },
        get: { status: 500, body: {} },
      },
    ])("shows nothing of the policy after $name", async ({ put, get }) => {
      const { authn } = mountReview(teamSource("admin"), SAVED);
      await replaceInstructions("Dirty draft.");
      authn.nextPut = put;
      authn.failGets = get;

      await userEvent.click(await enabledAuto());

      expect(await screen.findByText(UNAVAILABLE)).toBeTruthy();
      await waitFor(() => {
        expect(
          screen.queryByTestId("team-message-review-instructions"),
        ).toBeNull();
      });
      expect(screen.queryByRole("button", { name: "Auto" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Human review" })).toBeNull();
      expect(screen.queryByDisplayValue("Dirty draft.")).toBeNull();
      expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();
      expect(screen.queryByText(/Changed by/u)).toBeNull();
    });
  });

  describe("a verified session and the standing of its read", () => {
    const FORBIDDEN_BODY = { code: "a2a_screening_policy_admin_only" };

    it("starts clean when the cloud verdict is lost and regained within one act", async () => {
      const { authn } = mountReview(teamSource("admin"), SAVED);
      await conflictedDraft(authn);
      await userEvent.click(screen.getByRole("button", { name: "Reset" }));
      await screen.findByTestId("confirm-destructive-dialog");
      const release = deferred();
      authn.holdNextGet = release.promise;
      const arrived = authn.getArrived;

      act(() => {
        useAuthStore.setState({ status: "unverified" });
        useAuthStore.setState({ status: "signed-in" });
      });
      await arrived;

      expectNoEditor();
      expect(screen.queryByDisplayValue("A newer draft.")).toBeNull();
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();

      release.resolve();

      await waitFor(() => {
        expect(instructionsValue()).toBe("Theirs.");
      });
      expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();
      expect(screen.queryByText(/Changed by/u)).toBeNull();
    });

    it.each([
      {
        name: "a 403 of the same account's old session",
        user: TEAM_TEST_VIEWER,
        answer: { status: 403, body: FORBIDDEN_BODY },
      },
      {
        name: "a 403 of another viewer's old read",
        user: "account-b",
        answer: { status: 403, body: FORBIDDEN_BODY },
      },
      {
        name: "a 500",
        user: TEAM_TEST_VIEWER,
        answer: { status: 500, body: {} },
      },
      {
        name: "a transport throw",
        user: TEAM_TEST_VIEWER,
        answer: "throw" as const,
      },
    ])(
      "leaves the new session's editor alone when the old read answers $name after a re-login",
      async ({ user, answer }) => {
        const harness = mountWithStatus(teamSource("admin"));
        const authn = holdPolicy(harness, ENV_A, SAVED);
        const accounts = accountsOn(harness);
        const release = deferred();
        authn.holdNextGet = release.promise;
        authn.heldGetAnswer = answer;
        const arrived = authn.getArrived;
        render(<TeamMessageReview />, { wrapper: harness.Wrapper });
        await arrived;

        await accounts.signInAs(user, "family-new", "1");
        await replaceInstructions("New draft.");
        release.resolve();
        await refetchPolicy(harness);
        await readsIdle(harness);

        expect(
          screen.getByRole("heading", { name: "Message review" }),
        ).toBeTruthy();
        expect(screen.queryByText(UNAVAILABLE)).toBeNull();
        expect(screen.queryByText(/Couldn.t read/u)).toBeNull();
        expect(instructionsValue()).toBe("New draft.");
      },
    );

    it("hides the block on a coded 403 read and brings nothing back until a fresh 200", async () => {
      const { harness, authn, view } = mountReview(teamSource("admin"), SAVED);
      await conflictedDraft(authn);

      authn.failGets = { status: 403, body: FORBIDDEN_BODY };
      await refetchPolicy(harness);

      await expectHiddenUntilFreshRead(harness, authn, () => {
        view.unmount();
        render(<TeamMessageReview />, { wrapper: harness.Wrapper });
      });
    });

    it("hides the block when a write answers forbidden, with the same recovery", async () => {
      const { harness, authn, view } = mountReview(teamSource("admin"), SAVED);
      await conflictedDraft(authn);

      authn.nextPut = { status: 403, body: {} };
      authn.failGets = { status: 403, body: {} };
      await userEvent.click(await enabledAuto());

      await expectHiddenUntilFreshRead(harness, authn, () => {
        view.unmount();
        render(<TeamMessageReview />, { wrapper: harness.Wrapper });
      });
    });

    it.each([
      { name: "a 401", status: 401, body: {} },
      {
        name: "a coded 404",
        status: 404,
        body: { code: "environment_not_found" },
      },
    ])(
      "shows only the unavailable line after $name, and a later 503 does not bring the editor back",
      async ({ status, body }) => {
        const { harness, authn } = mountReview(teamSource("admin"), SAVED);
        await instructions();

        authn.failGets = { status, body };
        await refetchPolicy(harness);

        expect(await screen.findByText(UNAVAILABLE)).toBeTruthy();
        expectNoEditor();

        authn.failGets = { status: 503, body: {} };
        await refetchPolicy(harness);
        await readsIdle(harness);

        expect(screen.getByText(UNAVAILABLE)).toBeTruthy();
        expectNoEditor();
      },
    );

    it("shows no conflict or unsaved text after a held write answers stale once a read lost standing", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await replaceInstructions("Mine, in flight.");
      const release = deferred();
      authn.holdNextPut = release.promise;
      const arrived = authn.putArrived;
      await userEvent.click(save());
      await arrived;

      authn.failGets = { status: 403, body: FORBIDDEN_BODY };
      await refetchPolicy(harness);
      await waitFor(() => {
        expect(
          screen.queryByRole("heading", { name: "Message review" }),
        ).toBeNull();
      });
      authn.policy = { ...SAVED, guide: "Theirs.", revision: "4" };
      release.resolve();
      await writesSettled(harness);
      authn.failGets = null;
      await refetchPolicy(harness);

      await waitFor(() => {
        expect(instructionsValue()).toBe("Theirs.");
      });
      expect(screen.queryByText(/Changed by/u)).toBeNull();
      expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();
    });

    it("drops a read sent before a retirement when it answers, until a later read answers", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await instructions();
      const release = deferred();
      authn.holdNextGet = release.promise;
      const arrived = authn.getArrived;
      // Started, not awaited: the read stays held until it is released below.
      act(() => {
        void invalidateEnvironmentReads(harness.queryClient, [GET_METHOD]);
      });
      await arrived;

      authn.nextPut = { status: 401, body: {} };
      authn.failGets = { status: 401, body: {} };
      await userEvent.click(await enabledAuto());
      expect(await screen.findByText(UNAVAILABLE)).toBeTruthy();
      release.resolve();
      await readsIdle(harness);

      expect(screen.getByText(UNAVAILABLE)).toBeTruthy();
      expectNoEditor();

      authn.failGets = null;
      await refetchPolicy(harness);

      await waitFor(() => {
        expect(instructionsValue()).toBe("No customer data.");
      });
    });
  });

  describe("a refusal that outlives its editor", () => {
    it.each([
      {
        name: "a coded 403",
        put: { status: 403, body: { code: "a2a_screening_policy_admin_only" } },
      },
      { name: "a 401", put: { status: 401, body: {} } },
      {
        name: "a coded 404",
        put: { status: 404, body: { code: "environment_not_found" } },
      },
    ])(
      "retires the first environment when its write answers $name after the editor left, and leaves the second alone",
      async ({ put }) => {
        const harness = mountWithStatus(teamSource("admin"));
        // The harness drops a read with its last reader; this one must outlive it.
        harness.queryClient.setQueryDefaults(
          [...hostQueryKeys.scope("authn"), GET_METHOD],
          { gcTime: Infinity },
        );
        const authnA = holdPolicy(harness, ENV_A, SAVED);
        holdPolicy(harness, ENV_B, {
          mode: "auto",
          guide: "B's guide.",
          revision: "9",
        });
        const environments = twoEnvironments(harness);
        const { rerender } = environments.render();
        await replaceInstructions("A draft.");
        const release = deferred();
        authnA.holdNextPut = release.promise;
        authnA.nextPut = put;
        authnA.failGets = put;
        const arrived = authnA.putArrived;
        await userEvent.click(save());
        await arrived;

        rerender(environments.view(environments.b));
        await waitFor(() => {
          expect(instructionsValue()).toBe("B's guide.");
        });
        release.resolve();
        await writesSettled(harness);

        expect(heldReads(harness, ENV_A)).toMatchObject([{ standing: "lost" }]);
        expect(instructionsValue()).toBe("B's guide.");
        expect(screen.queryByText(/Changed by/u)).toBeNull();
        expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();

        authnA.failGets = { status: 503, body: {} };
        rerender(environments.view(environments.a));
        await readsIdle(harness);

        expectNoEditor();
        expect(screen.queryByDisplayValue("No customer data.")).toBeNull();
        expect(screen.queryByDisplayValue("A draft.")).toBeNull();
      },
    );

    it("drops a read of the retired origin that was sent before the retirement and answers after the editor left", async () => {
      const harness = mountWithStatus(teamSource("admin"));
      // Keep the retired answer available for inspection after the switch.
      harness.queryClient.setQueryDefaults(
        [...hostQueryKeys.scope("authn"), GET_METHOD],
        { gcTime: Infinity },
      );
      const authnA = holdPolicy(harness, ENV_A, SAVED);
      holdPolicy(harness, ENV_B, {
        mode: "auto",
        guide: "B's guide.",
        revision: "9",
      });
      const environments = twoEnvironments(harness);
      const { rerender } = environments.render();
      await replaceInstructions("A draft.");
      const releasePut = deferred();
      authnA.holdNextPut = releasePut.promise;
      authnA.nextPut = {
        status: 403,
        body: { code: "a2a_screening_policy_admin_only" },
      };
      const putArrived = authnA.putArrived;
      await userEvent.click(save());
      await putArrived;
      const releaseGet = deferred();
      authnA.holdNextGet = releaseGet.promise;
      const getArrived = authnA.getArrived;
      // Started, not awaited: the read stays held until it is released below.
      act(() => {
        void invalidateEnvironmentReads(harness.queryClient, [GET_METHOD]);
      });
      await getArrived;

      const query = harness.queryClient
        .getQueryCache()
        .findAll({ predicate: originOf(ENV_A) })
        .at(0);
      if (!query) throw new Error("missing A policy");
      // A disabled observer prevents last-observer cancellation without
      // starting a new fetch on invalidation.
      const observer = new QueryObserver(harness.queryClient, {
        queryKey: query.queryKey,
        enabled: false,
      });
      const unsubscribe = observer.subscribe(() => {});
      rerender(environments.view(environments.b));
      await waitFor(() => {
        expect(instructionsValue()).toBe("B's guide.");
      });
      releasePut.resolve();
      await writesSettled(harness);
      expect(heldReads(harness, ENV_A)).toMatchObject([{ standing: "lost" }]);

      expect(query.state.fetchStatus).toBe("fetching");
      releaseGet.resolve();
      await readsIdle(harness);
      unsubscribe();

      expect(heldReads(harness, ENV_A)).toMatchObject([{ standing: "lost" }]);
      expect(instructionsValue()).toBe("B's guide.");
      authnA.failGets = { status: 503, body: {} };
      rerender(environments.view(environments.a));
      await readsIdle(harness);

      expectNoEditor();
      expect(screen.queryByDisplayValue("No customer data.")).toBeNull();
      expect(screen.queryByDisplayValue("A draft.")).toBeNull();
    });

    it("ignores the late refusal of a read that a write's re-read cancelled, then retires on a real refusal", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await instructions();
      const loadedReads = heldReads(harness, ENV_A);
      expect(loadedReads).toHaveLength(1);
      const [loaded] = loadedReads;
      const release = deferred();
      authn.holdNextGet = release.promise;
      authn.heldGetAnswer = {
        status: 403,
        body: { code: "a2a_screening_policy_admin_only" },
      };
      const arrived = authn.getArrived;
      // Started, not awaited: the read stays held until it is released below.
      act(() => {
        void invalidateEnvironmentReads(harness.queryClient, [GET_METHOD]);
      });
      await arrived;
      authn.failGets = { status: 503, body: {} };

      await userEvent.click(await enabledAuto());
      await writesSettled(harness);
      release.resolve();
      await readsIdle(harness);

      expect(heldReads(harness, ENV_A)).toMatchObject([
        { standing: "held", generation: loaded.generation },
      ]);
      expect(pressed("Auto")).toBe(true);
      expect(instructionsValue()).toBe("No customer data.");

      const refusal = {
        status: 403,
        body: { code: "a2a_screening_policy_admin_only" },
      };
      // Reads still fail with a 503, so only the write's own refusal can retire.
      authn.nextPut = refusal;
      await userEvent.click(
        screen.getByRole("button", { name: "Human review" }),
      );

      await waitFor(() => {
        expect(
          screen.queryByRole("heading", { name: "Message review" }),
        ).toBeNull();
      });
      expect(heldReads(harness, ENV_A)).toMatchObject([{ standing: "lost" }]);
      expectNoEditor();
      expect(screen.queryByDisplayValue("No customer data.")).toBeNull();
    });

    it.each([
      {
        name: "a coded 403",
        answer: {
          status: 403,
          body: { code: "a2a_screening_policy_admin_only" },
        },
      },
      { name: "stale", answer: null },
    ])(
      "does not let a write from an older generation answer $name into a newer one",
      async ({ answer }) => {
        const { harness, authn } = mountReview(teamSource("admin"), SAVED);
        await replaceInstructions("Mine, in flight.");
        const loadedReads = heldReads(harness, ENV_A);
        expect(loadedReads).toHaveLength(1);
        const [loaded] = loadedReads;
        const release = deferred();
        authn.holdNextPut = release.promise;
        authn.nextPut = answer;
        const arrived = authn.putArrived;
        await userEvent.click(save());
        await arrived;

        authn.policy = { ...SAVED, guide: "Theirs.", revision: "4" };
        await act(async () => {
          authn.failGets = {
            status: 403,
            body: { code: "a2a_screening_policy_admin_only" },
          };
          await invalidateEnvironmentReads(harness.queryClient, [GET_METHOD]);
          authn.failGets = null;
          await invalidateEnvironmentReads(harness.queryClient, [GET_METHOD]);
        });
        // Reads fail from here on, so only the write's own answer could move
        // the newer generation's data.
        authn.failGets = { status: 503, body: {} };
        release.resolve();
        await writesSettled(harness);
        await readsIdle(harness);

        const afterReads = heldReads(harness, ENV_A);
        expect(afterReads).toHaveLength(1);
        const [after] = afterReads;
        expect(after).toMatchObject({ standing: "held" });
        expect(after.generation).toBeGreaterThan(loaded.generation);
        await waitFor(() => {
          expect(instructionsValue()).toBe("Theirs.");
        });
        expect(screen.queryByText(/Changed by/u)).toBeNull();
        expect(screen.queryByTestId("team-message-review-unsaved")).toBeNull();
      },
    );
  });

  describe("the Auto status", () => {
    const ok = (autoAvailable: boolean): A2aReviewScreeningStatusResponse => ({
      status: "ok",
      autoAvailable,
    });
    const auto = (): HTMLElement =>
      screen.getByRole("button", { name: "Auto" });

    it("enables Auto when the host says it is available, with no note", async () => {
      const { authn } = mountReview(teamSource("admin"), SAVED);

      await userEvent.click(await enabledAuto());

      await waitFor(() => {
        expect(authn.policy.mode).toBe("auto");
      });
      expect(screen.queryByText(AUTO_UNAVAILABLE)).toBeNull();
    });

    const DEGRADED = [
      {
        name: "the host says Auto is unavailable",
        negotiated: true,
        answer: (): A2aReviewScreeningStatusResponse => ok(false),
      },
      {
        name: "the host answers with an error",
        negotiated: true,
        answer: (): A2aReviewScreeningStatusResponse => {
          throw new Error("The host is unavailable.");
        },
      },
      {
        name: "the host lacks the method",
        negotiated: false,
        answer: (): A2aReviewScreeningStatusResponse => ok(true),
      },
      {
        name: "the host refuses as not a personal host",
        negotiated: true,
        answer: (): A2aReviewScreeningStatusResponse => ({
          status: "refused",
          reason: "not_personal_host",
        }),
      },
    ];

    it.each(
      DEGRADED.flatMap((degraded) =>
        (["human", "auto"] as const).map((saved) => ({ ...degraded, saved })),
      ),
    )(
      "keeps Human review usable and Auto unchosen when $name, with $saved saved",
      async ({ negotiated, answer, saved }) => {
        screeningStatus.negotiated = negotiated;
        screeningStatus.answer = answer;
        const { harness, authn } = mountReview(teamSource("admin"), {
          ...SAVED,
          mode: saved,
        });
        await instructions();
        await readsIdle(harness);

        expect(screen.getByText(AUTO_UNAVAILABLE)).toBeTruthy();
        expect(pressed(saved === "auto" ? "Auto" : "Human review")).toBe(true);
        expect(auto().hasAttribute("disabled")).toBe(saved === "human");
        expect(
          screen
            .getByRole("button", { name: "Human review" })
            .hasAttribute("disabled"),
        ).toBe(false);

        await replaceInstructions("New instructions.");
        const savedGuide = authn.putArrived;
        await userEvent.click(save());
        await savedGuide;
        await writesSettled(harness);
        expect(authn.policy.guide).toBe("New instructions.");

        await userEvent.click(
          screen.getByRole("button", { name: "Human review" }),
        );
        await waitFor(() => {
          expect(authn.policy.mode).toBe("human");
        });
        await waitFor(() => {
          expect(pressed("Human review")).toBe(true);
        });
        expect(auto().hasAttribute("disabled")).toBe(true);
      },
    );

    it.each(["human", "auto"] as const)(
      "disables Auto at once when a refresh errors after a true, with %s saved",
      async (saved) => {
        const { harness } = mountReview(teamSource("admin"), {
          ...SAVED,
          mode: saved,
        });
        await enabledAuto();
        await waitFor(() => {
          expect(screeningStatus.asked).toHaveLength(1);
        });
        await readsIdle(harness);
        expect(screen.queryByText(AUTO_UNAVAILABLE)).toBeNull();

        screeningStatus.answer = () => {
          throw new Error("The host is unavailable.");
        };
        await act(() =>
          invalidateEnvironmentReads(harness.queryClient, [
            "a2aReview.screening.status",
          ]),
        );
        await readsIdle(harness);

        expect(screen.getByText(AUTO_UNAVAILABLE)).toBeTruthy();
        expect(auto().hasAttribute("disabled")).toBe(saved === "human");
        expect(
          screen
            .getByRole("button", { name: "Human review" })
            .hasAttribute("disabled"),
        ).toBe(false);
      },
    );

    it("retires the controls when the host says the person is not an Admin", async () => {
      const { harness } = mountReview(teamSource("admin"), SAVED);
      await enabledAuto();
      // Asked again with the policy published: a refusal retires what is held.
      screeningStatus.answer = () => ({
        status: "refused",
        reason: "not_admin",
      });

      await act(() =>
        invalidateEnvironmentReads(harness.queryClient, [
          "a2aReview.screening.status",
        ]),
      );

      await waitFor(() => {
        expect(
          screen.queryByRole("heading", { name: "Message review" }),
        ).toBeNull();
      });
      expect(heldReads(harness, ENV_A)).toMatchObject([{ standing: "lost" }]);
      expectNoEditor();
    });

    it("asks the status only once the policy's first read answered, and retires on a not_admin that follows", async () => {
      screeningStatus.answer = () => ({
        status: "refused",
        reason: "not_admin",
      });
      const harness = mountWithStatus(teamSource("admin"));
      const authn = holdPolicy(harness, ENV_A, SAVED);
      const release = deferred();
      authn.holdNextGet = release.promise;
      const arrived = authn.getArrived;
      render(<TeamMessageReview />, { wrapper: harness.Wrapper });
      await arrived;

      expect(screeningStatus.asked).toEqual([]);

      release.resolve();

      await waitFor(() => {
        expect(heldReads(harness, ENV_A)).toMatchObject([{ standing: "lost" }]);
      });
      expect(screeningStatus.asked).toEqual([ENV_A]);
      expect(
        screen.queryByRole("heading", { name: "Message review" }),
      ).toBeNull();
      expectNoEditor();
    });

    it("retires on a not_admin that answers after the policy's first answer", async () => {
      screeningStatus.answer = () => ({
        status: "refused",
        reason: "not_admin",
      });
      const { harness } = mountReview(teamSource("admin"), SAVED);

      await waitFor(() => {
        expect(heldReads(harness, ENV_A)).toMatchObject([{ standing: "lost" }]);
      });
      await waitFor(() => {
        expect(
          screen.queryByRole("heading", { name: "Message review" }),
        ).toBeNull();
      });
      expectNoEditor();
    });

    it("never lets one environment's true enable Auto in another", async () => {
      const heldB = deferred();
      screeningStatus.answer = (environmentId) =>
        environmentId === ENV_B ? heldB.promise.then(() => ok(true)) : ok(true);
      const harness = mountWithStatus(teamSource("admin"));
      holdPolicy(harness, ENV_A, SAVED);
      holdPolicy(harness, ENV_B, { ...SAVED, revision: "9" });
      const environments = twoEnvironments(harness);
      const { rerender } = environments.render();
      await enabledAuto();

      rerender(environments.view(environments.b));
      await waitFor(() => {
        expect(screeningStatus.asked).toEqual([ENV_A, ENV_B]);
      });
      await instructions();

      expect(auto().hasAttribute("disabled")).toBe(true);
      expect(screen.getByText(AUTO_UNAVAILABLE)).toBeTruthy();

      heldB.resolve();
      await enabledAuto();
    });

    it("never lets a true from before a re-sign-in enable Auto in the new session", async () => {
      const first = deferred();
      const second = deferred();
      const answers = [
        first.promise.then(() => ok(true)),
        second.promise.then(() => ok(true)),
      ];
      screeningStatus.answer = () => answers.shift() ?? ok(false);
      const harness = mountWithStatus(teamSource("admin"));
      holdPolicy(harness, ENV_A, SAVED);
      const accounts = accountsOn(harness);
      render(<TeamMessageReview />, { wrapper: harness.Wrapper });
      await instructions();
      await waitFor(() => {
        expect(screeningStatus.asked).toHaveLength(1);
      });

      await accounts.signInAs(TEAM_TEST_VIEWER, "family-new", "1");
      await waitFor(() => {
        expect(screeningStatus.asked).toHaveLength(2);
      });
      first.resolve();
      await waitFor(() => {
        expect(
          statusQueries(harness).filter(
            (query) => query.state.fetchStatus === "fetching",
          ),
        ).toHaveLength(1);
      });

      expect(auto().hasAttribute("disabled")).toBe(true);

      second.resolve();
      await enabledAuto();
    });

    it("keeps the controls when a late not_admin comes from before a newer authorized generation", async () => {
      const release = deferred();
      // Only the first read is the held `not_admin`; later ones are authorized.
      screeningStatus.answer = () =>
        screeningStatus.asked.length === 1
          ? release.promise.then((): A2aReviewScreeningStatusResponse => ({
              status: "refused",
              reason: "not_admin",
            }))
          : ok(true);
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await instructions();
      const loadedReads = heldReads(harness, ENV_A);
      expect(loadedReads).toHaveLength(1);
      const [loaded] = loadedReads;
      await waitFor(() => {
        expect(screeningStatus.asked).toHaveLength(1);
      });

      await act(async () => {
        authn.failGets = {
          status: 403,
          body: { code: "a2a_screening_policy_admin_only" },
        };
        await invalidateEnvironmentReads(harness.queryClient, [GET_METHOD]);
        authn.failGets = null;
        await invalidateEnvironmentReads(harness.queryClient, [GET_METHOD]);
      });
      release.resolve();
      await readsIdle(harness);

      const afterReads = heldReads(harness, ENV_A);
      expect(afterReads).toHaveLength(1);
      const [after] = afterReads;
      expect(after).toMatchObject({ standing: "held" });
      expect(after.generation).toBeGreaterThan(loaded.generation);
      expect(await instructions()).toBeTruthy();
    });
  });

  describe("the Auto status across a loss and a recovery", () => {
    const ok = (autoAvailable: boolean): A2aReviewScreeningStatusResponse => ({
      status: "ok",
      autoAvailable,
    });
    const auto = (): HTMLElement =>
      screen.getByRole("button", { name: "Auto" });

    /** The policy read loses standing (403) and regains it (200) in one act. */
    async function loseAndRecover(
      harness: TeamPageHarness,
      authn: FakeAuthn,
    ): Promise<void> {
      await act(async () => {
        authn.failGets = {
          status: 403,
          body: { code: "a2a_screening_policy_admin_only" },
        };
        await invalidateEnvironmentReads(harness.queryClient, [GET_METHOD]);
        authn.failGets = null;
        await invalidateEnvironmentReads(harness.queryClient, [GET_METHOD]);
      });
    }

    async function askedTimes(count: number): Promise<void> {
      while (screeningStatus.asked.length < count)
        await screeningStatus.arrival.promise;
      expect(screeningStatus.asked).toHaveLength(count);
    }

    it("does not enable Auto from a cached true after recovery until a fresh true", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await enabledAuto();
      await askedTimes(1);
      const fresh = deferred();
      screeningStatus.answer = () => fresh.promise.then(() => ok(true));

      await loseAndRecover(harness, authn);
      await instructions();
      await askedTimes(2);

      expect(auto().hasAttribute("disabled")).toBe(true);
      expect(screen.getByText(AUTO_UNAVAILABLE)).toBeTruthy();

      fresh.resolve();
      await enabledAuto();
    });

    it("does not let a cached false block a fresh true after recovery", async () => {
      screeningStatus.answer = () => ok(false);
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await instructions();
      await askedTimes(1);
      await readsIdle(harness);
      expect(auto().hasAttribute("disabled")).toBe(true);

      screeningStatus.answer = () => ok(true);
      await loseAndRecover(harness, authn);

      await enabledAuto();
      await askedTimes(2);
    });

    it("does not enable Auto from a held old true released after recovery", async () => {
      const old = deferred();
      screeningStatus.answer = () =>
        screeningStatus.asked.length === 1
          ? old.promise.then(() => ok(true))
          : ok(false);
      const { harness, authn } = mountReview(teamSource("admin"), SAVED);
      await instructions();
      await askedTimes(1);

      await loseAndRecover(harness, authn);
      await askedTimes(2);
      old.resolve();
      await waitFor(() => {
        expect(
          statusQueries(harness).filter(
            (query) => query.state.fetchStatus === "fetching",
          ),
        ).toHaveLength(0);
      });

      expect(auto().hasAttribute("disabled")).toBe(true);
      expect(screen.getByText(AUTO_UNAVAILABLE)).toBeTruthy();
    });

    it.each([
      {
        name: "false",
        old: (): A2aReviewScreeningStatusResponse => ok(false),
      },
      {
        name: "not_admin",
        old: (): A2aReviewScreeningStatusResponse => ({
          status: "refused",
          reason: "not_admin",
        }),
      },
    ])(
      "neither degrades nor retires the recovered generation when a held old $name is released",
      async ({ old }) => {
        const release = deferred();
        screeningStatus.answer = () =>
          screeningStatus.asked.length === 1
            ? release.promise.then(old)
            : ok(true);
        const { harness, authn } = mountReview(teamSource("admin"), SAVED);
        await instructions();
        await askedTimes(1);
        const loadedReads = heldReads(harness, ENV_A);
        expect(loadedReads).toHaveLength(1);
        const [loaded] = loadedReads;

        await loseAndRecover(harness, authn);
        await enabledAuto();
        release.resolve();
        await readsIdle(harness);

        expect(auto().hasAttribute("disabled")).toBe(false);
        const afterReads = heldReads(harness, ENV_A);
        expect(afterReads).toHaveLength(1);
        const [after] = afterReads;
        expect(after).toMatchObject({ standing: "held" });
        expect(after.generation).toBeGreaterThan(loaded.generation);
        expect(await instructions()).toBeTruthy();
      },
    );

    it("keeps Human review usable while the fresh status is pending after recovery", async () => {
      const { harness, authn } = mountReview(teamSource("admin"), {
        ...SAVED,
        mode: "auto",
      });
      await enabledAuto();
      await askedTimes(1);
      const fresh = deferred();
      screeningStatus.answer = () => fresh.promise.then(() => ok(true));

      await loseAndRecover(harness, authn);
      await instructions();
      await askedTimes(2);

      await replaceInstructions("After recovery.");
      await userEvent.click(save());
      await waitFor(() => {
        expect(authn.policy.guide).toBe("After recovery.");
      });
      await userEvent.click(
        screen.getByRole("button", { name: "Human review" }),
      );
      await waitFor(() => {
        expect(authn.policy.mode).toBe("human");
      });
      fresh.resolve();
    });
  });

  describe("who sees it", () => {
    async function expectNothingShown(
      source: ConfigurationSource,
    ): Promise<void> {
      const harness = mountWithStatus(source);
      const authn = holdPolicy(harness, ENV_A, SAVED);
      render(
        <>
          <p>mounted</p>
          <TeamMessageReview />
        </>,
        { wrapper: harness.Wrapper },
      );
      await screen.findByText("mounted");
      expect(screen.queryByTestId("inline-review-queue")).toBeNull();
      expect(authn.gets).toBe(0);
    }

    it("shows it to a current Admin", async () => {
      mountReview(teamSource("admin"), SAVED);
      expect(
        await screen.findByRole("heading", { name: "Message review" }),
      ).toBeTruthy();
    });

    it.each(["editor", "viewer"] as const)(
      "does not offer the queue to a team %s",
      async (role) => {
        await expectNothingShown(teamSource(role));
      },
    );

    it("does not offer the queue in a Personal environment", async () => {
      await expectNothingShown(personalPoolSource());
    });

    it("leaves a notification opening in control until it closes", async () => {
      const { view } = mountReview(teamSource("admin"), SAVED);
      await screen.findByLabelText("Judge instructions");
      const store = useA2aReviewQueueStore.getState;
      const first = store().signal;
      act(() => store().open({ hostId: null, environmentId: ENV_B }));
      expect(first?.aborted).toBe(true);
      expect(store().target?.environmentId).toBe(ENV_B);
      act(() => store().close());
      expect(store().target?.environmentId).toBe(ENV_A);
      expect(store().signal?.aborted).toBe(false);
      act(() => store().open({ hostId: null, environmentId: ENV_B }));
      view.unmount();
      expect(store().target?.environmentId).toBe(ENV_B);
    });

    it("shows the queue alongside judge instructions in a release build and retires it on exit", async () => {
      vi.stubEnv("DEV", false);
      const { view } = mountReview(teamSource("admin"), SAVED);
      expect(await screen.findByLabelText("Judge instructions")).toBeTruthy();
      expect(screen.getByTestId("inline-review-queue")).toBeTruthy();
      expect(screen.queryByRole("dialog")).toBeNull();
      const { target, signal } = useA2aReviewQueueStore.getState();
      expect(target?.environmentId).toBe(ENV_A);
      expect(signal?.aborted).toBe(false);
      view.unmount();
      expect(signal?.aborted).toBe(true);
    });
  });
});

function instructionsValue(): string {
  const field = screen.getByTestId("team-message-review-instructions");
  if (!(field instanceof HTMLTextAreaElement)) {
    throw new Error("the instructions field is not a textarea");
  }
  return field.value;
}
