import {
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Factory, MessagesSquare } from "lucide-react";
import { useEpicViewTabId } from "@/components/epic-canvas/view-tab-context";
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
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import type { TaskListBadgeColor } from "@/components/layout/tabs/side-strip/task-list-grouping";
import { useEpicSetTaskKind } from "@/hooks/epic/use-epic-set-task-kind-mutation";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { DEFAULT_EPIC_NODE_NAMES } from "@/lib/artifacts/node-display";
import {
  censusOf,
  classifiableChat,
  settledBotsForPane,
  taskArtifactIds,
} from "@/lib/bots-in-tasks";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { BotMascot } from "./bot-mascot";
import { FactoryBadge } from "./factory-badge";
import { useListedTask, useNextFactoryBadgeColor } from "./listed-task";
import {
  closeFactoryOffer,
  factoryOfferApplies,
  openFactoryOffer,
  useFactoryOfferStore,
  useListedTaskFactoryBadgeColor,
} from "./new-conversation-actions";

interface ContactOption {
  readonly chatId: string;
  readonly name: string;
}

const FIELD = "\u001f";
const RECORD = "\u001e";
const NO_STORE_SUBSCRIPTION = (): (() => void) => () => undefined;

/**
 * The factory offer for the task this surface shows. Mounted once per task
 * surface; it draws in the tab the offer was made for.
 */
export function FactoryOfferDialogMount(props: {
  readonly epicId: string;
}): ReactNode {
  const target = useFactoryOfferStore((state) => state.target);
  const viewTabId = useEpicViewTabId();
  if (
    target === null ||
    target.taskId !== props.epicId ||
    target.tabId !== viewTabId
  ) {
    return null;
  }
  return <FactoryOfferDialog taskId={target.taskId} />;
}

/**
 * The task panel's "Make this task a factory", or "Change contact" for a
 * factory, for the task whose session it is in; nothing where neither applies
 * or the task's computer cannot write either.
 */
export function FactoryMenuItem(): ReactNode {
  const handle = useOpenEpicHandle();
  const row = useListedTask(handle.epicId);
  const hostCanMake = useHostSupportsMethod(handle.hostId, "epic.setTaskKind");
  if (row === null || !hostCanMake) return null;
  const factory = row.kind === "factory";
  if (!factory && !factoryOfferApplies(row)) return null;
  return (
    <DropdownMenuItem
      onSelect={() => {
        openFactoryOffer(handle.epicId);
      }}
    >
      {factory ? <MessagesSquare /> : <Factory />}
      {factory ? "Change contact" : "Make this task a factory"}
    </DropdownMenuItem>
  );
}

/**
 * What a factory is, offered for one open task, with the bot people will
 * reach it through. Confirming makes the task a factory in place: it keeps
 * its title and its bots, moves under Factories and stays open. For a task
 * that is already a factory it picks another bot to be the contact, keeping
 * the factory's colour.
 */
