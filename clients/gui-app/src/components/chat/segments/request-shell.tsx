import { useId, useState, type ReactNode, type Ref } from "react";
import {
  ArrowDown,
  ChevronDown,
  ChevronRight,
  type LucideIcon,
} from "lucide-react";
import {
  outcomeLook,
  REQUEST_INSET,
  type OutcomeTone,
} from "@/components/chat/segments/request-look";
import { useLiveActivityPromote } from "@/components/chat/segments/live-activity-promote-context";
import { formatFullTimestamp, useMessageTime } from "@/lib/relative-time";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { useCourierBubbleTimeLabel } from "@/components/courier/courier-time-label";
import { COURIER_BOT_BUBBLE } from "@/components/courier/courier-cards";
import {
  type CardFind,
  useCardFind,
  useOpenedByFind,
} from "@/stores/chats/chat-find-force-store-context";
import { ServiceCardFrame } from "./service-card";
import { cn } from "@/lib/utils";

/** Connected services keep their identity and actions visible. Other settled
 * requests collapse to a verdict that opens the original request. */
export type RequestKindLabel =
  | "Permission"
  | "Question"
  | "Secret"
  | "Trigger"
  | "Resume trigger"
  | "Connector"
  | "Telegram"
  | "Dashboard";

interface ProposalRequest {
  readonly kind:
    | "Trigger"
    | "Resume trigger"
    | "Connector"
    | "Telegram"
    | "Dashboard";
  readonly readOnly: boolean;
  readonly subject: string;
  readonly verdict: string | null;
  /** A longer verdict belongs below the summary so it can wrap. */
  readonly verdictNotice?: ReactNode;
  /** Extra setup steps, such as a return code or an account picker. */
  readonly setup?: ReactNode;
  /** On the closed row, to where the verdict took effect. */
  readonly link?: ReactNode;
  readonly body: ReactNode;
  readonly footer: ReactNode;
}

const PROPOSAL_LABEL: Record<ProposalRequest["kind"], string> = {
  Trigger: "Proposed trigger",
  "Resume trigger": "Proposed trigger",
  Connector: "Proposed connector",
  Telegram: "Telegram request",
  Dashboard: "Dashboard request",
};

export type RenderProposalRequest = (request: ProposalRequest) => ReactNode;

const MUTED_VERDICTS = new Set([
  "Dismissed",
  "Removed",
  "Replaced",
  "Disconnected",
  "Paused",
  "Discarded",
  "Closed",
]);

export function ProposalRequestShell({
  blockId,
  request,
  askedAt,
}: {
  readonly blockId: string;
  readonly request: ProposalRequest;
  readonly askedAt: number | null;
}) {
  const find = useCardFind(blockId);
  const { kind, readOnly, verdict, subject, body, footer, verdictNotice } =
    request;
  const muted = verdict !== null && MUTED_VERDICTS.has(verdict);
  if ((kind === "Connector" || kind === "Telegram") && !muted) {
    return (
      <ServiceCardFrame
        label={PROPOSAL_LABEL[kind]}
        needsAnswer={!readOnly && verdict === null}
        settled={verdict !== null}
        actions={request.link ?? footer}
        details={request.setup ?? verdictNotice ?? null}
      >
        {body}
      </ServiceCardFrame>
    );
  }
  return (
    <RequestShell
      find={find}
      readOnly={readOnly}
      label={PROPOSAL_LABEL[kind]}
      kind={kind}
      askedAt={askedAt}
      aside={null}
      footer={footer}
      settled={
        verdict === null
          ? null
          : {
              ...outcomeLook(muted ? "skipped" : "answered"),
              verdict,
              subject,
              mono: false,
              at: null,
              answerLink: request.link ?? null,
              notice: verdictNotice ?? null,
              facts: null,
            }
      }
    >
      {body}
    </RequestShell>
  );
}

/** What a settled request's closed row says, and what it links to. */
export interface RequestSettledHead {
  readonly icon: LucideIcon;
  readonly tone: OutcomeTone;
  readonly verdict: string;
  /** What it was about, cut to the row unless it is a trigger. */
  readonly subject: ReactNode;
  /** Whether the subject is a command or a name, set in mono. */
  readonly mono: boolean;
  readonly at: number | null;
  /** A link in place of the time: to the person's answer, or out of the app. */
  readonly answerLink: ReactNode;
  /** Visible even when the details are collapsed. */
  readonly notice: ReactNode;
  /** The detailed view's facts, under the frozen card when it is open. */
  readonly facts: ReactNode;
}

