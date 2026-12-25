import {
  useEffect,
  useId,
  useRef,
  useState,
  type ClipboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { SecretsFormSubmit } from "@/components/settings/secrets/secrets-list-layout";
import { pendingFocusProps } from "@/components/settings/secrets/use-secrets-focus-keeper";
import {
  newSecretAudience,
  savedSecretAudience,
  useSecretComputersView,
  type SecretComputersView,
} from "@/components/settings/secrets/secret-computers";
import { SecretComputersCustodyLine } from "@/components/settings/secrets/secret-computers-lines";
import { SecretValueField } from "@/components/settings/secrets/secret-value-field";
import {
  useEscapeDismiss,
  useHeldEnterIgnored,
  useSecretValueDraft,
  type SecretValueDraft,
} from "@/components/settings/secrets/use-secret-value-draft";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  SECRET_NAME_GRAMMAR_MESSAGE,
  SECRET_VALUE_REQUIRED_MESSAGE,
  isValidSecretVariableName,
  parseSecretNamePaste,
} from "@/lib/sandboxes/secret-value-editor-model";
import {
  SecretAddDomainLimits,
  SecretAddLimitDomainsToggle,
} from "@/components/settings/secrets/secret-inline-editor-environment-create";
import { useDomainPatternRows } from "@/components/settings/secrets/secret-inline-editor-environment-draft";
import {
  SECRET_REPLACE_ANYWAY_LABEL,
  type SecretAudience,
} from "@/lib/sandboxes/secrets-page-copy";

export type SecretInlineEditorMode =
  | { readonly kind: "add" }
  | {
      readonly kind: "replace";
      readonly secretId: string;
      readonly secretName: string;
      readonly expectedVersionId: string;
      /** Only activating Replace anyway can confirm a stale answer's target. */
      readonly anyway: boolean;
    };

export interface ExistingSecretLookupEntry {
  readonly secretId: string;
  readonly name: string;
  readonly currentVersionId: string;
}

export type SecretEditorProblem =
  | {
      readonly kind: "validation";
      readonly field: "name" | "value" | null;
      readonly message: string;
    }
  | {
      readonly kind: "duplicate";
      readonly message: string;
      readonly existing: ExistingSecretLookupEntry;
    };

export interface SecretReplaceSubmission {
  readonly secretId: string;
  readonly expectedVersionId: string;
  readonly value: string;
}

export interface SecretCreateSubmission {
  readonly name: string;
  readonly value: string;
  /** Names the typed value where the value itself must not go. */
  readonly valueId: symbol;
  readonly destinationPatterns: readonly string[];
}

interface SecretInlineEditorProps {
  readonly mode: SecretInlineEditorMode;
  readonly isPending: boolean;
  /** Opened by the person here: its first field takes focus. */
  readonly focusOnOpen: boolean;
  readonly externalProblem: SecretEditorProblem | null;
  readonly onClearExternalProblem: () => void;
  readonly onCreateValue: (input: SecretCreateSubmission) => void;
  readonly onReplaceValue: (input: SecretReplaceSubmission) => void;
  readonly onSwitchToReplace: (entry: ExistingSecretLookupEntry) => void;
  readonly onCancel: () => void;
  /** On an empty page the editor stays open: Clear empties it instead. */
  readonly pageEmptyList: boolean;
}

function problemField(
  problem: SecretEditorProblem | null,
): "name" | "value" | null {
  if (problem === null) return null;
  return problem.kind === "validation" ? problem.field : "name";
}

function addProblem(name: string, value: string): SecretEditorProblem | null {
  if (!isValidSecretVariableName(name)) {
    return {
      kind: "validation",
      field: "name",
      message: SECRET_NAME_GRAMMAR_MESSAGE,
    };
  }
  if (value.length === 0) {
    return {
      kind: "validation",
      field: "value",
      message: SECRET_VALUE_REQUIRED_MESSAGE,
    };
  }
  return null;
}

function replaceProblem(value: string): SecretEditorProblem | null {
  if (value.length > 0) return null;
  return {
    kind: "validation",
    field: "value",
    message: SECRET_VALUE_REQUIRED_MESSAGE,
  };
}

