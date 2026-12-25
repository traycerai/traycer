import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  ChatRunSettings,
  LastFailedAttempt,
  PendingFallback,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { useStore } from "zustand";
import {
  COUNTDOWN_NOT_PAUSED_LABEL,
  describeFallbackOutcome,
  describeManualRungRefusal,
  hostUnreachableLabel,
  routingSwitchLine,
} from "@/components/chat/fallback/fallback-copy";
import { fallbackTupleIdentity } from "@/components/chat/fallback/fallback-identity";
import { modelDisplayLabel } from "@/components/home/data/landing-options";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { queryClient } from "@/lib/query-client";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import type { ChatSession, ComputerClient } from "../../../../client";
import { call, type Params, remoteOf } from "../../../../live/directory/rpc";
import { useAppearance } from "../../../appearance";
import { AppText } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { titleKind } from "../../composer/access";
import { hostOf } from "../../pickers/catalog";
import { ModelSheet } from "../../pickers/ModelSheet";
import { useProviders } from "../../pickers/run";
import { useCarryTranscript, useTranscript } from "../context";
import {
  chosenRun,
  failedRun,
  leavesFailedRun,
  lostSpeed,
  sameRun,
  startingRun,
} from "./destination";
import { CardButton, commit, refused, useCardColors } from "./kit";
import { useNames } from "./names";
import { useChatState, useSession } from "./session";
import { useStagedRun } from "./stage";

/** The message that goes to another model: a held one, or a failed turn's. */
export type RouteEntry =
  | {
      readonly kind: "countdown" | "waiting";
      readonly pending: PendingFallback;
    }
  | {
      readonly kind: "failed-turn";
      readonly attempt: LastFailedAttempt;
      /** The run that failed, else the chat's own settings. */
      readonly seed: ChatRunSettings;
    };

/** Opens the models a message can go to instead. Only Switch sends anything. */
export function useRouteChooser(): (entry: RouteEntry) => void {
  const navigator = useNavigator();
  const carry = useCarryTranscript();
  return useCallback(
    (entry) =>
      navigator.present({
        title: "Model",
        detents: "full",
        render: () => carry(<RouteChooser entry={entry} />),
      }),
    [carry, navigator],
  );
}

function RouteChooser({ entry }: { entry: RouteEntry }) {
  const { computer, taskId, chat } = useTranscript();
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const navigator = useNavigator();
  const session = useSession();
  const kind = titleKind(chat);

  const live = useChatState(
    session,
    (state) => state.pendingFallback,
    undefined,
  );
  const held =
    entry.kind !== "failed-turn" &&
    live?.traversalId === entry.pending.traversalId
      ? live
      : null;
  const pause = usePause(session, entry.kind === "countdown", held);
  const known = useStableValue(
    entry.kind === "failed-turn" ? entry.seed : entry.pending.failedTuple,
    sameRun,
  );
  const targets = useTargets(computer, {
    epicId: taskId,
    chatId: chat.id,
    selector:
      entry.kind === "failed-turn"
        ? {
            kind: "attempt",
            userMessageId: entry.attempt.userMessageId,
            turnId: entry.attempt.turnId,
          }
        : {
            kind: "traversal",
            traversalId: entry.pending.traversalId,
            revision: (held ?? entry.pending).revision,
          },
  });
  const failed = useStableValue(failedRun(targets, known), sameRun);
  const run = useStagedRun(
    useStableValue(startingRun(targets, failed), sameRun),
  );

  const selection = useStore(run.store, (state) => state.selection);
  const reasoning = useStore(run.store, (state) => state.reasoning);
  const selectedModel = useStore(run.store, (state) => state.selectedModel);
  const effort = useStore(run.store, (state) => state.values.reasoning);
  const picked = { selection, reasoning, selectedModel };
  const chosen = chosenRun(picked, targets, failed);
  const providers = useProviders(run);
  const names = useNames([failed, selection]);

  const canAct = useChatState(
    session,
    (state) => state.connectionStatus === "open" && !!state.access?.canAct,
    false,
  );
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const over = entry.kind !== "failed-turn" && held === null;
  const problem =
    refusal ??
    (over ? describeFallbackOutcome("no_active_traversal", kind) : null) ??
    (pause.refused ? COUNTDOWN_NOT_PAUSED_LABEL : null);

  const send = async (target: ChatRunSettings): Promise<string | null> => {
    const at = { epicId: taskId, chatId: chat.id, target };
    const remote = remoteOf(computer);
    if (entry.kind === "failed-turn") {
      const { userMessageId, turnId } = entry.attempt;
      const { outcome, detail } = await call(
        remote,
        "chat.fallback.runManualRung",
        { ...at, rung: "switch", userMessageId, turnId },
        null,
      );
      if (outcome === "applied") return null;
      return (
        describeManualRungRefusal({
          outcome,
          detail,
          rung: "switch",
          hostLabel: computer.name,
          chatKind: kind,
        })?.text ?? describeFallbackOutcome("rung_unavailable", kind)
      );
    }
    const { traversalId, revision } = held ?? entry.pending;
    const { outcome } = await call(
      remote,
      "chat.fallback.chooseTarget",
      { ...at, traversalId, revision, leaseToken: pause.token },
      null,
    );
    return describeFallbackOutcome(outcome, kind);
  };
  const confirm = (target: ChatRunSettings) => {
    commit();
    setBusy(true);
    setRefusal(null);
    send(target)
      .catch(() => hostUnreachableLabel(kind))
      .then((words) => {
        setBusy(false);
        if (words === null) {
          pause.spent();
          navigator.back();
          return;
        }
        refused();
        setRefusal(words);
      });
  };

  return (
    <ModelSheet
      run={run}
      disabled={busy}
      footer={
        <View
          style={[
            styles.footer,
            {
              backgroundColor: colors.sheet,
              borderColor: colors.border,
              paddingBottom: bottom + 10,
            },
          ]}
        >
          <Line text={problem} alert />
          {problem !== null || chosen === null ? null : (
            <>
              <Line
                text={routingSwitchLine(
                  selectedModel?.slug === chosen.model
                    ? modelDisplayLabel(selectedModel)
                    : fallbackTupleIdentity(
                        chosen,
                        names.labelFor,
                        names.modelLabelFor,
                      ).model,
                  names.labelFor(chosen.profileId),
                )}
                alert={false}
              />
              <Line
                text={lostSpeed(
                  failed,
                  names.modelFor(failed.harnessId, failed.model),
                  picked,
                  chosen,
                )}
                alert
              />
            </>
          )}
          <CardButton
            label="Switch"
            look="primary"
            symbol={null}
            busy={busy}
            disabled={
              !canAct ||
              over ||
              !pause.ready ||
              chosen === null ||
              !leavesFailedRun(picked, effort, failed, providers)
            }
            press={() => {
              if (chosen !== null) confirm(chosen);
            }}
          />
        </View>
      }
    />
  );
}

