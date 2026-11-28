import { useComposerToolbarStore } from "@/components/home/hooks/use-composer-toolbar-store";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";

export function useSandboxSetupModelPicker(hostId: string | null) {
  const hostClient = useHostClientForHostId(hostId);
  return useComposerToolbarStore(null, { kind: "none" }, null, {
    hostClient,
    hostId,
    tuiOnly: false,
    chatLineCarriesAutoMode: null,
    ultracodeCarried: true,
    stagedSurfaceKey: null,
    sendsToRestingSandbox: false,
  });
}
