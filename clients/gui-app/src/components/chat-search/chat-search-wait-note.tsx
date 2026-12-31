import { useEffect, useState, type ReactNode } from "react";

const STILL_AFTER_MS = 3_000;
const HINT_AFTER_MS = 10_000;

/**
 * Words beside a search's dots, once the wait is long enough to wonder about.
 * It counts from its own mount: key it by the request.
 */
export function ChatSearchWaitNote(props: {
  /** The host keeps failing the request, which is still being sent again. */
  readonly failing: boolean;
  /** What it says until then, or null for nothing beside the dots. */
  readonly brief: string | null;
}): ReactNode {
  const [waited, setWaited] = useState<"briefly" | "a while" | "long">(
    "briefly",
  );
  useEffect(() => {
    const still = window.setTimeout(() => setWaited("a while"), STILL_AFTER_MS);
    const hint = window.setTimeout(() => setWaited("long"), HINT_AFTER_MS);
    return () => {
      window.clearTimeout(still);
      window.clearTimeout(hint);
    };
  }, []);
  const text =
    waited === "briefly"
      ? props.brief
      : waitText(props.failing, waited === "long");
  if (text === null) return null;
  return (
    <span role="status" className="text-ui-xs text-muted-foreground">
      {text}
    </span>
  );
}

function waitText(failing: boolean, long: boolean): string {
  if (failing) return "Search isn't answering yet. Still trying…";
  return long
    ? "Still searching… Adding another word makes it faster."
    : "Still searching…";
}
