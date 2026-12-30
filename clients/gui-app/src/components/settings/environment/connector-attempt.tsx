import { use, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Check, Copy, Ellipsis, X } from "lucide-react";
import {
  CONNECTOR_LIST_COPY as COPY,
  connectorShortName,
  type ConnectorFailureLine,
} from "@traycer/protocol/environment/connector-list";
import {
  CONNECTOR_ACTION,
  InConnectorCard,
} from "@/components/chat/segments/request-look";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useOpenLink } from "@/lib/links/open-link";
import { ATTEMPT_LOOKS, type AttemptLook } from "./attempt-look";
import {
  attemptCancel,
  attemptPhase,
  failedAttemptTone,
} from "./connector-attempt-status";
import { ConnectorBotList, ConnectorBotsButton } from "./connector-bots";
import {
  attemptFailure,
  listedBots,
  type ConnectorBots,
} from "./connector-list-model";
import {
  ConnectorLine,
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
} from "./connector-list-row";
import {
  dismissFailedReturn,
  returnActions,
  returnCodeNotice,
  returnNotice,
  type ReturnCodeNotice,
  type ReturnView,
} from "./connector-return-broker";
import { ConnectorReturnPicker } from "./connector-return-picker";
import {
  useKnownConfigurationName,
  useTeamConnectorsUrl,
} from "./mcp-servers-model";
import { useAttempt, type OpenAttempt } from "./use-attempt";
import { useReturnCode } from "./use-return-code";
import { useRowPanel } from "./use-row-panel";

/** Copies what the person can send to whoever has to act. */
export function CopyMessageButton(props: {
  readonly look: AttemptLook;
  readonly message: string;
  /** Whether the row also shows the message. */
  readonly shown: boolean;
  readonly label: string;
  /** Names the account, where several lines have this button. */
  readonly describedBy: string | undefined;
}): ReactNode {
  const { copied, copy } = useClipboardCopy({
    resetMs: 2_000,
    onSuccess: null,
    onError: null,
  });
  return (
    <Button
      type="button"
      variant="outline"
      {...ATTEMPT_LOOKS[props.look]}
      aria-describedby={props.describedBy}
      onClick={() => copy(props.message)}
    >
      {copied ? <Check aria-hidden /> : null}
      {!copied && props.shown ? <Copy aria-hidden /> : null}
      {copied ? COPY.copied : props.label}
    </Button>
  );
}

function CancelAttempt(props: {
  readonly view: ReturnView;
  readonly look: AttemptLook;
}): ReactNode {
  const { view, look } = props;
  const card = use(InConnectorCard);
  const cancel = attemptCancel(view);
  if (cancel === null) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      {...(card
        ? { size: "sm", className: "@max-md:min-h-11 pointer-coarse:min-h-11" }
        : ATTEMPT_LOOKS[look])}
      disabled={cancel === "waits"}
      onClick={returnActions(view).cancel}
    >
      {COPY.cancel}
      {attemptPhase(view) === "cancelling" ? <MutedAgentSpinner /> : null}
    </Button>
  );
}

