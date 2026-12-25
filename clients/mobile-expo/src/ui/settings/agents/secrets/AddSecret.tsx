import { useEffect, useRef, useState } from "react";
import {
  StyleSheet,
  TextInput,
  View,
  type TextInputInstance,
} from "react-native";
import {
  newSecretAudience,
  savedSecretAudience,
  useSecretComputersView,
} from "@/components/settings/secrets/secret-computers";
import { useDomainPatternRows } from "@/components/settings/secrets/secret-inline-editor-environment-draft";
import { useSecretValueDraft } from "@/components/settings/secrets/use-secret-value-draft";
import type {
  ExistingSecretLookupEntry,
  SecretCreateSubmission,
  SecretEditorProblem,
  SecretInlineEditorMode,
  SecretReplaceSubmission,
} from "@/components/settings/secrets/secret-inline-editor";
import {
  SECRET_NAME_GRAMMAR_MESSAGE,
  SECRET_VALUE_REQUIRED_MESSAGE,
  isValidSecretVariableName,
  parseSecretNamePaste,
} from "@/lib/sandboxes/secret-value-editor-model";
import {
  SECRETS_INLINE_ADD_LABEL,
  SECRET_REPLACE_ANYWAY_LABEL,
} from "@/lib/sandboxes/secrets-page-copy";
import { useAppearance } from "../../../appearance";
import { Group, MainButton, Row, Toggle } from "../../controls";
import { Button } from "../render/ui/button";
import {
  DomainRows,
  FormSheet,
  Problem,
  ValueField,
  styles as fields,
  useCustody,
} from "./form";

const invalid = (
  field: "name" | "value" | null,
  message: string,
): SecretEditorProblem => ({ kind: "validation", field, message });

function problemOf(
  name: string | null,
  value: string,
): SecretEditorProblem | null {
  if (name !== null && !isValidSecretVariableName(name))
    return invalid("name", SECRET_NAME_GRAMMAR_MESSAGE);
  return value.length === 0
    ? invalid("value", SECRET_VALUE_REQUIRED_MESSAGE)
    : null;
}

const PATTERNS_PROBLEM = invalid(
  null,
  "Fix the domain patterns before saving.",
);

/**
 * Adds a secret, or replaces the value of the one whose name was already
 * taken. It is a sheet, and the page itself while nothing is saved yet. The
 * value leaves it only in the two submit callbacks.
 */
