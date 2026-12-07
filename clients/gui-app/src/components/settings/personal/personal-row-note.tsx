import type { ReactNode } from "react";
import type { PersonalRowNote } from "@/components/settings/personal/personal-page-context";
import { Button } from "@/components/ui/button";

/**
 * A row's note: "Pending", or "dev-box uses: error · Use everywhere"
 * where this host keeps its own value.
 */
export function PersonalRowNoteText(props: {
  readonly name: string;
  readonly note: PersonalRowNote;
  readonly disabled: boolean;
  readonly onUseEverywhere: (key: string, value: string) => void;
}): ReactNode {
  const { note } = props;
  if (note.kind === "pending") return "Pending";
  return (
    <span data-testid="env-row-own-value">
      {note.hostName} uses:{" "}
      <span className="font-mono break-all whitespace-pre-wrap">
        {note.value}
      </span>
      {" · "}
      <Button
        type="button"
        variant="link"
        size="inline-xs"
        disabled={props.disabled}
        onClick={() => props.onUseEverywhere(props.name, note.value)}
      >
        Use everywhere
      </Button>
    </span>
  );
}
