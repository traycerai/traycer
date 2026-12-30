import { useQueryClient } from "@tanstack/react-query";
import { useHostBinding } from "@/lib/host";
import { withListTrigger } from "@/lib/list-reads";
import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import {
  useHostEntryResolution,
  type HostEntryResolution,
} from "@/components/settings/host-scope/use-settings-host-entry";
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
import {
  readSandboxListForPress,
  sandboxListReadBoundary,
  sandboxListReadSequence,
  useSandboxListSelection,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { sandboxFailedToStart } from "@/lib/sandboxes/sandbox-row-lines";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
  type SandboxPageRequest,
} from "@/stores/sandboxes/sandbox-page-request-store";
import { openHostPage } from "@/stores/settings/hosts-page-store";
import { useSystemTabModalApiPublished } from "@/stores/tabs/system-tab-modal-bridge";

/** How often a sandbox that is still starting is looked up again. */
const STARTING_REFRESH_MS = 5_000;

/**
 * Answers every request for a sandbox's page (`requestSandboxPage`): opens
 * Settings ▸ Hosts on its Overview, or says why there is no page to open.
 * Mounted once at the app root. Opening the page never wakes the sandbox.
 */
export function SandboxPageRequestHost(): ReactNode {
  const request = useSandboxPageRequestStore((state) => state.request);
  const settingsCanOpen = useSystemTabModalApiPublished();
  // Dropped, not held: a dialog must not wait for Settings to be reachable,
  // which during sign-in or the tour the person cannot see.
  useEffect(() => {
    if (request !== null && !settingsCanOpen) clearSandboxPageRequest();
  }, [request, settingsCanOpen]);
  if (request === null || !settingsCanOpen) return null;
  return <SandboxPageRequestDialog key={request.sandboxId} request={request} />;
}

/** One dialog each. */
type SandboxPageNotice =
  | { readonly kind: "opening" }
  | { readonly kind: "starting" }
  | { readonly kind: "destroying" }
  | { readonly kind: "destroyed" }
  | { readonly kind: "failed"; readonly headline: string }
  | { readonly kind: "unreadable" };

type SandboxPageAnswer =
  | { readonly kind: "open"; readonly hostId: string }
  | SandboxPageNotice;

/** The sandbox, or why there is none to show. */
type RequestedSandbox = SandboxSummary | "unread" | "failed" | "gone";

/**
 * It can still join its configuration, so the page waits for that through an
 * account that has no place for it or could not be read: each new list asks
 * again.
 */
function stillStarting(
  sandbox: SandboxSummary,
  startedDuringRequest: boolean,
): boolean {
  return (
    sandbox.state === "creating" ||
    (startedDuringRequest && sandbox.state !== "failed")
  );
}

function sandboxPageAnswer(input: {
  readonly sandbox: RequestedSandbox;
  /** Created by this request, or seen starting while it waited. */
  readonly startedDuringRequest: boolean;
  readonly resolution: HostEntryResolution;
}): SandboxPageAnswer {
  const { sandbox, resolution } = input;
  if (sandbox === "unread") return { kind: "opening" };
  if (sandbox === "failed") return { kind: "unreadable" };
  if (sandbox === "gone" || sandbox.state === "destroyed")
    return { kind: "destroyed" };
  if (sandbox.state === "destroying") return { kind: "destroying" };
  const starting = stillStarting(sandbox, input.startedDuringRequest);
  if (resolution.failed) return { kind: starting ? "starting" : "unreadable" };
  if (resolution.outcome?.kind === "complete")
    return { kind: "open", hostId: resolution.outcome.host.hostId };
  if (resolution.outcome === null && !resolution.account.decides)
    return { kind: input.startedDuringRequest ? "starting" : "opening" };
  // From here the account has no place for it.
  if (sandbox.state === "failed")
    return {
      kind: "failed",
      headline: sandboxFailedToStart(sandbox.failureCode),
    };
  return { kind: starting ? "starting" : "unreadable" };
}

function wholeList(
  list: SandboxListResponse | null,
): SandboxListResponse | null {
  return list;
}

