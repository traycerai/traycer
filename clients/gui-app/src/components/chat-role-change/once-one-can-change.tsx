import type { ReactNode } from "react";
import {
  canChangeAny,
  useSupportedChanges,
} from "@/lib/chat-role-change/supported-changes";

/** Shows `children` once a computer has said that it can change a worker. */
export function OnceOneCanChange(props: {
  readonly epicId: string;
  readonly hostIds: readonly string[];
  readonly children: ReactNode;
}): ReactNode {
  const { epicId, hostIds, children } = props;
  const [hostId, ...others] = hostIds;
  const supported = useSupportedChanges(epicId, hostId);
  if (supported !== null && canChangeAny(supported)) return children;
  return others.length === 0 ? null : (
    <OnceOneCanChange epicId={epicId} hostIds={others}>
      {children}
    </OnceOneCanChange>
  );
}