/**
 * A request's bubble. Open (`settled` null): the header (dot, "Needs you",
 * kind, time), the body, and the footer strip with its actions. Settled: one
 * faded row (icon, verdict, subject, time, chevron) that opens downward to
 * the same body and footer, read-only. The body's parts are
 * {@link RequestAsk}, {@link RequestCommand} and {@link RequestWhy}.
 */
export function RequestShell({
  ref,
  ...props
}: {
  readonly ref?: Ref<HTMLElement>;
  /**
   * Drawn without "Needs you": a proposal whose decision the viewer cannot
   * read, or a request that was answered and stays open.
   */
  readonly readOnly?: boolean;
  /** The section's accessible name. */
  readonly label: string;
  readonly kind: RequestKindLabel;
  /** When it was asked, or `null` when the record does not say. */
  readonly askedAt: number | null;
  /** Beside the kind, before the time: whose request, a pager. */
  readonly aside: ReactNode;
  readonly children: ReactNode;
  readonly footer: ReactNode;
  readonly settled: RequestSettledHead | null;
  /**
   * How find reaches the units its body marks, `null` for a card whose body
   * marks none. The row and the footer around the body are never searched.
   */
  readonly find: CardFind | null;
}): ReactNode {
  if (props.settled !== null) {
    return <SettledShell {...props} settled={props.settled} />;
  }
  return (
    <section
      ref={ref}
      aria-label={props.label}
      data-find-skip={props.find === null ? "" : undefined}
      data-request-card=""
      // A request is the agent speaking: it is a bot bubble, in both views,
      // as wide as the column. The bottom scroll margin clears the "Jump to
      // latest" pill, which floats over the transcript just above the message
      // box: a jump to this card stops with its actions above it.
      className={cn(
        "@container flex w-full min-w-0 scroll-mb-12 flex-col gap-2 text-ui-sm",
        COURIER_BOT_BUBBLE,
        REQUEST_INSET,
      )}
    >
      <div
        data-find-skip=""
        className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-ui-xs text-muted-foreground [&>time]:ml-auto [&>time]:max-w-full [&>time]:text-right [&>time]:whitespace-normal"
      >
        {props.readOnly ? null : (
          <span className="inline-flex shrink-0 items-center gap-2 font-medium text-warning-foreground">
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full bg-warning"
            />
            Needs you
          </span>
        )}
        <span className="shrink-0">{props.kind}</span>
        <div className="flex min-w-0 flex-auto items-center justify-end gap-2">
          {props.aside}
        </div>
        {props.askedAt === null || !Number.isFinite(props.askedAt) ? null : (
          <RequestTime at={props.askedAt} />
        )}
      </div>
      <RequestBody footer={props.footer}>{props.children}</RequestBody>
    </section>
  );
}

function RequestBody(props: {
  readonly children: ReactNode;
  readonly footer: ReactNode;
}): ReactNode {
  return (
    <>
      <div className="flex min-w-0 flex-col gap-2">{props.children}</div>
      {props.footer === null ? null : (
        <div
          data-find-skip=""
          className="flex min-w-0 flex-wrap items-center gap-2 pt-1"
        >
          {props.footer}
        </div>
      )}
    </>
  );
}

/** What a narrow card moves to a line of its own under the row. */
function narrowLayout(settled: RequestSettledHead, paged: boolean) {
  // Beside a pager the time would push the chevron out of the bubble. Its
  // line lets a click beside it through to the row.
  if (paged) {
    return {
      row: "@max-md:flex-wrap",
      toggle: "",
      verdict: "",
      action:
        "@max-md:pointer-events-none @max-md:order-last @max-md:w-full @max-md:justify-end @max-md:*:pointer-events-auto",
    };
  }
  if (settled.verdict !== "Dismissed" || settled.answerLink === null)
    return { row: "", toggle: "", verdict: "", action: "" };
  return {
    row: "@max-[18rem]:flex-wrap",
    toggle: "@max-[18rem]:flex-wrap @max-[18rem]:[&>:last-child]:basis-full",
    verdict: "@max-[18rem]:max-w-full",
    action: "@max-[18rem]:order-last @max-[18rem]:w-full",
  };
}