const PATTERNS_PROBLEM: SecretEditorProblem = {
  kind: "validation",
  field: null,
  message: "Fix the domain patterns before saving.",
};

function ProblemAlert(props: {
  readonly problem: SecretEditorProblem | null;
  readonly messageId: string;
  readonly onReplaceInstead: (existing: ExistingSecretLookupEntry) => void;
}): ReactNode {
  const { problem } = props;
  if (problem === null) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-xs text-destructive"
      data-testid="secret-editor-problem"
    >
      <span id={props.messageId}>{problem.message}</span>
      {problem.kind === "duplicate" ? (
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={() => props.onReplaceInstead(problem.existing)}
          data-testid="secret-editor-replace-instead"
        >
          Replace its value
        </Button>
      ) : null}
    </div>
  );
}

function NameValueFields({
  nameRef,
  valueRef,
  ...props
}: {
  readonly replacing: boolean;
  readonly name: string;
  readonly draft: SecretValueDraft;
  readonly disabled: boolean;
  readonly invalidField: "name" | "value" | null;
  readonly baseId: string;
  readonly nameRef: RefObject<HTMLInputElement | null>;
  readonly valueRef: RefObject<HTMLInputElement | null>;
  readonly onNameChange: (next: string) => void;
  readonly onValueChange: (next: string) => void;
  readonly onNamePaste: (event: ClipboardEvent<HTMLInputElement>) => void;
}): ReactNode {
  const problemId = `${props.baseId}-problem`;
  const nameInvalid = props.invalidField === "name";
  return (
    <>
      <h2 className="sr-only">
        {props.replacing ? "Replace value" : "Add secret"}
      </h2>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${props.baseId}-name`}>Secret name</Label>
          <Input
            id={`${props.baseId}-name`}
            ref={nameRef}
            font="mono"
            type="text"
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            placeholder="e.g. WEATHER_TOKEN"
            value={props.name}
            readOnly={props.replacing}
            disabled={props.disabled}
            aria-invalid={nameInvalid ? true : undefined}
            aria-describedby={nameInvalid ? problemId : undefined}
            onChange={(event) => props.onNameChange(event.currentTarget.value)}
            onPaste={props.onNamePaste}
            data-testid="secret-editor-name"
          />
        </div>
        <SecretValueField
          ref={valueRef}
          id={`${props.baseId}-value`}
          className="flex flex-col gap-1.5"
          draft={props.draft}
          disabled={props.disabled}
          invalid={props.invalidField === "value"}
          describedBy={problemId}
          panelFocus={false}
          onChange={props.onValueChange}
        />
      </div>
    </>
  );
}

function submitLabel(replacing: boolean, anyway: boolean): string {
  if (!replacing) return "Save secret";
  return anyway ? SECRET_REPLACE_ANYWAY_LABEL : "Save";
}

function EditorButtons(props: {
  readonly replacing: boolean;
  readonly anyway: boolean;
  readonly onSave: () => void;
  readonly emptyPageClear: boolean;
  readonly isPending: boolean;
  readonly canSubmit: boolean;
  /** Null when there is nothing to dismiss: no Cancel or Clear is drawn. */
  readonly onDismiss: (() => void) | null;
}): ReactNode {
  return (
    <div className="ml-auto flex items-center gap-2">
      {props.onDismiss === null ? null : (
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
      )}
      <SecretsFormSubmit
        type={props.anyway ? "button" : "submit"}
        variant="default"
        pending={props.isPending}
        ready={props.canSubmit}
        onClick={props.anyway ? props.onSave : undefined}
        onKeyDown={undefined}
        testId="secret-editor-submit"
      >
        {submitLabel(props.replacing, props.anyway)}
      </SecretsFormSubmit>
    </div>
  );
}

/**
 * Below the fields. Closed, Limit domains and the buttons share one line.
 * Open, its section opens below it and the buttons move under the section.
 * Every slot keeps its place either way, so the toggle is never remounted
 * and keeps the focus it was clicked with.
 */
function EditorFooter(props: {
  readonly limitsOpen: boolean;
  /** Null while replacing. */
  readonly toggle: ReactNode;
  readonly limits: ReactNode;
  readonly problem: ReactNode;
  readonly buttons: ReactNode;
}): ReactNode {
  const open = props.limitsOpen;
  return (
    <>
      {open ? null : props.problem}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        {props.toggle}
        {open ? null : props.buttons}
      </div>
      {open ? props.limits : null}
      {open ? props.problem : null}
      {open ? props.buttons : null}
    </>
  );
}

function canSubmitEditor(
  name: string,
  value: string,
  isPending: boolean,
): boolean {
  return !isPending && name.length > 0 && value.length > 0;
}

/** The form's own problem first, then blocked patterns, then the page's. */
function shownProblem(
  local: SecretEditorProblem | null,
  patternsBlocked: boolean,
  external: SecretEditorProblem | null,
): SecretEditorProblem | null {
  return local ?? (patternsBlocked ? PATTERNS_PROBLEM : null) ?? external;
}

/** Nothing typed, no domain pattern row and no problem shown. */
function isUntouchedEditor(
  name: string,
  value: string,
  patternRows: number,
  problem: SecretEditorProblem | null,
): boolean {
  return (
    name.length === 0 &&
    value.length === 0 &&
    patternRows === 0 &&
    problem === null
  );
}

/** Who gets the typed value: the replaced key's readers, or a new key's. */
function editorAudience(
  computers: SecretComputersView,
  mode: SecretInlineEditorProps["mode"],
): SecretAudience {
  return mode.kind === "replace"
    ? savedSecretAudience(computers, mode.secretId)
    : newSecretAudience(computers, true);
}

/**
 * Add secret as the list's first row: two fields, Limit domains, Cancel and
 * Save secret; a name the server answers is taken by an environment key can
 * switch it to that key's Replace. The value never leaves this form except
 * in the submit callback.
 */
export function SecretInlineEditor(props: SecretInlineEditorProps): ReactNode {
  const { mode, isPending } = props;
  const computers = useSecretComputersView();
  const replacing = mode.kind === "replace";
  const anyway = replacing && mode.anyway;
  const baseId = useId();
  const patterns = useDomainPatternRows([]);
  const modeName = mode.kind === "replace" ? mode.secretName : "";
  const [name, setName] = useState(modeName);
  const draft = useSecretValueDraft();
  const { value } = draft;
  const [localProblem, setLocalProblem] = useState<SecretEditorProblem | null>(
    null,
  );
  // Set by a save the drafted patterns blocked; it goes once they are whole.
  const [patternsBlocked, setPatternsBlocked] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const valueRef = useRef<HTMLInputElement | null>(null);

  // A name taken on Add switches to Replace and keeps the typed value.
  const modeIdentity = replacing ? `replace:${mode.secretId}` : "add";
  const [appliedMode, setAppliedMode] = useState(modeIdentity);
  if (appliedMode !== modeIdentity) {
    setAppliedMode(modeIdentity);
    setName(modeName);
    draft.setRevealed(false);
    setLocalProblem(null);
    if (!(appliedMode === "add" && replacing)) draft.setValue("");
  }

  // Replace is only ever chosen here; Add takes focus only when the person
  // opened it, never when an emptied list did.
  const { focusOnOpen } = props;
  useEffect(() => {
    if (!replacing && !focusOnOpen) return;
    (replacing ? valueRef : nameRef).current?.focus({ preventScroll: true });
  }, [modeIdentity, replacing, focusOnOpen]);

  if (patternsBlocked && !patterns.incomplete) setPatternsBlocked(false);
  const activeProblem = shownProblem(
    localProblem,
    patternsBlocked,
    props.externalProblem,
  );
  const emptyPageClear = props.pageEmptyList && !replacing;
  // An untouched Add on an empty page has nothing to clear: no Clear is
  // drawn, and Escape is left to whatever is behind the form.
  const pristine =
    emptyPageClear &&
    isUntouchedEditor(name, value, patterns.rows.length, activeProblem);
  const trimmedName = name.trim();

  const clearProblems = (): void => {
    if (localProblem !== null) setLocalProblem(null);
    if (patternsBlocked) setPatternsBlocked(false);
    if (props.externalProblem !== null) props.onClearExternalProblem();
  };

  const dismiss = (): void => {
    draft.clear();
    if (!emptyPageClear) {
      props.onCancel();
      return;
    }
    setName("");
    patterns.reset([]);
    clearProblems();
    // Clear goes once the form is empty again; the keyboard stays in it.
    nameRef.current?.focus({ preventScroll: true });
  };

  useEscapeDismiss(formRef, isPending || pristine ? null : dismiss);
  useHeldEnterIgnored(formRef);

  const onNamePaste = (event: ClipboardEvent<HTMLInputElement>): void => {
    if (replacing || isPending) return;
    const outcome = parseSecretNamePaste(
      event.clipboardData.getData("text/plain"),
    );
    if (outcome.kind === "plain") return;
    event.preventDefault();
    if (outcome.kind === "error") {
      setLocalProblem({
        kind: "validation",
        field: "name",
        message: outcome.message,
      });
      return;
    }
    clearProblems();
    draft.setRevealed(false);
    setName(outcome.name);
    draft.setValue(outcome.value);
    valueRef.current?.focus({ preventScroll: true });
  };

  const save = (): void => {
    if (isPending) return;
    if (mode.kind === "replace") {
      const problem = replaceProblem(value);
      if (problem !== null) {
        setLocalProblem(problem);
        valueRef.current?.focus({ preventScroll: true });
        return;
      }
      setLocalProblem(null);
      props.onReplaceValue({
        secretId: mode.secretId,
        expectedVersionId: mode.expectedVersionId,
        value,
      });
      return;
    }
    const problem = addProblem(trimmedName, value);
    if (problem !== null) {
      setLocalProblem(problem);
      (problemField(problem) === "value" ? valueRef : nameRef).current?.focus({
        preventScroll: true,
      });
      return;
    }
    setLocalProblem(null);
    if (patterns.incomplete) {
      setPatternsBlocked(true);
      return;
    }
    props.onCreateValue({
      name: trimmedName,
      value,
      valueId: draft.id,
      destinationPatterns: patterns.evaluated.canonicalPatterns,
    });
  };

  return (
    <form
      autoComplete="off"
      aria-label="Secret editor"
      noValidate
      ref={formRef}
      onSubmit={(event) => {
        event.preventDefault();
        if (!anyway) save();
      }}
      className="col-span-full flex flex-col gap-3 py-4 pr-2 outline-none"
      {...pendingFocusProps(isPending)}
      data-testid="secret-inline-editor"
    >
      <NameValueFields
        replacing={replacing}
        name={name}
        draft={draft}
        disabled={isPending}
        invalidField={problemField(activeProblem)}
        baseId={baseId}
        nameRef={nameRef}
        valueRef={valueRef}
        onNameChange={(next) => {
          clearProblems();
          setName(next);
        }}
        onValueChange={(next) => {
          clearProblems();
          draft.setValue(next);
        }}
        onNamePaste={onNamePaste}
      />
      <SecretComputersCustodyLine audience={editorAudience(computers, mode)} />
      <EditorFooter
        limitsOpen={!replacing && patterns.rows.length > 0}
        toggle={
          replacing ? null : (
            <SecretAddLimitDomainsToggle
              patterns={patterns}
              disabled={isPending}
            />
          )
        }
        limits={
          <SecretAddDomainLimits patterns={patterns} disabled={isPending} />
        }
        problem={
          <ProblemAlert
            problem={activeProblem}
            messageId={`${baseId}-problem`}
            onReplaceInstead={(existing) => {
              clearProblems();
              draft.setRevealed(false);
              props.onSwitchToReplace(existing);
            }}
          />
        }
        buttons={
          <EditorButtons
            replacing={replacing}
            anyway={anyway}
            onSave={save}
            emptyPageClear={emptyPageClear}
            isPending={isPending}
            canSubmit={canSubmitEditor(trimmedName, value, isPending)}
            onDismiss={pristine ? null : dismiss}
          />
        }
      />
    </form>
  );
}
