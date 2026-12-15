import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from "react";
import { Plus, Trash2 } from "lucide-react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { EnvironmentSandboxOption } from "@/hooks/environment/team/use-secret-scoped-access";
import {
  MAX_SECRET_DOMAIN_PATTERNS,
  evaluateSecretDomainPatterns,
  sameSecretDomainPatternSet,
  toggleSecretDomainPatternSubdomains,
  type SecretDomainPatternValidation,
} from "@/lib/sandboxes/secret-domain-patterns";
import {
  EnvironmentAccessPolicyFields,
  EnvironmentAccessWidenPanel,
} from "@/components/settings/secrets/secret-inline-access-editor-environment-fields";
import {
  appendDraftPatternRow,
  draftPatternRowsFromSaved,
  environmentWidenPending,
  resolveEnvironmentAccessContext,
  saveHostIdForAccessDraft,
  type DraftPatternRow,
  type DraftPatternRows,
} from "@/components/settings/secrets/secret-inline-access-editor-environment.model";
import { cn } from "@/lib/utils";
import type { SecretInlineAccessEditorProps } from "@/components/settings/secrets/secret-inline-access-editor-props";

const FIRST_PATTERN_ROW_ID = 1;

function DomainPatternRowItem(props: {
  readonly row: DraftPatternRow;
  readonly validation: SecretDomainPatternValidation;
  readonly baseId: string;
  readonly canRemove: boolean;
  readonly disabled: boolean;
  readonly shouldFocus: boolean;
  readonly onChangeValue: (id: number, value: string) => void;
  readonly onToggleSubdomains: (id: number, checked: boolean) => void;
  readonly onRemove: (id: number) => void;
}): ReactNode {
  const { row, validation, baseId } = props;
  const inputId = `${baseId}-pattern-${row.id}`;
  const checkboxId = `${baseId}-subdomains-${row.id}`;
  const previewId = `${baseId}-coverage-${row.id}`;
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (props.shouldFocus) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [props.shouldFocus]);

  const isInvalid = validation.kind === "invalid";

  return (
    <div
      className="flex flex-col gap-1 border-b border-border/40 pb-2.5 last:border-b-0 last:pb-0"
      data-testid="secret-access-pattern-row"
    >
      <Label htmlFor={inputId} size="xs">
        Domain pattern
      </Label>
      <div className="flex items-center gap-1.5">
        <Input
          id={inputId}
          ref={inputRef}
          font="mono"
          type="text"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="e.g. *.example.com"
          value={row.value}
          disabled={props.disabled}
          aria-invalid={isInvalid ? true : undefined}
          aria-describedby={previewId}
          onChange={(event) =>
            props.onChangeValue(row.id, event.currentTarget.value)
          }
          data-testid="secret-access-pattern-input"
        />
        {props.canRemove ? (
          <Button
            type="button"
            variant="muted-destructive"
            size="icon-sm-touch"
            disabled={props.disabled}
            aria-label="Remove pattern"
            onClick={() => props.onRemove(row.id)}
            data-testid="secret-access-pattern-remove"
          >
            <Trash2 className="size-4" aria-hidden />
          </Button>
        ) : null}
      </div>
      <div className="flex items-center gap-2 pt-1">
        <Checkbox
          id={checkboxId}
          checked={validation.includeSubdomains}
          disabled={props.disabled || !validation.canToggleSubdomains}
          aria-describedby={previewId}
          onCheckedChange={(checked) =>
            props.onToggleSubdomains(row.id, checked === true)
          }
          data-testid="secret-access-include-subdomains"
        />
        <Label htmlFor={checkboxId} variant="option" size="xs">
          Include subdomains
        </Label>
      </div>
      <p
        id={previewId}
        aria-live="polite"
        className={cn(
          "min-h-4 text-ui-xs",
          isInvalid ? "text-destructive" : "text-muted-foreground",
        )}
        data-testid="secret-access-pattern-preview"
      >
        {validation.previewText}
      </p>
    </div>
  );
}

