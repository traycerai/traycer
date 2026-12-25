import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";
import {
  fallbackDestinationOfTuple,
  fallbackDestinationSentence,
  fallbackResolvedIdentitySentence,
} from "@/components/chat/fallback/fallback-identity";
import {
  createFallbackAnnouncementObserver,
  fallbackAnnouncementPlan,
  fallbackOutcomeAnnouncement,
  fallbackReturnAnnouncement,
  fallbackTraversalAnnouncement,
} from "@/stores/chats/chat-announcements";
import type { ChatSession } from "../../../client";
import { useScreenActive } from "../../shell/stack";
import { titleKind } from "../composer/access";
import { useNames } from "../segments/cards/names";
import { useChatState } from "../segments/cards/session";
import { useTranscript } from "../segments/context";

const nobody: ReadonlySet<string> = new Set();

/**
 * VoiceOver hears where a message is going and how that ended, each once.
 * What was already so when the chat opened or reconnected is not news.
 */
export function useRoutingVoice(session: ChatSession | null): void {
  const { chat } = useTranscript();
  const active = useScreenActive();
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
  const outcome = useChatState(
    session,
    (state) => state.lastFallbackOutcome,
    undefined,
  );
  const baselineEpoch = useChatState(
    session,
    (state) => state.transcriptBaselineEpoch,
    -1,
  );
  const settled = useChatState(
    session,
    (state) =>
      state.connectionStatus === "open" &&
      state.snapshotLoaded &&
      state.transcriptBaselineEpoch === state.connectionEpoch,
    false,
  );
  const names = useNames(
    [
      pending?.failedTuple,
      pending?.targetTuple,
      pending?.impendingAction?.target,
      offer?.preferredTuple,
    ].flatMap((tuple) => tuple ?? []),
  );
  const chatKind = titleKind(chat);
  const [observer] = useState(createFallbackAnnouncementObserver);
  useEffect(() => {
    const target =
      pending === undefined
        ? null
        : fallbackResolvedIdentitySentence(
            { kind: "fallback", pending },
            names,
          );
    const said = observer.observe({
      ready: active && settled,
      baselineEpoch,
      hydrationSequence: 0,
      coldRewrittenMessageIds: nobody,
      residentMessageIds: nobody,
      traversal: fallbackTraversalAnnouncement({
        pending,
        plan:
          pending === undefined
            ? null
            : fallbackAnnouncementPlan(pending, target),
        failedIdentity:
          pending === undefined
            ? ""
            : fallbackDestinationSentence(
                fallbackDestinationOfTuple(pending.failedTuple, names),
                true,
              ),
        targetIdentity: target,
        now: Date.now(),
        chatKind,
      }),
      returnOffer:
        offer === undefined
          ? null
          : fallbackReturnAnnouncement(
              offer,
              fallbackResolvedIdentitySentence(
                { kind: "return", pending: offer },
                names,
              ) ?? "",
            ),
      liveOutcome: fallbackOutcomeAnnouncement(outcome),
      notices: [],
      manualOutcome: null,
      unattendedOutcome: null,
    });
    if (said.length > 0)
      AccessibilityInfo.announceForAccessibility(
        said.map(({ text }) => text).join(" "),
      );
  }, [
    active,
    baselineEpoch,
    chatKind,
    names,
    observer,
    offer,
    outcome,
    pending,
    settled,
  ]);
}
