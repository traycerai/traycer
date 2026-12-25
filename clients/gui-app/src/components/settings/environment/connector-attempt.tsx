import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, X } from "lucide-react";
import {
  CONNECTOR_LIST_COPY as COPY,
  connectorShortName,
} from "@traycer/protocol/environment/connector-list";
import { githubFailedAttemptTone } from "@traycer/protocol/environment/github-account-view";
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
import { attemptPhase, attemptStatus } from "./connector-attempt-status";
import { attemptFailure } from "./connector-list-model";
import {
  ConnectorLine,
  ConnectorRowHead,
  ConnectorRowPanel,
  ConnectorStatus,
  type ConnectorTone,
} from "./connector-list-row";
import {
  canCancelReturn,
  dismissFailedReturn,
  returnActions,
  returnNotice,
  type ReturnView,
} from "./connector-return-broker";
import { ConnectorReturnPicker } from "./connector-return-controls";
import { useKnownConfigurationName } from "./mcp-servers-model";
import { useReturnCode } from "./use-return-code";

/** Copies what the person can send to whoever has to act. */
export function CopyMessageButton(props: {
  readonly message: string;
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
      size="default-touch"
      aria-describedby={props.describedBy}
      onClick={() => copy(props.message)}
    >
      {copied ? <Check aria-hidden /> : null}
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
      size="default-touch"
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
        <Button type="button" variant="outline" size="default-touch">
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
      <AttemptWaysOn {...props} onCancel={returnActions(props.view).cancel} />
      <CancelAttempt view={props.view} />
    </>
  );
}

/** The same without Cancel, for a row that has its own. */
export function AttemptWaysOn(
  props: AttemptActionsProps & { readonly onCancel: () => void },
): ReactNode {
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
          size="default-touch"
          disabled={view.busy}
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
          size="default-touch"
          onClick={props.onCancel}
        >
          {COPY.cancelAgain}
        </Button>
      );
    case "codes-spent":
      return (
        <Button type="button" size="default-touch" onClick={actions.restart}>
          {COPY.startAgain}
        </Button>
      );
    case "browser-failed":
      return (
        <>
          <Button
            type="button"
            variant="outline"
            size="default-touch"
            disabled={view.busy || view.copyLimit}
            onClick={() => actions.submit({ kind: "copy" })}
          >
            {COPY.copyLink}
          </Button>
          <Button
            type="button"
            size="default-touch"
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
          <Button type="submit" size="default-touch" disabled={!recognised}>
            {COPY.connect}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="default-touch"
            onClick={props.onBack}
          >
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
}

/** A connector's row while it is being connected. */
export function ConnectorAttempt(props: AttemptProps): ReactNode {
  const { view, title, catalogueId } = props;
  /** The approval whose code is being typed. The next one starts without. */
  const [typing, setTyping] = useState<number | null>(null);
  const name = connectorShortName(catalogueId, title);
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
            <AttemptActions
              view={view}
              onEnterCode={() => setTyping(view.phase)}
            />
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
    </>
  );
}

function failedTone(
  { github, failure }: ReturnView,
  waitsForSomeone: boolean,
): ConnectorTone {
  if (waitsForSomeone) return "waiting";
  return github && failure !== null
    ? githubFailedAttemptTone(failure.code)
    : "failed";
}

/** A connector's row after connecting it failed. */
export function ConnectorAttemptFailed(props: AttemptProps): ReactNode {
  const { view, title, catalogueId } = props;
  const environment = useKnownConfigurationName();
  const failure = attemptFailure(view, {
    catalogueId,
    name: title,
    environment,
  });
  return (
    <ConnectorRowHead
      name={title}
      catalogueId={catalogueId}
      wraps={failure.message !== null}
      status={
        <ConnectorStatus
          name={title}
          tone={failedTone(view, failure.waitsForSomeone)}
          line={failure.line}
        >
          {null}
        </ConnectorStatus>
      }
      actions={
        <>
          {failure.message === null ? null : (
            <CopyMessageButton
              message={failure.message}
              describedBy={undefined}
            />
          )}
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
            onClick={() => dismissFailedReturn(view)}
          >
            <X />
          </Button>
        </>
      }
    />
  );
}
