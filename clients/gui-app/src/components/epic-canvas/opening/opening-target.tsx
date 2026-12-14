import { use, useCallback } from "react";
import { OpeningTargets } from "./selected-pane";

/** Only a geometry anchor. Switching from provisional to fully restored
 * chrome must never transfer the editor or its DOM focus. */
export function OpeningTarget(props: { readonly instanceId: string }) {
  const register = use(OpeningTargets);
  const { instanceId } = props;
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      if (element !== null) return register?.(instanceId, element);
      return undefined;
    },
    [register, instanceId],
  );
  return <div ref={attach} className="h-full min-h-0 w-full" />;
}