function useRequestedSandbox(
  request: SandboxPageRequest,
  refreshMs: number | false,
): {
  readonly sandbox: RequestedSandbox;
  readonly answeredAt: number;
  readonly refetch: () => Promise<unknown>;
} {
  const { sandboxId, created } = request;
  // A list read before the request, or already in flight at the creation,
  // cannot prove that the sandbox is gone.
  const [listBoundary] = useState(
    () => created?.listBoundary ?? sandboxListReadBoundary(),
  );
  const list = useSandboxListSelection(
    wholeList,
    refreshMs,
    refreshMs === false ? "sandbox-page:user-action" : "sandbox-page:timer",
  );
  const { refetch } = list;
  const auth = useHostBinding()?.auth;
  const client = useQueryClient();
  const answer = list.data ?? null;
  const answerSequence =
    answer === null ? null : sandboxListReadSequence(answer);
  const [reread, setReread] = useState<"asked" | "answered" | null>(null);
  let sandbox: RequestedSandbox;
  const row = answer?.sandboxes.find(({ id }) => id === sandboxId);
  if (row !== undefined) sandbox = row;
  else if (answerSequence !== null && answerSequence > listBoundary)
    sandbox = "gone";
  else if (created !== null) sandbox = created.summary;
  else if ((list.isError || reread === "answered") && !list.isFetching)
    sandbox = "failed";
  else sandbox = "unread";
  // An older list without the sandbox is read again, once: a sandbox an agent
  // or another window has just created is in the next one.
  const idle = sandbox === "unread" && !list.isFetching;
  if (idle && reread === null) setReread("asked");
  useEffect(() => {
    if (reread !== "asked") return;
    const answered = () => setReread("answered");
    void readSandboxListForPress(client, auth, () =>
      withListTrigger(client, "sandbox-page:mismatch", refetch),
    ).then(answered, answered);
  }, [reread, refetch, client, auth]);
  return {
    sandbox,
    answeredAt: list.dataUpdatedAt,
    refetch: () => withListTrigger(client, "sandbox-page:user-action", refetch),
  };
}

/**
 * The resolution, with nothing decided on answers the account gave before the
 * request: they can miss a sandbox that has just joined its configuration.
 * What rests on them, a machine that failed to answer included, waits while
 * they are read again, once for each configuration they name. A page they
 * place opens only if they answered.
 */
function useCurrentResolution(hostId: string | null): {
  readonly resolution: HostEntryResolution;
  readonly askAgain: () => Promise<void>;
} {
  const resolution = useHostEntryResolution(hostId);
  const { decides, listEntryHash, reread } = resolution.account;
  const [answer, setAnswer] = useState<{
    readonly listEntryHash: string | null;
    readonly answered: boolean;
  } | null>(null);
  const lastAsk = useRef<{ readonly listEntryHash: string | null } | null>(
    null,
  );
  const askAgain = (): Promise<void> => {
    const ask = { listEntryHash };
    lastAsk.current = ask;
    return reread().then((answered) => {
      // An answer for a configuration the sandbox has left must not undo a
      // later one: nothing would ask again.
      if (lastAsk.current === ask) setAnswer({ ...ask, answered });
    });
  };
  const current = answer !== null && answer.listEntryHash === listEntryHash;
  const outdated = decides && !current;
  const askOutdated = useEffectEvent(() => void askAgain());
  useEffect(() => {
    // Asking also dials the machine, whose refusal must not ask once more.
    if (outdated && lastAsk.current?.listEntryHash !== listEntryHash)
      askOutdated();
  }, [outdated, listEntryHash]);
  if (outdated)
    return {
      resolution: {
        ...resolution,
        outcome: null,
        account: { ...resolution.account, decides: false },
      },
      askAgain,
    };
  if (
    decides &&
    answer?.answered === false &&
    resolution.outcome?.kind === "complete"
  )
    return { resolution: { ...resolution, failed: true }, askAgain };
  return { resolution, askAgain };
}

function SandboxPageRequestDialog(props: {
  readonly request: SandboxPageRequest;
}): ReactNode {
  const { sandboxId, created, returnTo } = props.request;
  const [waited, setWaited] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [name, setName] = useState(created?.summary.displayName ?? null);
  const { sandbox, answeredAt, refetch } = useRequestedSandbox(
    props.request,
    waited ? STARTING_REFRESH_MS : false,
  );
  if (typeof sandbox !== "string" && sandbox.displayName !== name)
    setName(sandbox.displayName);
  const { resolution, askAgain } = useCurrentResolution(
    typeof sandbox === "string" ? null : sandbox.hostId,
  );
  const answer = sandboxPageAnswer({
    sandbox,
    startedDuringRequest: created !== null || waited,
    resolution,
  });

  const openHostId = answer.kind === "open" ? answer.hostId : null;
  useEffect(() => {
    if (openHostId === null) return;
    openHostPage({
      hostId: openHostId,
      tab: "overview",
      providerId: null,
      segment: null,
      focusKey: null,
      returnTo,
      hostFilter: null,
      hostFilterLabel: null,
    });
    clearSandboxPageRequest();
  }, [openHostId, returnTo]);

  // A sandbox joins its configuration only once it has started, so each new
  // list also asks again where it belongs.
  const starting = answer.kind === "starting";
  if (starting && !waited) setWaited(true);
  const askWhileStarting = useEffectEvent(() => void askAgain());
  useEffect(() => {
    if (starting) askWhileStarting();
  }, [answeredAt, starting]);

  if (answer.kind === "open") return null;
  const tryAgain = (): void => {
    setRetrying(true);
    void Promise.all([askAgain(), refetch()]).finally(() => setRetrying(false));
  };
  return (
    <SandboxPageDialog
      answer={answer}
      retrying={retrying}
      sandboxId={sandboxId}
      name={name}
      onTryAgain={tryAgain}
    />
  );
}

