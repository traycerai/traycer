import { useChannelDestination } from "./channel-destination";
import { servicePauseAction } from "./service-pause-action";
import {
  createContext,
  Fragment,
  use,
  useId,
  useCallback,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  Clock,
  MoreHorizontal,
  type LucideIcon,
} from "lucide-react";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import {
  ConnectorMarkBox,
  ConnectorMarkImage,
} from "@/components/settings/environment/connector-mark";
import {
  AgentSpinningDots,
  MutedAgentSpinner,
} from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import type { ServicePause } from "@/hooks/bot-connectors/use-bot-places";
import { useBotEditorSheet } from "@/hooks/ui/use-bot-editor-sheet";
import { useIsTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import { cn } from "@/lib/utils";
import { BotEditorOverlay } from "../bot-editor-overlay";
import type { ChannelRowMenu, ChannelService } from "./channel-row";
import { leaveFocusInPanel } from "./leave-focus-in-panel";

/** The line under a service's name: the bot's name there, or how it stands. */
export interface ServiceRowStatus {
  /** A name save can run while the service is paused. */
  readonly renaming?: boolean;
  readonly text: string;
  /** A control beside the status, such as Telegram's copyable username. */
  readonly suffix?: ReactNode;
  /** Said on the same line after the name in `text`, which is cut first. */
  readonly detail?: string;
  /**
   * `notice` for a plain message that takes priority over Paused.
   * `waiting` for the service itself, `asked` where a person has to act next.
   * `attention`: the bot works there, but something about it needs a look.
   * `blocked`: it isn't there, and the service says why.
   */
  readonly tone:
    | "plain"
    | "notice"
    | "waiting"
    | "asked"
    | "done"
    | "attention"
    | "blocked"
    | "failed";
}

const STATUS_ICONS: Readonly<
  Partial<Record<ServiceRowStatus["tone"], LucideIcon>>
> = { asked: Clock, attention: CircleAlert, done: Check, blocked: CircleAlert };

const STATUS_COLORS: Readonly<Record<ServiceRowStatus["tone"], string>> = {
  plain: "text-muted-foreground",
  notice: "text-muted-foreground",
  waiting: "text-muted-foreground",
  asked: "text-muted-foreground",
  done: "text-muted-foreground",
  attention: "text-warning-foreground",
  blocked: "text-muted-foreground",
  failed: "text-destructive",
};

interface ServiceWrites {
  readonly action: ServiceRowAction | null;
  readonly inlineResume: boolean;
  readonly paused: boolean;
  readonly busy: boolean;
}

const RowWrites = createContext<ServiceWrites | null>(null);

function rowWrites(
  name: string,
  pause: ServicePause | null,
  status: ServiceRowStatus,
): ServiceWrites {
  const renaming = status.renaming === true;
  const busy = renaming || pause?.pending === true;
  const resume =
    pause?.paused === true &&
    (renaming || status.tone === "plain" || status.tone === "done");
  const action = resume ? null : servicePauseAction(name, pause, busy);
  return { action, inlineResume: resume, paused: pause?.paused === true, busy };
}

function pausedStatus(connection: string | null | undefined): ServiceRowStatus {
  return {
    text: connection ? `Paused · ${connection}` : "Paused",
    tone: "plain",
  };
}

function PauseControls(props: {
  readonly pause: ServicePause | null;
  readonly writes: ServiceWrites;
}): ReactNode {
  const { pause, writes } = props;
  if (!pause) return null;
  if (!writes.inlineResume || !pause.toggle)
    return pause.pending ? <MutedAgentSpinner /> : null;
  return (
    <ServiceRowButton
      quiet={false}
      disabled={writes.busy}
      onClick={pause.toggle}
    >
      Resume
      {pause.pending ? <MutedAgentSpinner /> : null}
    </ServiceRowButton>
  );
}

export function PauseFailure({
  pause,
}: {
  readonly pause: ServicePause | null;
}): ReactNode {
  if (!pause?.failed) return null;
  return (
    <p role="alert" className="text-ui-xs text-destructive">
      {pause.paused
        ? "Couldn't resume it. Try again."
        : "Couldn't pause it. Try again."}
    </p>
  );
}

/**
 * One service in a bot's Channels: its mark, its name over one status line,
 * then the controls in `children`. The name's button covers the row and the
 * controls sit above it. That button is the row's own child, because the panel
 * hung from it takes a press anywhere in its parent as one beside itself.
 */
export function ServiceRow(props: {
  readonly provider: ChannelService;
  readonly status: ServiceRowStatus;
  /** Null while there is nothing to open. */
  readonly menu: ChannelRowMenu | null;
  /** Some rows show the status even when their settings cannot be opened. */
  readonly pause?: ServicePause | null;
  /** Identifies this row even when the service is paused. */
  readonly connection?: string | null;
  readonly installKey?: string | null;
  readonly children: ReactNode;
  /** Under the line: a form, or buttons that a phone has no room for beside it. */
  readonly below?: ReactNode;
}): ReactNode {
  const { menu, provider } = props;
  const row = useRef<HTMLDivElement>(null);
  // Without a menu, focus the service itself.
  useChannelDestination(provider, props.installKey ?? null, row, undefined);
  const pause = props.pause ?? menu?.pause ?? null;
  const name = connectorProviderLabel(provider);
  const writes = rowWrites(name, pause, props.status);
  const status = writes.inlineResume
    ? pausedStatus(props.connection)
    : props.status;
  const statusId = useId();
  const line = useStatusLine(status);
  const [said, setSaid] = useState(false);
  // A label asked for on a whole line, or one that fits again, would come up
  // by itself the next time the line is cut.
  if (said && !line.cut) setSaid(false);
  return (
    <div
      ref={row}
      tabIndex={-1}
      data-service={provider}
      className="relative grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0.5 px-2 py-2.5 sm:gap-x-3.5 sm:px-3.5 sm:py-3"
    >
      <ConnectorMarkBox
        id={provider}
        className="row-span-2 size-8 rounded-lg text-ui-sm font-semibold text-muted-foreground sm:size-9"
        fallback={name.slice(0, 1)}
      />
      {menu === null ? (
        <span className="truncate text-ui-sm font-medium text-foreground">
          {name}
        </span>
      ) : (
        // This button lies over the status line, so it says a cut line whole.
        // The label never changes to none, which would remount the button.
        <TooltipWrapper
          label={line.whole}
          open={said}
          onOpenChange={(open) => setSaid(open && line.cut)}
          side="top"
          sideOffset={undefined}
          align="start"
        >
          <button
            type="button"
            data-check-mention=""
            className="flex min-w-0 items-center gap-1 text-left text-ui-sm font-medium text-foreground outline-none after:absolute after:inset-0 after:rounded-lg hover:after:bg-foreground/5 focus-visible:after:ring-2 focus-visible:after:ring-ring aria-expanded:after:bg-foreground/6"
            aria-label={`${name} settings`}
            aria-describedby={statusId}
            aria-expanded={menu.expanded}
            ref={menu.expanded ? menu.setAnchor : undefined}
            disabled={menu.disabled}
            onClick={menu.onPress}
          >
            <span className="truncate">{name}</span>
            <ChevronRight
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          </button>
        </TooltipWrapper>
      )}
      <StatusLine
        id={statusId}
        status={status}
        className="col-start-2"
        line={line}
      />
      {/* Only the controls are above the row's button, not the gaps between. */}
      <div className="col-start-3 row-span-2 row-start-1 flex items-center gap-2 empty:hidden sm:gap-3 [&_:is(a,button)]:relative">
        <PauseControls pause={pause} writes={writes} />
        <RowWrites value={writes}>{props.children}</RowWrites>
      </div>
      <div className="relative col-span-2 col-start-2 mt-1.5 min-w-0 empty:hidden">
        <PauseFailure pause={pause} />
        {props.below}
      </div>
    </div>
  );
}

/** A status that has a detail, as measured on screen. */
interface StatusLineMeasure {
  readonly whole: string;
  /** Some of `whole` is cut off where it is drawn. */
  readonly cut: boolean;
  readonly measureText: (element: HTMLElement | null) => void;
  readonly measureDetail: (element: HTMLElement | null) => void;
}

function useStatusLine(status: ServiceRowStatus): StatusLineMeasure {
  const detail = status.detail ?? "";
  const { ref: measureText, isTruncated: textCut } =
    useIsTextTruncated<HTMLElement>(status.text);
  const { ref: measureDetail, isTruncated: detailCut } =
    useIsTextTruncated<HTMLElement>(detail);
  return {
    whole: `${status.text}${detail}`,
    cut: status.detail !== undefined && (textCut || detailCut),
    measureText,
    measureDetail,
  };
}

interface ServiceStatusLineProps {
  readonly id: string | undefined;
  readonly status: ServiceRowStatus;
  readonly className: string;
}

/** How a service stands with the bot, in one line. */
export function ServiceStatusLine(props: ServiceStatusLineProps): ReactNode {
  const line = useStatusLine(props.status);
  return <StatusLine {...props} line={line} />;
}

function StatusLine(
  props: ServiceStatusLineProps & { readonly line: StatusLineMeasure },
): ReactNode {
  const { status } = props;
  const { whole, cut, measureText, measureDetail } = props.line;
  const StatusIcon = STATUS_ICONS[status.tone];
  return (
    <span
      id={props.id}
      role="status"
      className={cn(
        "flex min-w-0 items-center gap-1 text-ui-xs sm:gap-1.5 sm:text-ui-sm",
        STATUS_COLORS[status.tone],
        props.className,
      )}
    >
      {status.tone === "waiting" ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {StatusIcon === undefined ? null : (
        <StatusIcon aria-hidden className="size-3.5 shrink-0" />
      )}
      {status.detail === undefined ? (
        <>
          <span className="min-w-0 wrap-anywhere">{status.text}</span>
          {status.suffix}
        </>
      ) : (
        <TooltipWrapper
          label={cut ? whole : null}
          side="top"
          sideOffset={undefined}
          align="start"
        >
          <span className="flex min-w-0 flex-1">
            {/* The name gives way before the detail does. */}
            <span
              ref={measureText}
              className="min-w-10 max-w-max flex-1 truncate text-foreground"
            >
              {status.text}
            </span>
            <span
              ref={measureDetail}
              className="min-w-0 truncate whitespace-pre"
            >
              {status.detail}
            </span>
          </span>
        </TooltipWrapper>
      )}
    </span>
  );
}

/**
 * An action a row offers in place, sized to share a phone's line with the
 * status. A quiet one is the way out beside it, Cancel or Dismiss, whose words
 * end where the row's own padding starts.
 */
export function ServiceRowButton({
  quiet,
  ...props
}: Omit<ComponentProps<typeof Button>, "className" | "size" | "variant"> & {
  readonly quiet: boolean;
}): ReactNode {
  const phone = useBotEditorSheet();
  return (
    <Button
      type="button"
      {...props}
      variant={quiet ? "muted" : "outline"}
      size={phone ? "touch" : "sm"}
      className={cn(quiet && "-mx-2", quiet && !phone && "sm:-mx-2.5")}
    />
  );
}

export interface ServiceRowAction {
  /** This action only asks a question. Never run a write on opening. */
  readonly asksRemoval?: boolean;
  /** This action changes a draft directly. Show it but wait for the person to press it. */
  readonly offersRemoval?: boolean;
  readonly changesName?: boolean;
  readonly icon: LucideIcon | null;
  readonly label: string;
  /** Opens another app or the browser. */
  readonly external: boolean;
  readonly destructive: boolean;
  readonly disabled: boolean;
  /** `opener` is the row's "⋯", for a window to give the focus back to. */
  readonly onSelect: (opener: HTMLElement | null) => void;
}

interface ServiceRowActionsProps {
  readonly installKey?: string | null;
  /** In Settings the menu belongs to a named bot under a service. */
  readonly botTitle?: string;
  readonly provider: ChannelService;
  /** The bot's name in the service, over the actions on a phone. */
  readonly handle: string;
  readonly actions: readonly ServiceRowAction[];
  /** Takes the "⋯" button, where the focus goes back to after an action. */
  readonly setButton: ((element: HTMLButtonElement | null) => void) | undefined;
}

/** What names a phone's sheet: the service over the bot's name there. */
function ServiceSheetTitle(props: {
  readonly provider: ChannelService;
  readonly handle: string;
}): ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-2.5 pl-1">
      <span aria-hidden className="contents">
        <ConnectorMarkImage
          id={props.provider}
          className="size-5"
          fallback={null}
        />
      </span>
      <span className="flex min-w-0 flex-col">
        {connectorProviderLabel(props.provider)}
        <span className="text-ui-xs font-normal wrap-anywhere text-muted-foreground">
          {props.handle}
        </span>
      </span>
    </span>
  );
}

