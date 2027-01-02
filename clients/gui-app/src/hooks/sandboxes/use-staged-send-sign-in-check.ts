import { useCallback, useMemo } from "react";
import { useAuthUser } from "@/hooks/auth/use-auth-user-query";
import { useTeamBillingAdminOf } from "@/hooks/sandboxes/use-team-billing-admin";
import {
  useReadTeamBundleBalance,
  useTeamBundleBalances,
} from "@/hooks/sandboxes/use-team-bundle-balances";
import { useNoCreditsFallback } from "@/hooks/sandboxes/use-stage-fallback-host-line";
import {
  useBuyingOffer,
  useOpenBillingPage,
} from "@/hooks/buying/use-buying-offer";
import { creditLine, shownShortfallMc } from "@/lib/buying/buying-offer";
import { useRunnerHost } from "@/providers/use-runner-host";
import { sandboxAddCreditsUrl } from "@/lib/sandboxes/sandbox-row-lines";
import {
  stageBalanceMc,
  stageCreditShortfallMc,
  stageNeedsCredits,
  stagePrice,
  type StageConfiguration,
  type TeamBalanceMc,
} from "@/lib/sandboxes/sandbox-stage-model";
import {
  ADD_CREDITS_LINK,
  CHECKING_SANDBOX_MODELS,
  notEnoughCreditsLine,
  teamCreditsShortLine,
} from "@/lib/sandboxes/sandbox-strings";
import type {
  ComposerHostNoticeAction,
  ComposerHostNoticeState,
} from "@/components/home/composer/composer-host-notice";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { useAccountCredits } from "@/hooks/sandboxes/use-account-credits";
import { useSandboxCatalogue } from "@/hooks/sandboxes/use-sandbox-catalogue-query";
import { useSandboxTraycerModels } from "@/hooks/sandboxes/use-sandbox-traycer-models-query";
import {
  sandboxAgentRefusedNotice,
  sandboxModelNotOfferedNotice,
  type SandboxAgentRemedies,
} from "@/lib/sandboxes/sandbox-agent-refusal";
import { modelCoveredByCatalog } from "@/stores/composer/composer-toolbar-store";
import {
  nextCreateAccount,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";

/** Only the reason survives a paused check. Actions follow current permissions. */
export interface SandboxAdvice {
  readonly message: string;
  readonly credit?: true;
}

export interface StagedSendSignInCheck {
  readonly restore?: (
    stage: StagedSandbox,
    advice: SandboxAdvice,
  ) => ComposerHostNoticeState;
  /** Advisory render-time copy; Send always verifies the balance afresh. */
  readonly check: (
    stage: StagedSandbox,
  ) => (ComposerHostNoticeState & SandboxAdvice) | null;
  /** Only a complete, active check can withdraw a previous refusal. */
  readonly canClear?: (stage: StagedSandbox) => boolean;
  readonly beforeSend: (
    stage: StagedSandbox,
  ) => Promise<ComposerHostNoticeState | null>;
}

const NO_TEAMS: readonly string[] = [];

const NO_TEAM_BALANCE: TeamBalanceMc = () => null;

const CHECKING_NOTICE: ComposerHostNoticeState = {
  kind: "mirror",
  pending: true,
  message: CHECKING_SANDBOX_MODELS,
  action: null,
};

/** One agent/credit gate for render-time advice and fresh Send-time decisions. */
export function useStagedSendSignInCheck(
  input: {
    readonly harnessId: GuiHarnessId | null;
    /** The model the send carries, and its name on the chip. */
    readonly modelSlug: string;
    readonly modelName: string;
    readonly active: boolean;
    readonly chooseAnotherHostLabel: string;
  } & SandboxAgentRemedies,
): StagedSendSignInCheck {
  const {
    harnessId,
    modelSlug,
    modelName,
    active,
    onChooseModel,
    onOpenTerminalInstead,
    onChooseAnotherHost,
    chooseAnotherHostLabel,
  } = input;
  const noCreditsFallback = useNoCreditsFallback(
    onChooseAnotherHost,
    chooseAnotherHostLabel,
  );
  const catalogue = useSandboxCatalogue(active);
  const checksModel = active && harnessId === "traycer" && modelSlug.length > 0;
  const traycerModels = useSandboxTraycerModels(checksModel);
  const models = traycerModels.data;
  // A read paused offline has not answered yet, so Send waits for it. One that
  // nothing will run, such as an unverified session's, is no read at all, and
  // passes as a failed one does.
  const modelsPending =
    traycerModels.isPending && traycerModels.fetchStatus !== "idle";
  const authUser = useAuthUser();
  const teamIds = useMemo(
    () =>
      authUser.data?.teamSubscriptions.map((entry) => entry.team.id) ??
      NO_TEAMS,
    [authUser.data],
  );
  const isTeamAdmin = useTeamBillingAdminOf(teamIds);
  const teamBalanceMc = useTeamBundleBalances();
  const readTeamBalance = useReadTeamBundleBalance();
  const accountCredits = useAccountCredits(null);
  const runnerHost = useRunnerHost();
  const offer = useBuyingOffer();
  const openBillingPage = useOpenBillingPage();
  const canBuy = useCallback(
    (configuration: StageConfiguration): boolean =>
      configuration.kind === "personal" || isTeamAdmin(configuration.teamId),
    [isTeamAdmin],
  );
  const addCreditsAction = useCallback(
    (configuration: StageConfiguration): ComposerHostNoticeAction | null => {
      if (offer !== "link" || !canBuy(configuration)) return null;
      const url = sandboxAddCreditsUrl(runnerHost.signInUrl, configuration);
      return {
        label: ADD_CREDITS_LINK,
        onAction: () => openBillingPage(url, null),
      };
    },
    [canBuy, offer, openBillingPage, runnerHost.signInUrl],
  );
  // A Traycer model the sandbox's own list leaves out, once that list answers.
  const modelNotice = useCallback(
    (remedies: SandboxAgentRemedies): ComposerHostNoticeState | null => {
      if (modelsPending) return CHECKING_NOTICE;
      if (
        models === undefined ||
        modelCoveredByCatalog(models, "traycer", modelSlug)
      )
        return null;
      return sandboxModelNotOfferedNotice(modelName, remedies);
    },
    [modelName, modelSlug, models, modelsPending],
  );
  const remedies = useMemo(
    () => ({
      onChooseModel,
      onOpenTerminalInstead,
      onChooseAnotherHost,
      chooseAnotherHostLabel,
    }),
    [
      onChooseModel,
      onOpenTerminalInstead,
      onChooseAnotherHost,
      chooseAnotherHostLabel,
    ],
  );
  const restore = useCallback(
    (
      stage: StagedSandbox,
      advice: SandboxAdvice,
    ): ComposerHostNoticeState & SandboxAdvice => {
      if (!advice.credit)
        return sandboxAgentRefusedNotice(advice.message, remedies);
      return {
        kind: "refused",
        message: advice.message,
        credit: true,
        action: addCreditsAction(stage.target.configuration),
        secondaryActions: noCreditsFallback === null ? [] : [noCreditsFallback],
      };
    },
    [remedies, addCreditsAction, noCreditsFallback],
  );
  const checkWithUser = useCallback(
    (
      stage: StagedSandbox,
      user: AuthenticatedUser | null,
      teamBalance: TeamBalanceMc,
    ): (ComposerHostNoticeState & SandboxAdvice) | null => {
      if (
        active &&
        stage.target.kind === "new" &&
        catalogue.data !== undefined
      ) {
        const { configuration, shape } = stage.target;
        const price = stagePrice(catalogue.data, shape);
        const balance = stageBalanceMc(
          user,
          configuration,
          accountCredits(configuration, nextCreateAccount(stage)),
          teamBalance,
        );
        if (stageNeedsCredits(balance, price)) {
          const shortfall = shownShortfallMc(
            stageCreditShortfallMc(balance, price),
            offer,
          );
          const cause =
            configuration.kind === "team"
              ? teamCreditsShortLine(configuration.teamName, shortfall)
              : notEnoughCreditsLine(shortfall);
          return restore(stage, {
            credit: true,
            message: canBuy(configuration)
              ? creditLine(cause, null, offer)
              : cause,
          });
        }
      }
      return checksModel ? modelNotice(remedies) : null;
    },
    [
      active,
      catalogue.data,
      accountCredits,
      canBuy,
      offer,
      restore,
      checksModel,
      modelNotice,
      remedies,
    ],
  );
  const check = useCallback(
    (stage: StagedSandbox) =>
      checkWithUser(stage, authUser.data ?? null, teamBalanceMc),
    [checkWithUser, authUser.data, teamBalanceMc],
  );
  const canClear = useCallback(
    (stage: StagedSandbox) => {
      if (!active || (checksModel && models === undefined)) return false;
      if (stage.target.kind !== "new") return true;
      const { configuration, shape } = stage.target;
      const credits = accountCredits(configuration, nextCreateAccount(stage));
      // What a member may spend of a team's credits is the server's to say, so
      // no shortfall known here is that sandbox's.
      if (configuration.kind === "personal" && credits?.kind !== "personal")
        return true;
      return (
        catalogue.data !== undefined &&
        stagePrice(catalogue.data, shape) !== null &&
        stageBalanceMc(
          authUser.data ?? null,
          configuration,
          credits,
          teamBalanceMc,
        ) !== null
      );
    },
    [
      active,
      checksModel,
      models,
      catalogue.data,
      authUser.data,
      teamBalanceMc,
      accountCredits,
    ],
  );
  const refetch = authUser.refetch;
  const beforeSend = useCallback(
    async (stage: StagedSandbox): Promise<ComposerHostNoticeState | null> => {
      if (!active || stage.target.kind !== "new") {
        return checkWithUser(stage, null, NO_TEAM_BALANCE);
      }
      // Cached balances are advice; a failed read leaves the spend gate authoritative.
      const { configuration } = stage.target;
      const [fresh, freshTeam] = await Promise.all([
        refetch({ cancelRefetch: true }).catch(() => null),
        configuration.kind === "team"
          ? readTeamBalance(configuration.teamId)
          : Promise.resolve(null),
      ]);
      return checkWithUser(
        stage,
        fresh === null || fresh.isError ? null : (fresh.data ?? null),
        () => freshTeam,
      );
    },
    [active, checkWithUser, readTeamBalance, refetch],
  );
  return useMemo(
    () => ({ check, canClear, beforeSend, restore }),
    [check, canClear, beforeSend, restore],
  );
}