/** Reopen the approval page directly, with other recovery options in the menu. */
export function TroubleMenu(props: {
  readonly view: ReturnView;
  readonly look: AttemptLook;
  /** `null` where the code box is already open. */
  readonly onEnterCode: (() => void) | null;
  /** The window holds every control. */
  readonly locked: boolean;
  /** Copies a request to somebody else, where one can approve instead. */
  readonly onCopyRequest: (() => void) | null;
}): ReactNode {
  const { view, locked, onCopyRequest } = props;
  const actions = returnActions(view);
  const limited = view.busy || view.copyLimit;
  const card = use(InConnectorCard);
  return (
    <>
      <Button
        type="button"
        variant={card ? "outline" : "default"}
        {...(card
          ? { size: "sm", className: CONNECTOR_ACTION }
          : ATTEMPT_LOOKS[props.look])}
        disabled={locked || limited}
        onClick={actions.openAgain}
      >
        {card ? (
          <>
            Reopen <ArrowUpRight aria-hidden />
          </>
        ) : (
          "Open the page again"
        )}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            {...(card
              ? {
                  size: "icon-sm",
                  className: "@max-md:size-11 pointer-coarse:size-11",
                  "aria-label": COPY.havingTrouble,
                }
              : ATTEMPT_LOOKS[props.look])}
            disabled={locked}
          >
            {card ? <Ellipsis aria-hidden /> : COPY.havingTrouble}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max min-w-48">
          <DropdownMenuItem
            disabled={locked || limited}
            onSelect={() => actions.submit({ kind: "copy" })}
          >
            {COPY.copyLink}
          </DropdownMenuItem>
          {onCopyRequest === null ? null : (
            <DropdownMenuItem onSelect={onCopyRequest}>
              {COPY.copyRequest}
            </DropdownMenuItem>
          )}
          {props.onEnterCode === null ? null : (
            <DropdownMenuItem
              disabled={locked || view.busy}
              onSelect={props.onEnterCode}
            >
              {COPY.enterCode}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}

interface AttemptActionsProps {
  readonly view: ReturnView;
  readonly look: AttemptLook;
  readonly onEnterCode: (() => void) | null;
  readonly onCopyRequest: (() => void) | null;
}

/** What can be done about an open attempt now. */
export function AttemptActions(props: AttemptActionsProps): ReactNode {
  const phase = attemptPhase(props.view);
  // Opening has only Cancel; keeping it outside the fragment lets focus move
  // onto the first way-on button once one mounts beside Cancel.
  if (phase === "opening" || phase === "cancelling") {
    return <CancelAttempt view={props.view} look={props.look} />;
  }
  return (
    <>
      <AttemptWaysOn
        {...props}
        onCancel={returnActions(props.view).cancel}
        locked={false}
        cancelLocked={false}
      />
      <CancelAttempt view={props.view} look={props.look} />
    </>
  );
}

/** The ways on where the browser did not open. */
function BrowserFailedWays(props: {
  readonly view: ReturnView;
  readonly look: AttemptLook;
  readonly locked: boolean;
}): ReactNode {
  const { view } = props;
  const controls = ATTEMPT_LOOKS[props.look];
  const actions = returnActions(view);
  const held = props.locked || view.busy || view.copyLimit;
  return (
    <>
      <Button
        type="button"
        variant="outline"
        {...controls}
        disabled={held}
        onClick={() => actions.submit({ kind: "copy" })}
      >
        {COPY.copyLink}
      </Button>
      <Button
        type="button"
        {...controls}
        disabled={held}
        onClick={actions.openAgain}
      >
        {COPY.tryAgain}
      </Button>
    </>
  );
}

/** The same without Cancel, for a row that has its own. */
export function AttemptWaysOn(
  props: AttemptActionsProps & {
    readonly onCancel: () => void;
    /** The window holds every control. */
    readonly locked: boolean;
    /** Holds Cancel again, which works on after the bot's sandbox is gone. */
    readonly cancelLocked: boolean;
  },
): ReactNode {
  const { view, look, locked } = props;
  const controls = ATTEMPT_LOOKS[look];
  const actions = returnActions(view);
  switch (attemptPhase(view)) {
    case "failed":
    case "connecting":
    case "choosing":
    case "opening":
    case "cancelling":
      return null;
    case "checking":
      // A connection the server ended is only read again. It has no buttons.
      return view.state.kind === "rereading" ? null : (
        <Button
          type="button"
          variant="outline"
          {...controls}
          disabled={locked || view.busy}
          onClick={actions.refresh}
        >
          {COPY.refresh}
        </Button>
      );
    case "cancel-failed":
      return (
        <Button
          type="button"
          variant="outline"
          {...controls}
          disabled={props.cancelLocked}
          onClick={props.onCancel}
        >
          {COPY.cancelAgain}
        </Button>
      );
    case "codes-spent":
      return (
        <Button
          type="button"
          {...controls}
          disabled={locked}
          onClick={actions.restart}
        >
          {COPY.startAgain}
        </Button>
      );
    case "browser-failed":
      return <BrowserFailedWays view={view} look={look} locked={locked} />;
    case "waiting":
      return (
        <TroubleMenu
          view={view}
          look={look}
          onEnterCode={props.onEnterCode}
          onCopyRequest={props.onCopyRequest}
          locked={locked}
        />
      );
  }
}

/** "7k4mq2xd" as the return page shows it: "7K4M-Q2XD". */
function shownReturnCode(typed: string): string {
  const code = typed
    .replace(/[^a-zA-Z0-9]/g, "")
    .toUpperCase()
    .slice(0, 8);
  return code.length > 4 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}

interface ReturnCodeEntryProps {
  readonly view: ReturnView;
  readonly look: AttemptLook;
  readonly name: string;
  /** `null` where the box opened by itself: there is nothing to go back to. */
  readonly onBack: (() => void) | null;
  /** The window holds the field and Connect. Back stays. */
  readonly locked: boolean;
}

/** Copy link invalidates a preview even if the same approval resumes after a refusal. */
export function ReturnCodeEntry(props: ReturnCodeEntryProps): ReactNode {
  const copying = props.view.doing === "copying";
  return (
    <ReturnCodeForm
      key={copying ? "copying" : props.view.phase}
      {...props}
      locked={props.locked || copying}
    />
  );
}

function ReturnCodeForm(props: ReturnCodeEntryProps): ReactNode {
  const { view, name, locked } = props;
  const controls = ATTEMPT_LOOKS[props.look];
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [edited, setEdited] = useState(false);
  const { preview, lookup, submit } = useReturnCode(view, input);
  const recognised = preview?.kind === "verified";
  const asked = props.onBack !== null;
  const notice = preview ?? (edited ? null : returnCodeNotice(view, asked));
  // A field the person asked for, from a menu that is gone by now, takes the
  // focus. One that opened by itself leaves it where it is.
  useEffect(() => {
    if (asked) input.current?.focus();
  }, [asked]);
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          if (!locked) submit();
        }}
      >
        <label htmlFor={inputId} className="text-ui-xs font-medium">
          {COPY.returnCode}
        </label>
        <div className="flex flex-wrap gap-2">
          <Input
            id={inputId}
            ref={input}
            className="flex-1 basis-36 max-sm:basis-full"
            placeholder="XXXX-XXXX"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={notice?.kind === "wrong_code" || undefined}
            aria-describedby={`${inputId}-line`}
            data-private=""
            data-1p-ignore=""
            data-lpignore="true"
            disabled={locked}
            onChange={(event) => {
              const field = event.currentTarget;
              // A rewrite would move a caret that is inside the code, and
              // would drop the letters a phone keyboard still composes.
              if (
                field.selectionStart === field.value.length &&
                !(
                  event.nativeEvent instanceof InputEvent &&
                  event.nativeEvent.isComposing
                )
              )
                field.value = shownReturnCode(field.value);
              setEdited(true);
              lookup(field.value);
            }}
          />
          <Button type="submit" {...controls} disabled={locked || !recognised}>
            {COPY.connect}
          </Button>
          {props.onBack === null ? null : (
            <Button
              type="button"
              variant="ghost"
              {...controls}
              onClick={props.onBack}
            >
              {COPY.back}
            </Button>
          )}
        </div>
      </form>
      <span id={`${inputId}-line`} role="status">
        <ReturnCodeLines notice={notice} name={name} asked={asked} />
      </span>
    </div>
  );
}

