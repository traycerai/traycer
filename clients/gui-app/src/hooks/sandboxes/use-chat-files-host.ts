import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  isMachineHostDirectoryEntry,
  isPersonalSandboxHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import type { ChatBoxSandbox } from "@/lib/sandboxes/chat-sandbox-state";

interface ChatFilesHost {
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
}

/**
 * The host a file attached in a chat goes to: the tab's own. While that is a
 * person's own sandbox that is not awake, it is the computer that serves the
 * task instead: it puts the file among the person's drafts in the cloud, where
 * the sandbox finds it by its hash. A team's sandbox may not read those.
 */
export function useChatFilesHost(
  tab: ChatFilesHost,
  box: ChatBoxSandbox | null,
): ChatFilesHost {
  const tabEntry = useHostDirectoryEntry(tab.hostId);
  const hostId = useEpicSessionHostId();
  const client = useEpicSessionHostClient();
  const entry = useHostDirectoryEntry(hostId ?? "");
  return box?.sandbox.hostId === tab.hostId &&
    tabEntry !== null &&
    isPersonalSandboxHostDirectoryEntry(tabEntry) &&
    hostId !== null &&
    client !== null &&
    entry !== null &&
    isMachineHostDirectoryEntry(entry)
    ? { hostId, client }
    : tab;
}
