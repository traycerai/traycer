import type { ReactNode } from "react";
import {
  useInTaskSandboxStagingSurface,
  useSandboxStaging,
} from "@/components/composer/use-sandbox-staging";
import { NO_HOST_OPTION_REFUSALS } from "@/components/settings/host-scope/host-option-model";
import {
  connectingHostOption,
  findHostOption,
  unavailableHostOption,
} from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { WorkspaceHostSwitcher } from "./host-section";

/** The computer a chat runs on, whose pick moves the chat there. */
export function ChatHostPicker(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
  /** The name for a host the account's list does not hold. */
  readonly hostLabel: string;
  /** `null` while the chat cannot be moved: the picker is off. */
  readonly onMoveToHost: ((targetHostId: string) => void) | null;
}): ReactNode {
  const { hostId, onMoveToHost } = props;
  const hostOptions = useHostOptions();
  const stagingSurface = useInTaskSandboxStagingSurface(
    props.epicId,
    `chat-transfer:${props.chatId}`,
    null,
    null,
  );
  const staging = useSandboxStaging({
    surface: onMoveToHost !== null ? stagingSurface : null,
    memoryHostId: hostId,
    hosts: hostOptions.hosts,
    transfer: true,
  });
  const absent = !hostOptions.directoryResolved
    ? { ...connectingHostOption(hostId, null), name: props.hostLabel }
    : unavailableHostOption(hostId, props.hostLabel);
  const hosts =
    findHostOption(hostOptions.hosts, hostId) !== null
      ? hostOptions.hosts
      : [absent, ...hostOptions.hosts];
  return (
    <span className="flex w-full min-w-0">
      <WorkspaceHostSwitcher
        hosts={hosts}
        readHosts={hostOptions.readHosts}
        activeHostId={hostId}
        onSelect={(picked) => {
          if (picked !== hostId) onMoveToHost?.(picked);
        }}
        intent="pin"
        refusalByHostId={NO_HOST_OPTION_REFUSALS}
        inertExceptHostId={null}
        disabled={onMoveToHost === null}
        isLoading={hostOptions.isLoading}
        listsFailed={hostOptions.listsFailed}
        onRetryLists={hostOptions.retryLists}
        composer={staging === null ? null : staging.composer}
        surface="inline"
      />
      {staging === null ? null : staging.sheet}
    </span>
  );
}