/**
 * The settled bubble. Closed it is one row, faded by colour rather than
 * opacity so its text keeps its contrast, and full strength on hover, focus
 * and open. The whole row toggles (the button's hit area covers it); the link
 * to the answer sits above that area. Opened, the row names the kind in place
 * of the subject, which the frozen body shows whole.
 */
function SettledShell(props: {
  readonly label: string;
  readonly kind: RequestKindLabel;
  readonly aside: ReactNode;
  readonly children: ReactNode;
  readonly footer: ReactNode;
  readonly settled: RequestSettledHead;
  readonly find: CardFind | null;
}): ReactNode {
  const { find, settled } = props;
  const [open, setOpen] = useOpenedByFind(find, useState(false));
  const bodyId = useId();
  const Icon = settled.icon;
  const paged = open && props.aside !== null;
  const layout = narrowLayout(settled, paged);
  const trigger = props.kind === "Trigger" || props.kind === "Resume trigger";
  return (
    <section
      aria-label={props.label}
      data-find-skip={find === null ? "" : undefined}
      data-request-card=""
      data-settled=""
      data-open={open}
      className={cn(
        "group/settled @container flex w-full min-w-0 scroll-mb-12 flex-col text-ui-sm transition-colors duration-150 has-[[data-settled-toggle]:focus-visible]:ring-3 has-[[data-settled-toggle]:focus-visible]:ring-ring/40 motion-reduce:transition-none",
        COURIER_BOT_BUBBLE,
        REQUEST_INSET,
        "py-2",
        !open && "border-input/60 pointer-fine:hover:border-input",
      )}
    >
      <div
        data-find-skip=""
        className={cn(
          "relative flex min-h-6 min-w-0 items-center gap-2",
          layout.row,
        )}
      >
        <button
          type="button"
          data-settled-toggle=""
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen(!open)}
          // The hit area is the whole row; the answer link sits above it.
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 text-left outline-none after:absolute after:inset-0 after:content-['']",
            layout.toggle,
          )}
        >
          <Icon
            className={cn(
              "size-3.5 shrink-0 transition-opacity",
              TONE_CLASS[settled.tone],
              !open &&
                "opacity-70 group-hover/settled:opacity-100 group-focus-within/settled:opacity-100",
            )}
            aria-hidden
          />
          <span
            className={cn(
              // A verdict that names who answered gives way to a long name.
              "max-w-2/3 shrink-0 truncate font-medium transition-colors",
              layout.verdict,
              // The trigger notice spells out the verdict below the toggle.
              trigger && settled.notice !== null && "sr-only",
              open
                ? "text-foreground"
                : "text-foreground/80 group-hover/settled:text-foreground group-focus-within/settled:text-foreground",
            )}
          >
            {settled.verdict}
          </span>
          {open ? (
            <span className="min-w-0 flex-1 truncate text-ui-xs text-muted-foreground">
              {props.kind}
            </span>
          ) : (
            <span
              className={cn(
                "min-w-0 flex-1 text-muted-foreground",
                // What a trigger listens to ends with its filter: never cut.
                trigger ? "wrap-anywhere" : "truncate",
                settled.mono && "font-mono text-code-sm",
              )}
            >
              {settled.subject}
            </span>
          )}
        </button>
        {paged ? (
          <span className="relative z-10 flex shrink-0 items-center gap-2 text-ui-xs text-muted-foreground">
            {props.aside}
          </span>
        ) : null}
        <SettledEnd
          answerLink={settled.answerLink}
          at={settled.at}
          actionClass={layout.action}
          onToggle={() => setOpen(!open)}
        />
        <ChevronDown
          aria-hidden
          className={cn(
            "pointer-events-none size-3.5 shrink-0 text-muted-foreground transition-transform duration-180 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none",
            !open && "-rotate-90",
          )}
        />
      </div>
      {settled.notice}
      <div
        id={bodyId}
        inert={!open}
        data-open={open}
        className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-180 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none data-[open=true]:grid-rows-[1fr]"
      >
        <div
          data-open={open}
          className="min-h-0 overflow-hidden opacity-0 transition-opacity duration-120 motion-reduce:transition-none data-[open=true]:opacity-100"
        >
          <div className="flex min-w-0 flex-col gap-2 pt-2 pb-1">
            <RequestBody footer={props.footer}>{props.children}</RequestBody>
            {settled.facts}
          </div>
        </div>
      </div>
    </section>
  );
}

