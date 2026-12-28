import { sandboxDestroyedLine } from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useConfirmedSandboxEnd,
  useEndedSandboxesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";

export function useConfirmedSandboxLine(hostId: string | null): string | null {
  const confirmed = useConfirmedSandboxEnd(hostId);
  const ended = useEndedSandboxesStore((s) =>
    hostId === null ? undefined : s.details.get(hostId),
  );
  const viewer = useAuthStore((s) => s.contextMetadata?.userId ?? null);
  if (!confirmed) return null;
  return ended
    ? sandboxDestroyedLine(ended, viewer)
    : "This sandbox was destroyed.";
}
