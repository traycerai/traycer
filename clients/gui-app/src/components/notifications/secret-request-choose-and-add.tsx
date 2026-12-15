import {
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { parseSecretNamePaste } from "@/lib/sandboxes/secret-value-editor-model";
import {
  bucketEligibleCandidates,
  validateTransientSecretEntry,
  type CandidateBuckets,
  type SecretRequestCandidate,
} from "@/lib/sandboxes/secret-request-view-model";
import { SecretRequestChooserLifetimeLine } from "@/components/notifications/secret-request-grant-presentation";
import {
  SECRET_REQUEST_ACTIONS_ROW_CLASS,
  allowPrimaryButtonLabel,
  createFormAudienceLine,
  createFormHeading,
  environmentDisplayLabel,
  missingKeyAudienceLine,
  missingKeyNeedLine,
  missingNamedKeyHeading,
} from "@/lib/sandboxes/secret-request-grant-copy";
import { SecretRequestCreateEnvironmentFields } from "@/components/notifications/secret-request-create-environment-fields";
import { useSecretRequestCreateDomainLimit } from "@/hooks/sandboxes/use-secret-request-create-domain-limit";

const ACTION_BUTTON_CLASS =
  "h-auto max-w-full min-w-0 shrink justify-center text-center whitespace-normal break-words";

function stopRowActivation(
  event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>,
): void {
  event.stopPropagation();
}

function missingPrimaryAction(props: {
  readonly named: boolean;
  readonly busy: boolean;
  readonly onAddSecret: () => void;
  readonly onOpenChoose: () => void;
}): ReactNode {
  if (props.named) {
    return (
      <Button
        type="button"
        size="default-touch"
        variant="default"
        disabled={props.busy}
        className={ACTION_BUTTON_CLASS}
        data-testid="secret-grant-request-add-secret"
        onClick={(event) => {
          event.stopPropagation();
          props.onAddSecret();
        }}
      >
        Add secret
      </Button>
    );
  }
  return (
    <Button
      type="button"
      size="default-touch"
      variant="default"
      disabled={props.busy}
      className={ACTION_BUTTON_CLASS}
      data-testid="secret-grant-request-choose"
      onClick={(event) => {
        event.stopPropagation();
        props.onOpenChoose();
      }}
    >
      Choose secret
    </Button>
  );
}

export function SecretRequestMissingSummary(props: {
  readonly secretName: string | null;
  readonly destinationLabel: string | null;
  readonly environmentKind: "personal" | "team";
  readonly teamName: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly canChooseOrCreate: boolean;
  readonly onDecline: () => void;
  readonly onCheckAgain: () => void;
  readonly onAddSecret: () => void;
  readonly onOpenChoose: () => void;
}): ReactNode {
  const { destinationLabel, reasonPreview, busy, activeAction, secretName } =
    props;
  const environmentLabel = environmentDisplayLabel({
    environmentKind: props.environmentKind,
    teamName: props.teamName,
  });
  const named = secretName !== null && secretName.trim().length > 0;
  const target = destinationLabel ?? "this service";
  return (
    <div
      data-testid="secret-grant-request-missing-summary"
      className="flex w-full min-w-0 flex-col gap-2"
    >
      <h3 className="text-ui-sm font-semibold text-foreground">
        {named
          ? missingNamedKeyHeading(secretName)
          : `A secret is needed for ${target}`}
      </h3>
      {named ? (
        <p
          data-testid="secret-grant-request-missing-secret-name"
          className="font-mono text-ui-xs font-semibold text-foreground"
        >
          {secretName}
        </p>
      ) : null}
      {reasonPreview !== null ? (
        <p className="text-ui-xs break-words text-foreground">
          {reasonPreview}
        </p>
      ) : null}
      <p className="text-ui-xs text-muted-foreground">
        {missingKeyNeedLine({
          secretName: named ? secretName : null,
          destinationLabel,
        })}{" "}
        {missingKeyAudienceLine(environmentLabel)}
      </p>
      <div className={SECRET_REQUEST_ACTIONS_ROW_CLASS}>
        <Button
          type="button"
          size="default-touch"
          variant="outline"
          disabled={busy}
          className={ACTION_BUTTON_CLASS}
          data-testid="secret-grant-request-decline"
          onClick={(event) => {
            event.stopPropagation();
            props.onDecline();
          }}
        >
          {busy && activeAction === "decline" ? (
            <AgentSpinningDots
              className={undefined}
              testId="secret-grant-request-decline-spinner"
              variant={undefined}
            />
          ) : null}
          Dismiss
        </Button>
        {named ? (
          <Button
            type="button"
            size="default-touch"
            variant="outline"
            disabled={busy}
            className={ACTION_BUTTON_CLASS}
            data-testid="secret-grant-request-check-again"
            onClick={(event) => {
              event.stopPropagation();
              props.onCheckAgain();
            }}
          >
            Check again
          </Button>
        ) : null}
        {props.canChooseOrCreate
          ? missingPrimaryAction({
              named,
              busy,
              onAddSecret: props.onAddSecret,
              onOpenChoose: props.onOpenChoose,
            })
          : null}
      </div>
    </div>
  );
}

function candidateBroaderScopeNote(
  candidate: SecretRequestCandidate,
  destinationLabel: string | null,
): string | null {
  const extras = candidate.destinations.filter(
    (entry) => entry !== destinationLabel,
  );
  if (extras.length === 0) return null;
  return `This secret’s configuration also covers ${extras.join(", ")}.`;
}

function ChooserSelectField(props: {
  readonly selectId: string;
  readonly buckets: CandidateBuckets;
  readonly selected: SecretRequestCandidate | null;
  readonly isLoadingDetail: boolean;
  readonly destinationLabel: string | null;
  readonly busy: boolean;
  readonly onSelectSecretId: (secretId: string) => void;
}): ReactNode {
  const { selectId, buckets, selected, isLoadingDetail } = props;
  if (isLoadingDetail && selected === null) {
    return (
      <div className="flex items-center gap-2 text-ui-xs text-muted-foreground">
        <AgentSpinningDots
          className={undefined}
          testId="secret-grant-request-chooser-loading"
          variant={undefined}
        />
        <span>Loading eligible secrets</span>
      </div>
    );
  }
  if (selected === null) {
    return (
      <p className="text-ui-xs text-muted-foreground">
        No saved secret matches{" "}
        <span className="font-semibold text-foreground">
          {props.destinationLabel ?? "this destination"}
        </span>{" "}
        yet.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={selectId}>Secret name</Label>
      <select
        id={selectId}
        data-testid="secret-grant-request-candidate-select"
        value={selected.secretId}
        disabled={props.busy}
        onClick={stopRowActivation}
        onKeyDown={stopRowActivation}
        onChange={(event) => props.onSelectSecretId(event.currentTarget.value)}
        className="h-8 w-full min-w-0 rounded-md border border-input bg-background px-2.5 py-1 font-mono text-ui text-foreground transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 md:text-ui-sm dark:bg-input/30"
      >
        {buckets.configured.length > 0 ? (
          <optgroup label="Already configured">
            {buckets.configured.map((candidate) => (
              <option key={candidate.secretId} value={candidate.secretId}>
                {candidate.name}
              </option>
            ))}
          </optgroup>
        ) : null}
        {buckets.deferred.length > 0 ? (
          <optgroup label="Saved without access">
            {buckets.deferred.map((candidate) => (
              <option key={candidate.secretId} value={candidate.secretId}>
                {candidate.name}
              </option>
            ))}
          </optgroup>
        ) : null}
      </select>
    </div>
  );
}

function resolveSelectedCandidate(
  allEligible: readonly SecretRequestCandidate[],
  selectedSecretId: string | null,
): SecretRequestCandidate | null {
  const matched = allEligible.find(
    (candidate) => candidate.secretId === selectedSecretId,
  );
  return matched ?? allEligible.at(0) ?? null;
}

function isLinkActionPending(
  busy: boolean,
  activeAction: string | null,
): boolean {
  return (
    busy &&
    (activeAction === "link-existing" || activeAction === "bind-existing")
  );
}

export function SecretRequestChooserView(props: {
  readonly candidates: readonly SecretRequestCandidate[];
  readonly selectedSecretId: string | null;
  readonly isLoadingDetail: boolean;
  readonly canCreateAndLink: boolean;
  readonly sandboxLabel: string | null;
  readonly destinationLabel: string | null;
  readonly busy: boolean;
  readonly activeAction: string | null;
  readonly errorMessage: string | null;
  readonly onSelectSecretId: (secretId: string) => void;
  readonly onOpenCreate: () => void;
  readonly onBack: () => void;
  readonly onConfirmCandidate: (candidate: SecretRequestCandidate) => void;
}): ReactNode {
  const selectId = useId();
  const buckets = bucketEligibleCandidates(props.candidates);
  const selected = resolveSelectedCandidate(
    [...buckets.configured, ...buckets.deferred],
    props.selectedSecretId,
  );
  const isDeferred = selected !== null && selected.accessMode === "deferred";
  const broaderNote =
    selected === null
      ? null
      : candidateBroaderScopeNote(selected, props.destinationLabel);
  const primaryLabel = isDeferred
    ? "Set up and allow"
    : allowPrimaryButtonLabel(props.sandboxLabel);
  const pendingLink = isLinkActionPending(props.busy, props.activeAction);
  return (
    <div
      data-testid="secret-grant-request-chooser"
      className="flex w-full min-w-0 flex-col gap-2.5"
    >
      <h3 className="text-ui-sm font-semibold text-foreground">
        Choose a secret for {props.destinationLabel ?? "this request"}
      </h3>
      <ChooserSelectField
        selectId={selectId}
        buckets={buckets}
        selected={selected}
        isLoadingDetail={props.isLoadingDetail}
        destinationLabel={props.destinationLabel}
        busy={props.busy}
        onSelectSecretId={props.onSelectSecretId}
      />
      {isDeferred ? (
        <p
          data-testid="secret-grant-request-bind-note"
          className="text-ui-xs text-muted-foreground"
        >
          This will also set the destination to{" "}
          <span className="font-semibold text-foreground">
            {props.destinationLabel ?? "this host"}
          </span>
          .
        </p>
      ) : null}
      {broaderNote !== null ? (
        <p
          data-testid="secret-grant-request-broader-scope"
          className="rounded-md bg-foreground/6 px-2.5 py-1.5 text-ui-xs text-muted-foreground"
        >
          {broaderNote}
        </p>
      ) : null}
      {props.canCreateAndLink ? (
        <div>
          <Button
            type="button"
            variant="link"
            size="inline-xs"
            disabled={props.busy}
            data-testid="secret-grant-request-add-new"
            onClick={(event) => {
              event.stopPropagation();
              props.onOpenCreate();
            }}
          >
            Add a new secret
          </Button>
        </div>
      ) : null}
      <SecretRequestChooserLifetimeLine
        sandboxLabel={props.sandboxLabel}
        destinationLabel={props.destinationLabel}
      />
      {props.errorMessage !== null ? (
        <p
          role="alert"
          data-testid="secret-grant-request-chooser-error"
          className="text-ui-xs text-destructive"
        >
          {props.errorMessage}
        </p>
      ) : null}
      <div className={SECRET_REQUEST_ACTIONS_ROW_CLASS}>
        <Button
          type="button"
          size="default-touch"
          variant="outline"
          disabled={props.busy}
          className={ACTION_BUTTON_CLASS}
          data-testid="secret-grant-request-back"
          onClick={(event) => {
            event.stopPropagation();
            props.onBack();
          }}
        >
          Back
        </Button>
        {selected !== null ? (
          <Button
            type="button"
            size="default-touch"
            variant="default"
            disabled={props.busy}
            className={ACTION_BUTTON_CLASS}
            data-testid="secret-grant-request-link-selected"
            onClick={(event) => {
              event.stopPropagation();
              props.onConfirmCandidate(selected);
            }}
          >
            {pendingLink ? (
              <AgentSpinningDots
                className={undefined}
                testId="secret-grant-request-link-spinner"
                variant={undefined}
              />
            ) : null}
            {primaryLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function findServerDuplicateCandidate(
  candidates: readonly SecretRequestCandidate[],
  duplicateName: string | null,
): SecretRequestCandidate | null {
  if (duplicateName === null) return null;
  return (
    candidates.find(
      (candidate) => candidate.eligible && candidate.name === duplicateName,
    ) ?? null
  );
}

/**
 * Transient two-field secret editor bound to this single request (`create-and-link`).
 * The typed value lives solely in local component state and is passed to the
 * caller's dispatch-time snapshot on submit; unmounting, pressing Back, or
 * switching to an existing duplicate candidate clears the value immediately.
 */
export function SecretRequestCreateAndLinkView(props: {
  readonly environmentId: string;
  readonly environmentKind: "personal" | "team";
  readonly teamName: string | null;
  readonly initialSecretName: string | null;
  readonly candidates: readonly SecretRequestCandidate[];
  readonly sandboxLabel: string | null;
  readonly destinationLabel: string | null;
  readonly reasonPreview: string | null;
  readonly busy: boolean;
  readonly serverError: string | null;
  readonly duplicateServerName: string | null;
  readonly onClearTransient: () => void;
  readonly onSwitchToDuplicate: (candidate: SecretRequestCandidate) => void;
  readonly onBack: () => void;
  readonly onSubmitCreateAndLink: (
    name: string,
    value: string,
    patterns: readonly string[],
  ) => void;
}): ReactNode {
  const nameInputId = useId();
  const valueInputId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(props.initialSecretName ?? "");
  const [value, setValue] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [duplicateCandidate, setDuplicateCandidate] =
    useState<SecretRequestCandidate | null>(null);
  const domainLimit = useSecretRequestCreateDomainLimit({
    destinationLabel: props.destinationLabel,
  });

  const onClearTransientRef = useRef(props.onClearTransient);
  useEffect(() => {
    onClearTransientRef.current = props.onClearTransient;
  });
  useEffect(() => {
    nameRef.current?.focus({ preventScroll: true });
    return () => {
      onClearTransientRef.current();
    };
  }, []);

  const activeDuplicate =
    duplicateCandidate ??
    findServerDuplicateCandidate(props.candidates, props.duplicateServerName);
  const activeProblem = localError ?? props.serverError;
  const submitDisabled =
    props.busy || name.trim().length === 0 || value.length === 0;

  const handleNamePaste = (event: ClipboardEvent<HTMLInputElement>): void => {
    const raw = event.clipboardData.getData("text");
    const parsed = parseSecretNamePaste(raw);
    if (parsed.kind === "plain") return;
    event.preventDefault();
    if (parsed.kind === "error") {
      setLocalError(parsed.message);
      return;
    }
    setName(parsed.name.toUpperCase());
    setValue(parsed.value);
    setLocalError(null);
    setDuplicateCandidate(null);
  };

  const handleLeave = (event: MouseEvent<HTMLButtonElement>): void => {
    event.stopPropagation();
    setValue("");
    setName("");
    setLocalError(null);
    setDuplicateCandidate(null);
    props.onClearTransient();
    props.onBack();
  };

  return (
    <div
      data-testid="secret-grant-request-create-form"
      className="flex w-full min-w-0 flex-col gap-2.5"
    >
      <h3 className="text-ui-sm font-semibold text-foreground">
        {createFormHeading(
          environmentDisplayLabel({
            environmentKind: props.environmentKind,
            teamName: props.teamName,
          }),
        )}
      </h3>
      {props.reasonPreview !== null ? (
        <p className="text-ui-xs break-words text-foreground">
          {props.reasonPreview}
        </p>
      ) : null}
      <form
        autoComplete="off"
        className="flex flex-col gap-2.5"
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (props.busy) return;
          const verdict = validateTransientSecretEntry({
            rawName: name,
            hasValue: value.length > 0,
            candidates: props.candidates,
          });
          if (verdict.kind === "error") {
            setLocalError(verdict.message);
            setDuplicateCandidate(null);
            const targetField =
              verdict.field === "value" ? valueRef.current : nameRef.current;
            targetField?.focus();
            return;
          }
          if (verdict.kind === "duplicate") {
            setLocalError(verdict.message);
            setDuplicateCandidate(verdict.existingCandidate);
            nameRef.current?.focus();
            return;
          }
          setLocalError(null);
          setDuplicateCandidate(null);
          props.onSubmitCreateAndLink(
            verdict.normalizedName,
            value,
            domainLimit.resolvePatterns(),
          );
        }}
      >
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={nameInputId}>Secret name</Label>
          <Input
            ref={nameRef}
            id={nameInputId}
            font="mono"
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            placeholder="API_KEY"
            value={name}
            disabled={props.busy}
            data-testid="secret-grant-request-new-name"
            onClick={stopRowActivation}
            onKeyDown={stopRowActivation}
            onPaste={handleNamePaste}
            onChange={(event) => {
              setName(event.currentTarget.value);
              setLocalError(null);
              setDuplicateCandidate(null);
            }}
          />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={valueInputId}>Value</Label>
          <Input
            ref={valueRef}
            id={valueInputId}
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            placeholder="Paste an API key or token"
            value={value}
            disabled={props.busy}
            data-testid="secret-grant-request-new-value"
            onClick={stopRowActivation}
            onKeyDown={stopRowActivation}
            onChange={(event) => {
              setValue(event.currentTarget.value);
              setLocalError(null);
            }}
          />
        </div>
        {activeProblem !== null ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p
              role="alert"
              data-testid="secret-grant-request-new-problem"
              className="text-ui-xs text-destructive"
            >
              {activeProblem}
            </p>
            {activeDuplicate !== null ? (
              <Button
                type="button"
                variant="link"
                size="inline-xs"
                data-testid="secret-grant-request-choose-duplicate"
                onClick={(event) => {
                  event.stopPropagation();
                  setValue("");
                  setName("");
                  props.onClearTransient();
                  props.onSwitchToDuplicate(activeDuplicate);
                }}
              >
                Choose {activeDuplicate.name}
              </Button>
            ) : null}
          </div>
        ) : null}
        <p className="text-ui-xs text-muted-foreground">
          {createFormAudienceLine(
            environmentDisplayLabel({
              environmentKind: props.environmentKind,
              teamName: props.teamName,
            }),
          )}
        </p>
        <SecretRequestCreateEnvironmentFields
          environmentId={props.environmentId}
          environmentKind={props.environmentKind}
          teamName={props.teamName}
          destinationLabel={props.destinationLabel}
          limitEnabled={domainLimit.limitEnabled}
          includeSubdomains={domainLimit.includeSubdomains}
          busy={props.busy}
          onLimitEnabledChange={domainLimit.setLimitEnabled}
          onIncludeSubdomainsChange={domainLimit.setIncludeSubdomains}
        />
        <div className={SECRET_REQUEST_ACTIONS_ROW_CLASS}>
          <Button
            type="button"
            size="default-touch"
            variant="outline"
            disabled={props.busy}
            className={ACTION_BUTTON_CLASS}
            data-testid="secret-grant-request-back"
            onClick={handleLeave}
          >
            Back
          </Button>
          <Button
            type="submit"
            size="default-touch"
            variant="default"
            disabled={submitDisabled}
            className={ACTION_BUTTON_CLASS}
            data-testid="secret-grant-request-save-secret"
            onClick={stopRowActivation}
          >
            {props.busy ? (
              <AgentSpinningDots
                className={undefined}
                testId="secret-grant-request-save-spinner"
                variant={undefined}
              />
            ) : null}
            Save secret
          </Button>
        </div>
      </form>
    </div>
  );
}
