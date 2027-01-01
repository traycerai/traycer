import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { forgetLostArtifactTitles } from "@/lib/notifications/forget-artifact-titles";

/** Keeps this window from showing artifact titles the viewer has lost. */
export function ArtifactTitlesBridge(): null {
  const queryClient = useQueryClient();
  useEffect(() => forgetLostArtifactTitles(queryClient), [queryClient]);
  return null;
}
