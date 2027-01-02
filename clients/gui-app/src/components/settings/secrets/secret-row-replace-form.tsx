import { useId, useRef, type ReactNode } from "react";
import { SecretsFormSubmit } from "@/components/settings/secrets/secrets-list-layout";
import { pendingFocusProps } from "@/components/settings/secrets/use-secrets-focus-keeper";
import { SecretValueField } from "@/components/settings/secrets/secret-value-field";
import {
  useEscapeDismiss,
  useHeldEnterIgnored,
  useSecretValueDraft,
} from "@/components/settings/secrets/use-secret-value-draft";
import { Button } from "@/components/ui/button";
import { SecretComputersCustodyLine } from "@/components/settings/secrets/secret-computers-lines";
import {
  SECRET_REPLACE_ANYWAY_LABEL,
  type SecretAudience,
} from "@/lib/sandboxes/secrets-page-copy";

/**
 * Replace value inside a key's own row: one Value field with its show-value
 * eye, Cancel and Save. The typed value lives in this form only and leaves it
 * in `onReplace`; Escape cancels. Locked, only Cancel works.
 */
export function SecretRowReplaceForm(props: {
  readonly secretName: string;
  /** The version Replace compares against; null while it is not known. */
  readonly expectedVersionId: string | null;
  /** Only activating Replace anyway can confirm a stale answer's target. */
  readonly anyway: boolean;
  readonly isPending: boolean;
  /** Locked through every write on the row, this one included. */
  readonly locked: boolean;
  readonly problem: string | null;
  readonly audience:
    | SecretAudience
    | { readonly environmentChoices: ReactNode };
  readonly onClearProblem: () => void;
  readonly onReplace: (value: string, expectedVersionId: string) => void;
  readonly onCancel: () => void;
}): ReactNode {
  const baseId = useId();
  const inputId = `${baseId}-value`;
  const problemId = `${baseId}-problem`;
  const draft = useSecretValueDraft();
  const formRef = useRef<HTMLFormElement | null>(null);
  useEscapeDismiss(formRef, props.isPending ? null : props.onCancel);
  useHeldEnterIgnored(formRef);

  const { expectedVersionId } = props;
  const canSave =
    !props.locked && draft.value.length > 0 && expectedVersionId !== null;
  const save = (): void => {
    if (canSave) props.onReplace(draft.value, expectedVersionId);
  };

  return (
    <form
      ref={formRef}
      autoComplete="off"
      noValidate
      aria-label={`Replace value of ${props.secretName}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (!props.anyway) save();
      }}
      className="flex flex-wrap items-end justify-between gap-3 pt-0.5 outline-none"
      {...pendingFocusProps(props.isPending)}
      data-testid="secret-row-replace-form"
    >
      {typeof props.audience === "object" && props.audience.environmentChoices}
      <SecretValueField
        placeholder={
          typeof props.audience === "object" ? "Paste the new value" : undefined
        }
        ref={undefined}
        id={inputId}
        className="flex min-w-0 flex-1 basis-1/2 flex-col gap-1.5 sm:max-w-120"
        draft={draft}
        disabled={props.locked}
        invalid={props.problem !== null}
        describedBy={props.problem === null ? undefined : problemId}
        panelFocus={!props.locked}
        onChange={(next) => {
          if (props.problem !== null) props.onClearProblem();
          draft.setValue(next);
        }}
      />
      <div className="ml-auto flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.isPending}
          onClick={props.onCancel}
          data-row-panel-focus={props.locked ? "" : undefined}
          data-testid="secret-editor-cancel"
        >
          Cancel
        </Button>
        <SecretsFormSubmit
          type={props.anyway ? "button" : "submit"}
          variant="default"
          pending={props.isPending}
          ready={canSave}
          onClick={props.anyway ? save : undefined}
          onKeyDown={undefined}
          testId="secret-editor-submit"
        >
          {props.anyway ? SECRET_REPLACE_ANYWAY_LABEL : "Save"}
        </SecretsFormSubmit>
      </div>
      {typeof props.audience === "string" && (
        <SecretComputersCustodyLine audience={props.audience} />
      )}
      {props.problem === null ? null : (
        <p
          id={problemId}
          role="alert"
          className="basis-full text-ui-xs text-destructive"
          data-testid="secret-editor-problem"
        >
          {props.problem}
        </p>
      )}
    </form>
  );
}
