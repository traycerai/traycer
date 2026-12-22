import { usePersonalReviewEnvironment } from "@/hooks/sandboxes/use-personal-review-environment";
import { useState } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { matchesReviewedCreate } from "@/lib/sandboxes/personal-create-review";

interface Props {
  readonly owner: string;
  readonly row: SandboxSummary;
}
export function CheckCreateReference(props: Props) {
  const desktop = useWindowsBridge();
  return desktop ? <PersonalReference {...props} /> : null;
}
function PersonalReference({ owner, row }: Props) {
  const personal = usePersonalReviewEnvironment(owner);
  if (personal.id === null) return personal.status;
  if (personal.id !== row.environmentId) return null;
  return <ReceiptForm owner={owner} row={row} />;
}
function ReceiptForm({ owner, row }: Props) {
  const [value, setValue] = useState("");
  const [answer, setAnswer] = useState<{
    reference: string;
    matches: boolean;
  } | null>(null);

  return (
    <details>
      <summary>Check a request reference</summary>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const reference = value.trim();
          if (!reference) return;
          void matchesReviewedCreate(owner, reference, row).then(
            (matches) => setAnswer({ reference, matches }),
            () => setAnswer({ reference, matches: false }),
          );
        }}
      >
        <Input
          aria-label="Request reference"
          autoComplete="off"
          value={value}
          maxLength={36}
          onChange={(event) => {
            setAnswer(null);
            setValue(event.target.value);
          }}
        />
        <Button
          type="submit"
          variant="outline"
          size="sm"
          disabled={!value.trim()}
        >
          Check
        </Button>
        {answer?.reference === value.trim() ? (
          <span role="status">
            {answer.matches
              ? "Matches this sandbox on this computer."
              : "Couldn’t confirm a match on this computer."}
          </span>
        ) : null}
      </form>
    </details>
  );
}