function FactoryOfferDialog(props: { readonly taskId: string }): ReactNode {
  const row = useListedTask(props.taskId);
  const factory = row !== null && row.kind === "factory" ? row : null;
  const copy = factory === null ? OFFER_COPY : CHANGE_CONTACT_COPY;
  const environmentBadgeColor = useListedTaskFactoryBadgeColor(props.taskId);
  const loadedBadgeColor = useNextFactoryBadgeColor();
  const badgeColor =
    factory?.badgeColor ?? environmentBadgeColor ?? loadedBadgeColor;
  const session = useTaskSession(props.taskId);
  const contacts = useContactOptions(session);
  const taskHostId =
    session === null ? null : getEpicSessionHandleHostId(session);
  const hostCanMake = useHostSupportsMethod(taskHostId, "epic.setTaskKind");
  const [picked, setPicked] = useState<string | null>(null);
  const currentContact = factory === null ? null : factory.contactChatId;
  const contactId = chosenContact(contacts, picked, currentContact);
  const setTaskKind = useEpicSetTaskKind(copy.failure);
  const blocker = offerBlocker(session !== null, hostCanMake, contacts.length);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeFactoryOffer();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <OfferIntro
          copy={copy}
          badgeColor={badgeColor}
          explains={factory === null}
        />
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
          <Button type="button" variant="ghost" onClick={closeFactoryOffer}>
            {copy.cancel}
          </Button>
          <Button
            type="button"
            disabled={
              blocker !== null ||
              contactId === null ||
              contactId === currentContact ||
              setTaskKind.isPending
            }
            onClick={() => {
              if (contactId === null || taskHostId === null) return;
              setTaskKind.mutate(
                {
                  hostId: taskHostId,
                  epicId: props.taskId,
                  kind: "factory",
                  badgeColor,
                  contactChatId: contactId,
                },
                { onSuccess: closeFactoryOffer },
              );
            }}
          >
            {copy.confirm}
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

interface OfferCopy {
  readonly title: string;
  readonly description: string;
  readonly cancel: string;
  readonly confirm: string;
  readonly failure: string;
}

const OFFER_COPY: OfferCopy = {
  title: "Make this task a factory?",
  description: "It keeps its title, its bots and who can open it.",
  cancel: "Not now",
  confirm: "Make it a factory",
  failure: "Couldn't make this task a factory.",
};

const CHANGE_CONTACT_COPY: OfferCopy = {
  title: "Change contact",
  description: "The bot people talk to in this factory.",
  cancel: "Cancel",
  confirm: "Save",
  failure: "Couldn't change the contact.",
};

/**
 * The bot the radio shows picked: the person's pick, else the factory's
 * contact, else the only bot; `null` while none of them is a listed bot.
 */
function chosenContact(
  contacts: readonly ContactOption[],
  picked: string | null,
  currentContact: string | null,
): string | null {
  const listed = (chatId: string | null): chatId is string =>
    chatId !== null && contacts.some((option) => option.chatId === chatId);
  if (listed(picked)) return picked;
  if (listed(currentContact)) return currentContact;
  return contacts.length === 1 ? contacts[0].chatId : null;
}

/** The dialog's badge, title and description; what a factory is, when `explains`. */
function OfferIntro(props: {
  readonly copy: OfferCopy;
  readonly badgeColor: TaskListBadgeColor;
  readonly explains: boolean;
}): ReactNode {
  return (
    <>
      <DialogHeader>
        <div className="flex items-start gap-3">
          <FactoryBadge color={props.badgeColor} className="size-8" />
          <div className="flex min-w-0 flex-col gap-1">
            <DialogTitle>{props.copy.title}</DialogTitle>
            <DialogDescription>{props.copy.description}</DialogDescription>
          </div>
        </div>
      </DialogHeader>
      {props.explains ? (
        <ul className="flex flex-col gap-3 text-ui-sm">
          <OfferPoint
            icon={<Factory className="size-4" />}
            title="It moves under Factories"
            detail="With this colour."
          />
          <OfferPoint
            icon={<MessagesSquare className="size-4" />}
            title="One bot is who people talk to"
            detail={null}
          />
        </ul>
      ) : null}
    </>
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

/**
 * The bots a factory can name as its contact: settled bots only, never one
 * whose bot reading rests on a parent the task has not shown yet.
 */
function contactSnapshot(state: OpenEpicState): string {
  const census = censusOf({
    chatIds: state.chats.allIds,
    terminalAgentIds: state.tuiAgents.allIds,
    artifactIds: taskArtifactIds(state),
  });
  const records = state.chats.allIds
    .filter((id) => Object.hasOwn(state.chats.byId, id))
    .map((id) => classifiableChat(state.chats.byId[id]));
  return settledBotsForPane(records, census)
    .map((bot) => {
      const title = state.chats.byId[bot.id].title;
      const name = title.length === 0 ? DEFAULT_EPIC_NODE_NAMES.chat : title;
      return `${bot.id}${FIELD}${name.replaceAll(FIELD, " ").replaceAll(RECORD, " ")}`;
    })
    .join(RECORD);
}