function ReturnCodeLines(props: {
  readonly notice: ReturnCodeNotice | null;
  readonly name: string;
  readonly asked: boolean;
}): ReactNode {
  const { notice, name, asked } = props;
  if (notice?.kind === "verified")
    return (
      <ConnectorLine tone="done">
        {notice.label === null ? name : `${name} · ${notice.label}`}
      </ConnectorLine>
    );
  const warning = (
    <ConnectorLine tone="plain">{COPY.codeWarning}</ConnectorLine>
  );
  if (notice === null) return warning;
  return (
    <>
      <ConnectorLine tone={notice.kind === "status" ? "plain" : "failed"}>
        {notice.line}
      </ConnectorLine>
      {asked ? null : warning}
    </>
  );
}

export function AttemptStatus(props: {
  readonly attempt: OpenAttempt;
  /** The connector's name as its row or card shows it. */
  readonly title: string;
}): ReactNode {
  const { status } = props.attempt;
  const waiting = use(InConnectorCard) && props.attempt.phase === "waiting";
  return (
    <ConnectorStatus
      name={props.title}
      tone={waiting ? "busy" : status.tone}
      line={status.line}
    >
      {null}
    </ConnectorStatus>
  );
}

/** What an open attempt asks for beyond its actions, and what went wrong. */
export function AttemptPanel(props: {
  readonly attempt: OpenAttempt;
  readonly look: AttemptLook;
}): ReactNode {
  const { view, name, phase, entering, back } = props.attempt;
  if (entering)
    return (
      <ReturnCodeEntry
        view={view}
        look={props.look}
        name={name}
        onBack={back}
        locked={false}
      />
    );
  const notice = returnNotice(view);
  return (
    <>
      {phase === "choosing" ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-ui-sm">
          <ConnectorReturnPicker view={view} />
        </div>
      ) : null}
      {notice === null ? null : (
        <span role="alert">
          <ConnectorLine tone="failed">{notice}</ConnectorLine>
        </span>
      )}
    </>
  );
}

interface AttemptProps {
  readonly view: ReturnView;
  /** The connector's name as its row shows it. */
  readonly title: string;
  readonly catalogueId: string | null;
  /** The bots of a connection that is being repaired. */
  readonly bots: ConnectorBots;
}

