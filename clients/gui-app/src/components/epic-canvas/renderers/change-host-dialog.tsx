import { useEffect, useState, type ReactNode } from "react";
import { HostChoiceList } from "@/components/settings/host-scope/host-choice-list";
import { hostChoiceConsequence } from "@/components/settings/host-scope/host-choice-consequence";
import {
  hostChoice,
  type HostChoice,
} from "@/components/settings/host-scope/host-choice-model";
import { isSleepingSandboxPick } from "@/components/settings/host-scope/host-option-model";
import { HostOptionRow } from "@/components/settings/host-scope/host-option-row";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useRegisteredHostsPollLiveness } from "@/hooks/auth/use-registered-hosts-query";
import {
  useChatMove,
  type ChatMoveRefusal,
} from "@/hooks/chats/use-chat-continue-here";
import {
  hostAnswersNow,
  useChatMoveDestinations,
  type ChatMoveDestinations,
} from "@/hooks/chats/use-chat-move-destinations";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useLoadDeadline } from "@/hooks/host/use-load-deadline";
import { useIsMutatingOf } from "@/hooks/use-mutation-state-of";
import {
  openChatClone,
  useChatCloneAvailable,
} from "@/lib/chats/chat-clone-registry";
import { useHostReportsOlderTraycer } from "@/lib/bots-in-tasks/older-computer-version";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatNoun } from "@/lib/display-title";
import { sandboxMutationKeys } from "@/lib/query-keys";
import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";
import {
  useChatCloneOffer,
  useChatOfferOwner,
  type ChatOfferSource,
} from "./use-chat-clone-offer";

const DISCOVERY_WAIT_MS = 5_000;

interface ChangeHostDialogProps {
  readonly chat: ChatOfferSource;
  readonly name: string;
  /** A host already picked in another control; `null` opens on the list. */
  readonly pickedHostId: string | null;
  readonly onClose: () => void;
}

/** What the dialog says, and which of its actions go with it. */
interface ChangeHostStep {
  readonly title: string;
  readonly description: string;
  readonly showsList: boolean;
  /** Stands under the list. */
  readonly note: string | null;
  readonly offersClone: boolean;
  readonly offersFork: boolean;
  readonly offersRetry: boolean;
}

/**
 * Moves a chat to another host of its environment, whether the host it is on
 * runs, is away or is gone. Where none can take it, a clone is offered instead,
 * but in the assistant task, which holds one bot.
 */
