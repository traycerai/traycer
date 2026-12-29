import type { ReactNode } from "react";
import { incidentSpan } from "@/components/chat/incident-words";
import { useTimestampsShown } from "@/components/chat/use-timestamp-drawn";
import type { CourierFailure } from "@/components/courier/courier-failures";

/** " · 14:53 to 14:55": when the turns failed, while times are shown. */
export function FailureTime(props: {
  readonly failures: ReadonlyArray<CourierFailure>;
}): ReactNode {
  const shown = useTimestampsShown();
  if (!shown) return null;
  return (
    <span data-find-skip="" className="font-normal text-muted-foreground">
      {` · ${incidentSpan(props.failures.map(({ at }) => at))}`}
    </span>
  );
}