/**
 * The row's end: the link to the answer, else the time. It sits above the
 * row's hit area so the time can be pointed at.
 */
function SettledEnd(props: {
  readonly actionClass: string;
  readonly answerLink: ReactNode;
  readonly at: number | null;
  readonly onToggle: () => void;
}): ReactNode {
  if (props.answerLink === null && props.at === null) return null;
  return (
    <span className={cn("relative z-10 flex shrink-0", props.actionClass)}>
      {props.answerLink}
      {props.answerLink !== null || props.at === null ? null : (
        <SettledTime at={props.at} onToggle={props.onToggle} />
      )}
    </span>
  );
}

/** When a request was settled, written as the messages around it write theirs. */
function useSettledTimeLabel(at: number): string {
  const messageTime = useMessageTime(at);
  const bubbleTime = useCourierBubbleTimeLabel(useCourierSkin() ? at : null);
  return bubbleTime ?? messageTime;
}

/** The full date and time, on hover, over what shows the short one. */
function SettledTimeTitle(props: {
  readonly at: number;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <TooltipWrapper
      label={formatFullTimestamp(props.at)}
      side="top"
      align="end"
      sideOffset={undefined}
    >
      {props.children}
    </TooltipWrapper>
  );
}

function SettledTime(props: {
  readonly at: number;
  readonly onToggle: () => void;
}): ReactNode {
  const label = useSettledTimeLabel(props.at);
  return (
    <SettledTimeTitle at={props.at}>
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- it lies over the row's toggle, which is the keyboard's way to the same. */}
      <time
        dateTime={new Date(props.at).toISOString()}
        onClick={props.onToggle}
        className={TIME_CLASS}
      >
        {label}
      </time>
    </SettledTimeTitle>
  );
}

/**
 * The link on a settled bubble down to the person's answer: when it was given
 * and an arrow, with the verb before them for a screen reader.
 */
export function RequestAnswerDownLink(props: {
  readonly verb: string;
  readonly at: number;
  readonly onJump: () => void;
}): ReactNode {
  const label = useSettledTimeLabel(props.at);
  return (
    <SettledTimeTitle at={props.at}>
      <button
        type="button"
        onClick={props.onJump}
        className="flex items-center gap-1 rounded-sm text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums outline-none pointer-fine:hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40"
      >
        <span className="sr-only">{props.verb}</span> {label}
        <ArrowDown className="size-3" aria-hidden />
      </button>
    </SettledTimeTitle>
  );
}

/** What the request asks, in the body's one medium line. */
export function RequestAsk(props: { readonly children: ReactNode }): ReactNode {
  return (
    <p className="m-0 min-w-0 font-medium break-words text-foreground">
      {props.children}
    </p>
  );
}

/** A command, whole: it wraps inside the column, keeping its own lines. */
export function RequestCommand(props: { readonly command: string }): ReactNode {
  return (
    <pre className="m-0 min-w-0 rounded-sm bg-foreground/5 px-2.5 py-2 font-mono text-code-sm whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
      {props.command}
    </pre>
  );
}

/** A quiet line: why it was asked, or what became of it. */
export function RequestWhy(props: { readonly children: ReactNode }): ReactNode {
  return (
    <p className="m-0 min-w-0 text-ui-xs break-words text-muted-foreground">
      {props.children}
    </p>
  );
}

const TIME_CLASS =
  "shrink-0 text-ui-xs whitespace-nowrap text-muted-foreground tabular-nums";

function RequestTime(props: { readonly at: number }): ReactNode {
  const label = useMessageTime(props.at);
  return (
    <time
      // Not part of any line's find text.
      data-find-skip=""
      dateTime={new Date(props.at).toISOString()}
      className={TIME_CLASS}
    >
      {label}
    </time>
  );
}

const TONE_CLASS: Record<OutcomeTone, string> = {
  success: "text-success-foreground",
  destructive: "text-destructive",
  warning: "text-warning-foreground",
  muted: "text-muted-foreground",
};

/** An agent's name can be any length, so it gives way, up to half the line. */
type VerdictKind = "words" | "name";

const VERDICT_CLASS: Record<VerdictKind, string> = {
  words: "",
  name: "max-w-1/2 truncate",
};