function SecretAccessDraftPatternList(props: {
  readonly rows: readonly DraftPatternRow[];
  readonly evaluatedRows: readonly SecretDomainPatternValidation[];
  readonly savedPatternCount: number;
  readonly baseId: string;
  readonly disabled: boolean;
  readonly focusRowId: number | null;
  readonly environmentDomainLimits: boolean;
  readonly widenPending: boolean;
  readonly onChangeValue: (id: number, value: string) => void;
  readonly onToggleSubdomains: (id: number, checked: boolean) => void;
  readonly onRemove: (id: number) => void;
}): ReactNode {
  return (
    <>
      {props.rows.map((row, index) => {
        const validation = props.evaluatedRows[index];
        const canRemove = !(
          props.rows.length === 1 && props.savedPatternCount === 0
        );
        return (
          <DomainPatternRowItem
            key={row.id}
            row={row}
            validation={validation}
            baseId={props.baseId}
            canRemove={canRemove}
            disabled={props.disabled}
            shouldFocus={props.focusRowId === row.id}
            onChangeValue={props.onChangeValue}
            onToggleSubdomains={props.onToggleSubdomains}
            onRemove={props.onRemove}
          />
        );
      })}
      {props.rows.length === 0 && !props.widenPending ? (
        <p
          className="pt-1 text-ui-xs text-muted-foreground"
          data-testid="secret-access-empty-patterns"
        >
          {props.environmentDomainLimits
            ? "Add a domain pattern to narrow where this key can be used."
            : "No patterns left. Saving removes sandbox access."}
        </p>
      ) : null}
    </>
  );
}

