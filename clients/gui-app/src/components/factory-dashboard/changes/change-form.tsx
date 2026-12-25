import { useEffect, useId, type ReactNode } from "react";
import { ChevronDown, X } from "lucide-react";
import {
  FACTORY_DASHBOARD_REQUEST_NOTE_MAX,
  type FactoryDashboardNotice,
  type FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard";
import { AgentPicker } from "@/components/factory-dashboard/changes/agent-picker";
import {
  copiedTab,
  pickedChart,
  type DashboardFormStart,
  type DashboardSelection,
} from "@/components/factory-dashboard/dashboard-selection";
import {
  useLastUsedChatId,
  useSendToRecipients,
} from "@/components/task-bots/use-send-to-recipients";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import {
  agentStatusText,
  lastChanger,
  offeredAgent,
  type AgentOfferReason,
} from "@/lib/factory-dashboard/dashboard-agent-offer";
import type { DashboardRowTab } from "@/lib/factory-dashboard/dashboard-preview";
import { cn } from "@/lib/utils";
import { useEpicAgentActivity } from "@/stores/agent-activity-store";

interface ChangeFormProps {
  readonly epicId: string;
  readonly viewTabId: string;
  readonly form: DashboardFormStart;
  readonly selection: DashboardSelection;
  readonly open: DashboardRowTab;
  /** The tabs a new one can start as a copy of. */
  readonly tabs: readonly FactoryDashboardTab[];
  readonly notices: readonly FactoryDashboardNotice[];
  /** Drawn as a sheet under the tab, which scrolls above it. */
  readonly compact: boolean;
  /** The request is being made. */
  readonly pending: boolean;
  /** `null` starts a new bot with it. */
  readonly onContinue: (agentId: string | null) => void;
}

const EMPTY_TAB = "";

/**
 * Asks an agent to change the open tab, one chart of it, or to make a new
 * tab. Nothing is sent from here: the request goes to the agent's chat.
 */
export function ChangeForm(props: ChangeFormProps): ReactNode {
  const { compact, form, selection } = props;
  const { field, note } = selection;
  const titleId = useId();
  const statusId = useId();
  const agent = useChosenAgent(props);
  const ready = note.trim().length > 0 && !props.pending;
  // The form is opened to be typed in.
  useEffect(
    () => field.current?.focus(),
    [field, form.replaces, form.about.kind],
  );
  const send = (): void => {
    if (ready) props.onContinue(agent.chosen?.chatId ?? null);
  };
  return (
    <form
      aria-labelledby={titleId}
      className={cn(
        "flex shrink-0 flex-col gap-2 border-border",
        compact
          ? "order-last -mx-4 rounded-t-xl border-t px-4 pt-3 pb-safe-bottom-gutter shadow-[0_-8px_24px_-12px_rgb(0_0_0/0.25)]"
          : "mt-5 rounded-lg border p-3",
      )}
      data-testid="dashboard-change-form"
      data-usage-export-exclude=""
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <div className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
        <span id={titleId} className="text-ui-sm font-medium">
          {form.about.kind === "newTab" ? "New tab" : "Changing"}
        </span>
        <FormAbout {...props} />
      </div>
      <Textarea
        ref={field}
        data-dashboard-menu-focus=""
        aria-label={
          form.about.kind === "newTab"
            ? "What the new tab should show"
            : "What should change"
        }
        className="max-h-40 min-h-9 resize-none"
        rows={1}
        maxLength={FACTORY_DASHBOARD_REQUEST_NOTE_MAX}
        placeholder={
          form.about.kind === "newTab"
            ? "What should the tab show?"
            : "What should change?"
        }
        value={note}
        // What is typed now would be in no request, and go with the form.
        readOnly={props.pending}
        onChange={(event) => selection.setNote(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey))
            return;
          event.preventDefault();
          send();
        }}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <div className="flex min-w-0 flex-1 basis-56 flex-wrap items-center gap-x-3">
          <AgentPicker
            epicId={props.epicId}
            recipients={agent.recipients}
            chosen={agent.chosen}
            isWorking={agent.isWorking}
            compact={compact}
            disabled={props.pending}
            onChoose={agent.choose}
          />
          {agent.chosen === null ? null : (
            <span
              id={statusId}
              role="status"
              className="text-ui-xs text-muted-foreground"
              data-testid="dashboard-agent-status"
            >
              {agentStatusText(
                agent.isWorking(agent.chosen.chatId),
                agent.reason,
              )}
            </span>
          )}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={selection.cancel}
          >
            Cancel
          </Button>
          <Button type="submit" size="sm" disabled={!ready}>
            {props.pending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Continue in chat
          </Button>
        </div>
      </div>
    </form>
  );
}