export function ChangeHostDialog(props: ChangeHostDialogProps): ReactNode {
  const { chat, onClose } = props;
  useRegisteredHostsPollLiveness();
  const noun = chatNoun(useChatTitleKind(chat.chatId));
  const clones = !useIsAssistantTask(chat.epicId);
  const destinations = useChatMoveDestinations({
    epicId: chat.epicId,
    sourceHostId: chat.sourceHostId,
    owner: useChatOfferOwner(chat),
  });
  const [pickedHostId, setPickedHostId] = useState(props.pickedHostId);
  const sourceIsOlder = useHostReportsOlderTraycer(chat.sourceHostId);
  const target =
    destinations.hosts.find((host) => host.hostId === pickedHostId) ?? null;
  const beingWoken = useHostBeingWoken(pickedHostId ?? "");
  const { move, waking, moving, refusal } = useChatMove({
    epicId: chat.epicId,
    chatId: chat.chatId,
    sourceHostId: chat.sourceHostId,
    sourceTileInstanceId: chat.sourceTileInstanceId,
    publicId: chat.publicId,
    name: props.name,
    target,
    refusalMessage: (reason) =>
      refusalMessage(reason, {
        noun,
        target,
        destinations,
        clones,
        sourceIsOlder,
      }),
    onClose,
  });
  const confirming =
    target !== null && refusal === null && !destinations.sourceCannotGive;
  const pickable =
    target !== null && (destinations.offered.includes(target) || beingWoken);
  const busy = waking || moving;
  const late = useLoadDeadline(chat.chatId, DISCOVERY_WAIT_MS);
  const forkAvailable = useChatCloneAvailable(chat);
  const step = confirming
    ? confirmStep(target, pickable || busy, noun)
    : chooseStep({
        destinations,
        refusal,
        target,
        pickedHostId,
        late,
        forkAvailable,
        noun,
        clones,
        sourceIsOlder,
      });

  const pick = (hostId: string): void => {
    const host = destinations.offered.find((row) => row.hostId === hostId);
    if (host === undefined) return;
    setPickedHostId(hostId);
    wakeSandboxOnPick(host, null);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !moving) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{step.title}</DialogTitle>
          <DialogDescription>
            {step.description}
            {step.offersFork
              ? " Fork to make a copy and keep the original here."
              : null}
          </DialogDescription>
        </DialogHeader>
        {step.showsList ? (
          <DestinationList
            hosts={destinations.offered}
            note={step.note}
            onChoose={pick}
            onDismiss={onClose}
          />
        ) : null}
        <DialogFooter>
          <Button variant="outline" disabled={moving} onClick={onClose}>
            Cancel
          </Button>
          {step.offersRetry ? (
            <Button variant="outline" onClick={destinations.retry}>
              Try again
            </Button>
          ) : null}
          <CopyAction step={step} chat={chat} onClose={onClose} />
          {confirming ? (
            <Button
              disabled={!pickable || busy}
              aria-busy={busy}
              onClick={move}
            >
              {busy ? (
                <AgentSpinningDots
                  className="shrink-0"
                  testId="chat-move-spinner"
                  variant={undefined}
                  tone={undefined}
                />
              ) : null}
              Move
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A wake of this host runs in this window, or its lists still catch up. */
function useHostBeingWoken(hostId: string): boolean {
  const waking = useIsMutatingOf({
    mutationKey: sandboxMutationKeys.wake(hostId),
  });
  const catchingUp = useIsMutatingOf({
    mutationKey: sandboxMutationKeys.wakeCatchUp(hostId),
  });
  return waking + catchingUp > 0;
}

function confirmStep(
  target: HostScopeOption,
  available: boolean,
  noun: string,
): ChangeHostStep {
  let description =
    "Commands this chat is running on the current computer will stop. If that computer doesn’t respond, they may keep running and only saved messages will move.";
  if (!available)
    description = `This ${noun} can’t move to that computer right now.`;
  else if (!hostAnswersNow(target))
    description = `The move starts once ${target.name} is awake. ${description}`;
  return {
    title: `Move to ${target.name}?`,
    description,
    showsList: false,
    note: null,
    offersClone: false,
    offersFork: false,
    offersRetry: false,
  };
}

function CopyAction(props: {
  readonly step: ChangeHostStep;
  readonly chat: ChatOfferSource;
  readonly onClose: () => void;
}): ReactNode {
  const { step, chat, onClose } = props;
  if (step.offersFork) {
    return (
      <Button
        onClick={() => {
          if (openChatClone(chat)) onClose();
        }}
      >
        Fork conversation
      </Button>
    );
  }
  return step.offersClone ? (
    <CloneButton chat={chat} onClose={onClose} />
  ) : null;
}

function chooseStep(input: {
  readonly destinations: ChatMoveDestinations;
  readonly refusal: ChatMoveRefusal | null;
  readonly target: HostScopeOption | null;
  readonly pickedHostId: string | null;
  readonly late: boolean;
  readonly forkAvailable: boolean;
  readonly noun: string;
  readonly clones: boolean;
  readonly sourceIsOlder: boolean;
}): ChangeHostStep {
  const { destinations, refusal, pickedHostId, noun, clones } = input;
  const step: ChangeHostStep = {
    title: "Change host",
    description: `Choose where to move this ${noun}.`,
    showsList: false,
    note: null,
    offersClone: false,
    offersFork: false,
    offersRetry: false,
  };
  if (refusal !== null) {
    return {
      ...step,
      description: refusalMessage(refusal, input),
      offersClone: clones && refusalOffersClone(refusal, input),
    };
  }
  const fork = clones && input.forkAvailable;
  if (destinations.sourceCannotGive) {
    return {
      ...step,
      offersFork: fork,
      description: `Update Traycer on ${sourceName(destinations)} to move this ${noun}.`,
    };
  }
  const pickedId = pickedHostId ?? "";
  const local = destinations.ownSettingsHostIds.includes(pickedId);
  const reason = local
    ? `That computer uses its own settings. ${receiversLine(destinations, noun)}`
    : receiversLine(destinations, noun);
  // One slow peer must not hide a verified destination or a known Local pick.
  if (destinations.offered.length === 0) {
    return emptyStep(step, {
      destinations,
      local,
      reason,
      late: input.late,
      fork,
      clones,
    });
  }
  if (input.late && destinations.pendingHostIds.includes(pickedId)) {
    return {
      ...step,
      description: `Couldn’t check the computer you picked in time. Choose another computer to move this ${noun}.`,
      showsList: true,
      offersRetry: destinations.failed,
      offersFork: fork,
    };
  }
  const explain = local || (pickedHostId !== null && !destinations.isLoading);
  return {
    ...step,
    showsList: true,
    offersRetry: destinations.failed,
    description: explain ? reason : step.description,
    note: !explain && destinations.ownComputerLeftOut ? reason : null,
  };
}

function emptyStep(
  step: ChangeHostStep,
  input: {
    readonly destinations: ChatMoveDestinations;
    readonly local: boolean;
    readonly reason: string;
    readonly late: boolean;
    readonly fork: boolean;
    readonly clones: boolean;
  },
): ChangeHostStep {
  const { local, reason, late, fork, clones } = input;
  const { isLoading, failed } = input.destinations;
  let description = reason;
  if (!local) {
    if (failed) description = "Couldn’t load your computers.";
    else if (isLoading) {
      if (!late) return { ...step, description: "Looking for computers…" };
      description =
        "Couldn’t check which computers can receive this chat in time.";
    }
  }
  return {
    ...step,
    description,
    offersRetry: failed,
    offersFork: fork,
    offersClone: clones && !fork && !isLoading && !failed,
  };
}

function receiversLine(
  destinations: ChatMoveDestinations,
  noun: string,
): string {
  if (destinations.heldByTeamTask)
    return `This task belongs to a team, so this ${noun} can’t move to your own computers.`;
  return `Only a computer in ${destinations.teamOwned ? "the team" : "Personal"} can receive this ${noun}.`;
}

function sourceName(destinations: ChatMoveDestinations): string {
  return destinations.source?.name ?? "the computer it is on";
}

function refusalOffersClone(
  refusal: ChatMoveRefusal,
  input: {
    readonly destinations: ChatMoveDestinations;
    readonly sourceIsOlder: boolean;
  },
): boolean {
  return (
    refusal === "not-taken" ||
    input.destinations.teamOwned ||
    input.sourceIsOlder
  );
}

function refusalMessage(
  refusal: ChatMoveRefusal,
  input: {
    readonly destinations: ChatMoveDestinations;
    readonly target: HostScopeOption | null;
    readonly noun: string;
    readonly clones: boolean;
    readonly sourceIsOlder: boolean;
  },
): string {
  const { destinations, target, noun } = input;
  const instead = input.clones ? " You can clone it instead." : "";
  if (refusal === "not-taken") {
    return `This ${noun} can’t move to ${target?.name ?? "that computer"}.${instead}`;
  }
  if (destinations.teamOwned) {
    return `This ${noun} can’t move to another computer.${instead}`;
  }
  const name = sourceName(destinations);
  const asleep =
    destinations.source !== null && isSleepingSandboxPick(destinations.source);
  if (asleep)
    return `Start ${name} and open this task there first. Then this ${noun} can move.${input.sourceIsOlder ? instead : ""}`;
  // An older Traycer cannot record the chat's kind, so opening the task there
  // would not be enough.
  if (input.sourceIsOlder)
    return `Update Traycer on ${name} and open this task there first. Then this ${noun} can move.${instead}`;
  return `Open this task on ${name} first. Then this ${noun} can move.`;
}

function DestinationList(props: {
  readonly hosts: readonly HostScopeOption[];
  readonly note: string | null;
  readonly onChoose: (hostId: string) => void;
  readonly onDismiss: () => void;
}): ReactNode {
  const choices = props.hosts.map((host) =>
    hostChoice(host, {
      inTask: false,
      disabled: false,
      immediate: true,
      consequence: hostChoiceConsequence(host, "transfer"),
      mode: "transfer",
    }),
  );
  return (
    <>
      <HostChoiceList
        choices={choices}
        selectedId={null}
        recentIds={[]}
        heading=""
        alwaysShowSearch={false}
        onChoose={props.onChoose}
        onDismiss={props.onDismiss}
        renderRow={(choice: HostChoice) => {
          const host = props.hosts.find((row) => row.hostId === choice.hostId);
          return host === undefined ? null : (
            <HostOptionRow host={host} choiceName={choice.name} />
          );
        }}
        footer={null}
        refreshControl={null}
      />
      {props.note === null ? null : (
        <p className="text-ui-sm text-muted-foreground">{props.note}</p>
      )}
    </>
  );
}

/** Closes the dialog once the clone was made or refused. */
function CloneButton(props: {
  readonly chat: ChatOfferSource;
  readonly onClose: () => void;
}): ReactNode {
  const { offer } = useChatCloneOffer(props.chat);
  const { onClose } = props;
  const [pressed, setPressed] = useState(false);
  const ended = pressed && !offer.cloning;
  useEffect(() => {
    if (ended) onClose();
  }, [ended, onClose]);
  return (
    <Button
      disabled={offer.cloning || offer.unavailableOnPool}
      aria-busy={offer.cloning}
      onClick={() => {
        if (offer.readUnavailableOnPool()) return;
        offer.clone();
        setPressed(true);
      }}
    >
      {offer.cloning ? (
        <AgentSpinningDots
          className="shrink-0"
          testId="chat-clone-spinner"
          variant={undefined}
          tone={undefined}
        />
      ) : null}
      Clone
    </Button>
  );
}
