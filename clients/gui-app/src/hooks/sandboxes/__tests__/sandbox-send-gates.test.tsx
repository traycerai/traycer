/**
 * The Send-time check a staged sandbox adds to a composer:
 * `useStagedSendSignInCheck` checks credits and the selected Traycer model
 * before create or wake. The destination host checks agent readiness.
 *
 * Real hook; only the host reads are answered.
 */
import {
  chooseAcme,
  memberWithoutPersonalCredits,
} from "@/hooks/sandboxes/__tests__/sandbox-payer-fixture";
import type { QueryObserverResult } from "@tanstack/react-query";
import { renderHookWithQueryClient } from "@/components/composer/__tests__/composer-query-wrapper";
import type { SandboxCatalogue } from "@traycer/protocol/host/sandbox-control";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import {
  teamSubscription,
  userSubscription,
  userWith,
} from "@/lib/sandboxes/__tests__/auth-user-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { harnessRow } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { autoSizingListedNoRatesCatalogue } from "@/lib/sandboxes/__tests__/sandbox-auto-sizing-fixture";
import {
  readStagedSandbox,
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";

const answers = vi.hoisted(() => ({
  harnesses: undefined as ReadonlyArray<unknown> | undefined,
  catalogue: undefined as SandboxCatalogue | undefined,
  user: null as AuthenticatedUser | null,
  refetchUser:
    vi.fn<
      () => Promise<
        Pick<QueryObserverResult<AuthenticatedUser | null>, "data" | "isError">
      >
    >(),
  teamBalancesMc: new Map<string, number>(),
  freshTeamBalancesMc: new Map<string, number>(),
  catalogueError: false,
  catalogueFetching: false,
  refetchCatalogue: vi.fn<() => Promise<unknown>>(),
  onOpenTerminalInstead: vi.fn<() => void>(),
  onChooseAnotherHost: vi.fn<() => void>(),
  appStorefront: null as IAppStorefrontHost | null,
  openLink: vi.fn<(url: string) => Promise<void>>(),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://billing.test" }),
  useRunnerHostOrNull: () => ({ appStorefront: answers.appStorefront }),
}));
vi.mock("@/hooks/auth/use-auth-user-query", () => ({
  useAuthUser: () => ({ data: answers.user, refetch: answers.refetchUser }),
}));
vi.mock(
  "@/hooks/sandboxes/use-team-bundle-balances",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandboxes/use-team-bundle-balances")
    >()),
    useTeamBundleBalances: () => (teamId: string) =>
      answers.teamBalancesMc.get(teamId) ?? null,
    useReadTeamBundleBalance: () => (teamId: string) =>
      Promise.resolve(answers.freshTeamBalancesMc.get(teamId) ?? null),
  }),
);
vi.mock("@/hooks/sandboxes/use-configuration-billing-url", () => ({
  useConfigurationBillingUrl: () => "https://billing.test",
}));
vi.mock("@/lib/links/open-link", () => ({
  useOpenLink: () => answers.openLink,
}));
vi.mock("@/hooks/harnesses/use-gui-harness-catalog", () => ({
  useGuiHarnessesQueryForClient: () => ({
    data:
      answers.harnesses === undefined
        ? undefined
        : { harnesses: answers.harnesses },
  }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-traycer-models-query", () => ({
  useSandboxTraycerModels: () => ({ data: undefined, isFetching: false }),
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: answers.catalogue,
    isError: answers.catalogueError,
    isFetching: answers.catalogueFetching,
    refetch: answers.refetchCatalogue,
  }),
}));
import type { IAppStorefrontHost } from "@traycer-clients/shared/platform/runner-host";
import {
  BUYING_CASES,
  enterBuyingCase,
  leaveBuyingCase,
} from "../../../../__tests__/buying-cases";
import { useStagedSendSignInCheck } from "@/hooks/sandboxes/use-staged-send-sign-in-check";

afterEach(leaveBuyingCase);

beforeEach(() => {
  answers.appStorefront = null;
  answers.openLink.mockReset();
  answers.openLink.mockResolvedValue(undefined);
  answers.user = null;
  answers.teamBalancesMc = new Map();
  answers.freshTeamBalancesMc = new Map();
  answers.refetchUser.mockReset();
  answers.refetchUser.mockResolvedValue({ data: null, isError: false });
  answers.harnesses = undefined;
  answers.catalogue = undefined;
  answers.catalogueError = false;
  answers.catalogueFetching = false;
  answers.onOpenTerminalInstead.mockReset();
  answers.onChooseAnotherHost.mockReset();
  answers.refetchCatalogue.mockReset();
  answers.refetchCatalogue.mockResolvedValue(undefined);
});

