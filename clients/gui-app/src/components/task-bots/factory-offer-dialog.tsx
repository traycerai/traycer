import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Bot, Clock, MessagesSquare } from "lucide-react";
import type { TaskListBadgeColor } from "@/components/layout/tabs/side-strip/task-list-grouping";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { useEpicSetTaskKind } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { DEFAULT_EPIC_NODE_NAMES } from "@/lib/artifacts/node-display";
import { botsForPane, censusOf, classifiableChat } from "@/lib/bots-in-tasks";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { BotMascot } from "./bot-mascot";
import { FactoryBadge } from "./factory-badge";

interface ContactOption {
  readonly chatId: string;
  readonly name: string;
}

const FIELD = "\u001f";
const RECORD = "\u001e";
const NO_STORE_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * What a factory is, offered for one open task, with the bot people will
 * reach it through. Confirming makes the task a factory in place: it keeps
 * its title and its bots, moves under Factories and stays open.
 */
export function FactoryOfferDialog(props: {
  readonly taskId: string;
  readonly badgeColor: TaskListBadgeColor;
  readonly onClose: () => void;
}): ReactNode {
  const session = useTaskSession(props.taskId);
  const contacts = useContactOptions(session);
  const taskHostId =
    session === null ? null : getEpicSessionHandleHostId(session);
  const hostCanMake = useHostSupportsMethod(taskHostId, "epic.setTaskKind");
  const [picked, setPicked] = useState<string | null>(null);
  const soleContact = contacts.length === 1 ? contacts[0].chatId : null;
  const contactId =
    picked !== null && contacts.some((option) => option.chatId === picked)
      ? picked
      : soleContact;
  const setTaskKind = useEpicSetTaskKind();
  const blocker = offerBlocker(session !== null, hostCanMake, contacts.length);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <FactoryBadge color={props.badgeColor} className="size-8" />
            <div className="flex min-w-0 flex-col gap-1">
              <DialogTitle>Make this task a factory?</DialogTitle>
              <DialogDescription>
                A factory is a task that keeps running. It does the same job
                every time, without you starting it.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <ul className="flex flex-col gap-3 text-ui-sm">
          <OfferPoint
            icon={<Clock className="size-4" />}
            title="It runs on its own"
            detail={null}
          />
          <OfferPoint
            icon={<Bot className="size-4" />}
            title="Its bots each have one job"
            detail={null}
          />
          <OfferPoint
            icon={<MessagesSquare className="size-4" />}
            title="Your team can use it too"
            detail="Anyone on the team can message its bots."
          />
        </ul>
        {contacts.length === 0 ? null : (
          <div className="flex flex-col gap-2 text-ui-sm">
            <span className="font-medium text-foreground">
              Who people talk to
            </span>
            <RadioGroup
              value={contactId ?? ""}
              onValueChange={setPicked}
              aria-label="Who people talk to"
            >
              {contacts.map((option) => (
                <label
                  key={option.chatId}
                  className="flex min-w-0 items-center gap-2"
                >
                  <RadioGroupItem value={option.chatId} />
                  <BotMascot chatId={option.chatId} appearance={null} />
                  <span className="min-w-0 truncate text-foreground">
                    {option.name}
                  </span>
                </label>
              ))}
            </RadioGroup>
          </div>
        )}
        {blocker === null ? null : (
          <p className="text-ui-xs text-muted-foreground">{blocker}</p>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={props.onClose}>
            Not now
          </Button>
          <Button
            type="button"
            disabled={
              blocker !== null || contactId === null || setTaskKind.isPending
            }
            onClick={() => {
              if (contactId === null || taskHostId === null) return;
              setTaskKind.mutate(
                {
                  hostId: taskHostId,
                  epicId: props.taskId,
                  kind: "factory",
                  badgeColor: props.badgeColor,
                  contactChatId: contactId,
                },
                { onSuccess: props.onClose },
              );
            }}
          >
            Make it a factory
            {setTaskKind.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Why the task cannot be made a factory from here, or `null`. */
function offerBlocker(
  open: boolean,
  hostCanMake: boolean,
  contactCount: number,
): string | null {
  if (!open) return "Opening this task…";
  if (!hostCanMake) return "This task's computer can't make factories yet.";
  if (contactCount === 0) return "Add a bot to this task first.";
  return null;
}

function OfferPoint(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly detail: string | null;
}): ReactNode {
  return (
    <li className="flex min-w-0 items-start gap-3">
      <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
        {props.icon}
      </span>
      <div className="flex min-w-0 flex-col">
        <span className="text-foreground">{props.title}</span>
        {props.detail === null ? null : (
          <small className="text-ui-xs text-muted-foreground">
            {props.detail}
          </small>
        )}
      </div>
    </li>
  );
}

/** The task's open session, or `null` until it is open here. */
function useTaskSession(taskId: string): OpenEpicStoreHandle | null {
  const subscribe = useCallback(
    (listener: () => void) => getOpenEpicRegistry().subscribe(listener),
    [],
  );
  return useSyncExternalStore(subscribe, () =>
    getOpenEpicRegistry().peek(taskId),
  );
}

/**
 * The task's active top-level bots, most recent first. Read as one string so
 * the snapshot compares by value and only a change to the bots re-renders.
 */
function useContactOptions(
  session: OpenEpicStoreHandle | null,
): readonly ContactOption[] {
  const subscribe = useMemo(
    () =>
      session === null
        ? NO_STORE_SUBSCRIPTION
        : (listener: () => void) => session.store.subscribe(listener),
    [session],
  );
  const snapshot = useSyncExternalStore(subscribe, () =>
    session === null ? "" : contactSnapshot(session.store.getState()),
  );
  return useMemo(
    () =>
      snapshot.length === 0
        ? []
        : snapshot.split(RECORD).map((record) => {
            const [chatId = "", name = ""] = record.split(FIELD);
            return { chatId, name };
          }),
    [snapshot],
  );
}

function contactSnapshot(state: OpenEpicState): string {
  const census = censusOf({
    chatIds: state.chats.allIds,
    terminalAgentIds: state.tuiAgents.allIds,
  });
  const records = state.chats.allIds
    .filter((id) => Object.hasOwn(state.chats.byId, id))
    .map((id) => classifiableChat(state.chats.byId[id]));
  return botsForPane(records, census)
    .map((bot) => {
      const title = state.chats.byId[bot.id].title;
      const name = title.length === 0 ? DEFAULT_EPIC_NODE_NAMES.chat : title;
      return `${bot.id}${FIELD}${name.replaceAll(FIELD, " ").replaceAll(RECORD, " ")}`;
    })
    .join(RECORD);
}
