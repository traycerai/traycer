import { useEffect, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { ChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import type { Chat, ComputerClient, Task } from "../../../client";
import { AppText, haptic, PrimaryButton } from "../../shell/controls";
import { useNavigator } from "../../shell/navigator";
import { useTaskLive } from "../live";
import type { MoveRefusal } from "../writes";
import {
  answersNow,
  ownerUserIdOf,
  useDestinations,
  type Destinations,
} from "./destinations";
import { ForkChat } from "./ForkChat";
import { HostList, transferChoice } from "./HostList";
import {
  moveFailure,
  movedChat,
  reportMove,
  runMove,
  type ChatMove,
} from "./run-move";

/** A chat to move or fork, and the computer that keeps it. */
export interface Source {
  readonly computer: ComputerClient;
  readonly task: Task;
  readonly chat: Chat;
  readonly kind: ChatTitleKind;
  readonly hostId: string;
}

/** Picks the computer a chat continues on. A pushed screen. */
export function ChangeComputer({ source }: { source: Source }) {
  const { computer, task, chat, hostId, kind } = source;
  const go = useNavigator();
  const { live } = useTaskLive(computer, task.id);
  const destinations = useDestinations(
    computer,
    hostId,
    ownerUserIdOf(live, chat.id),
  );
  const noun = chatNoun(kind);
  const only = `Only a computer in ${destinations.teamOwned ? "the team" : "Personal"} can receive this ${noun}.`;
  return (
    <HostList
      hosts={destinations.sourceCannotGive ? [] : destinations.offered}
      choiceOf={transferChoice}
      selected={null}
      heading={`Choose a computer to continue this ${noun}.`}
      note={only}
      loading={destinations.loading}
      failed={destinations.failed}
      retry={destinations.retry}
      empty={
        destinations.sourceCannotGive
          ? `Update Traycer on ${nameOf(destinations)} to move this ${noun}.`
          : only
      }
      first={null}
      aside={null}
      onPick={(host) =>
        go.push({
          title: "Change computer",
          render: () => <ConfirmMove source={source} targetId={host.hostId} />,
        })
      }
    />
  );
}

function nameOf({ source }: Destinations): string {
  return source?.name ?? "the computer it is on";
}

function refusalText(
  refusal: MoveRefusal,
  destinations: Destinations,
  target: HostScopeOption | null,
  noun: string,
): string {
  if (refusal === "not-taken")
    return `This ${noun} can’t move to ${target?.name ?? "that computer"}. You can clone it instead.`;
  if (destinations.teamOwned)
    return `This ${noun} can’t move to another computer. You can clone it instead.`;
  const name = nameOf(destinations);
  const asleep =
    destinations.source !== null && isSleepingSandboxPick(destinations.source);
  return `${asleep ? `Start ${name} and open this task there` : `Open this task on ${name}`} first. Then this ${noun} can move.`;
}

function ConfirmMove({
  source,
  targetId,
}: {
  source: Source;
  targetId: string;
}) {
  const { computer, task, chat, hostId, kind } = source;
  const go = useNavigator();
  const { live } = useTaskLive(computer, task.id);
  const destinations = useDestinations(
    computer,
    hostId,
    ownerUserIdOf(live, chat.id),
  );
  const target =
    destinations.offered.find((host) => host.hostId === targetId) ?? null;
  const noun = chatNoun(kind);
  const [doing, setDoing] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<MoveRefusal | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = useRef<AbortController | null>(null);
  useEffect(() => {
    const here = new AbortController();
    shown.current = here;
    return () => here.abort();
  }, []);

  async function move(host: HostScopeOption) {
    const here = shown.current?.signal;
    if (here === undefined) return;
    const request: ChatMove = {
      computer,
      task,
      chat,
      hostId,
      target: host,
      noun,
      refusalText: (reason) => refusalText(reason, destinations, host, noun),
      open: (moved) => go.openChat(task, moved, null),
    };
    setFailed(null);
    try {
      const answer = await runMove(
        request,
        globalThis.crypto.randomUUID(),
        here,
        setDoing,
      );
      if (here.aborted) {
        if (answer !== null) reportMove(request, answer);
        return;
      }
      setDoing(null);
      if (answer?.kind === "moved") {
        haptic("success");
        request.open(movedChat(request, answer.hostId));
      } else if (answer !== null) {
        haptic("error");
        if (answer.kind === "refused") setRefusal(answer.reason);
        else setFailed(answer.message);
      }
    } catch (error) {
      if (here.aborted) return;
      haptic("error");
      setFailed(moveFailure(request, error));
      setDoing(null);
    }
  }

  const problem =
    refusal !== null
      ? refusalText(refusal, destinations, target, noun)
      : destinations.sourceCannotGive
        ? `Update Traycer on ${nameOf(destinations)} to move this ${noun}.`
        : target === null && !destinations.loading
          ? `This ${noun} can’t move to that computer right now.`
          : failed;
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
    >
      <AppText kind="title" accessibilityRole="header">
        {target === null ? "Change computer" : `Move to ${target.name}?`}
      </AppText>
      <AppText kind="body" tone="muted">
        {target !== null && !answersNow(target)
          ? `The move starts once ${target.name} is awake. `
          : ""}
        If the current computer doesn’t respond, only saved messages will move.
      </AppText>
      {problem !== null && (
        <AppText kind="subhead" tone="error" accessibilityRole="alert">
          {problem}
        </AppText>
      )}
      {doing !== null && (
        <AppText kind="subhead" tone="muted" accessibilityLiveRegion="polite">
          {doing}
        </AppText>
      )}
      <View style={styles.buttons}>
        {refusal === null ? (
          <PrimaryButton
            label="Move"
            busy={doing !== null}
            disabled={target === null || destinations.sourceCannotGive}
            onPress={() => target !== null && void move(target)}
          />
        ) : (
          (refusal === "not-taken" || destinations.teamOwned) && (
            <PrimaryButton
              label="Clone"
              onPress={() =>
                go.push({
                  title: "Clone",
                  render: () => (
                    <ForkChat
                      source={source}
                      boundary={null}
                      initialHostId={targetId}
                      onlyHostIds={null}
                    />
                  ),
                })
              }
            />
          )
        )}
        <PrimaryButton
          label="Cancel"
          kind="secondary"
          disabled={doing !== null}
          onPress={() => go.back()}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 20, gap: 14 },
  buttons: { gap: 10, paddingTop: 6 },
});
