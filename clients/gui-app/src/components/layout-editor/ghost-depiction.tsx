import type { ReactNode } from "react";
import { useLiveUsageArrangement } from "@/components/layout-editor/inspector/use-layout-usage";
import { depictRegion } from "@/components/layout-editor/region-depiction";
import { useRegionValues } from "@/lib/layout-overrides";
import type { RegionId } from "@/lib/layout/region-id";
import { useLayoutStore } from "@/stores/layout/layout-store";

/** The picture `GhostRegionPicture` shows. It draws real chat rows, so it is loaded only then. */
export function GhostDepiction(props: {
  readonly regionId: RegionId;
}): ReactNode {
  const values = useRegionValues(props.regionId);
  // A depiction needs the whole arrangement; this component is part of the
  // editor, which the override seam's own exemption list covers.
  const arrangement = useLiveUsageArrangement(
    useLayoutStore((state) => state.arrangement),
  );
  return depictRegion(props.regionId, values, arrangement);
}
