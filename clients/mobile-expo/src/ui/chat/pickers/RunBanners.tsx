import { useState } from "react";
import { useStore } from "zustand";
import { useFailedTurnRefusal } from "@/components/chat/fallback/failed-turn-actions";
import { returnBannerLowUsage } from "@/components/chat/fallback/fallback-return-low-usage";
import { fallbackComposerCardVisible } from "@/components/chat/fallback/fallback-state";
import { settledRoutingCardOffersSwitch } from "@/components/chat/fallback/use-settled-routing-card-offers-switch";
import {
  profileCommitId,
  profileDisplayLabel,
} from "@/components/providers/provider-profile-model";
import {
  providerCliIdForHarness,
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import { opencodeLineHeldCopy } from "@/lib/chat/opencode-line";
import { limitedFamilyQualifier } from "@/lib/rate-limits/rate-limit-copy";
import { commitProfileSelection } from "@/stores/composer/commit-selection";
import { MenuButton, toast } from "../../parts";
import { useNavigator } from "../../shell/navigator";
import { useChatState, useSession } from "../segments/cards/session";
import { useAccountGate, type AccountGate } from "./account-gate";
import { Banner, BannerButton, BannerCheck } from "./Banner";
import { hostOf } from "./catalog";
import { enableAccount } from "./enable-account";
import { openProviderSettings } from "./problems";
import {
  dismissWarning,
  useRateLimitWarning,
  type RateLimitWarning,
} from "./rate-limit";
import { RetryLine, ReturnCard, RoutingCard } from "./RoutingCard";
import { useRoutingVoice } from "./routing-voice";
import { useProviders, type Run } from "./run";
import { type TaskSwitch, useTaskSwitch } from "./task-switch";
import { useOneUsageRead } from "./usage";

/** The one thing to settle before the next message, above the field. */
export function RunBanners({ run }: { run: Run }) {
  const chat = useStore(run.scope, (scope) => scope.target.kind === "chat");
  const gate = useAccountGate(run);
  const warning = useRateLimitWarning(run);
  if (chat) return <ChatBanners run={run} gate={gate} warning={warning} />;
  if (gate !== null) return <GateBanner run={run} gate={gate} />;
  if (warning !== null)
    return (
      <LimitBanner
        key={warning.key}
        run={run}
        warning={warning}
        others={null}
      />
    );
  return null;
}

/** As above, in a chat, whose last message may be on its way elsewhere. */
function ChatBanners({
  run,
  gate,
  warning,
}: {
  run: Run;
  gate: AccountGate | null;
  warning: RateLimitWarning | null;
}) {
  const session = useSession();
  const pending = useChatState(
    session,
    (state) => state.pendingFallback,
    undefined,
  );
  const offer = useChatState(
    session,
    (state) => state.pendingReturn,
    undefined,
  );
  const canAct = useChatState(
    session,
    (state) => state.connectionStatus === "open" && !!state.access?.canAct,
    false,
  );
  const held = useChatState(
    session,
    (state) => state.opencodeLineHeld,
    undefined,
  );
  const limit = useOpenLimit(run, warning);
  useRoutingVoice(session);
  if (pending !== undefined && fallbackComposerCardVisible(pending))
    return <RoutingCard pending={pending} canAct={canAct} />;
  const retrying = pending?.state === "retrying" && (
    <RetryLine pending={pending} />
  );
  return (
    <>
      {held !== undefined && (
        <Banner
          tone="notice"
          symbol="info.circle"
          title={opencodeLineHeldCopy(held)}
        />
      )}
      {retrying}
      {gate !== null ? (
        <GateBanner run={run} gate={gate} />
      ) : offer !== undefined ? (
        <ReturnCard
          offer={offer}
          low={returnBannerLowUsage(
            limit && {
              providerId: limit.providerId,
              profileId: profileCommitId(limit.warning.current),
              severity: limit.warning.severity,
              limitedFamilies: limit.warning.families,
            },
            offer.fallbackTuple,
          )}
          canAct={canAct}
        />
      ) : (
        limit !== null && <ChatLimit run={run} warning={limit.warning} />
      )}
    </>
  );
}

/** In a task, one switch can move every chat that has the same problem. */
function ChatLimit({ run, warning }: { run: Run; warning: RateLimitWarning }) {
  const others = useTaskSwitch(run);
  return (
    <LimitBanner
      key={warning.key}
      run={run}
      warning={warning}
      others={others.count === 0 ? null : others}
    />
  );
}

/** The limit warning, unless the failed message's own card offers the switch. */
function useOpenLimit(run: Run, warning: RateLimitWarning | null) {
  const session = useSession();
  const { harnessId, profileId } = useStore(
    run.store,
    (state) => state.selection,
  );
  const hostId = useStore(run.scope, (scope) => hostOf(scope.remote));
  const chatId = useStore(run.scope, ({ target }) =>
    target.kind === "chat" ? target.chatId : "",
  );
  const refusal = useFailedTurnRefusal({ hostId, chatId });
  const offered = useChatState(
    session,
    (state) =>
      warning !== null &&
      settledRoutingCardOffersSwitch(state, refusal, { harnessId, profileId }),
    false,
  );
  const providerId = providerCliIdForHarness(harnessId);
  return warning === null || offered || providerId === null
    ? null
    : { warning, providerId };
}

function GateBanner({ run, gate }: { run: Run; gate: AccountGate }) {
  const go = useNavigator();
  const [busy, setBusy] = useState(false);
  const list = useProviders(run);
  const remote = useStore(run.scope, (scope) => scope.remote);
  const noun = useStore(run.scope, (scope) =>
    scope.target.kind === "chat" ? "This chat’s" : "The chosen",
  );
  const { profile, providerId } = gate;
  const provider = providerDisplayName(providerId);
  const account = profile === null ? provider : profileDisplayLabel(profile);
  const settings = (signIn: boolean) =>
    openProviderSettings(go, {
      hostId: remote?.hostId ?? null,
      harnessId: providerIdToGuiHarnessId(providerId),
      profileId: run.store.getState().selection.profileId,
      tab: "usage",
      signIn,
    });
  const local = gate.localOffered && (
    <BannerButton
      label="Continue with local sign-in"
      onPress={() => commitProfileSelection(run.store, null)}
    />
  );
  switch (gate.reason) {
    case "disabled":
      return (
        <Banner
          tone="error"
          title="Profile disabled"
          text={`${account} cannot start new work.`}
        >
          <BannerButton
            label="Enable profile"
            busy={busy}
            onPress={() => {
              if (remote === null || profile === null) return;
              setBusy(true);
              void enableAccount(remote, {
                providerId,
                profile,
                environmentId: list?.profileRecordsEnvironmentId,
              }).then((notice) => {
                setBusy(false);
                if (notice !== null) toast(notice);
              });
            }}
          />
        </Banner>
      );
    case "missing":
      return (
        <Banner
          tone="error"
          title={`${noun} ${provider} profile is no longer available.`}
        >
          {local}
          <BannerButton
            label="Manage in Settings"
            onPress={() => settings(false)}
          />
        </Banner>
      );
    case "account-signed-out":
      return (
        <Banner tone="error" title={`“${account}” is signed out.`}>
          {local}
          <BannerButton label="Sign in" onPress={() => settings(true)} />
        </Banner>
      );
    case "provider-signed-out":
      return (
        <Banner tone="error" title={`Sign in to ${provider} to run it.`}>
          <BannerButton label="Sign in" onPress={() => settings(true)} />
        </Banner>
      );
  }
}

function LimitBanner({
  run,
  warning,
  others,
}: {
  run: Run;
  warning: RateLimitWarning;
  others: TaskSwitch | null;
}) {
  const [together, setTogether] = useState(false);
  const { current, choices, families, severity } = warning;
  useOneUsageRead(run, warning.unread);
  const [first, ...rest] = choices.filter((choice) => choice.selectable);
  const best = choices.find((choice) => choice.better);
  const qualifier = limitedFamilyQualifier(families);
  const pick = (profileId: string | null) => {
    commitProfileSelection(run.store, profileId);
    if (together) others?.move(profileId);
  };
  return (
    <Banner
      tone="notice"
      title={
        severity === "hard_limit"
          ? `${profileDisplayLabel(current)} has reached its ${qualifier}rate limit.`
          : `${profileDisplayLabel(current)} is running low on ${qualifier}usage.`
      }
      text={
        first === undefined
          ? "No other profile is currently available."
          : undefined
      }
      onDismiss={() => dismissWarning(warning)}
    >
      {best !== undefined && (
        <BannerButton
          label={`Switch to ${profileDisplayLabel(best.profile)}`}
          onPress={() => pick(best.profileId)}
        />
      )}
      {first !== undefined && (best === undefined || rest.length > 0) && (
        <MenuButton
          items={choices.map((choice) => ({
            title: profileDisplayLabel(choice.profile),
            disabled: !choice.selectable,
            onPress: () => pick(choice.profileId),
          }))}
        >
          <BannerButton
            label={best === undefined ? "Switch profile" : "Other profiles"}
            onPress={null}
          />
        </MenuButton>
      )}
      {others !== null && first !== undefined && (
        <BannerCheck
          label={`Also switch ${others.count} other agent${others.count === 1 ? "" : "s"} in this task`}
          on={together}
          onChange={setTogether}
        />
      )}
    </Banner>
  );
}
