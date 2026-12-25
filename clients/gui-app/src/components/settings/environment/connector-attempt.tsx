import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowUpRight, Check, Copy, X } from "lucide-react";
import {
  CONNECTOR_LIST_COPY as COPY,
  connectorShortName,
  type ConnectorFailureLine,
} from "@traycer/protocol/environment/connector-list";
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
import { attemptPhase, attemptStatus } from "./connector-attempt-status";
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
  canCancelReturn,
  dismissFailedReturn,
  returnActions,
  returnNotice,
  type ReturnView,
} from "./connector-return-broker";
import { ConnectorReturnPicker } from "./connector-return-controls";
import {
  useKnownConfigurationName,
  useTeamConnectorsUrl,
} from "./mcp-servers-model";
import { useReturnCode } from "./use-return-code";
import { useRowPanel } from "./use-row-panel";

/** Copies what the person can send to whoever has to act. */
export function CopyMessageButton(props: {
  readonly message: string;
  /** Whether the row also shows the message. */
  readonly shown: boolean;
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
      aria-describedby={props.describedBy}
      onClick={() => copy(props.message)}
    >
      {copied ? <Check aria-hidden /> : null}
      {!copied && props.shown ? <Copy aria-hidden /> : null}
      {copied ? COPY.copied : COPY.copyMessage}
    </Button>
  );
}

function CancelAttempt({ view }: { readonly view: ReturnView }): ReactNode {
  const phase = attemptPhase(view);
  if (
    phase === "failed" ||
    phase === "connecting" ||
    phase === "choosing" ||
    phase === "cancel-failed" ||
    (phase === "checking" && view.state.kind === "rereading")
  )
    return null;
  const cancelling = phase === "cancelling";
  return (
    <Button
      type="button"
      variant="ghost"
      disabled={cancelling || (phase === "checking" && !canCancelReturn(view))}
      onClick={returnActions(view).cancel}
    >
      {COPY.cancel}
      {cancelling ? <MutedAgentSpinner /> : null}
    </Button>
  );
}

/** The other ways on, for somebody whose browser trip didn't work out. */
export function TroubleMenu(props: {
  readonly view: ReturnView;
  readonly onEnterCode: () => void;
}): ReactNode {
  const { view } = props;
  const actions = returnActions(view);
  const limited = view.busy || view.copyLimit;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline">
          {COPY.havingTrouble}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max min-w-48">
        <DropdownMenuItem disabled={limited} onSelect={actions.openAgain}>
          {COPY.openAgain}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={limited}
          onSelect={() => actions.submit({ kind: "copy" })}
        >
          {COPY.copyLink}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={view.busy} onSelect={props.onEnterCode}>
          {COPY.enterCode}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface AttemptActionsProps {
  readonly view: ReturnView;
  readonly onEnterCode: () => void;
}

/** What can be done about an open attempt now. */
export function AttemptActions(props: AttemptActionsProps): ReactNode {
  const phase = attemptPhase(props.view);
  // Opening has only Cancel; keeping it outside the fragment lets focus move
  // onto the first way-on button once one mounts beside Cancel.
  if (phase === "opening" || phase === "cancelling") {
    return <CancelAttempt view={props.view} />;
  }
  return (
    <>
      <AttemptWaysOn {...props} />
      <CancelAttempt view={props.view} />
    </>
  );
}

/** The same without Cancel, for a row that has its own. */
export function AttemptWaysOn(props: AttemptActionsProps): ReactNode {
  const { view } = props;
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
          disabled={view.busy}
          onClick={actions.refresh}
        >
          {COPY.refresh}
        </Button>
      );
    case "cancel-failed":
      return (
        <Button type="button" variant="outline" onClick={actions.cancel}>
          {COPY.cancelAgain}
        </Button>
      );
    case "codes-spent":
      return (
        <Button type="button" onClick={actions.restart}>
          {COPY.startAgain}
        </Button>
      );
    case "browser-failed":
      return (
        <>
          <Button
            type="button"
            variant="outline"
            disabled={view.busy || view.copyLimit}
            onClick={() => actions.submit({ kind: "copy" })}
          >
            {COPY.copyLink}
          </Button>
          <Button
            type="button"
            disabled={view.busy || view.copyLimit}
            onClick={actions.openAgain}
          >
            {COPY.tryAgain}
          </Button>
        </>
      );
    case "waiting":
      return <TroubleMenu view={view} onEnterCode={props.onEnterCode} />;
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

/** Where the code from the browser's last page is typed. */
export function ReturnCodeEntry(props: {
  readonly view: ReturnView;
  readonly name: string;
  readonly onBack: () => void;
}): ReactNode {
  const { view, name } = props;
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [edited, setEdited] = useState(false);
  const { preview, lookup, submit } = useReturnCode(view, input);
  const recognised = preview?.kind === "verified";
  // What refused the last code stands until the person types another.
  const standing = edited ? null : returnNotice(view);
  const refusal = preview !== null && !recognised ? preview.line : standing;
  // The person asked for this field, from a menu that is gone by now.
  useEffect(() => input.current?.focus(), []);
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <form
        className="flex flex-col gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label htmlFor={inputId} className="text-ui-xs font-medium">
          {COPY.returnCode}
        </label>
        <div className="flex flex-wrap gap-2">
          <Input
            id={inputId}
            ref={input}
            className="flex-1 basis-36"
            placeholder="XXXX-XXXX"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
            aria-invalid={refusal !== null || undefined}
            aria-describedby={`${inputId}-line`}
            data-private=""
            data-1p-ignore=""
            data-lpignore="true"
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
          <Button type="submit" disabled={!recognised}>
            {COPY.connect}
          </Button>
          <Button type="button" variant="ghost" onClick={props.onBack}>
            {COPY.back}
          </Button>
        </div>
      </form>
      <span id={`${inputId}-line`} role="status">
        {recognised ? (
          <ConnectorLine tone="done">
            {preview.label === null ? name : `${name} · ${preview.label}`}
          </ConnectorLine>
        ) : (
          <ConnectorLine tone={refusal === null ? "plain" : "failed"}>
            {refusal ?? COPY.codeWarning}
          </ConnectorLine>
        )}
      </span>
    </div>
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
        catalogueId={catalogueId}
        canEdit={false}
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
          />
        </ConnectorRowPanel>
      ),
  };
}

