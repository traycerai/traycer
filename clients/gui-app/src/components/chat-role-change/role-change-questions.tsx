import { useEffect, type ReactNode } from "react";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  botWindowUp,
  openBotTab,
  openBotTriggers,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import { chatRow } from "@/components/task-bots/chat-rows";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  canMakeChange,
  takeRoleChangeQuestions,
} from "@/lib/chat-role-change/change-chat-role";
import {
  useRoleChangeStore,
  type GoingAlong,
  type RoleChange,
  type RoleChangeQuestion,
} from "@/lib/chat-role-change/role-change-store";
import { useSupportedChanges } from "@/lib/chat-role-change/supported-changes";
import { displayTitle } from "@/lib/display-title";
import { countOf } from "@/lib/task-bots/bot-rules-copy";

const services = new Intl.ListFormat("en", { type: "conjunction" });

/** Asks the person what a change in the task needs an answer to. */
export function RoleChangeQuestions(props: {
  readonly epicId: string;
}): ReactNode {
  const { epicId } = props;
  useEffect(() => takeRoleChangeQuestions(epicId), [epicId]);
  const question = useRoleChangeStore(
    ({ questions }) =>
      questions.find(({ change }) => change.epicId === epicId) ?? null,
  );
  return question === null ? null : <Question question={question} />;
}

function Question(props: { readonly question: RoleChangeQuestion }): ReactNode {
  const { change, about, answer } = props.question;
  const supported = useSupportedChanges(change.epicId, change.hostId);
  const canStillBeMade = supported !== null && canMakeChange(supported, change);
  useEffect(() => {
    if (!canStillBeMade) answer(false);
  }, [canStillBeMade, answer]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) answer(false);
      }}
    >
      <DialogContent>
        {about.kind === "goes-along" ? (
          <GoesAlong
            place={change.place}
            botIds={about.botIds}
            along={about.along}
            answer={answer}
          />
        ) : (
          <Connected
            epicId={change.epicId}
            chatId={about.chatId}
            connections={about.connections}
            answer={answer}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function useBotName(chatId: string): string {
  return useEpicStore((state) =>
    displayTitle(chatRow(state.chats.byId, chatId)?.title ?? "", "bot"),
  );
}

function GoesAlong(props: {
  readonly place: RoleChange["place"];
  readonly botIds: readonly string[];
  readonly along: GoingAlong;
  readonly answer: RoleChangeQuestion["answer"];
}): ReactNode {
  const { place, botIds, answer } = props;
  const name = useBotName(botIds[0]);
  const newBotName = useBotName(place.kind === "bot" ? "" : place.botChatId);
  const several = botIds.length > 1;
  return (
    <>
      <DialogHeader>
        <DialogTitle className="wrap-anywhere">
          {several
            ? `Make ${countOf(botIds.length, "bot")} workers?`
            : `Make “${name}” a worker?`}
        </DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {[
            `You will write to ${newBotName} instead.`,
            ...alongSentences(props.along, several),
          ].join(" ")}
        </DialogDescription>
      </DialogHeader>
      <Buttons
        label={several ? "Make workers" : "Make worker"}
        disabled={false}
        onCancel={() => {
          answer(false);
        }}
        onGoOn={() => {
          answer(true);
        }}
      />
    </>
  );
}

function alongSentences(
  { workers, threadsToBots, archivedThreadsToBots }: GoingAlong,
  several: boolean,
): readonly string[] {
  const [its, it] = several ? ["Their", "them"] : ["Its", "it"];
  return [
    {
      n: workers,
      noun: "worker",
      one: `comes with ${it}`,
      more: `come with ${it}`,
    },
    {
      n: threadsToBots,
      noun: "thread",
      one: "becomes a bot of its own",
      more: "become bots of their own",
    },
    {
      n: archivedThreadsToBots,
      noun: "archived thread",
      one: "becomes an archived bot",
      more: "become archived bots",
    },
  ].flatMap(({ n, noun, one, more }) =>
    n === 0 ? [] : [`${its} ${countOf(n, noun)} ${n === 1 ? one : more}.`],
  );
}

function Connected(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly connections: Extract<
    RoleChangeQuestion["about"],
    { readonly kind: "connected" }
  >["connections"];
  readonly answer: RoleChangeQuestion["answer"];
}): ReactNode {
  const { epicId, chatId, answer } = props;
  const name = useBotName(chatId);
  // Only the person's own bots can be changed.
  const botOwnerKey = useCloudChatViewerId();
  // Another bot's settings can hold what the person has typed.
  const settingsAreUp = useBotSettingsDialogStore(
    (state) => botWindowUp(state.target) !== null,
  );
  const channels = props.connections.filter(({ kind }) => kind === "channel");
  const names = services.format(
    new Set(channels.map(({ provider }) => connectorProviderLabel(provider))),
  );
  const inChannels = channels.length > 0;
  return (
    <>
      <DialogHeader>
        <DialogTitle className="wrap-anywhere">
          {inChannels
            ? `“${name}” is connected to ${names}.`
            : `“${name}” has a trigger.`}
        </DialogTitle>
        <DialogDescription>
          {inChannels
            ? `Only a bot can be connected to ${names}. Remove it from ${names} first. Then you can change it.`
            : "Only a bot can have a trigger. Remove it first. Then you can change it."}
        </DialogDescription>
      </DialogHeader>
      <Buttons
        label={inChannels ? "Open Channels" : "Open Triggers"}
        disabled={settingsAreUp}
        onCancel={() => {
          answer(false);
        }}
        onGoOn={(button) => {
          answer(false);
          if (inChannels) openBotTab(epicId, chatId, "channels");
          else
            openBotTriggers(
              { taskId: epicId, botOwnerKey, botChatId: chatId },
              button,
              null,
            );
        }}
      />
    </>
  );
}

function Buttons(props: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onCancel: () => void;
  readonly onGoOn: (button: HTMLButtonElement) => void;
}): ReactNode {
  return (
    <DialogFooter>
      <Button type="button" variant="ghost" onClick={props.onCancel}>
        Cancel
      </Button>
      <Button
        type="button"
        disabled={props.disabled}
        onClick={(event) => {
          props.onGoOn(event.currentTarget);
        }}
      >
        {props.label}
      </Button>
    </DialogFooter>
  );
}