function stageIn(
  configuration:
    | { readonly kind: "personal" }
    | {
        readonly kind: "team";
        readonly teamId: string;
        readonly teamName: string;
      },
  diskMb: number | null,
): StagedSandbox {
  useStagedSandboxStore.setState({ bySurface: {} });
  useStagedSandboxStore.getState().stage("surface", {
    kind: "new",
    configuration,
    shape: {
      os: "linux",
      cpus: 2,
      memoryMb: 4096,
      diskMb,
      region: "us-east",
      idleMinutes: 30,
      destroyAfterRestingMinutes: null,
    },
    name: "",
    wakeString: null,
  });
  const staged = readStagedSandbox("surface");
  if (staged === null) throw new Error("the stage was not recorded");
  return staged;
}

function checkFor(harnessId: "codex" | "claude" | null) {
  return renderHookWithQueryClient(() =>
    useStagedSendSignInCheck({
      harnessId,
      modelSlug: "",
      modelName: "",
      active: true,
      chooseAnotherHostLabel: "Use This computer",
      onOpenTerminalInstead: answers.onOpenTerminalInstead,
      onChooseAnotherHost: answers.onChooseAnotherHost,
    }),
  ).result.current.check;
}

const QUOTED_CATALOGUE: SandboxCatalogue = {
  providers: [
    {
      provider: "firecracker",
      os: ["linux"],
      shape: {
        cpuMin: 1,
        cpuMax: 16,
        cpuStep: 1,
        memoryPerCpuMinMb: 1024,
        memoryPerCpuMaxMb: 8192,
        memoryMinMb: 1024,
        memoryMaxMb: 65536,
        memoryStepMb: 512,
        diskMinMb: 10240,
        diskMaxMb: 102400,
        diskDefaultMb: 20480,
      },
      suspendFidelity: "memory",
      stoppedStorage: "snapshot",
      wakeClass: "resume",
      shapes: null,
      dockerInGuest: true,
      creatable: true,
      notCreatableReason: null,
      regions: [
        {
          id: "us-east",
          label: "US East",
          fromPriceMcPerHour: {
            awakeMc: 210,
            suspendedMc: 1,
            stoppedMc: 1,
          },
          pricing: null,
          shapePrices: [
            {
              cpus: 2,
              memoryMb: 4096,
              diskMb: 20480,
              priceMcPerHour: { awakeMc: 210, suspendedMc: 1, stoppedMc: 1 },
            },
          ],
        },
      ],
    },
  ],
};