/** What is being changed, and the way to change that. */
function FormAbout(props: ChangeFormProps): ReactNode {
  const { compact, form, open, selection, tabs } = props;
  const { about } = form;
  if (about.kind === "newTab") {
    return (
      <StartFrom
        tabs={tabs}
        copyOf={about.copyOf}
        disabled={props.pending}
        onChoose={(copyOf) =>
          selection.change({ about: { kind: "newTab", copyOf } })
        }
      />
    );
  }
  const picked = pickedChart(about, open.tab.tabId);
  if (picked === null) {
    return (
      <>
        <span className={CHIP}>Whole {open.tab.title} tab</span>
        {open.preview === null ? (
          <span className="text-ui-xs text-muted-foreground">
            {compact ? "Tap" : "Click"} a chart to change only that one
          </span>
        ) : null}
      </>
    );
  }
  return (
    <span className={cn(CHIP, "min-w-0 pr-1")}>
      <span className="truncate">{picked.title}</span>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        className="-my-1 disabled:opacity-100"
        aria-label="Change the whole tab instead"
        disabled={props.pending}
        onClick={() => selection.change({ about: { kind: "tab" } })}
      >
        <X />
      </Button>
    </span>
  );
}

const CHIP =
  "inline-flex max-w-full items-center gap-1 rounded-full bg-foreground/8 px-2.5 py-1 text-ui-xs font-medium";

function StartFrom(props: {
  readonly tabs: readonly FactoryDashboardTab[];
  readonly copyOf: string | null;
  readonly disabled: boolean;
  readonly onChoose: (copyOf: string | null) => void;
}): ReactNode {
  const { copyOf, onChoose, tabs } = props;
  const copied = copiedTab(tabs, copyOf);
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={props.disabled}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-mr-2.5 ml-auto min-w-0 shrink disabled:opacity-100"
          data-testid="dashboard-start-from"
        >
          <span className="truncate">
            Start from: {copied === null ? "Empty" : `Copy of ${copied.title}`}
          </span>
          <ChevronDown data-icon="inline-end" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        <DropdownMenuRadioGroup
          value={copied?.tabId ?? EMPTY_TAB}
          onValueChange={(value) =>
            onChoose(value === EMPTY_TAB ? null : value)
          }
        >
          <DropdownMenuRadioItem value={EMPTY_TAB}>Empty</DropdownMenuRadioItem>
          {tabs.map((tab) => (
            <DropdownMenuRadioItem key={tab.tabId} value={tab.tabId}>
              Copy of {tab.title}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const NEW_BOT = "new-bot";

/** Whom the request goes to: the person's pick, or the agent offered. */
function useChosenAgent(props: ChangeFormProps) {
  const { epicId, form, notices, selection, viewTabId } = props;
  const { recipients, sendTo } = useSendToRecipients({
    epicId,
    viewTabId,
    sourceHostId: null,
  });
  const lastWrittenChatId = useLastUsedChatId(epicId);
  const { turn } = useEpicAgentActivity(epicId);
  const isWorking = (chatId: string): boolean => turn.has(chatId);
  const chatIds = recipients.flatMap((recipient) =>
    recipient.canReceive ? [recipient.chatId] : [],
  );
  const offer = offeredAgent({
    chatIds,
    notices,
    isWorking,
    lastWrittenChatId,
    fallbackChatId: sendTo?.chatId ?? null,
  });
  const picked =
    form.agentId !== null && chatIds.includes(form.agentId)
      ? form.agentId
      : null;
  const chatId =
    form.agentId === NEW_BOT ? null : (picked ?? offer?.chatId ?? null);
  const reason =
    chatId !== null && chatId === offer?.chatId
      ? offer.reason
      : reasonOf(chatId, lastChanger(notices, chatIds), lastWrittenChatId);
  return {
    recipients,
    chosen: recipients.find((recipient) => recipient.chatId === chatId) ?? null,
    reason,
    isWorking,
    choose: (next: string | null) =>
      selection.change({ agentId: next ?? NEW_BOT }),
  };
}

function reasonOf(
  chatId: string | null,
  lastChangeBy: string | null,
  lastWrittenChatId: string | null,
): AgentOfferReason | null {
  if (chatId === null) return null;
  if (chatId === lastChangeBy) return "lastChange";
  return chatId === lastWrittenChatId ? "lastWritten" : null;
}
