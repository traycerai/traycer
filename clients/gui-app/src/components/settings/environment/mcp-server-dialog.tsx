import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { OverlayActivation } from "@/components/ui/overlay-focus-return";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { ArrowUpRight, Check, Clock } from "lucide-react";
import {
  openAddForm,
  openEditForm,
  openKeyOnlyForm,
  pasteIntoBox,
  type SavedCustomConnector,
} from "@traycer/protocol/environment/custom-connector-form";
import type { CustomConnectorOutcome } from "@traycer/protocol/environment/custom-connector-form-body";
import {
  CUSTOM_CONNECTOR_WORDS as WORDS,
  anywayLabel,
  formTitle,
  nextServerLabel,
  outcomeEdits,
  outcomeWords,
  submitLabel,
  submitOpensBrowser,
  waitingForBrowser,
} from "@traycer/protocol/environment/custom-connector-form-words";
import { CONNECTOR_LIST_COPY as LIST_COPY } from "@traycer/protocol/environment/connector-list";
import type { CustomConnectorSignInAnswer } from "@traycer/protocol/environment/custom-connector-requests";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { McpServerEnableOutcome } from "@traycer-clients/shared/environment/configuration-custom-connectors";
import type { ConfigurationConnectorServer } from "@traycer-clients/shared/environment/configuration-settings";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCustomConnectorSignIn } from "@/hooks/environment/team/use-custom-connector";
import type { GuardedConnectorFence } from "@/hooks/environment/team/use-mcp-servers";
import { cn } from "@/lib/utils";
import {
  AttemptActions,
  ReturnCodeEntry,
  TroubleMenu,
} from "./connector-attempt";
import { attemptPhase, attemptStatus } from "./connector-attempt-status";
import { ConnectorLine } from "./connector-list-row";
import {
  returnActions,
  returnNotice,
  type ReturnView,
} from "./connector-return-broker";
import { useCodeEntry } from "./use-code-entry";
import { ConnectorFormFields } from "./custom-connector-fields";
import { TeamReadFailed } from "./team-read-failed";
import {
  connectorTitle,
  useCustomConnectorForm,
  type ConnectorFormTarget,
  type CustomConnectorFormWork,
} from "./use-custom-connector-form";

interface ConnectorDialogProps {
  /** Why the page opened it, or null for a person who did. */
  readonly notice: string | null;
  /** The control that opened it, where focus returns. */
  readonly returnFocusTo: HTMLElement | OverlayActivation | null;
  /** "pending": the read on screen predates this connector, so Save waits for a fresh render. */
  readonly fence: GuardedConnectorFence | "pending" | null;
  readonly onClose: () => void;
}

/** Adds a custom connector. */
export function AddConnectorDialog(
  props: ConnectorDialogProps & {
    /** Goes into the box as if it was pasted there. */
    readonly text: string;
    readonly setupCloud?: EnvironmentCloud;
    /** The services Traycer can connect itself here, offered in place of a custom one. */
    readonly services: readonly string[];
    readonly onConnect: (target: ConnectorFormTarget) => void;
    readonly onSaved: (
      switchedOn: McpServerEnableOutcome,
      name: string,
      serverId: string,
      address: string,
    ) => void;
  },
): ReactNode {
  const { text, services } = props;
  const work = useCustomConnectorForm({
    open: () => {
      const form = openAddForm(services);
      return text === "" ? form : (pasteIntoBox(form, text, true) ?? form);
    },
    setupCloud: props.setupCloud,
    ready: true,
    saved: null,
    fence: props.fence,
    onClose: props.onClose,
    onConnect: props.onConnect,
    onSaved: props.onSaved,
  });
  return (
    <ConnectorDialog returnFocusTo={props.returnFocusTo} onClose={work.close}>
      <ConnectorForm work={work} notice={props.notice} />
    </ConnectorDialog>
  );
}

