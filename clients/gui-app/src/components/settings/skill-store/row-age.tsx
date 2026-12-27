import type { ReactNode } from "react";
import { useCompactRelativeTime } from "@/lib/relative-time";

/** Apart from its row, so that each minute draws only the ages again. */
export function RowAge(props: { readonly at: number }): ReactNode {
  return useCompactRelativeTime(props.at);
}