/**
 * How a line takes a subject longer than it: `cut` to one line, `wrap`ped
 * whole, or wrapped only in a narrow column (`wrap-narrow`).
 */
type SubjectFit = "cut" | "wrap-narrow" | "wrap";

/**
 * Wrapped, the verdict and the subject run on as one text, with `join` between
 * them. A cut line is two parts, a gap apart.
 */
const SUBJECT_FIT: Record<
  SubjectFit,
  Record<"join" | "row" | "mark" | "text" | "verdict" | "subject", string>
> = {
  cut: {
    join: "",
    row: "min-h-7",
    mark: "self-center",
    text: "contents",
    verdict: "shrink-0 whitespace-nowrap",
    subject: "min-w-0 flex-1 truncate",
  },
  "wrap-narrow": {
    join: " ",
    row: "min-h-7 @max-md:min-h-0",
    mark: "self-center @max-md:mt-0.75 @max-md:self-start",
    text: "contents @max-md:block @max-md:min-w-0 @max-md:flex-1 @max-md:wrap-anywhere",
    verdict: "shrink-0 whitespace-nowrap @max-md:whitespace-normal",
    subject: "min-w-0 flex-1 truncate @max-md:whitespace-normal",
  },
  wrap: {
    join: " ",
    row: "",
    mark: "mt-0.75 self-start",
    text: "min-w-0 flex-1 whitespace-pre-line wrap-anywhere",
    verdict: "",
    subject: "",
  },
};

/**
 * A settled request, or anything else that is history, as one line: icon,
 * verdict, what it was about, the time at the column's edge, and a chevron
 * when there is more to read. The line opens downward: it stays a line, and
 * the details appear under it, indented to the verdict. `notice` is always
 * shown under the line (an answer the agent has not taken yet).
 */
