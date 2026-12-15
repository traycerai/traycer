import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { ChevronRight, Eye, EyeOff } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import type {
  SecretAccessMode,
  SecretApprovedCoverageRule,
} from "@/hooks/environment/team/use-secret-scoped-access";
import {
  SECRET_DATABASE_URL_MESSAGE,
  SECRET_DUPLICATE_NAME_MESSAGE,
  SECRET_NAME_GRAMMAR_MESSAGE,
  SECRET_VALUE_REQUIRED_MESSAGE,
  isValidSecretVariableName,
  looksLikeDatabaseConnectionUrl,
  parseSecretNamePaste,
} from "@/lib/sandboxes/secret-value-editor-model";
import { secretReplaceImpactLine } from "@/lib/sandboxes/secrets-page-copy";
import { SecretInlineEditorEnvironmentCreateSection } from "@/components/settings/secrets/secret-inline-editor-environment-create";
import {
  useSecretInlineEnvironmentCreateDraft,
  type SecretInlineEditorEnvironmentCreateContext,
  type SecretInlineEnvironmentCreateDraft,
} from "@/components/settings/secrets/secret-inline-editor-environment-draft";

export type { SecretInlineEditorEnvironmentCreateContext } from "@/components/settings/secrets/secret-inline-editor-environment-draft";

export type SecretInlineEditorMode =
  | { readonly kind: "add" }
  | {
      readonly kind: "replace";
      readonly secretId: string;
      readonly secretName: string;
      readonly expectedVersionId: string | null;
      readonly sandboxLabel: string | null;
      readonly accessMode: SecretAccessMode | null;
      readonly hasFixedDestinations: boolean;
    };

export interface ExistingSecretLookupEntry {
  readonly secretId: string;
  readonly name: string;
  readonly currentVersionId: string | null;
  readonly sandboxLabel: string | null;
  readonly hasFixedDestinations: boolean;
}

export type SecretEditorProblem =
  | {
      readonly kind: "validation";
      readonly field: "name" | "value" | "patterns" | null;
      readonly message: string;
    }
  | {
      readonly kind: "duplicate";
      readonly message: string;
      readonly existingName: string;
      readonly existingSecretId: string | null;
      readonly existingVersionId: string | null;
    }
  | {
      readonly kind: "database_url";
      readonly message: string;
    };

export interface SecretInlineEditorProps {
  readonly mode: SecretInlineEditorMode;
  readonly configurationName: string;
  readonly approvedRules: readonly SecretApprovedCoverageRule[];
  readonly existingSecrets: readonly ExistingSecretLookupEntry[];
  readonly isPending: boolean;
  readonly externalProblem: SecretEditorProblem | null;
  readonly onClearExternalProblem: () => void;
  /** Set when environment-secret create is enabled; never shows a sandbox picker. */
  readonly environmentCreate?: SecretInlineEditorEnvironmentCreateContext | null;
  readonly onCreateValue: (input: {
    readonly name: string;
    readonly value: string;
    readonly operationId: string;
    readonly approvedRule: SecretApprovedCoverageRule | null;
    readonly patterns?: readonly string[];
    readonly createMode: "environment" | "legacy";
  }) => Promise<void> | void;
  readonly onReplaceValue: (input: {
    readonly secretId: string;
    readonly secretName: string;
    readonly expectedVersionId: string;
    readonly value: string;
  }) => Promise<void> | void;
  readonly onSwitchToReplace: (entry: ExistingSecretLookupEntry) => void;
  readonly onOpenDatabaseConnections:
    | ((prefill: { readonly name: string; readonly value: string }) => void)
    | null;
  readonly onCancel: () => void;
  /** Empty secrets page: hide dismiss when pristine; otherwise clear both fields. */
  readonly pageEmptyList: boolean;
}

