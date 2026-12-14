import { use } from "react";
import {
  DraftSurfaceContext,
  DraftSurfaceIncarnationContext,
} from "@/providers/draft-surface-context";

export function useDraftSurfaceId(): string | null {
  return use(DraftSurfaceContext);
}

export function useDraftSurfaceIncarnation(): number {
  return use(DraftSurfaceIncarnationContext);
}