function SandboxField(props: {
  readonly selectId: string;
  readonly boundHostId: string | null;
  readonly boundSandboxLabel: string | null;
  readonly selectedHostId: string;
  readonly sandboxes: readonly EnvironmentSandboxOption[];
  readonly disabled: boolean;
  readonly onSelectHostId: (hostId: string) => void;
}): ReactNode {
  if (props.boundHostId !== null) {
    return (
      <div className="flex flex-col gap-1">
        <span className="text-ui-xs font-medium text-muted-foreground">
          Sandbox
        </span>
        <span
          className="py-1 text-ui-sm font-medium text-foreground"
          data-testid="secret-access-bound-sandbox"
        >
          {props.boundSandboxLabel ?? props.boundHostId}
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={props.selectId} size="xs">
        Sandbox
      </Label>
      <Select
        value={props.selectedHostId}
        onValueChange={props.onSelectHostId}
        disabled={props.disabled}
      >
        <SelectTrigger
          id={props.selectId}
          className="w-full"
          data-testid="secret-access-sandbox-select"
        >
          <SelectValue placeholder="Choose a sandbox" />
        </SelectTrigger>
        <SelectContent>
          {props.sandboxes.map((sandbox) => (
            <SelectItem key={sandbox.hostId} value={sandbox.hostId}>
              {sandbox.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {props.sandboxes.length === 0 ? (
        <p className="text-ui-xs text-muted-foreground">
          Create a sandbox in this environment first to grant access.
        </p>
      ) : null}
    </div>
  );
}

function canSaveDraftedAccess(input: {
  readonly isLoadingAccess: boolean;
  readonly isSaving: boolean;
  readonly hasErrors: boolean;
  readonly hasEmptyRows: boolean;
  readonly canonicalPatterns: readonly string[];
  readonly savedPatterns: readonly string[];
  readonly effectiveHostId: string | null;
  readonly boundHostId: string | null;
  readonly environmentDomainLimits: boolean;
}): boolean {
  if (input.isLoadingAccess || input.isSaving) return false;
  if (input.hasErrors || input.hasEmptyRows) return false;
  if (input.environmentDomainLimits) {
    if (input.canonicalPatterns.length === 0) {
      return false;
    }
    return !sameSecretDomainPatternSet(
      input.savedPatterns,
      input.canonicalPatterns,
    );
  }
  if (input.canonicalPatterns.length === 0) {
    return input.savedPatterns.length > 0;
  }
  if (input.effectiveHostId === null || input.effectiveHostId.length === 0) {
    return false;
  }
  const patternsUnchanged = sameSecretDomainPatternSet(
    input.savedPatterns,
    input.canonicalPatterns,
  );
  const hostUnchanged = input.effectiveHostId === input.boundHostId;
  return !(patternsUnchanged && hostUnchanged);
}

export function SecretInlineAccessEditorEditable(
  props: SecretInlineAccessEditorProps & { readonly headingId: string },
): ReactNode {
  const baseId = useId();
  const selectId = `${baseId}-sandbox`;

  const [selectedHostId, setSelectedHostId] = useState(props.boundHostId ?? "");
  const [draft, setDraft] = useState<DraftPatternRows>(() =>
    draftPatternRowsFromSaved(props.savedPatterns, FIRST_PATTERN_ROW_ID),
  );
  const rows = draft.rows;
  const [focusRowId, setFocusRowId] = useState<number | null>(() =>
    props.boundHostId !== null ? FIRST_PATTERN_ROW_ID : null,
  );
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

  const attachForm = useCallback((node: HTMLFormElement | null) => {
    formRef.current = node;
  }, []);

  const onFormEscape = useEffectEvent(
    (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape" || props.isSaving) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    },
  );

  useEffect(() => {
    const form = formRef.current;
    if (form === null) {
      return undefined;
    }
    form.addEventListener("keydown", onFormEscape);
    return () => form.removeEventListener("keydown", onFormEscape);
  }, []);

  const serverSignature = JSON.stringify([
    props.boundHostId,
    props.savedPatterns,
  ]);
  const [trackedSignature, setTrackedSignature] = useState(serverSignature);
  if (trackedSignature !== serverSignature) {
    setTrackedSignature(serverSignature);
    setSelectedHostId(props.boundHostId ?? "");
    setDraft((current) =>
      draftPatternRowsFromSaved(props.savedPatterns, current.nextId),
    );
  }

  const evaluated = evaluateSecretDomainPatterns(rows.map((row) => row.value));
  const effectiveHostId =
    props.boundHostId ?? (selectedHostId.length > 0 ? selectedHostId : null);

  const environment = resolveEnvironmentAccessContext({
    configurationName: props.configurationName,
    networkPolicy: props.networkPolicy,
    capabilitiesLoaded: props.capabilitiesLoaded,
    isLoadingAccess: props.isLoadingAccess,
  });

  const widenPending = environmentWidenPending({
    environmentDomainLimits: props.environmentDomainLimits,
    savedPatterns: props.savedPatterns,
    canonicalPatterns: evaluated.canonicalPatterns,
    hasErrors: evaluated.hasErrors,
  });
  const canSave = canSaveDraftedAccess({
    isLoadingAccess: props.isLoadingAccess,
    isSaving: props.isSaving,
    hasErrors: evaluated.hasErrors,
    hasEmptyRows: evaluated.hasEmptyRows,
    canonicalPatterns: evaluated.canonicalPatterns,
    savedPatterns: props.savedPatterns,
    effectiveHostId,
    boundHostId: props.boundHostId,
    environmentDomainLimits: props.environmentDomainLimits,
  });

  const addPattern = (): void => {
    if (rows.length >= MAX_SECRET_DOMAIN_PATTERNS) return;
    setDraft(appendDraftPatternRow);
    setFocusRowId(draft.nextId);
  };

  const removePattern = (id: number): void => {
    setDraft((current) => ({
      ...current,
      rows: current.rows.filter((entry) => entry.id !== id),
    }));
    setFocusRowId(null);
    addButtonRef.current?.focus({ preventScroll: true });
  };

  const changePatternValue = (id: number, nextValue: string): void => {
    setDraft((current) => ({
      ...current,
      rows: current.rows.map((entry) =>
        entry.id === id ? { ...entry, value: nextValue } : entry,
      ),
    }));
  };

  const toggleSubdomains = (id: number, checked: boolean): void => {
    setDraft((current) => ({
      ...current,
      rows: current.rows.map((entry) =>
        entry.id === id
          ? {
              ...entry,
              value: toggleSecretDomainPatternSubdomains(entry.value, checked),
            }
          : entry,
      ),
    }));
  };

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!canSave) return;
    void props.onSaveAccess({
      hostId: saveHostIdForAccessDraft({
        environmentDomainLimits: props.environmentDomainLimits,
        canonicalPatterns: evaluated.canonicalPatterns,
        effectiveHostId,
      }),
      patterns: evaluated.canonicalPatterns,
    });
  };

  const confirmWiden = (): void => {
    if (props.isSaving || props.isLoadingAccess) return;
    void props.onSaveAccess({
      hostId: null,
      patterns: [],
    });
  };

  const disabled = props.isSaving || props.isLoadingAccess;

  return (
    <section aria-labelledby={props.headingId} className="pb-1">
      <h3 id={props.headingId} className="sr-only">
        Manage access to {props.secretName}
      </h3>
      <form
        ref={attachForm}
        autoComplete="off"
        noValidate
        onSubmit={handleSubmit}
        data-testid="secret-access-editor"
        className="flex flex-col gap-3.5"
      >
        {props.environmentDomainLimits ? (
          <EnvironmentAccessPolicyFields
            environment={environment}
            draftPatterns={evaluated.canonicalPatterns}
            isLoadingAccess={props.isLoadingAccess}
            disabled={disabled}
          />
        ) : null}
        <div
          className={cn(
            "grid grid-cols-1 items-start gap-3.5",
            !props.environmentDomainLimits && "md:grid-cols-12",
          )}
        >
          {!props.environmentDomainLimits ? (
            <div className="md:col-span-5">
              <SandboxField
                selectId={selectId}
                boundHostId={props.boundHostId}
                boundSandboxLabel={props.boundSandboxLabel}
                selectedHostId={selectedHostId}
                sandboxes={props.sandboxes}
                disabled={disabled}
                onSelectHostId={setSelectedHostId}
              />
            </div>
          ) : null}

          <div
            className={cn(
              "flex flex-col gap-2.5",
              !props.environmentDomainLimits && "md:col-span-7",
            )}
          >
            <SecretAccessDraftPatternList
              rows={rows}
              evaluatedRows={evaluated.rows}
              savedPatternCount={props.savedPatterns.length}
              baseId={baseId}
              disabled={disabled}
              focusRowId={focusRowId}
              environmentDomainLimits={props.environmentDomainLimits}
              widenPending={widenPending}
              onChangeValue={changePatternValue}
              onToggleSubdomains={toggleSubdomains}
              onRemove={removePattern}
            />
          </div>
        </div>

        {widenPending ? (
          <EnvironmentAccessWidenPanel
            configurationName={props.configurationName}
            disabled={disabled}
            onConfirm={confirmWiden}
          />
        ) : null}

        {props.errorText !== null ? (
          <p
            role="alert"
            className="text-ui-xs text-destructive"
            data-testid="secret-access-error"
          >
            {props.errorText}
          </p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          {rows.length < MAX_SECRET_DOMAIN_PATTERNS ? (
            <Button
              ref={addButtonRef}
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={addPattern}
              data-testid="secret-access-add-pattern"
            >
              <Plus className="size-3.5" aria-hidden />
              Add pattern
            </Button>
          ) : (
            <span />
          )}

          <div className="ml-auto flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={props.isSaving}
              onClick={props.onCancel}
              data-testid="secret-access-cancel"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              variant="default"
              size="sm"
              disabled={!canSave}
              data-testid="secret-access-save"
            >
              {props.environmentDomainLimits ? "Save limits" : "Save access"}
              {props.isSaving ? (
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
      </form>
    </section>
  );
}