describe("useStagedSendSignInCheck", () => {
  it("checks a legacy key against personal credits and a new key against the chosen account", async () => {
    chooseAcme();
    answers.user = memberWithoutPersonalCredits();
    answers.refetchUser.mockResolvedValue({
      data: answers.user,
      isError: false,
    });
    answers.catalogue = QUOTED_CATALOGUE;
    const stage = stageIn({ kind: "personal" }, null);
    const { beforeSend } = renderHookWithQueryClient(() =>
      useStagedSendSignInCheck({
        harnessId: "codex",
        modelSlug: "",
        modelName: "",
        active: true,
        chooseAnotherHostLabel: "Use This computer",
      }),
    ).result.current;
    expect(
      await beforeSend({ ...stage, clientRequestId: "legacy" }),
    ).toMatchObject({ action: { label: "Add credits ↗" } });
    expect(await beforeSend(stage)).toBeNull();
  });

  it("lets go of the person's own shortfall once a team pays", () => {
    chooseAcme();
    answers.user = memberWithoutPersonalCredits();
    answers.catalogue = QUOTED_CATALOGUE;
    const stage = stageIn({ kind: "personal" }, null);
    const { check, canClear } = renderHookWithQueryClient(() =>
      useStagedSendSignInCheck({
        harnessId: "codex",
        modelSlug: "",
        modelName: "",
        active: true,
        chooseAnotherHostLabel: "Use This computer",
      }),
    ).result.current;
    expect(check({ ...stage, clientRequestId: "legacy" })?.credit).toBe(true);
    expect(check(stage)).toBeNull();
    expect(canClear?.(stage)).toBe(true);
  });

  it("shows the advisory short allowance in the existing staged-send gate and keeps the stage", () => {
    answers.user = userWith(
      userSubscription({
        totalPlanCredits: 100,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [teamSubscription(0)],
    );
    answers.catalogue = QUOTED_CATALOGUE;
    answers.teamBalancesMc.set("team-1", 0);
    const stage = stageIn(
      { kind: "team", teamId: "team-1", teamName: "Acme" },
      null,
    );
    const notice = checkFor("codex")(stage);
    expect(notice).toMatchObject({
      kind: "refused",
      message:
        "Acme's credits are short $0.21. $0.21 more starts this sandbox for an hour.",
    });
    expect(notice?.secondaryActions?.map((action) => action.label)).toEqual([
      "Use This computer",
    ]);
    expect(readStagedSandbox("surface")).toBe(stage);
  });

  it("refuses a larger no-rates disk with the amount-free credit message", () => {
    answers.user = userWith(
      userSubscription({
        totalPlanCredits: 0.1,
        consumedFromPlan: 0,
        bonusCredits: 0,
        consumedFromBonus: 0,
        bundleRemaining: 0,
      }),
      [],
    );
    answers.catalogue = {
      ...autoSizingListedNoRatesCatalogue(),
    };
    const stage = stageIn({ kind: "personal" }, 80 * 1024);

    const notice = checkFor("codex")(stage);

    expect(notice).toMatchObject({
      kind: "refused",
      message: "Not enough credits to start this sandbox for an hour.",
      action: { label: "Add credits ↗" },
    });
    expect(readStagedSandbox("surface")).toBe(stage);
  });

  it.each([false, true])(
    "uses a fresh allowance at Send: still short=%s",
    async (stillShort) => {
      const user = (credits: number): AuthenticatedUser =>
        userWith(
          userSubscription({
            totalPlanCredits: 100,
            consumedFromPlan: 0,
            bonusCredits: 0,
            consumedFromBonus: 0,
            bundleRemaining: 0,
          }),
          [teamSubscription(credits)],
        );
      answers.catalogue = QUOTED_CATALOGUE;
      answers.user = user(stillShort ? 10 : 0);
      answers.refetchUser.mockResolvedValue({
        data: user(stillShort ? 0 : 10),
        isError: false,
      });
      answers.teamBalancesMc.set("team-1", stillShort ? 10_000 : 0);
      answers.freshTeamBalancesMc.set("team-1", stillShort ? 0 : 10_000);
      const stage = stageIn(
        { kind: "team", teamId: "team-1", teamName: "Acme" },
        null,
      );
      const gate = renderHookWithQueryClient(() =>
        useStagedSendSignInCheck({
          harnessId: "codex",
          modelSlug: "",
          modelName: "",
          active: true,
          chooseAnotherHostLabel: "Use This computer",
        }),
      ).result.current;
      const refusal = await gate.beforeSend(stage);
      if (stillShort)
        expect(refusal?.message).toBe(
          "Acme's credits are short $0.21. $0.21 more starts this sandbox for an hour.",
        );
      else expect(refusal).toBeNull();
      expect(answers.refetchUser).toHaveBeenCalledOnce();
      expect(readStagedSandbox("surface")).toBe(stage);
    },
  );

  it("lets the staged send proceed when the selected agent is signed out on the desktop", () => {
    answers.harnesses = [
      harnessRow("codex", { authStatus: "unauthenticated" }),
    ];

    expect(checkFor("codex")(stageIn({ kind: "personal" }, null))).toBeNull();
  });

  it("refuses nothing when no agent is picked", () => {
    expect(checkFor(null)(stageIn({ kind: "personal" }, null))).toBeNull();
  });
});

describe.each(BUYING_CASES)(
  "the staged send short of credits on $name",
  (buyingCase) => {
    beforeEach(() => {
      answers.appStorefront = enterBuyingCase(buyingCase);
      answers.catalogue = QUOTED_CATALOGUE;
    });

    it("offers the top-up only where there is a link", () => {
      // A stage from before accounts were chosen spends the person's own credits.
      answers.user = memberWithoutPersonalCredits();

      const notice = checkFor("codex")({
        ...stageIn({ kind: "personal" }, null),
        clientRequestId: "legacy",
      });

      expect(notice?.message).toBe(
        {
          link: "Not enough credits. $0.21 more starts this sandbox for an hour.",
          words:
            "Not enough credits. $0.21 more starts this sandbox for an hour. You can add credit on our website.",
          nothing: "Not enough credits to start this sandbox for an hour.",
        }[buyingCase.offer],
      );
      notice?.action?.onAction();
      expect(notice?.action?.label ?? null).toBe(
        buyingCase.offer === "link" ? "Add credits ↗" : null,
      );
      expect(answers.openLink.mock.calls.map(([url]) => url)).toEqual(
        buyingCase.offer === "link"
          ? [expect.stringContaining("https://billing.test")]
          : [],
      );
    });

    it("tells a member who may not buy the same thing", () => {
      answers.user = userWith(
        userSubscription({
          totalPlanCredits: 100,
          consumedFromPlan: 0,
          bonusCredits: 0,
          consumedFromBonus: 0,
          bundleRemaining: 0,
        }),
        [teamSubscription(0)],
      );
      answers.teamBalancesMc.set("team-1", 0);

      const notice = checkFor("codex")(
        stageIn({ kind: "team", teamId: "team-1", teamName: "Acme" }, null),
      );

      expect(notice?.action ?? null).toBeNull();
      expect(notice?.message).toBe(
        buyingCase.offer === "nothing"
          ? "Acme's credits don't cover an hour of this sandbox."
          : "Acme's credits are short $0.21. $0.21 more starts this sandbox for an hour.",
      );
    });
  },
);
