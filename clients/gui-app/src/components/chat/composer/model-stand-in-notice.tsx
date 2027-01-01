import type { ReactNode } from "react";
import { useStore } from "zustand";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { useFallbackModelLabels } from "@/components/chat/fallback/fallback-identity";
import { ComposerHostNotice } from "@/components/home/composer/composer-host-notice";
import type { ComposerToolbarStore } from "@/stores/composer/composer-toolbar-store";
import {
  standInCovers,
  useModelStandInStore,
  type ModelStandIn,
} from "@/stores/composer/model-stand-in-store";

/**
 * Says which model this chat was sent on in place of the chosen one, for as
 * long as the composer still shows that account and model.
 */
export function ModelStandInNotice(props: {
  readonly chatId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly toolbarStore: ComposerToolbarStore;
}): ReactNode {
  const { chatId, client, toolbarStore } = props;
  const standIn = useModelStandInStore((state) =>
    Object.hasOwn(state.byChatId, chatId) && !state.byChatId[chatId].dismissed
      ? state.byChatId[chatId]
      : null,
  );
  const covered = useStore(
    toolbarStore,
    (state) => standIn !== null && standInCovers(standIn, state.selection),
  );
  if (standIn === null || !covered) return null;
  return <StandInLine chatId={chatId} client={client} standIn={standIn} />;
}

function StandInLine(props: {
  readonly chatId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly standIn: ModelStandIn;
}): ReactNode {
  const { chatId, client, standIn } = props;
  const dismiss = useModelStandInStore((state) => state.dismiss);
  const labelFor = useFallbackModelLabels(client, [standIn.harnessId], true);
  const chosen = labelFor(standIn.harnessId, standIn.chosenModel);
  const used = labelFor(standIn.harnessId, standIn.usedModel);
  return (
    <div className="mb-3 w-full">
      <ComposerHostNotice
        notice={{
          kind: "mirror",
          message: `${chosen} isn't available on this account. This chat uses ${used}.`,
          action: null,
        }}
        onDismiss={() => dismiss(chatId)}
      />
    </div>
  );
}
