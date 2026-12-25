import { useState } from "react";
import { Pressable } from "react-native";
import { useAppearance } from "../../../appearance";
import { Field, Row, Symbol } from "../../controls";

/** A shell's flags as rows, each with its remove button, and a field for one more. */
export function FlagRows({
  args,
  disabled,
  onChange,
}: {
  args: readonly string[];
  disabled: boolean;
  onChange: (args: readonly string[]) => void;
}) {
  const { colors } = useAppearance();
  const [draft, setDraft] = useState("");
  function add() {
    const flag = draft.trim();
    setDraft("");
    if (flag.length > 0) onChange([...args, flag]);
  }
  return (
    <>
      {args.map((flag, index) => (
        <Row key={`${index}:${flag}`} label={flag} disabled={disabled}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove flag ${flag}`}
            disabled={disabled}
            hitSlop={12}
            onPress={() => onChange(args.filter((_, at) => at !== index))}
          >
            <Symbol name="minus.circle.fill" size={20} color={colors.error} />
          </Pressable>
        </Row>
      ))}
      <Field
        label="New shell flag"
        placeholder={args.length === 0 ? "No flags · add one" : "Add a flag"}
        value={draft}
        onChange={setDraft}
        disabled={disabled}
        onSubmit={add}
        onBlur={add}
      />
    </>
  );
}