export function SecretInlineEditor(props: {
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
}) {
  const { colors } = useAppearance();
  const { mode, isPending } = props;
  const replacing = mode.kind === "replace";
  const anyway = mode.kind === "replace" && mode.anyway;
  // A list that fills or empties meanwhile never moves a draft being typed.
  const [inPage] = useState(props.pageEmptyList);
  const computers = useSecretComputersView();
  const custody = useCustody(
    mode.kind === "replace"
      ? savedSecretAudience(computers, mode.secretId)
      : newSecretAudience(computers, true),
  );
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
  const nameRef = useRef<TextInputInstance>(null);
  const valueRef = useRef<TextInputInstance>(null);

  // A name taken on Add switches to Replace and keeps the typed value.
  const modeIdentity =
    mode.kind === "replace" ? `replace:${mode.secretId}` : "add";
  const [appliedMode, setAppliedMode] = useState(modeIdentity);
  if (appliedMode !== modeIdentity) {
    setAppliedMode(modeIdentity);
    setName(modeName);
    draft.setRevealed(false);
    setLocalProblem(null);
    if (!(appliedMode === "add" && replacing)) draft.setValue("");
  }
  useEffect(() => {
    if (replacing) valueRef.current?.focus();
  }, [modeIdentity, replacing]);

  if (patternsBlocked && !patterns.incomplete) setPatternsBlocked(false);
  const problem =
    localProblem ??
    (patternsBlocked ? PATTERNS_PROBLEM : null) ??
    props.externalProblem;
  const clearProblems = (): void => {
    if (localProblem !== null) setLocalProblem(null);
    if (patternsBlocked) setPatternsBlocked(false);
    if (props.externalProblem !== null) props.onClearExternalProblem();
  };

  const clears = props.pageEmptyList && !replacing;
  const pristine =
    clears &&
    name.length === 0 &&
    value.length === 0 &&
    patterns.rows.length === 0 &&
    problem === null;
  const dismiss = (): void => {
    draft.clear();
    if (!clears) {
      props.onCancel();
      return;
    }
    setName("");
    patterns.reset([]);
    clearProblems();
  };

  const changeName = (next: string): void => {
    // A pasted `NAME=value` fills both fields. A typed "=" stays in the name.
    const outcome =
      Math.abs(next.length - name.length) === 1
        ? { kind: "plain" as const }
        : parseSecretNamePaste(next);
    if (outcome.kind === "error") {
      setLocalProblem(invalid("name", outcome.message));
      return;
    }
    clearProblems();
    if (outcome.kind === "plain") {
      setName(next);
      return;
    }
    draft.setRevealed(false);
    setName(outcome.name);
    draft.setValue(outcome.value);
    valueRef.current?.focus();
  };

  const trimmedName = name.trim();
  const save = (): void => {
    if (isPending) return;
    const found = problemOf(replacing ? null : trimmedName, value);
    setLocalProblem(found);
    if (found !== null) {
      const onValue = found.kind === "validation" && found.field === "value";
      (onValue ? valueRef : nameRef).current?.focus();
      return;
    }
    if (mode.kind === "replace") {
      props.onReplaceValue({
        secretId: mode.secretId,
        expectedVersionId: mode.expectedVersionId,
        value,
      });
      return;
    }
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

  const ready = !isPending && trimmedName.length > 0 && value.length > 0;
  const limited = patterns.rows.length > 0;
  const body = (
    <>
      <Group title="Secret name">
        <View style={fields.field}>
          <TextInput
            ref={nameRef}
            accessibilityLabel="Secret name"
            autoCapitalize="characters"
            autoComplete="off"
            autoCorrect={false}
            autoFocus={props.focusOnOpen && !replacing}
            editable={!isPending && !replacing}
            // One line of text; a field of one line would join pasted lines.
            multiline
            placeholder="e.g. WEATHER_TOKEN"
            placeholderTextColor={colors.muted}
            scrollEnabled={false}
            spellCheck={false}
            submitBehavior="submit"
            value={name}
            onChangeText={changeName}
            onSubmitEditing={() => valueRef.current?.focus()}
            style={[
              fields.input,
              fields.mono,
              styles.name,
              { color: replacing ? colors.muted : colors.text },
            ]}
          />
        </View>
      </Group>
      <ValueField
        ref={valueRef}
        draft={draft}
        disabled={isPending}
        autoFocus={false}
        footer={custody}
        onChange={(next) => {
          clearProblems();
          draft.setValue(next);
        }}
        onSubmit={() => {
          if (!anyway && ready) save();
        }}
      />
      {problem !== null && <Problem>{problem.message}</Problem>}
      {problem?.kind === "duplicate" && (
        <Group>
          <Row
            label="Replace its value"
            symbol="arrow.triangle.2.circlepath"
            chevron={false}
            onPress={() => {
              clearProblems();
              draft.setRevealed(false);
              props.onSwitchToReplace(problem.existing);
            }}
          />
        </Group>
      )}
      {!replacing && (
        <>
          <Group>
            <Toggle
              label="Limit domains"
              value={limited}
              disabled={isPending}
              onChange={(on) => {
                if (on) patterns.add();
                else patterns.reset([]);
              }}
            />
          </Group>
          {limited && (
            <DomainRows
              draft={patterns}
              disabled={isPending}
              firstRef={undefined}
            />
          )}
        </>
      )}
    </>
  );

  const label = !replacing
    ? "Save secret"
    : anyway
      ? SECRET_REPLACE_ANYWAY_LABEL
      : "Save";
  if (!inPage)
    return (
      <FormSheet
        title={replacing ? "Replace value" : SECRETS_INLINE_ADD_LABEL}
        subject={null}
        submit={{
          label: label === "Save secret" ? "Save" : label,
          ready,
          pending: isPending,
          press: save,
        }}
        onCancel={dismiss}
      >
        {body}
      </FormSheet>
    );
  return (
    <View style={styles.page}>
      {body}
      <MainButton
        label={label}
        busy={isPending}
        disabled={!ready}
        onPress={save}
      />
      {!pristine && !isPending && (
        <Button type="button" variant="ghost" onClick={dismiss}>
          {clears ? "Clear" : "Cancel"}
        </Button>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { gap: 20 },
  name: { minHeight: 0, paddingVertical: 14 },
});
