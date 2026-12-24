import { use, useCallback } from "react";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  openChangeHost,
  type ChangeHostRequest,
} from "@/stores/chats/change-host-dialog-store";

export function useOpenChangeHost(): (
  request: Omit<ChangeHostRequest, "mobileTarget">,
) => void {
  const mobileTarget = use(MobileTileOpenTargetContext);
  return useCallback(
    (request) => openChangeHost({ ...request, mobileTarget }),
    [mobileTarget],
  );
}