/** A connector's row while it is being connected. */
export function ConnectorAttempt(props: AttemptProps): ReactNode {
  const { view, title, catalogueId } = props;
  /** The approval whose code is being typed. The next one starts without. */
  const [typing, setTyping] = useState<number | null>(null);
  const name = connectorShortName(catalogueId, title);
  const bots = useAttemptBots(props);
  const phase = attemptPhase(view);
  if (phase === "failed") return null;
  const entering = typing === view.phase && phase === "waiting";
  const status = attemptStatus(view, phase, name, COPY.waiting(name));
  const notice = returnNotice(view);
  // Linear's admin-only page never returns here. The next start avoids it.
  const offersNonAdmin =
    phase === "waiting" &&
    !entering &&
    view.catalogueId === "linear" &&
    view.asksForEvents;
  return (
    <>
      <ConnectorRowHead
        name={title}
        catalogueId={catalogueId}
        wraps={phase === "waiting" || phase === "browser-failed"}
        status={
          <ConnectorStatus name={title} tone={status.tone} line={status.line}>
            {offersNonAdmin ? (
              <>
                {" · "}
                <Button
                  type="button"
                  variant="plain-link"
                  size="inline-xs"
                  className="underline"
                  onClick={returnActions(view).restart}
                >
                  {COPY.notAnAdmin}
                </Button>
              </>
            ) : null}
          </ConnectorStatus>
        }
        actions={
          entering ? null : (
            <>
              {bots.button}
              <AttemptActions
                view={view}
                onEnterCode={() => setTyping(view.phase)}
              />
            </>
          )
        }
      />
      {entering ? (
        <ConnectorRowPanel>
          <ReturnCodeEntry
            view={view}
            name={name}
            onBack={() => setTyping(null)}
          />
        </ConnectorRowPanel>
      ) : null}
      {phase === "choosing" ? (
        <ConnectorRowPanel>
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-ui-sm">
            <ConnectorReturnPicker view={view} />
          </div>
        </ConnectorRowPanel>
      ) : null}
      {entering || notice === null ? null : (
        <ConnectorRowPanel>
          <span role="alert">
            <ConnectorLine tone="failed">{notice}</ConnectorLine>
          </span>
        </ConnectorRowPanel>
      )}
      {entering ? null : bots.list}
    </>
  );
}

interface FailureProps {
  /** Null while nothing failed. */
  readonly failure: ConnectorFailureLine | null;
}

/** The way on that a failure offers: a message to send, or the service's site. */
export function FailureActions({ failure }: FailureProps): ReactNode {
  const openLink = useOpenLink();
  if (failure === null) return null;
  const { message, note, site } = failure;
  return (
    <>
      {message === null ? null : (
        <CopyMessageButton
          message={message}
          shown={note !== null}
          describedBy={undefined}
        />
      )}
      {site === null ? null : (
        <Button
          type="button"
          variant="outline"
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
            tone={failure.waitsForSomeone ? "waiting" : "failed"}
            line={failure.line}
          >
            {null}
          </ConnectorStatus>
        }
        actions={
          <>
            {bots.button}
            <FailureActions failure={failure} />
            {failure.retry ? (
              <Button type="button" onClick={returnActions(view).again}>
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
