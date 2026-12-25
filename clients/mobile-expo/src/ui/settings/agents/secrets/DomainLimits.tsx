import { useEffect, useRef, useState } from "react";
import type { TextInputInstance } from "react-native";
import {
  useDomainPatternRows,
  type DomainPatternRow,
} from "@/components/settings/secrets/secret-inline-editor-environment-draft";
import { sameSecretDomainPatternSet } from "@/lib/sandboxes/secret-domain-patterns";
import { DomainRows, FormSheet, Problem } from "./form";

/** The limits a draft started from, and their revision, which a save sends. */
interface DraftSeed {
  readonly revision: number;
  readonly patterns: readonly string[];
  readonly values: readonly string[];
}

/** A key with no limit opens with one empty row to type into. */
const seedOf = (patterns: readonly string[], revision: number): DraftSeed => ({
  revision,
  patterns,
  values: patterns.length === 0 ? [""] : patterns,
});

const untouched = (
  rows: readonly DomainPatternRow[],
  { values }: DraftSeed,
): boolean =>
  rows.length === values.length &&
  rows.every((row, index) => row.value === values[index]);

/**
 * An untouched draft follows each read of the key's limits. Once edited it
 * keeps the revision it started from, so a save made after someone else's
 * change is refused.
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
}) {
  const [seed, setSeed] = useState(() =>
    seedOf(props.savedPatterns, props.savedRevision),
  );
  const draft = useDomainPatternRows(seed.values);
  if (props.savedRevision !== seed.revision && untouched(draft.rows, seed)) {
    const next = seedOf(props.savedPatterns, props.savedRevision);
    setSeed(next);
    draft.reset(next.values);
  }
  const disabled = props.isLoadingAccess || props.locked;
  const drafted = draft.evaluated.canonicalPatterns;
  const ready =
    !disabled &&
    !draft.incomplete &&
    !sameSecretDomainPatternSet(seed.patterns, drafted);

  const first = useRef<TextInputInstance>(null);
  const empty = draft.rows.length === 1 && draft.rows[0]?.value === "";
  const offered = useRef(false);
  useEffect(() => {
    if (disabled || offered.current) return;
    offered.current = true;
    if (empty) first.current?.focus();
  }, [disabled, empty]);

  return (
    <FormSheet
      title="Domain limits"
      subject={props.secretName}
      submit={{
        label: "Save",
        ready,
        pending: props.isSaving,
        press: () => {
          if (ready) props.onSave(drafted, seed.revision);
        },
      }}
      onCancel={props.onCancel}
    >
      {props.errorText !== null && <Problem>{props.errorText}</Problem>}
      <DomainRows draft={draft} disabled={disabled} firstRef={first} />
    </FormSheet>
  );
}
