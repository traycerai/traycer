import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from "react";
import { SecretsFormSubmit } from "@/components/settings/secrets/secrets-list-layout";
import { Button } from "@/components/ui/button";
import {
  DomainPatternAddButton,
  DomainPatternFields,
} from "@/components/settings/secrets/secret-inline-access-editor-environment-fields";
import {
  useDomainPatternRows,
  type DomainPatternRow,
} from "@/components/settings/secrets/secret-inline-editor-environment-draft";
import { sameSecretDomainPatternSet } from "@/lib/sandboxes/secret-domain-patterns";

/** A key with no limit opens with one empty row to type into. */
function draftValuesOf(savedPatterns: readonly string[]): readonly string[] {
  return savedPatterns.length === 0 ? [""] : savedPatterns;
}

/** The limits a draft started from, and their revision, which a save sends. */
interface DraftSeed {
  readonly revision: number;
  readonly patterns: readonly string[];
  readonly values: readonly string[];
}

function seedOf(patterns: readonly string[], revision: number): DraftSeed {
  return { revision, patterns, values: draftValuesOf(patterns) };
}

function untouched(
  rows: readonly DomainPatternRow[],
  seed: DraftSeed,
): boolean {
  return (
    rows.length === seed.values.length &&
    rows.every((row, index) => row.value === seed.values[index])
  );
}

/**
 * Domain limits for one environment key, inside its own row: the same limits
 * for every sandbox. Add pattern on the left, Cancel and Save changes on the
 * right; Escape cancels. An untouched draft follows each read of the key's
 * limits; once edited it keeps the revision it started from, so a save made
 * after someone else's change is refused and the row asks for review.
 * Focus starts on the first pattern, or on Cancel while the fields wait.
 */
export function SecretInlineAccessEditor(props: {
  readonly secretName: string;
  readonly savedPatterns: readonly string[];
  readonly savedRevision: number;
  readonly isLoadingAccess: boolean;
  readonly isSaving: boolean;
  /** The viewer can no longer change the list: only Cancel works. */
  readonly locked: boolean;
  readonly errorText: string | null;
  readonly onSave: (
    destinationPatterns: readonly string[],
    accessRevision: number,
  ) => void;
  readonly onCancel: () => void;
}): ReactNode {
  const [seed, setSeed] = useState(() =>
    seedOf(props.savedPatterns, props.savedRevision),
  );
  const patterns = useDomainPatternRows(seed.values);
  if (props.savedRevision !== seed.revision && untouched(patterns.rows, seed)) {
    const next = seedOf(props.savedPatterns, props.savedRevision);
    setSeed(next);
    patterns.reset(next.values);
  }

  const formRef = useRef<HTMLFormElement | null>(null);
  const onFormEscape = useEffectEvent((event: KeyboardEvent): void => {
    if (event.key !== "Escape" || props.isSaving) return;
    event.preventDefault();
    event.stopPropagation();
    props.onCancel();
  });
  useEffect(() => {
    const form = formRef.current;
    if (form === null) return;
    form.addEventListener("keydown", onFormEscape);
    return () => form.removeEventListener("keydown", onFormEscape);
  }, []);

  // Locked through every write on the row, this one included.
  const disabled = props.isLoadingAccess || props.locked;
  const drafted = patterns.evaluated.canonicalPatterns;
  const canSave =
    !disabled &&
    !patterns.incomplete &&
    !sameSecretDomainPatternSet(seed.patterns, drafted);

  useEffect(() => {
    formRef.current
      ?.querySelector<HTMLElement>("[data-row-panel-focus]")
      ?.focus({ preventScroll: true });
  }, []);

  const submit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (canSave) props.onSave(drafted, seed.revision);
  };

  return (
    <form
      autoComplete="off"
      noValidate
      ref={formRef}
      onSubmit={submit}
      aria-label={`Domain limits of ${props.secretName}`}
      className="flex flex-col gap-3 pt-0.5"
      data-testid="secret-access-editor"
    >
      <DomainPatternFields
        draft={patterns}
        disabled={disabled}
        markFirstForFocus={!disabled}
      />
      {props.errorText === null ? null : (
        <p
          role="alert"
          className="text-ui-xs text-destructive"
          data-testid="secret-access-error"
        >
          {props.errorText}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <DomainPatternAddButton draft={patterns} disabled={disabled} />
        <div className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={props.isSaving}
            onClick={props.onCancel}
            data-row-panel-focus={disabled ? "" : undefined}
            data-testid="secret-access-cancel"
          >
            Cancel
          </Button>
          <SecretsFormSubmit
            type="submit"
            variant="default"
            pending={props.isSaving}
            ready={canSave}
            onClick={undefined}
            onKeyDown={undefined}
            testId="secret-access-save"
          >
            Save changes
          </SecretsFormSubmit>
        </div>
      </div>
    </form>
  );
}