function SandboxPageDialog(props: {
  readonly answer: SandboxPageNotice;
  /** Try again was pressed and has no answer yet. */
  readonly retrying: boolean;
  readonly sandboxId: string;
  /** `null` when no list has named the sandbox. */
  readonly name: string | null;
  readonly onTryAgain: () => void;
}): ReactNode {
  const { answer } = props;
  const busy = answer.kind === "opening" || answer.kind === "starting";
  const body = dialogBody(answer.kind, props.name);
  const bodyId = useId();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) clearSandboxPageRequest();
      }}
    >
      <DialogContent
        showCloseButton={false}
        data-testid="sandbox-page-dialog"
        aria-describedby={body === null ? undefined : bodyId}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 wrap-anywhere">
            {dialogTitle(answer)}
            {busy ? (
              <AgentSpinningDots
                className="shrink-0"
                testId={undefined}
                variant="typing"
              />
            ) : null}
          </DialogTitle>
          {body === null ? null : (
            <DialogDescription id={bodyId} className="wrap-anywhere">
              {body}
            </DialogDescription>
          )}
        </DialogHeader>
        {answer.kind === "opening" ? null : (
          <SandboxPageReference sandboxId={props.sandboxId} />
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={clearSandboxPageRequest}
          >
            Close
          </Button>
          {answer.kind === "unreadable" ? (
            <Button
              type="button"
              size="sm"
              disabled={props.retrying}
              onClick={props.onTryAgain}
            >
              {props.retrying ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant={undefined}
                />
              ) : null}
              Try again
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function dialogTitle(answer: SandboxPageNotice): string {
  switch (answer.kind) {
    case "opening":
      return "Opening this sandbox";
    case "starting":
      return "This sandbox is still starting";
    case "destroying":
      return "This sandbox is being destroyed";
    case "destroyed":
      return "This sandbox was destroyed";
    case "failed":
      return answer.headline;
    case "unreadable":
      return "Couldn't open this sandbox";
  }
}

function dialogBody(
  kind: SandboxPageNotice["kind"],
  name: string | null,
): ReactNode {
  switch (kind) {
    case "opening":
      return "One moment.";
    case "starting":
      return (
        <>
          Its page opens here by itself when <SandboxName name={name} /> is
          ready.
        </>
      );
    case "destroying":
      return (
        <>
          <SandboxName name={name} /> leaves your list when that finishes.
        </>
      );
    case "destroyed":
      return name === null ? (
        "It is no longer in your list."
      ) : (
        <>
          <SandboxName name={name} /> is no longer in your list.
        </>
      );
    case "failed":
      return null;
    case "unreadable":
      return "Check your connection, then try again.";
  }
}

function SandboxName(props: { readonly name: string | null }): ReactNode {
  return <b className="font-medium text-foreground">{props.name}</b>;
}

function SandboxPageReference(props: {
  readonly sandboxId: string;
}): ReactNode {
  const clipboard = useClipboardCopy({
    resetMs: 2000,
    onSuccess: null,
    onError: () => toast.error("Couldn't copy the support reference."),
  });
  return (
    <div className="flex min-w-0 items-center gap-2 text-ui-xs text-muted-foreground">
      <span className="shrink-0">Support reference</span>
      <code className="min-w-0 rounded-sm bg-foreground/8 px-1.5 py-0.5 font-mono text-foreground wrap-anywhere">
        {props.sandboxId}
      </code>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        aria-label={clipboard.copied ? "Copied" : "Copy the support reference"}
        onClick={() => clipboard.copy(props.sandboxId)}
      >
        {clipboard.copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      </Button>
    </div>
  );
}
