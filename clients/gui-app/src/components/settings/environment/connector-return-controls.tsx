import { GITHUB_ACCOUNT_COPY } from "@traycer/protocol/environment/connector-installs";
import { useEffect, useId, useRef, useState } from "react";
import { normalizeConnectorReturnCode } from "@traycer-clients/shared/environment/configuration-connector-returns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import {
  canCancelReturn,
  returnActions,
  returnView,
  type ConnectorPreview,
  type ReturnView,
} from "./connector-return-broker";

interface CodeLookup {
  readonly code: string;
  epoch: number | null;
  result: ConnectorPreview | null;
}

function CodeEntry({ view, back }: { view: ReturnView; back: () => void }) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const last = useRef<CodeLookup | null>(null);
  const expiry = useRef<number | undefined>(undefined);
  const [preview, setPreview] = useState<ConnectorPreview | null>(null);
  const actions = returnActions(view);
  useEffect(
    () => () => {
      window.clearTimeout(expiry.current);
      last.current = null;
    },
    [],
  );

  function expireAt(deadline: number) {
    window.clearTimeout(expiry.current);
    expiry.current = window.setTimeout(
      () => {
        last.current = null;
        setPreview(null);
      },
      Math.max(0, deadline - Date.now()),
    );
  }

  function lookup(raw: string) {
    const code = normalizeConnectorReturnCode(raw);
    setPreview(null);
    // Incomplete edits hide the result without spending another guess if
    // the same code is restored, even while its lookup is still in flight.
    if (code === null) return;
    const prior = last.current;
    if (
      prior?.code === code &&
      prior.epoch !== null &&
      actions.previewDeadline(prior.epoch) !== null
    ) {
      setPreview(prior.result);
      return;
    }
    const entry: CodeLookup = { code, epoch: null, result: null };
    last.current = entry;
    window.clearTimeout(expiry.current);
    entry.epoch = actions.preview(
      code,
      () => input.current !== null && last.current === entry,
      (result) => {
        if (last.current !== entry || entry.epoch === null || !input.current)
          return;
        const deadline = actions.previewDeadline(entry.epoch);
        if (deadline === null) return;
        if (result.kind === "error") last.current = null;
        else entry.result = result;
        expireAt(deadline);
        if (normalizeConnectorReturnCode(input.current.value) === code)
          setPreview(result);
      },
    );
    const deadline =
      entry.epoch === null ? null : actions.previewDeadline(entry.epoch);
    if (deadline === null) last.current = null;
    else expireAt(deadline);
  }
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      {preview?.kind === "verified" ? (
        <span role="status" className="break-words font-medium">
          {view.name}
          {preview.label === null ? null : ` · ${preview.label}`}
        </span>
      ) : null}
      <div className="flex flex-wrap items-end gap-2">
        <label
          htmlFor={inputId}
          className="flex min-w-0 grow flex-col gap-1 text-ui-xs"
        >
          Return code
          <Input
            id={inputId}
            ref={input}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
            disabled={view.busy}
            data-private=""
            data-1p-ignore=""
            data-lpignore="true"
            onChange={(event) => lookup(event.currentTarget.value)}
          />
        </label>
        <Button
          type="button"
          size="sm"
          disabled={view.busy || preview?.kind !== "verified"}
          onClick={() => {
            const code = normalizeConnectorReturnCode(
              input.current?.value ?? "",
            );
            if (
              preview?.kind === "verified" &&
              code !== null &&
              last.current?.code === code &&
              last.current.epoch !== null &&
              last.current.result === preview &&
              actions.previewDeadline(last.current.epoch) !== null
            )
              actions.submit({ kind: "code", code });
          }}
        >
          Connect{view.busy ? <MutedAgentSpinner /> : null}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={back}
          disabled={view.busy}
        >
          Back
        </Button>
      </div>
      <span className="text-ui-xs text-muted-foreground">
        Don't enter a code someone sent you.
      </span>
      {preview && preview.kind !== "verified" ? (
        <span role="alert">{preview.line}</span>
      ) : null}
    </div>
  );
}

