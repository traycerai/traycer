import { useEffect, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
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
import { connectorBotKeyOf } from "@/hooks/bot-connectors/connector-bot-key";
import { useEpicStore } from "@/hooks/use-epic-store";
import { takeRoleChangeQuestions } from "@/lib/chat-role-change/change-chat-role";
import {
  useRoleChangeStore,
  type GoingAlong,
  type RoleChangeQuestion,
} from "@/lib/chat-role-change/role-change-store";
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
    ({ questions }) => questions.find((each) => each.epicId === epicId) ?? null,
  );
  return question === null ? null : <Question question={question} />;
}

function Question(props: { readonly question: RoleChangeQuestion }): ReactNode {
  const { epicId, chatId, place, about, answer } = props.question;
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
            chatId={chatId}
            place={place}
            bots={about.bots}
            along={about.along}
            answer={answer}
          />
        ) : (
          <Connected
            epicId={epicId}
            chatId={chatId}
            connections={about.connections}
            isForSeveral={about.isForSeveral}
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
  readonly chatId: string;
  readonly place: RoleChangeQuestion["place"];
  readonly bots: number;
  readonly along: GoingAlong;
  readonly answer: RoleChangeQuestion["answer"];
}): ReactNode {
  const { place, bots, answer } = props;
  const name = useBotName(props.chatId);
  const newBotName = useBotName(place.kind === "bot" ? "" : place.botChatId);
  return (
    <>
      <DialogHeader>
        <DialogTitle className="wrap-anywhere">
          {bots === 1
            ? `Make “${name}” a worker?`
            : `Make ${countOf(bots, "bot")} workers?`}
        </DialogTitle>
        <DialogDescription className="wrap-anywhere">
          {[
            `You will write to ${newBotName} instead.`,
            ...alongSentences(props.along, bots === 1),
          ].join(" ")}
        </DialogDescription>
      </DialogHeader>
      <Buttons
        label={bots === 1 ? "Make worker" : "Make workers"}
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
  isOneBot: boolean,
): readonly string[] {
  const whose = isOneBot ? "Its" : "Their";
  const them = isOneBot ? "it" : "them";
  return [
    {
      n: workers,
      noun: "worker",
      one: `comes with ${them}`,
      more: `come with ${them}`,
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
    n === 0 ? [] : [`${whose} ${countOf(n, noun)} ${n === 1 ? one : more}.`],
  );
}

function Connected(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly connections: Extract<
    RoleChangeQuestion["about"],
    { readonly kind: "connected" }
  >["connections"];
  readonly isForSeveral: boolean;
  readonly answer: RoleChangeQuestion["answer"];
}): ReactNode {
  const { epicId, chatId, answer } = props;
  const name = useBotName(chatId);
  // On a team's computer the bot belongs to the team, not to the person.
  const botKey = useEpicStore(
    useShallow((state) => {
      const chat = chatRow(state.chats.byId, chatId);
      return chat === null ? null : connectorBotKeyOf(epicId, chat);
    }),
  );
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
          {props.isForSeveral ? " Nothing was changed." : null}
        </DialogDescription>
      </DialogHeader>
      <Buttons
        label={inChannels ? "Open Channels" : "Open Triggers"}
        disabled={settingsAreUp || (!inChannels && botKey === null)}
        onCancel={() => {
          answer(false);
        }}
        onGoOn={(button) => {
          answer(false);
          if (inChannels) openBotTab(epicId, chatId, "channels");
          else if (botKey !== null) openBotTriggers(botKey, button, null);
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