/** Keep Resume first on a problem row. Group Pause with Change name elsewhere. */
function menuActions(
  items: readonly ServiceRowAction[],
  writes: ServiceWrites | null,
): readonly ServiceRowAction[] {
  if (!writes) return items;
  const actions = items.map((item) =>
    item.changesName && writes.busy ? { ...item, disabled: true } : item,
  );
  if (!writes.action) return actions;
  const index = actions.findIndex((item) => item.changesName);
  actions.splice(writes.paused ? 0 : index + 1, 0, writes.action);
  return actions;
}

/** A row's "⋯": a menu in a window, a bottom sheet on a phone. */
export function ServiceRowActions(props: ServiceRowActionsProps): ReactNode {
  const actions = menuActions(props.actions, use(RowWrites));
  return useBotEditorSheet() ? (
    <ActionsSheet {...props} actions={actions} />
  ) : (
    <ActionsMenu {...props} actions={actions} />
  );
}

function useActionButton<T extends HTMLElement>({
  setButton,
  ...props
}: ServiceRowActionsProps) {
  const opener = useRef<HTMLButtonElement>(null);
  const button = useCallback(
    (node: HTMLButtonElement | null) => {
      opener.current = node;
      setButton?.(node);
    },
    [setButton],
  );
  const [mode, setMode] = useState<"manual" | "remove" | null>(null);
  const remove = useRef<T>(null);
  const focusRemove = (event: Event) => {
    if (mode !== "remove" || !remove.current) return;
    event.preventDefault();
    remove.current.focus();
  };
  const action = props.actions.find(
    (item) => item.asksRemoval || item.offersRemoval,
  );
  const offer = action?.offersRemoval
    ? () => setMode("remove")
    : action?.onSelect;
  useChannelDestination(
    props.provider,
    props.installKey ?? null,
    opener,
    action?.disabled ? undefined : offer,
  );
  const setOpen = (open: boolean) => setMode(open ? "manual" : null);
  return { opener, button, open: mode !== null, setOpen, remove, focusRemove };
}