/** Asks for the key of a service that takes nothing else. */
export function ConnectorKeyDialog(
  props: ConnectorDialogProps & {
    readonly setupCloud?: EnvironmentCloud;
    readonly service: string;
    /** The connector's own name. */
    readonly name: string;
    readonly url: string;
    /** The connector that gets the key, null for a new one. */
    readonly server: ConfigurationConnectorServer | null;
    readonly onSaved: (switchedOn: McpServerEnableOutcome) => void;
  },
): ReactNode {
  const { service, name, url } = props;
  // Only saved headers change what a key save sends, so only they are read.
  const { query, read, ready } = useSignInAtOpening(
    props.server?.hasCustomHeaders === true ? props.server.serverId : null,
  );
  const work = useCustomConnectorForm({
    setupCloud: props.setupCloud,
    open: () => openKeyOnlyForm({ service, name, url, signIn: read ?? null }),
    ready,
    saved: props.server,
    fence: props.fence,
    onClose: props.onClose,
    onConnect: neverConnects,
    onSaved: props.onSaved,
  });
  return (
    <ConnectorDialog returnFocusTo={props.returnFocusTo} onClose={work.close}>
      {ready ? (
        <ConnectorForm work={work} notice={props.notice} />
      ) : (
        <UnreadConnector
          title={formTitle(work.form)}
          query={query}
          onClose={props.onClose}
        />
      )}
    </ConnectorDialog>
  );
}

/** Only a new connector connects from its form. */
function neverConnects(): void {}

/** Edits a custom connector, once it is read how it signs in. */
export function EditConnectorDialog(
  props: ConnectorDialogProps & {
    readonly server: ConfigurationConnectorServer;
    readonly onSaved: (
      switchedOn: McpServerEnableOutcome,
      name: string,
      serverId: string,
      address: string,
    ) => void;
  },
): ReactNode {
  const { server } = props;
  // The list may be read again meanwhile, and the form shows what it opened with.
  const [saved] = useState<Omit<SavedCustomConnector, "signIn">>(() => ({
    name: server.name,
    url: server.url,
    command: server.command,
    args: server.args,
    connected: server.oauthConnected,
  }));
  const { query, read, ready } = useSignInAtOpening(
    server.url === null ? null : server.serverId,
  );
  const work = useCustomConnectorForm({
    open: () => openEditForm({ ...saved, signIn: read ?? null }),
    ready,
    saved: server,
    fence: props.fence,
    onClose: props.onClose,
    onConnect: neverConnects,
    onSaved: props.onSaved,
  });
  return (
    <ConnectorDialog returnFocusTo={props.returnFocusTo} onClose={work.close}>
      {ready ? (
        <ConnectorForm work={work} notice={props.notice} />
      ) : (
        <UnreadConnector
          title={formTitle(work.form)}
          query={query}
          onClose={props.onClose}
        />
      )}
    </ConnectorDialog>
  );
}

/**
 * How a saved connector signs in, read for this opening; null has nothing to
 * read. An answer from an earlier opening may be out of date, and stays when a
 * read after this one fails: only a newer answer opens the form.
 */
function useSignInAtOpening(serverId: string | null): {
  readonly query: UseQueryResult<CustomConnectorSignInAnswer, HostRpcError>;
  readonly read: CustomConnectorSignInAnswer | undefined;
  readonly ready: boolean;
} {
  const query = useCustomConnectorSignIn(serverId);
  const [cachedAt] = useState(query.dataUpdatedAt);
  const read =
    query.isFetchedAfterMount && query.dataUpdatedAt !== cachedAt
      ? query.data
      : undefined;
  return { query, read, ready: serverId === null || read !== undefined };
}

/** The dialog of a saved connector before it was read how it signs in. */
function UnreadConnector(props: {
  readonly title: string;
  readonly query: UseQueryResult<CustomConnectorSignInAnswer, HostRpcError>;
  readonly onClose: () => void;
}): ReactNode {
  const { query } = props;
  return (
    <>
      <FormTitle notice={null}>{props.title}</FormTitle>
      <FormBody>
        {query.isError && !query.isFetching ? (
          <TeamReadFailed
            message="Couldn't read this connector."
            onRetry={() => void query.refetch()}
          />
        ) : (
          <MutedAgentSpinner />
        )}
      </FormBody>
      <FormButtons>
        <Button type="button" variant="outline" onClick={props.onClose}>
          {WORDS.cancel}
        </Button>
      </FormButtons>
    </>
  );
}

/**
 * The dialog around a form. What the form holds lives above it: the app
 * unmounts the inside of an open dialog while its page is out of sight.
 */
