import type { ReactNode } from "react";
import { useSandboxVerb } from "@/hooks/sandboxes/use-sandbox-verb-mutation";

/**
 * Another surface's Stop of the same sandbox, through the real verb hook and
 * the shared cache. Its name says when that Stop has failed.
 */
export function StopElsewhere(props: {
  readonly sandboxId: string;
}): ReactNode {
  const verb = useSandboxVerb(props.sandboxId);
  return (
    <button type="button" onClick={() => verb.mutate("stop")}>
      {verb.isError ? "Stop elsewhere failed" : "Stop elsewhere"}
    </button>
  );
}
