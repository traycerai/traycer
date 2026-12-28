import type { ReactNode } from "react";
import { OnceOneCanChange } from "@/components/chat-role-change/once-one-can-change";
import { useHostIdsOfWorkers } from "@/components/chat-role-change/use-host-ids-of-workers";
import { useCoarsePointer } from "@/hooks/ui/use-coarse-pointer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

/** Says that a row can be pulled, where one can. */
export function PullLine(props: { readonly epicId: string }): ReactNode {
  const { epicId } = props;
  const hostIds = useHostIdsOfWorkers(epicId);
  const isPhone = useIsMobileViewport();
  const isFinger = useCoarsePointer();
  return hostIds.length === 0 || isPhone || isFinger ? null : (
    <OnceOneCanChange epicId={epicId} hostIds={hostIds}>
      <p className="text-muted-foreground">Drag a worker to change it</p>
    </OnceOneCanChange>
  );
}