function ConnectorDialog(props: {
  readonly returnFocusTo: ConnectorDialogProps["returnFocusTo"];
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactNode {
  const { onClose, returnFocusTo } = props;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        layout="banded"
        className="flex flex-col sm:max-w-110"
        showCloseButton={false}
        aria-describedby={undefined}
        returnFocusTo={returnFocusTo}
      >
        {props.children}
      </DialogContent>
    </Dialog>
  );
}

function ConnectorForm(props: {
  readonly work: CustomConnectorFormWork;
  readonly notice: string | null;
}): ReactNode {
  const { work, notice } = props;
  switch (work.screen.kind) {
    case "browser":
      return <WaitingForBrowser work={work} />;
    case "done":
      return (
        <Outcome
          work={work}
          outcome={work.screen.outcome}
          from={work.screen.from}
        />
      );
    case "form":
      return <FormScreen work={work} notice={notice} />;
  }
}

/** The title, with no rule under it. */
function FormTitle(props: {
  readonly notice: string | null;
  readonly children: string;
}): ReactNode {
  return (
    <div className="flex shrink-0 flex-col gap-2 px-5 pt-4.5">
      <DialogTitle>{props.children}</DialogTitle>
      {props.notice === null ? null : (
        <p className="text-ui-sm text-muted-foreground">{props.notice}</p>
      )}
    </div>
  );
}

/**
 * What scrolls between the title and the buttons. On a light page its fields
 * are drawn with the theme's `border` line: the field line is fainter there.
 */
function FormBody(props: { readonly children: ReactNode }): ReactNode {
  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-4.5 overflow-y-auto px-5 pt-4 pb-5 not-dark:[--input:var(--border)]">
      {props.children}
    </div>
  );
}

/** The buttons stay side by side where a dialog's own would stack. */
function FormButtons(props: { readonly children: ReactNode }): ReactNode {
  return (
    <DialogFooter className="flex-row flex-wrap items-center justify-end">
      {props.children}
    </DialogFooter>
  );
}

function FormScreen(props: {
  readonly work: CustomConnectorFormWork;
  readonly notice: string | null;
}): ReactNode {
  const { work, notice } = props;
  const { form, cursor } = work;
  const root = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    if (cursor !== null)
      root.current
        ?.querySelector<HTMLElement>(`[data-control="${cursor.at}"]`)
        ?.focus();
  }, [cursor]);
  const id = useId();
  const anyway = anywayLabel(form);
  const waits = work.busy !== null || work.held;
  return (
    <form
      ref={root}
      noValidate
      autoComplete="off"
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        work.submit(false);
      }}
    >
      <FormTitle notice={notice}>{formTitle(form)}</FormTitle>
      <FormBody>
        <ConnectorFormFields work={work} id={id} />
      </FormBody>
      <FormButtons>
        {form.formError === null ? null : (
          <p
            role="alert"
            className="w-full text-[0.8125rem]/4.75 text-destructive wrap-anywhere"
          >
            {form.formError}
          </p>
        )}
        {anyway === null ? null : (
          <Button
            type="button"
            variant="quiet-link"
            size="field-link"
            className="mr-auto"
            aria-disabled={waits ? true : undefined}
            disabled={work.blocked}
            onClick={() => work.submit(true)}
          >
            {anyway}
          </Button>
        )}
        <Button type="button" variant="outline" onClick={work.close}>
          {WORDS.cancel}
        </Button>
        <Button
          type="submit"
          data-control="submit"
          disabled={work.blocked}
          aria-describedby={work.blocked ? `${id}signInLimit` : undefined}
          // Pending, it keeps the cursor; the press itself is ignored.
          aria-disabled={waits ? true : undefined}
          className={cn(waits && "opacity-50")}
        >
          {work.busy === null ? null : <MutedAgentSpinner />}
          {work.busy ?? submitLabel(form)}
          {work.busy === null && submitOpensBrowser(form) ? (
            <ArrowUpRight aria-hidden />
          ) : null}
        </Button>
      </FormButtons>
    </form>
  );
}

