import { useId, useRef, type ReactNode, type SubmitEvent } from "react";
import { SecretsFormSubmit } from "@/components/settings/secrets/secrets-list-layout";
import { SecretValueField } from "@/components/settings/secrets/secret-value-field";
import {
  useEscapeDismiss,
  useSecretValueDraft,
} from "@/components/settings/secrets/use-secret-value-draft";
import { Button } from "@/components/ui/button";

/**
 * Replace value inside a key's own row: one Value field with its show-value
 * eye, Cancel and Save. The typed value lives in this form only and leaves it
 * in `onReplace`; Escape cancels. Locked, only Cancel works.
 */
export function SecretRowReplaceForm(props: {
  readonly secretName: string;
  /** The version Replace compares against; null while it is not known. */
  readonly expectedVersionId: string | null;
  readonly isPending: boolean;
  /** Locked through every write on the row, this one included. */
  readonly locked: boolean;
  readonly problem: string | null;
  readonly onClearProblem: () => void;
  readonly onReplace: (value: string, expectedVersionId: string) => void;
  readonly onCancel: () => void;
}): ReactNode {
  const inputId = `${useId()}-value`;
  const draft = useSecretValueDraft();
  const formRef = useRef<HTMLFormElement | null>(null);
  useEscapeDismiss(formRef, props.isPending ? null : props.onCancel);

  const { expectedVersionId } = props;
  const canSave =
    !props.locked && draft.value.length > 0 && expectedVersionId !== null;
  const submit = (event: SubmitEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (canSave) props.onReplace(draft.value, expectedVersionId);
  };

  return (
    <form
      ref={formRef}
      autoComplete="off"
      noValidate
      aria-label={`Replace value of ${props.secretName}`}
      onSubmit={submit}
      className="flex flex-wrap items-end justify-between gap-3 pt-0.5"
      data-testid="secret-row-replace-form"
    >
      <SecretValueField
        ref={undefined}
        id={inputId}
        className="flex min-w-0 flex-1 basis-1/2 flex-col gap-1.5 sm:max-w-120"
        draft={draft}
        disabled={props.locked}
        invalid={props.problem !== null}
        describedBy={undefined}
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
          type="submit"
          variant="default"
          pending={props.isPending}
          ready={canSave}
          onClick={undefined}
          onKeyDown={undefined}
          testId="secret-editor-submit"
        >
          Save
        </SecretsFormSubmit>
      </div>
      {props.problem === null ? null : (
        <p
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
