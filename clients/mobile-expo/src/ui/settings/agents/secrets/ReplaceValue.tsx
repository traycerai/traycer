import { useSecretValueDraft } from "@/components/settings/secrets/use-secret-value-draft";
import {
  SECRET_REPLACE_ANYWAY_LABEL,
  type SecretAudience,
} from "@/lib/sandboxes/secrets-page-copy";
import { FormSheet, Problem, ValueField, useCustody } from "./form";

/** The typed value lives in this sheet and leaves it only in `onReplace`. */
export function SecretRowReplaceForm(props: {
  readonly secretName: string;
  /** The version Replace compares against; null while it is not known. */
  readonly expectedVersionId: string | null;
  /** Only pressing Replace anyway confirms the version a stale answer named. */
  readonly anyway: boolean;
  readonly isPending: boolean;
  /** Locked through every write on the row, this one included. */
  readonly locked: boolean;
  readonly problem: string | null;
  readonly audience: SecretAudience;
  readonly onClearProblem: () => void;
  readonly onReplace: (value: string, expectedVersionId: string) => void;
  readonly onCancel: () => void;
}) {
  const draft = useSecretValueDraft();
  const custody = useCustody(props.audience);
  const { expectedVersionId } = props;
  const ready =
    !props.locked && draft.value.length > 0 && expectedVersionId !== null;
  const save = (): void => {
    if (ready) props.onReplace(draft.value, expectedVersionId);
  };
  return (
    <FormSheet
      title="Replace value"
      subject={props.secretName}
      submit={{
        label: props.anyway ? SECRET_REPLACE_ANYWAY_LABEL : "Save",
        ready,
        pending: props.isPending,
        press: save,
      }}
      onCancel={props.onCancel}
    >
      <ValueField
        ref={undefined}
        draft={draft}
        disabled={props.locked}
        autoFocus
        footer={custody}
        onChange={(next) => {
          if (props.problem !== null) props.onClearProblem();
          draft.setValue(next);
        }}
        onSubmit={() => {
          if (!props.anyway) save();
        }}
      />
      {props.problem !== null && <Problem>{props.problem}</Problem>}
    </FormSheet>
  );
}