/** The form while its connector signs in, with what the connector's row offers then. */
function WaitingForBrowser(props: {
  readonly work: CustomConnectorFormWork;
}): ReactNode {
  const { form, signIn } = props.work;
  const { attempt } = signIn;
  const code = useCodeEntry(attempt);
  const phase = attempt === null ? null : attemptPhase(attempt);
  const { asked } = code;
  const entering = attempt !== null && code.entering;
  const notice = attempt === null || entering ? null : returnNotice(attempt);
  return (
    <>
      <FormTitle notice={null}>{formTitle(form)}</FormTitle>
      <FormBody>
        <WaitingLine
          name={form.name}
          attempt={attempt}
          byCodeOnly={code.byCodeOnly}
        />
        {notice === null ? null : (
          <span role="alert">
            <ConnectorLine tone="failed">{notice}</ConnectorLine>
          </span>
        )}
        {entering ? (
          <ReturnCodeEntry
            locked={false}
            view={attempt}
            look="row"
            name={form.name}
            onBack={code.back}
          />
        ) : null}
      </FormBody>
      {asked ? null : (
        <FormButtons>
          {attempt === null || phase === "opening" || phase === "waiting" ? (
            <Button
              type="button"
              variant="outline"
              onClick={
                attempt === null ? signIn.stop : returnActions(attempt).cancel
              }
            >
              {WORDS.cancel}
            </Button>
          ) : (
            <AttemptActions
              view={attempt}
              look="row"
              onEnterCode={code.enterCode}
              onCopyRequest={null}
            />
          )}
          {attempt !== null && phase === "waiting" ? (
            <TroubleMenu
              locked={false}
              view={attempt}
              look="row"
              onEnterCode={code.enterCode}
              onCopyRequest={null}
            />
          ) : null}
        </FormButtons>
      )}
    </>
  );
}

function WaitingLine(props: {
  readonly name: string;
  readonly attempt: ReturnView | null;
  readonly byCodeOnly: boolean;
}): ReactNode {
  const { name, attempt } = props;
  const waiting = props.byCodeOnly
    ? LIST_COPY.typeReturnCode(name)
    : waitingForBrowser(name);
  const phase = attempt === null ? "opening" : attemptPhase(attempt);
  // An attempt that failed is on its way back to the form.
  const status =
    attempt === null || phase === "opening" || phase === "failed"
      ? null
      : attemptStatus(attempt, phase, name, waiting);
  const busy = status === null || status.tone === "busy";
  return (
    <div
      role="status"
      className={cn(
        "flex min-w-0 items-center gap-2.5 rounded-md border border-input px-3 py-2.5 wrap-anywhere",
        status?.tone === "failed" && "text-destructive",
      )}
    >
      {busy ? <MutedAgentSpinner /> : null}
      {status?.line ?? waiting}
    </div>
  );
}

function Outcome(props: {
  readonly work: CustomConnectorFormWork;
  readonly outcome: CustomConnectorOutcome;
  readonly from: string;
}): ReactNode {
  const { work, outcome, from } = props;
  const { title, detail, settled } = outcomeWords(
    connectorTitle(work.form),
    outcome,
  );
  const next = nextServerLabel(work.form);
  return (
    <div className="flex min-w-0 flex-col items-center gap-2.25 px-5 py-9 text-center">
      <span
        aria-hidden
        className={cn(
          "grid size-11 place-items-center rounded-full",
          settled
            ? "bg-success/15 text-success-foreground"
            : "bg-warning/15 text-warning-foreground",
        )}
      >
        {settled ? (
          <Check className="size-5.5" />
        ) : (
          <Clock className="size-5.5" />
        )}
      </span>
      <div role="status" className="flex min-w-0 flex-col gap-2.25">
        <DialogTitle size="lg" className="wrap-anywhere">
          {title}
        </DialogTitle>
        {detail === null ? null : (
          <p className="text-ui-sm text-muted-foreground wrap-anywhere">
            {`${from}${detail}`}
          </p>
        )}
      </div>
      {outcomeEdits(outcome) ? (
        <Button type="button" className="mt-2" onClick={work.editAgain}>
          {WORDS.edit}
        </Button>
      ) : null}
      {next === null ? null : (
        <Button type="button" className="mt-2" onClick={work.addNext}>
          {next}
        </Button>
      )}
      <Button
        type="button"
        variant="outline"
        className="mt-2"
        onClick={work.close}
      >
        {WORDS.done}
      </Button>
    </div>
  );
}