export function OutcomeLine(props: {
  readonly icon: LucideIcon;
  readonly tone: OutcomeTone;
  readonly verdict: string;
  readonly verdictKind: VerdictKind;
  /** What it was about. */
  readonly subject: ReactNode;
  readonly subjectFit: SubjectFit;
  /** Whether the subject is a command or a name, set in mono. */
  readonly mono: boolean;
  readonly at: number | null;
  /** What opens under the line; `null` for a line with nothing more. */
  readonly details: ReactNode;
  /**
   * `when-opened` leaves details that are heavy to draw out until the line
   * first opens, and keeps them from then on.
   */
  readonly detailsMount: "with-line" | "when-opened";
  /** A control beside the line's own button, never inside it. */
  readonly action: ReactNode;
  readonly notice: ReactNode;
  /**
   * Open at mount: a row a reader asked to see in an activity group. Turning
   * true later opens the line; turning false leaves it as the reader has it.
   */
  readonly initiallyOpen: boolean;
  /** How find opens the line, `null` for one whose details it does not read. */
  readonly find: CardFind | null;
  /**
   * The row's find unit, for a line whose subject find indexes;
   * `null` keeps the whole line out of find.
   */
  readonly findUnitId: string | null;
}): ReactNode {
  const [open, setOpen] = useOpenedByFind(
    props.find,
    useLineOpen(props.initiallyOpen),
  );
  // In an activity group's bounded live window the line does not open where
  // it stands: the click opens the group with this line opened in it.
  const promote = useLiveActivityPromote();
  const detailsId = useId();
  const Icon = props.icon;
  const opens = props.details !== null;
  const fit = SUBJECT_FIT[props.subjectFit];
  const row = (
    <>
      <Icon
        className={cn("size-3.5 shrink-0", fit.mark, TONE_CLASS[props.tone])}
        aria-hidden
      />
      <OutcomeText {...props} />
      {props.at === null ? null : <RequestTime at={props.at} />}
      {/* A line with nothing to open keeps the chevron's room, so every
          line's time ends at the same place. */}
      {opens ? (
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 transition-transform duration-150 ease-out motion-reduce:transition-none",
            fit.mark,
            open && "rotate-90",
          )}
          aria-hidden
        />
      ) : (
        <span aria-hidden className={cn("size-3.5 shrink-0", fit.mark)} />
      )}
    </>
  );
  const findable = props.findUnitId !== null;
  const rowClass = cn(
    "flex w-full min-w-0 items-baseline gap-2 rounded-md px-1 py-1 text-left text-ui-sm text-muted-foreground",
    fit.row,
  );
  return (
    <div
      data-find-skip={findable ? undefined : ""}
      data-request-line=""
      className="flex w-full min-w-0 flex-col"
    >
      <div className="flex min-w-0 items-center">
        {opens ? (
          <button
            type="button"
            // A promote opens the group, not this line: it discloses nothing.
            aria-expanded={promote === null ? open : undefined}
            aria-controls={promote === null ? detailsId : undefined}
            data-activity-row-trigger=""
            data-testid={promote === null ? undefined : "activity-row-promote"}
            data-chat-find-unit={props.findUnitId ?? undefined}
            data-find-include={findable ? "true" : undefined}
            onClick={promote ?? (() => setOpen(!open))}
            className={cn(
              rowClass,
              "outline-none pointer-fine:hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/40 active:bg-foreground/8",
            )}
          >
            {row}
          </button>
        ) : (
          <div
            data-chat-find-unit={props.findUnitId ?? undefined}
            className={rowClass}
          >
            {row}
          </div>
        )}
        {props.action}
      </div>
      {props.notice === null ? null : (
        <div className="flex min-w-0 flex-col gap-1.5 pt-0.5 pr-1 pb-1 pl-6.5">
          {props.notice}
        </div>
      )}
      {opens ? (
        <div
          id={detailsId}
          inert={!open}
          data-open={open}
          className="grid grid-rows-[0fr] transition-[grid-template-rows] duration-180 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none data-[open=true]:grid-rows-[1fr]"
        >
          <div
            data-open={open}
            className="min-h-0 overflow-hidden opacity-0 transition-opacity duration-120 motion-reduce:transition-none data-[open=true]:opacity-100"
          >
            {/* Indented to the verdict: the row's inset, the icon, the gap. */}
            <div className="flex min-w-0 flex-col gap-2 pt-1 pr-1 pb-1.5 pl-6.5 text-ui-sm">
              <LineDetails open={open} mount={props.detailsMount}>
                {props.details}
              </LineDetails>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function useLineOpen(initiallyOpen: boolean) {
  const [open, setOpen] = useState(initiallyOpen);
  const [asked, setAsked] = useState(initiallyOpen);
  if (initiallyOpen !== asked) {
    setAsked(initiallyOpen);
    if (initiallyOpen) setOpen(true);
  }
  return [open, setOpen] as const;
}

/** A line's verdict and what it was about. */
function OutcomeText(props: {
  readonly verdict: string;
  readonly verdictKind: VerdictKind;
  readonly subject: ReactNode;
  readonly subjectFit: SubjectFit;
  readonly mono: boolean;
}): ReactNode {
  const { subject } = props;
  const fit = SUBJECT_FIT[props.subjectFit];
  return (
    <span className={fit.text}>
      <span
        className={cn(
          "font-medium text-foreground",
          fit.verdict,
          VERDICT_CLASS[props.verdictKind],
        )}
        // How it came out, which find leaves out as every card's verdict is.
        data-find-skip=""
      >
        {props.verdict}
      </span>
      {subject === null ? null : fit.join}
      <span
        className={cn(
          fit.subject,
          // The verdict's line height; the row's fixed height keeps a line
          // with a command as tall as one without, on the same baseline.
          props.mono && "font-mono text-code-sm leading-5",
        )}
      >
        {subject}
      </span>
    </span>
  );
}

function LineDetails(props: {
  readonly open: boolean;
  readonly mount: "with-line" | "when-opened";
  readonly children: ReactNode;
}): ReactNode {
  const shown = props.open || props.mount === "with-line";
  const [opened, setOpened] = useState(shown);
  if (shown && !opened) setOpened(true);
  return opened ? props.children : null;
}

/** One fact under a line or in a shell's body, in the detailed view. */
export function RequestFacts(props: {
  readonly facts: ReadonlyArray<{
    readonly label: string;
    readonly value: ReactNode;
  }>;
}): ReactNode {
  if (props.facts.length === 0) return null;
  return (
    <dl className="m-0 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-ui-xs">
      {props.facts.map((fact) => (
        <div key={fact.label} className="contents">
          <dt className="text-muted-foreground">{fact.label}</dt>
          <dd className="m-0 min-w-0 break-words text-foreground/85">
            {fact.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