function Line({ text, alert }: { text: string | null; alert: boolean }) {
  const colors = useCardColors();
  return text === null ? null : (
    <AppText
      kind="footnote"
      accessibilityRole={alert ? "alert" : "text"}
      style={{ color: alert ? colors.notice : colors.muted }}
    >
      {text}
    </AppText>
  );
}

/** The accounts and models the computer would move this message to. */
function useTargets(
  { remote }: ComputerClient,
  params: Params<"chat.fallback.listTargets">,
) {
  return useQuery(
    {
      queryKey: hostQueryKeys.method(
        hostOf(remote),
        "chat.fallback.listTargets",
        params,
      ),
      queryFn: ({ signal }) => {
        if (remote === null) throw new Error("The sample has no other model.");
        return call(remote, "chat.fallback.listTargets", params, signal);
      },
      enabled: remote !== null,
      staleTime: 0,
      retry: false,
      placeholderData: keepPreviousData,
    },
    queryClient,
  ).data;
}

/**
 * Holds the countdown while the chooser is open, and lets it run again when
 * the chooser closes without a switch. A waiting turn has no countdown.
 */
function usePause(
  session: ChatSession | null,
  counts: boolean,
  held: PendingFallback | null,
) {
  const lease = useChatState(
    session,
    (state) => state.fallbackChoiceLease,
    null,
  );
  const waiting = held?.state === "waiting";
  const traversalId = held?.traversalId ?? null;
  const running = held?.state === "hold" || held?.state === "choosing";
  // The computer forgets a hold when the connection drops, so it is asked
  // again for as long as the chooser is open.
  useEffect(() => {
    if (counts && running && lease === null && traversalId !== null)
      session?.store.getState().fallbackHoldForChoice(traversalId);
  }, [counts, lease, running, session, traversalId]);
  const owed = useRef(counts);
  useLayoutEffect(
    () => () => {
      if (owed.current) session?.store.getState().fallbackReleaseChoice();
    },
    [session],
  );
  return {
    token: counts && !waiting ? (lease?.token ?? null) : null,
    ready:
      !counts ||
      waiting ||
      (lease?.status === "held" && held?.state === "choosing"),
    refused: counts && !waiting && lease?.status === "refused",
    spent: () => {
      owed.current = false;
    },
  };
}

const styles = StyleSheet.create({
  footer: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 6,
  },
});