function WaitingButtons({
  view,
  onEnterCode,
}: {
  view: ReturnView;
  onEnterCode: () => void;
}) {
  const state = view.state;
  const actions = returnActions(view);
  return (
    <>
      {state.kind === "waiting" ? (
        <>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={view.busy || view.copyLimit}
            onClick={() => actions.submit({ kind: "copy" })}
          >
            {state.copied ? "Copied" : "Copy link"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={view.busy || view.exhausted}
            onClick={onEnterCode}
          >
            Enter return code
          </Button>
        </>
      ) : null}
      {view.busy ? <MutedAgentSpinner /> : null}
      <Button type="button" size="sm" variant="ghost" onClick={actions.cancel}>
        Cancel
      </Button>
    </>
  );
}

function PickerFooter({
  busy,
  onCancel,
}: {
  readonly busy: boolean;
  readonly onCancel: () => void;
}) {
  return (
    <>
      {busy ? <MutedAgentSpinner /> : null}
      <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
    </>
  );
}

/** Linear's admin-only page never returns here. The next Connect avoids it. */
function LinearAdminHint({ view }: { view: ReturnView }) {
  if (
    view.catalogueId !== "linear" ||
    !view.asksForEvents ||
    view.state.kind !== "waiting" ||
    view.busy
  )
    return null;
  return (
    <span className="w-full text-ui-xs text-muted-foreground">
      Not a Linear admin? Cancel, then connect again.
    </span>
  );
}

function PhaseControls({ view }: { view: ReturnView }) {
  const [typing, setTyping] = useState(false);
  const actions = returnActions(view);
  const state = view.state;
  if (state.kind === "pending") {
    return (
      <>
        <span role="status">We're checking whether {view.name} connected.</span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={view.busy}
          onClick={actions.refresh}
        >
          Refresh{view.busy ? <MutedAgentSpinner /> : null}
        </Button>
        {canCancelReturn(view) ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={actions.cancel}
          >
            Cancel
          </Button>
        ) : null}
      </>
    );
  }
  if (state.kind === "failed") return null;
  if (state.kind === "choose-github") {
    return (
      <>
        <h4 className="w-full font-medium">{GITHUB_ACCOUNT_COPY.choose}</h4>
        {state.candidates.map(({ installationId, accountLogin }) => (
          <Button
            key={installationId}
            type="button"
            size="sm"
            variant="outline"
            disabled={view.busy}
            onClick={() => actions.submit({ kind: "github", installationId })}
          >
            {accountLogin}
          </Button>
        ))}
        {state.allowAnother ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={view.busy}
            onClick={() => actions.submit({ kind: "github-another" })}
          >
            {GITHUB_ACCOUNT_COPY.another}
          </Button>
        ) : null}
        <PickerFooter busy={view.busy} onCancel={actions.cancel} />
      </>
    );
  }
  if (state.kind === "sites") {
    return (
      <>
        <span className="w-full font-medium">Choose a Jira site</span>
        {state.sites.map((site) => (
          <Button
            key={site.cloudId}
            type="button"
            size="sm"
            variant="outline"
            disabled={view.busy}
            onClick={() =>
              actions.submit({ kind: "jira", cloudId: site.cloudId })
            }
          >
            {site.name}
          </Button>
        ))}
        <PickerFooter busy={view.busy} onCancel={actions.cancel} />
      </>
    );
  }
  const entering = state.kind === "waiting" && typing && !view.exhausted;
  return (
    <>
      <span role="status">
        {view.github ? GITHUB_ACCOUNT_COPY.waiting : `Waiting for ${view.name}`}
        {view.workspace === null ? null : ` · ${view.workspace}`}
      </span>
      {view.github && state.kind === "waiting" ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={view.busy}
          onClick={actions.refresh}
        >
          Refresh
        </Button>
      ) : null}
      {entering ? (
        <CodeEntry
          key={view.busy ? "sending" : "editing"}
          view={view}
          back={() => setTyping(false)}
        />
      ) : (
        <WaitingButtons view={view} onEnterCode={() => setTyping(true)} />
      )}
      <LinearAdminHint view={view} />
    </>
  );
}

export function ConnectorReturnCancel({
  view,
  label,
  isViewAllowed,
}: {
  readonly view: ReturnView;
  readonly label: string;
  readonly isViewAllowed: () => boolean;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      onClick={() => {
        if (isViewAllowed() && returnView(view.key) === view)
          returnActions(view).cancel();
      }}
    >
      {label}
    </Button>
  );
}

export function ConnectorReturnControls({ view }: { view: ReturnView }) {
  return (
    <div
      className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-ui-sm"
      data-find-skip=""
    >
      {view.state.kind === "rereading" ? (
        <MutedAgentSpinner />
      ) : (
        <PhaseControls key={view.phase} view={view} />
      )}
      {view.line !== null ? (
        <span role="alert" className="w-full text-destructive">
          {view.line}
        </span>
      ) : null}
    </div>
  );
}