function ActionsMenu(props: ServiceRowActionsProps): ReactNode {
  const { opener, button, open, setOpen, remove, focusRemove } =
    useActionButton<HTMLDivElement>(props);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={button}
          type="button"
          variant="muted"
          size="icon"
          aria-label={`More for ${props.botTitle ?? connectorProviderLabel(props.provider)}`}
        >
          <MoreHorizontal aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-auto"
        onOpenAutoFocus={focusRemove}
        onCloseAutoFocus={leaveFocusInPanel}
      >
        {props.actions.map(({ icon: Icon, ...action }, index) => (
          <Fragment key={action.label}>
            {action.destructive && index > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              ref={action.offersRemoval ? remove : undefined}
              variant={action.destructive ? "destructive" : "default"}
              disabled={action.disabled}
              onSelect={() => action.onSelect(opener.current)}
            >
              {Icon === null ? null : <Icon aria-hidden />}
              {action.label}
              {action.external ? <ArrowUpRight aria-hidden /> : null}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ActionsSheet(props: ServiceRowActionsProps): ReactNode {
  const { opener, button, open, setOpen, remove, focusRemove } =
    useActionButton<HTMLButtonElement>(props);
  const name = connectorProviderLabel(props.provider);
  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="muted"
        size="icon-sm-touch"
        className="-mr-1"
        aria-label={`More for ${props.botTitle ?? name}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <MoreHorizontal aria-hidden />
      </Button>
      {open ? (
        <BotEditorOverlay
          title={
            <ServiceSheetTitle
              provider={props.provider}
              handle={props.handle}
            />
          }
          onOpenAutoFocus={focusRemove}
          onClose={() => setOpen(false)}
        >
          <div className="-mx-4 flex flex-col">
            {props.actions.map(({ icon: Icon, ...action }) => (
              <Button
                key={action.label}
                ref={action.offersRemoval ? remove : undefined}
                type="button"
                variant={action.destructive ? "destructive-ghost" : "ghost"}
                size="sheet-row"
                disabled={action.disabled}
                onClick={() => {
                  setOpen(false);
                  action.onSelect(opener.current);
                }}
              >
                {Icon === null ? null : <Icon aria-hidden />}
                {action.label}
              </Button>
            ))}
          </div>
        </BotEditorOverlay>
      ) : null}
    </>
  );
}
