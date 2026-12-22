import { usePersonalReviewEnvironment } from "@/hooks/sandboxes/use-personal-review-environment";
import { useRef, useState } from "react";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { useWindowsBridge } from "@/providers/windows-bridge-context";
import { Input } from "@/components/ui/input";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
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
  const [answer, setAnswer] = useState<boolean | "checking" | null>(null);
  const active = useRef<object | null>(null);
  const checking = answer === "checking";

  return (
    <details>
      <summary>Check a request reference</summary>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const reference = value.trim();
          if (!reference || active.current !== null) return;
          const attempt = {};
          active.current = attempt;
          setAnswer("checking");
          const finish = (matches: boolean) => {
            if (active.current !== attempt) return;
            active.current = null;
            setAnswer(matches);
          };
          void matchesReviewedCreate(owner, reference, row).then(finish, () =>
            finish(false),
          );
        }}
      >
        <Input
          aria-label="Request reference"
          autoComplete="off"
          value={value}
          maxLength={36}
          onChange={(event) => {
            active.current = null;
            setAnswer(null);
            setValue(event.target.value);
          }}
        />
        <Button
          type="submit"
          variant="outline"
          size="sm"
          disabled={checking || !value.trim()}
        >
          {checking ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          Check
        </Button>
        {typeof answer === "boolean" ? (
          <span role="status">
            {answer
              ? "Matches this sandbox on this computer."
              : "Couldn’t confirm a match on this computer."}
          </span>
        ) : null}
      </form>
    </details>
  );
}