function makeOperationId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `op-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function duplicateLookupEntry(
  problem: Extract<SecretEditorProblem, { readonly kind: "duplicate" }>,
  existingSecrets: readonly ExistingSecretLookupEntry[],
): ExistingSecretLookupEntry | null {
  const fromList = existingSecrets.find(
    (entry) => entry.name === problem.existingName,
  );
  if (fromList !== undefined) return fromList;
  if (problem.existingSecretId === null) return null;
  return {
    secretId: problem.existingSecretId,
    name: problem.existingName,
    currentVersionId: problem.existingVersionId,
    sandboxLabel: null,
    hasFixedDestinations: false,
  };
}

function editorProblemField(
  problem: SecretEditorProblem | null,
): "name" | "value" | "patterns" | null {
  if (problem === null) return null;
  if (problem.kind === "validation") return problem.field;
  if (problem.kind === "duplicate") return "name";
  return "value";
}

function findMatchingRule(
  trimmedName: string,
  isReplacing: boolean,
  existingSecrets: readonly ExistingSecretLookupEntry[],
  approvedRules: readonly SecretApprovedCoverageRule[],
): SecretApprovedCoverageRule | null {
  if (isReplacing || trimmedName.length === 0) return null;
  if (existingSecrets.some((entry) => entry.name === trimmedName)) return null;
  return approvedRules.find((rule) => rule.name === trimmedName) ?? null;
}

function ApprovedCoverageNotice(props: {
  readonly rule: SecretApprovedCoverageRule;
  readonly configurationName: string;
}): ReactNode {
  const { rule, configurationName } = props;
  return (
    <details
      className="group mr-auto max-w-full text-ui-xs text-muted-foreground sm:max-w-[60%]"
      data-testid="secret-editor-approved-coverage"
    >
      <summary className="flex cursor-pointer list-none items-center gap-1 py-1 select-none hover:text-foreground">
        <ChevronRight
          className="size-3.5 shrink-0 text-primary transition-transform group-open:rotate-90"
          aria-hidden
        />
        <span>
          <strong className="font-semibold text-foreground">
            {rule.sandboxLabel}
          </strong>{" "}
          gets access on save
        </span>
      </summary>
      <p className="pt-1 pl-4.5 wrap-anywhere">
        {configurationName} has an existing rule for this name. Only{" "}
        <strong className="font-semibold text-foreground">
          {rule.sandboxLabel}
        </strong>{" "}
        can use it with{" "}
        <strong className="font-semibold text-foreground">
          {rule.destinations.join(", ")}
        </strong>
        .
      </p>
    </details>
  );
}

function ProblemAlert(props: {
  readonly problem: SecretEditorProblem;
  readonly messageId: string;
  readonly onReplaceInstead: (() => void) | null;
  readonly onOpenDatabase: (() => void) | null;
}): ReactNode {
  const { problem } = props;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive"
      data-testid="secret-editor-problem"
    >
      <span id={props.messageId}>{problem.message}</span>
      {problem.kind === "duplicate" && props.onReplaceInstead !== null ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={props.onReplaceInstead}
          data-testid="secret-editor-replace-instead"
        >
          Replace its value
        </Button>
      ) : null}
      {problem.kind === "database_url" && props.onOpenDatabase !== null ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={props.onOpenDatabase}
          data-testid="secret-editor-open-database"
        >
          Database connections
        </Button>
      ) : null}
    </div>
  );
}

function validateAddSubmission(
  trimmedName: string,
  rawValue: string,
  existingSecrets: readonly ExistingSecretLookupEntry[],
): SecretEditorProblem | null {
  if (!isValidSecretVariableName(trimmedName)) {
    return {
      kind: "validation",
      field: "name",
      message: SECRET_NAME_GRAMMAR_MESSAGE,
    };
  }
  if (rawValue.length === 0) {
    return {
      kind: "validation",
      field: "value",
      message: SECRET_VALUE_REQUIRED_MESSAGE,
    };
  }
  if (existingSecrets.some((entry) => entry.name === trimmedName)) {
    return {
      kind: "duplicate",
      message: SECRET_DUPLICATE_NAME_MESSAGE,
      existingName: trimmedName,
      existingSecretId: null,
      existingVersionId: null,
    };
  }
  if (looksLikeDatabaseConnectionUrl(rawValue)) {
    return {
      kind: "database_url",
      message: SECRET_DATABASE_URL_MESSAGE,
    };
  }
  return null;
}

type ReplaceInlineEditorMode = Extract<
  SecretInlineEditorMode,
  { readonly kind: "replace" }
>;

function runInlineFormSubmit(input: {
  readonly mode: SecretInlineEditorMode;
  readonly value: string;
  readonly trimmedName: string;
  readonly existingSecrets: readonly ExistingSecretLookupEntry[];
  readonly matchedRule: SecretApprovedCoverageRule | null;
  readonly operationId: string;
  readonly patterns: readonly string[];
  readonly limitPatternsExpanded: boolean;
  readonly limitPatternsInvalid: boolean;
  readonly createMode: "environment" | "legacy";
  readonly onReplaceValue: SecretInlineEditorProps["onReplaceValue"];
  readonly onCreateValue: SecretInlineEditorProps["onCreateValue"];
  readonly setLocalProblem: (problem: SecretEditorProblem | null) => void;
  readonly focusValue: () => void;
  readonly focusName: () => void;
}): void {
  if (input.mode.kind === "replace") {
    if (input.value.length === 0) {
      input.setLocalProblem({
        kind: "validation",
        field: "value",
        message: SECRET_VALUE_REQUIRED_MESSAGE,
      });
      input.focusValue();
      return;
    }
    if (input.mode.expectedVersionId === null) {
      input.setLocalProblem({
        kind: "validation",
        field: null,
        message: "Checking the current version before replacing.",
      });
      return;
    }
    void input.onReplaceValue({
      secretId: input.mode.secretId,
      secretName: input.mode.secretName,
      expectedVersionId: input.mode.expectedVersionId,
      value: input.value,
    });
    return;
  }

  const validationError = validateAddSubmission(
    input.trimmedName,
    input.value,
    input.existingSecrets,
  );
  if (validationError !== null) {
    input.setLocalProblem(validationError);
    if (validationError.kind === "database_url") {
      input.focusValue();
    } else {
      input.focusName();
    }
    return;
  }

  if (input.limitPatternsExpanded && input.limitPatternsInvalid) {
    input.setLocalProblem({
      kind: "validation",
      field: "patterns",
      message: "Fix the domain patterns before saving.",
    });
    return;
  }

  void input.onCreateValue({
    name: input.trimmedName,
    value: input.value,
    operationId: input.operationId,
    approvedRule: input.matchedRule,
    patterns: [...input.patterns],
    createMode: input.createMode,
  });
}

function applyNamePaste(
  raw: string,
  input: {
    readonly setLocalProblem: (problem: SecretEditorProblem | null) => void;
    readonly clearProblems: () => void;
    readonly setRevealed: (revealed: boolean) => void;
    readonly setName: (name: string) => void;
    readonly setValue: (value: string) => void;
    readonly focusValue: () => void;
  },
): boolean {
  const outcome = parseSecretNamePaste(raw);
  if (outcome.kind === "plain") return false;
  if (outcome.kind === "error") {
    input.setLocalProblem({
      kind: "validation",
      field: "name",
      message: outcome.message,
    });
    return true;
  }
  input.clearProblems();
  input.setRevealed(false);
  input.setName(outcome.name);
  input.setValue(outcome.value);
  input.focusValue();
  return true;
}

function InlineEditorNameValueFields({
  attachNameInput,
  attachValueInput,
  isReplacing,
  replaceMode,
  name,
  value,
  revealed,
  isPending,
  problemField,
  nameId,
  valueId,
  problemId,
  onNameChange,
  onValueChange,
  onToggleReveal,
  onNamePaste,
}: {
  readonly isReplacing: boolean;
  readonly replaceMode: ReplaceInlineEditorMode | null;
  readonly name: string;
  readonly value: string;
  readonly revealed: boolean;
  readonly isPending: boolean;
  readonly problemField: "name" | "value" | null;
  readonly nameId: string;
  readonly valueId: string;
  readonly problemId: string;
  readonly attachNameInput: (node: HTMLInputElement | null) => void;
  readonly attachValueInput: (node: HTMLInputElement | null) => void;
  readonly onNameChange: (value: string) => void;
  readonly onValueChange: (value: string) => void;
  readonly onToggleReveal: () => void;
  readonly onNamePaste: (event: ClipboardEvent<HTMLInputElement>) => void;
}): ReactNode {
  const displayName =
    isReplacing && replaceMode !== null ? replaceMode.secretName : name;
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={nameId}>Secret name</Label>
        <Input
          id={nameId}
          ref={attachNameInput}
          font="mono"
          type="text"
          autoComplete="off"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          placeholder="e.g. WEATHER_TOKEN"
          value={displayName}
          readOnly={isReplacing}
          disabled={isPending}
          aria-invalid={problemField === "name" ? true : undefined}
          aria-describedby={problemField === "name" ? problemId : undefined}
          onChange={(event) => {
            if (isReplacing) return;
            onNameChange(event.currentTarget.value);
          }}
          onPaste={onNamePaste}
          data-testid="secret-editor-name"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={valueId}>{isReplacing ? "New value" : "Value"}</Label>
        <InputGroup>
          <InputGroupInput
            id={valueId}
            ref={attachValueInput}
            size="default"
            type={revealed ? "text" : "password"}
            autoComplete="new-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Paste an API key or token"
            value={value}
            disabled={isPending}
            aria-invalid={problemField === "value" ? true : undefined}
            aria-describedby={problemField === "value" ? problemId : undefined}
            onChange={(event) => {
              onValueChange(event.currentTarget.value);
            }}
            data-testid="secret-editor-value"
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              size="icon-xs"
              disabled={isPending}
              aria-label={revealed ? "Hide value" : "Show value"}
              aria-pressed={revealed}
              onClick={onToggleReveal}
              data-testid="secret-editor-reveal"
            >
              {revealed ? (
                <EyeOff className="size-4" aria-hidden />
              ) : (
                <Eye className="size-4" aria-hidden />
              )}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </div>
    </div>
  );
}

function InlineEditorActionBar(props: {
  readonly isReplacing: boolean;
  readonly replaceMode: ReplaceInlineEditorMode | null;
  readonly configurationName: string;
  readonly matchedRule: SecretApprovedCoverageRule | null;
  readonly showDismiss: boolean;
  readonly emptyPageClear: boolean;
  readonly isPending: boolean;
  readonly canSubmit: boolean;
  readonly onDismiss: () => void;
}): ReactNode {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {props.matchedRule !== null ? (
        <ApprovedCoverageNotice
          rule={props.matchedRule}
          configurationName={props.configurationName}
        />
      ) : null}

      {props.isReplacing && props.replaceMode !== null ? (
        <p
          className="mr-auto text-ui-xs text-muted-foreground"
          data-testid="secret-editor-replace-warning"
        >
          {secretReplaceImpactLine({
            accessMode: props.replaceMode.accessMode,
            configurationName: props.configurationName,
            sandboxLabel: props.replaceMode.sandboxLabel,
            hasFixedDestinations: props.replaceMode.hasFixedDestinations,
          })}
        </p>
      ) : null}

      <div className="ml-auto flex items-center gap-2">
        {props.showDismiss ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={props.isPending}
            onClick={props.onDismiss}
            data-testid="secret-editor-cancel"
          >
            {props.emptyPageClear ? "Clear" : "Cancel"}
          </Button>
        ) : null}
        <Button
          type="submit"
          variant="default"
          size="sm"
          disabled={!props.canSubmit}
          data-testid="secret-editor-submit"
        >
          {props.isReplacing ? "Replace value" : "Save secret"}
          {props.isPending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
              tone="muted"
            />
          ) : null}
        </Button>
      </div>
    </div>
  );
}

function inlineEditorDuplicateTarget(
  activeProblem: SecretEditorProblem | null,
  existingSecrets: readonly ExistingSecretLookupEntry[],
): ExistingSecretLookupEntry | null {
  if (activeProblem?.kind !== "duplicate") return null;
  return duplicateLookupEntry(activeProblem, existingSecrets);
}

function resetInlineEditorProblems(input: {
  readonly hasLocalProblem: boolean;
  readonly hasExternalProblem: boolean;
  readonly clearLocal: () => void;
  readonly clearExternal: () => void;
  readonly refreshOperationId: () => void;
}): void {
  if (input.hasLocalProblem) input.clearLocal();
  if (input.hasExternalProblem) input.clearExternal();
  input.refreshOperationId();
}

function dismissInlineEditor(input: {
  readonly emptyPageClear: boolean;
  readonly clearPristine: () => void;
  readonly onCancel: () => void;
}): void {
  if (input.emptyPageClear) {
    input.clearPristine();
    return;
  }
  input.onCancel();
}

function inlineEditorDismissGates(input: {
  readonly pageEmptyList: boolean;
  readonly isReplacing: boolean;
  readonly name: string;
  readonly value: string;
  readonly environmentHasDraft: boolean;
}): {
  readonly addPristine: boolean;
  readonly emptyPageClear: boolean;
  readonly showDismiss: boolean;
} {
  const addPristine =
    !input.isReplacing &&
    input.name.trim().length === 0 &&
    input.value.length === 0 &&
    !input.environmentHasDraft;
  const emptyPageClear = input.pageEmptyList && !input.isReplacing;
  const showDismiss =
    input.pageEmptyList ||
    !input.pageEmptyList ||
    !addPristine ||
    input.isReplacing;
  return { addPristine, emptyPageClear, showDismiss };
}

function inlineEditorCanSubmit(input: {
  readonly isPending: boolean;
  readonly trimmedName: string;
  readonly value: string;
  readonly isReplacing: boolean;
  readonly expectedVersionId: string | null;
}): boolean {
  return (
    !input.isPending &&
    input.trimmedName.length > 0 &&
    input.value.length > 0 &&
    (!input.isReplacing || input.expectedVersionId !== null)
  );
}

function SecretInlineEditorFormView({
  attachForm,
  attachNameInput,
  attachValueInput,
  onReplaceInstead,
  onOpenDatabase,
  isReplacing,
  isPending,
  name,
  value,
  revealed,
  problemField,
  nameId,
  valueId,
  problemId,
  activeProblem,
  replaceMode,
  configurationName,
  matchedRule,
  environmentCreate,
  showEnvironmentCreate,
  environmentDraft,
  showDismiss,
  emptyPageClear,
  canSubmit,
  onSubmit,
  onNameChange,
  onValueChange,
  onToggleReveal,
  onNamePaste,
  onDismiss,
}: {
  readonly attachForm: (node: HTMLFormElement | null) => void;
  readonly isReplacing: boolean;
  readonly isPending: boolean;
  readonly name: string;
  readonly value: string;
  readonly revealed: boolean;
  readonly problemField: "name" | "value" | "patterns" | null;
  readonly nameId: string;
  readonly valueId: string;
  readonly problemId: string;
  readonly attachNameInput: (node: HTMLInputElement | null) => void;
  readonly attachValueInput: (node: HTMLInputElement | null) => void;
  readonly activeProblem: SecretEditorProblem | null;
  readonly replaceMode: ReplaceInlineEditorMode | null;
  readonly configurationName: string;
  readonly matchedRule: SecretApprovedCoverageRule | null;
  readonly environmentCreate: SecretInlineEditorEnvironmentCreateContext | null;
  readonly showEnvironmentCreate: boolean;
  readonly environmentDraft: SecretInlineEnvironmentCreateDraft;
  readonly showDismiss: boolean;
  readonly emptyPageClear: boolean;
  readonly canSubmit: boolean;
  readonly onSubmit: (
    event: SyntheticEvent<HTMLFormElement, SubmitEvent>,
  ) => void;
  readonly onNameChange: (next: string) => void;
  readonly onValueChange: (next: string) => void;
  readonly onToggleReveal: () => void;
  readonly onNamePaste: (event: ClipboardEvent<HTMLInputElement>) => void;
  readonly onDismiss: () => void;
  readonly onReplaceInstead: (() => void) | null;
  readonly onOpenDatabase: (() => void) | null;
}): ReactNode {
  const nameValueProblemField =
    problemField === "patterns" ? null : problemField;
  return (
    <form
      ref={attachForm}
      autoComplete="off"
      aria-label="Secret editor"
      noValidate
      onSubmit={onSubmit}
      className="flex flex-col gap-3.5 rounded-xl border border-border/60 bg-card/40 p-4 sm:p-5"
      data-testid="secret-inline-editor"
    >
      <h2
        className={
          isReplacing ? "text-ui font-semibold text-foreground" : "sr-only"
        }
      >
        {isReplacing ? "Replace value" : "Add secret"}
      </h2>

      <InlineEditorNameValueFields
        isReplacing={isReplacing}
        replaceMode={replaceMode}
        name={name}
        value={value}
        revealed={revealed}
        isPending={isPending}
        problemField={nameValueProblemField}
        nameId={nameId}
        valueId={valueId}
        problemId={problemId}
        attachNameInput={attachNameInput}
        attachValueInput={attachValueInput}
        onNameChange={onNameChange}
        onValueChange={onValueChange}
        onToggleReveal={onToggleReveal}
        onNamePaste={onNamePaste}
      />

      {showEnvironmentCreate &&
      environmentCreate !== null &&
      !isReplacing &&
      matchedRule === null ? (
        <SecretInlineEditorEnvironmentCreateSection
          environment={environmentCreate}
          limitExpanded={environmentDraft.limitExpanded}
          limitsEngaged={environmentDraft.limitsEngaged}
          patternRows={environmentDraft.patternRows}
          evaluatedPatterns={environmentDraft.evaluatedPatterns}
          focusRowId={environmentDraft.focusRowId}
          disabled={isPending}
          onToggleLimitDomains={environmentDraft.toggleLimitDomains}
          onRemoveLimits={environmentDraft.removeLimits}
          onAddPatternRow={environmentDraft.addPatternRow}
          onChangePatternValue={environmentDraft.changePatternValue}
          onTogglePatternSubdomains={environmentDraft.togglePatternSubdomains}
          onRemovePatternRow={environmentDraft.removePatternRow}
        />
      ) : null}

      {activeProblem !== null ? (
        <ProblemAlert
          problem={activeProblem}
          messageId={problemId}
          onReplaceInstead={onReplaceInstead}
          onOpenDatabase={onOpenDatabase}
        />
      ) : null}

      <InlineEditorActionBar
        isReplacing={isReplacing}
        replaceMode={replaceMode}
        configurationName={configurationName}
        matchedRule={matchedRule}
        showDismiss={showDismiss}
        emptyPageClear={emptyPageClear}
        isPending={isPending}
        canSubmit={canSubmit}
        onDismiss={onDismiss}
      />
    </form>
  );
}

function useSecretInlineEditorState(props: SecretInlineEditorProps): {
  readonly attachForm: (node: HTMLFormElement | null) => void;
  readonly isReplacing: boolean;
  readonly isPending: boolean;
  readonly name: string;
  readonly value: string;
  readonly revealed: boolean;
  readonly problemField: "name" | "value" | "patterns" | null;
  readonly nameId: string;
  readonly valueId: string;
  readonly problemId: string;
  readonly attachNameInput: (node: HTMLInputElement | null) => void;
  readonly attachValueInput: (node: HTMLInputElement | null) => void;
  readonly activeProblem: SecretEditorProblem | null;
  readonly replaceMode: ReplaceInlineEditorMode | null;
  readonly matchedRule: SecretApprovedCoverageRule | null;
  readonly environmentCreate: SecretInlineEditorEnvironmentCreateContext | null;
  readonly showEnvironmentCreate: boolean;
  readonly environmentDraft: SecretInlineEnvironmentCreateDraft;
  readonly showDismiss: boolean;
  readonly emptyPageClear: boolean;
  readonly canSubmit: boolean;
  readonly configurationName: string;
  readonly onSubmit: (
    event: SyntheticEvent<HTMLFormElement, SubmitEvent>,
  ) => void;
  readonly onNameChange: (next: string) => void;
  readonly onValueChange: (next: string) => void;
  readonly onToggleReveal: () => void;
  readonly onNamePaste: (event: ClipboardEvent<HTMLInputElement>) => void;
  readonly onDismiss: () => void;
  readonly onReplaceInstead: (() => void) | null;
  readonly onOpenDatabase: (() => void) | null;
} {
  const { mode, isPending } = props;
  const isReplacing = mode.kind === "replace";
  const environmentDraft = useSecretInlineEnvironmentCreateDraft(
    props.environmentCreate ?? null,
  );
  const baseId = useId();
  const nameId = `${baseId}-name`;
  const valueId = `${baseId}-value`;
  const problemId = `${baseId}-problem`;

  const [name, setName] = useState(
    mode.kind === "replace" ? mode.secretName : "",
  );
  const [value, setValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const [localProblem, setLocalProblem] = useState<SecretEditorProblem | null>(
    null,
  );
  const operationIdRef = useRef(makeOperationId());
  const formRef = useRef<HTMLFormElement | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const valueInputRef = useRef<HTMLInputElement | null>(null);

  const modeIdentity =
    mode.kind === "replace" ? `replace:${mode.secretId}` : "add";
  const replaceSecretName = mode.kind === "replace" ? mode.secretName : null;

  const [appliedModeIdentity, setAppliedModeIdentity] = useState(modeIdentity);
  if (appliedModeIdentity !== modeIdentity) {
    const fromAdd = appliedModeIdentity === "add";
    const toReplace = modeIdentity !== "add";
    setAppliedModeIdentity(modeIdentity);
    setName(replaceSecretName ?? "");
    setRevealed(false);
    setLocalProblem(null);
    if (!(fromAdd && toReplace)) {
      setValue("");
    }
  }

  useEffect(() => {
    operationIdRef.current = makeOperationId();
    if (mode.kind === "replace") {
      valueInputRef.current?.focus({ preventScroll: true });
    } else {
      nameInputRef.current?.focus({ preventScroll: true });
    }
  }, [modeIdentity, mode.kind]);

  useEffect(() => {
    const clearSecretsOnHide = (): void => {
      setValue("");
      setRevealed(false);
    };
    window.addEventListener("pagehide", clearSecretsOnHide);
    return () => {
      window.removeEventListener("pagehide", clearSecretsOnHide);
    };
  }, []);

  const activeProblem = localProblem ?? props.externalProblem;
  const problemField = editorProblemField(activeProblem);

  const trimmedName = isReplacing ? mode.secretName : name.trim();
  const matchedRule = findMatchingRule(
    trimmedName,
    isReplacing,
    props.existingSecrets,
    props.approvedRules,
  );

  const clearProblems = (): void => {
    resetInlineEditorProblems({
      hasLocalProblem: localProblem !== null,
      hasExternalProblem: props.externalProblem !== null,
      clearLocal: () => setLocalProblem(null),
      clearExternal: props.onClearExternalProblem,
      refreshOperationId: () => {
        operationIdRef.current = makeOperationId();
      },
    });
  };

  const focusValue = (): void => {
    valueInputRef.current?.focus({ preventScroll: true });
  };
  const focusName = (): void => {
    nameInputRef.current?.focus({ preventScroll: true });
  };

  const handleNamePaste = (event: ClipboardEvent<HTMLInputElement>): void => {
    if (isReplacing || isPending) return;
    const raw = event.clipboardData.getData("text/plain");
    const consumed = applyNamePaste(raw, {
      setLocalProblem,
      clearProblems,
      setRevealed,
      setName,
      setValue,
      focusValue,
    });
    if (consumed) event.preventDefault();
  };

  const { emptyPageClear, showDismiss } = inlineEditorDismissGates({
    pageEmptyList: props.pageEmptyList,
    isReplacing,
    name,
    value,
    environmentHasDraft: environmentDraft.environmentHasDraft,
  });

  const dismissEditor = (): void => {
    dismissInlineEditor({
      emptyPageClear,
      clearPristine: () => {
        setName("");
        setValue("");
        setRevealed(false);
        environmentDraft.resetEnvironmentDraft();
        clearProblems();
      },
      onCancel: () => {
        setValue("");
        setRevealed(false);
        props.onCancel();
      },
    });
  };

  const handleSubmit = (
    event: SyntheticEvent<HTMLFormElement, SubmitEvent>,
  ): void => {
    event.preventDefault();
    if (isPending) return;
    const limitInvalid =
      environmentDraft.limitsEngaged && environmentDraft.limitsInvalid;
    const createMode: "environment" | "legacy" =
      props.environmentCreate !== null && matchedRule === null
        ? "environment"
        : "legacy";
    runInlineFormSubmit({
      mode,
      value,
      trimmedName,
      existingSecrets: props.existingSecrets,
      matchedRule,
      operationId: operationIdRef.current,
      patterns: environmentDraft.resolvedPatterns,
      limitPatternsExpanded: environmentDraft.limitsEngaged,
      limitPatternsInvalid: limitInvalid,
      createMode,
      onReplaceValue: props.onReplaceValue,
      onCreateValue: props.onCreateValue,
      setLocalProblem,
      focusValue,
      focusName,
    });
  };

  const duplicateTarget = inlineEditorDuplicateTarget(
    activeProblem,
    props.existingSecrets,
  );

  const canSubmit = inlineEditorCanSubmit({
    isPending,
    trimmedName,
    value,
    isReplacing,
    expectedVersionId: mode.kind === "replace" ? mode.expectedVersionId : null,
  });

  const replaceMode = mode.kind === "replace" ? mode : null;

  const onFormEscape = useEffectEvent(
    (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape" || isPending || !showDismiss) return;
      event.preventDefault();
      event.stopPropagation();
      dismissEditor();
    },
  );

  useEffect(() => {
    const form = formRef.current;
    if (form === null) return;
    form.addEventListener("keydown", onFormEscape);
    return () => {
      form.removeEventListener("keydown", onFormEscape);
    };
  }, [modeIdentity]);

  const attachNameInput = useCallback((node: HTMLInputElement | null) => {
    nameInputRef.current = node;
  }, []);

  const attachValueInput = useCallback((node: HTMLInputElement | null) => {
    valueInputRef.current = node;
  }, []);

  const attachForm = useCallback((node: HTMLFormElement | null) => {
    formRef.current = node;
  }, []);

  const onReplaceInstead =
    duplicateTarget === null
      ? null
      : () => {
          clearProblems();
          setRevealed(false);
          props.onSwitchToReplace(duplicateTarget);
        };

  const onOpenDatabase =
    props.onOpenDatabaseConnections === null
      ? null
      : () => {
          const openDb = props.onOpenDatabaseConnections;
          if (openDb === null) return;
          const prefillName =
            isReplacing && replaceMode !== null
              ? replaceMode.secretName
              : name.trim();
          setValue("");
          setRevealed(false);
          clearProblems();
          openDb({ name: prefillName, value: "" });
        };

  return {
    attachForm,
    isReplacing,
    isPending,
    name,
    value,
    revealed,
    problemField,
    nameId,
    valueId,
    problemId,
    attachNameInput,
    attachValueInput,
    activeProblem,
    replaceMode,
    configurationName: props.configurationName,
    matchedRule,
    environmentCreate: props.environmentCreate ?? null,
    showEnvironmentCreate: environmentDraft.showEnvironmentCreate,
    environmentDraft,
    showDismiss,
    emptyPageClear,
    canSubmit,
    onSubmit: handleSubmit,
    onNameChange: (next: string) => {
      clearProblems();
      setName(next);
    },
    onValueChange: (next: string) => {
      clearProblems();
      setValue(next);
    },
    onToggleReveal: () => setRevealed((prev) => !prev),
    onNamePaste: handleNamePaste,
    onDismiss: dismissEditor,
    onReplaceInstead,
    onOpenDatabase,
  };
}

export function SecretInlineEditor(props: SecretInlineEditorProps): ReactNode {
  const {
    attachForm,
    attachNameInput,
    attachValueInput,
    isReplacing,
    isPending,
    name,
    value,
    revealed,
    problemField,
    nameId,
    valueId,
    problemId,
    activeProblem,
    replaceMode,
    configurationName,
    matchedRule,
    environmentCreate,
    showEnvironmentCreate,
    environmentDraft,
    showDismiss,
    emptyPageClear,
    canSubmit,
    onSubmit,
    onNameChange,
    onValueChange,
    onToggleReveal,
    onNamePaste,
    onDismiss,
    onReplaceInstead,
    onOpenDatabase,
  } = useSecretInlineEditorState(props);
  return (
    <SecretInlineEditorFormView
      attachForm={attachForm}
      attachNameInput={attachNameInput}
      attachValueInput={attachValueInput}
      isReplacing={isReplacing}
      isPending={isPending}
      name={name}
      value={value}
      revealed={revealed}
      problemField={problemField}
      nameId={nameId}
      valueId={valueId}
      problemId={problemId}
      activeProblem={activeProblem}
      replaceMode={replaceMode}
      configurationName={configurationName}
      matchedRule={matchedRule}
      environmentCreate={environmentCreate}
      showEnvironmentCreate={showEnvironmentCreate}
      environmentDraft={environmentDraft}
      showDismiss={showDismiss}
      emptyPageClear={emptyPageClear}
      canSubmit={canSubmit}
      onSubmit={onSubmit}
      onNameChange={onNameChange}
      onValueChange={onValueChange}
      onToggleReveal={onToggleReveal}
      onNamePaste={onNamePaste}
      onDismiss={onDismiss}
      onReplaceInstead={onReplaceInstead}
      onOpenDatabase={onOpenDatabase}
    />
  );
}