/** "1 bot" on an attempt's row, and the list it opens. */
function useAttemptBots({ bots, catalogueId }: AttemptProps): {
  readonly button: ReactNode;
  readonly list: ReactNode;
} {
  const [open, setOpen] = useRowPanel(bots);
  const listed = open === "bots" ? listedBots(bots) : null;
  return {
    button: (
      <ConnectorBotsButton
        usedBy={bots}
        expanded={open === "bots"}
        onToggle={() => setOpen(open === "bots" ? null : "bots")}
      />
    ),
    list:
      listed === null ? null : (
        <ConnectorRowPanel>
          <ConnectorBotList
            usedBy={listed}
            catalogueId={catalogueId}
            canEdit={false}
            adding={null}
          />
        </ConnectorRowPanel>
      ),
  };
}

/** A connector's row while it is being connected. */
export function ConnectorAttempt(
  props: AttemptProps & { readonly onCopyRequest: (() => void) | null },
): ReactNode {
  const { view, title, catalogueId } = props;
  const attempt = useAttempt(view, connectorShortName(catalogueId, title));
  const bots = useAttemptBots(props);
  if (attempt === null) return null;
  const { phase, asked } = attempt;
  return (
    <>
      <ConnectorRowHead
        name={title}
        catalogueId={catalogueId}
        wraps={phase === "waiting" || phase === "browser-failed"}
        status={<AttemptStatus attempt={attempt} title={title} />}
        actions={
          asked ? null : (
            <>
              {bots.button}
              <AttemptActions
                view={view}
                look="row"
                onEnterCode={attempt.enterCode}
                onCopyRequest={props.onCopyRequest}
              />
            </>
          )
        }
      />
      <ConnectorRowPanel>
        <AttemptPanel attempt={attempt} look="row" />
      </ConnectorRowPanel>
      {asked ? null : bots.list}
    </>
  );
}

interface FailureProps {
  /** Null while nothing failed. */
  readonly failure: ConnectorFailureLine | null;
}

/** The way on that a failure offers: a message to send, or the service's site. */
export function FailureActions({
  failure,
  look,
}: FailureProps & { readonly look: AttemptLook }): ReactNode {
  const openLink = useOpenLink();
  if (failure === null) return null;
  const { message, note, site } = failure;
  return (
    <>
      {message === null ? null : (
        <CopyMessageButton
          look={look}
          message={message}
          shown={note !== null}
          label={COPY.copyMessage}
          describedBy={undefined}
        />
      )}
      {site === null ? null : (
        <Button
          type="button"
          variant="outline"
          {...ATTEMPT_LOOKS[look]}
          onClick={(event) => void openLink(site.url, "account", event)}
        >
          {site.label}
          <ArrowUpRight aria-hidden />
        </Button>
      )}
    </>
  );
}

/** The message as its row shows it, where it does. */
export function FailureNote({ failure }: FailureProps): ReactNode {
  const note = failure?.note ?? null;
  return note === null ? null : (
    <p className="max-w-155 rounded-md border border-border/60 px-3 py-2.5 text-ui-xs wrap-anywhere text-muted-foreground">
      {note}
    </p>
  );
}

/** A connector's row after connecting it failed. */
export function ConnectorAttemptFailed(props: AttemptProps): ReactNode {
  const { view, title, catalogueId } = props;
  const environment = useKnownConfigurationName();
  const bots = useAttemptBots(props);
  const connectorsUrl = useTeamConnectorsUrl();
  const failure = attemptFailure(view, {
    catalogueId,
    name: title,
    environment,
    connectorsUrl,
  });
  return (
    <>
      <ConnectorRowHead
        name={title}
        catalogueId={catalogueId}
        wraps={failure.message !== null || failure.site !== null}
        status={
          <ConnectorStatus
            name={title}
            tone={failedAttemptTone(view, failure.waitsForSomeone)}
            line={failure.line}
          >
            {null}
          </ConnectorStatus>
        }
        actions={
          <>
            {bots.button}
            <FailureActions look="row" failure={failure} />
            {failure.retry ? (
              <Button
                type="button"
                size="default-touch"
                onClick={returnActions(view).again}
              >
                {COPY.tryAgain}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="muted"
              size="icon"
              aria-label={COPY.dismiss}
              data-connector-corner="dismiss"
              onClick={() => dismissFailedReturn(view)}
            >
              <X />
            </Button>
          </>
        }
      />
      <ConnectorRowPanel>
        <FailureNote failure={failure} />
      </ConnectorRowPanel>
      {bots.list}
    </>
  );
}
