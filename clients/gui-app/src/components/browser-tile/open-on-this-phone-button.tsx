import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Smartphone } from "lucide-react";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  HostPageCloseReason,
  HostPageViewBridge,
} from "@traycer-clients/shared/platform/host-page-view";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  LOOPBACK_GRANT_CREATE_METHOD,
  LOOPBACK_GRANT_RELEASE_METHOD,
} from "@traycer/protocol/host/loopback-tunnel";
import { LOOPBACK_TUNNEL_OPEN_METHOD } from "@traycer/protocol/host/tunnel-stream";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import type { HostRpcRegistry } from "@/lib/host";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useHostPageViewSupportQuery } from "@/hooks/runner/use-host-page-view-support-query";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { HostPageConnection } from "@/lib/browser-view/open-on-phone/host-page-connector";
import { isOpenableLoopbackPage } from "@/lib/browser-view/open-on-phone/loopback-page";
import { isEditableRole } from "@/lib/epic-permissions";
import { useStreamMethodSupportFor } from "@/lib/host/stream-runtime-context";
import { browserMutationKeys } from "@/lib/query-keys/browser-mutation-keys";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

const LABEL = "Open on this phone";
const FAILED = "Couldn't open the page on this phone.";

/**
 * Opens a browser tab's page in the phone's own web view, at the page's exact
 * origin, when the page is one its host serves on its own loopback. Shown
 * only where all of it can work: an installed app whose OS and web view can
 * route the page through the in-app proxy, a task the person may edit, and a
 * host that offers the loopback grant and tunnel over this session.
 */
export function OpenOnThisPhoneButton(props: OpenOnThisPhoneProps) {
  // Ahead of every host hook: a shell with no native view mounts none of them.
  const bridge = useRunnerHostOrNull()?.hostPageView ?? null;
  if (bridge === null) return null;
  return <OpenOnThisPhoneAction {...props} bridge={bridge} />;
}

interface OpenOnThisPhoneProps {
  readonly scope: HostResourceScope;
  readonly hostId: string;
  readonly url: string;
  readonly streamClient: IHostStreamClient<HostStreamRpcRegistry> | null;
}

function OpenOnThisPhoneAction(
  props: OpenOnThisPhoneProps & { readonly bridge: HostPageViewBridge },
) {
  const bridge = props.bridge;
  const epicId = props.scope.kind === "epic" ? props.scope.epicId : null;
  const editable = isEditableRole(
    useMaybeEpicStore((state) => state.permissionRole, null),
  );
  const createSupported = useHostSupportsMethod(
    props.hostId,
    LOOPBACK_GRANT_CREATE_METHOD,
  );
  const releaseSupported = useHostSupportsMethod(
    props.hostId,
    LOOPBACK_GRANT_RELEASE_METHOD,
  );
  const tunnelSupport = useStreamMethodSupportFor(
    props.streamClient,
    LOOPBACK_TUNNEL_OPEN_METHOD,
  );
  const hostClient = useHostClientForHostId(props.hostId);
  const deviceSupport = useHostPageViewSupportQuery(bridge).data ?? null;
  const open = useMutation({
    mutationKey: browserMutationKeys.openOnPhone(props.hostId),
    retry: false,
    mutationFn: async (target: {
      readonly bridge: HostPageViewBridge;
      readonly epicId: string;
      readonly hostClient: HostClient<HostRpcRegistry>;
      readonly streamClient: IHostStreamClient<HostStreamRpcRegistry>;
      readonly url: string;
    }) => {
      const { bridge, epicId, hostClient, streamClient } = target;
      const connection = new HostPageConnection({
        epicId,
        createGrant: () =>
          hostClient.request(LOOPBACK_GRANT_CREATE_METHOD, { epicId }),
        releaseGrant: (grantId) =>
          hostClient.request(LOOPBACK_GRANT_RELEASE_METHOD, { grantId }),
        openStream: (request) =>
          streamClient.subscribe(LOOPBACK_TUNNEL_OPEN_METHOD, request),
      });
      let reason: HostPageCloseReason;
      try {
        reason = await bridge.open(target.url, connection.connect);
      } finally {
        // The button settles with dismissal. The grant stays alive while orderly tunnels drain.
        void connection.release();
      }
      // Something the person did not do stopped the view: the device, the
      // first load, or the host's verdict.
      if (
        reason === "failed" ||
        (reason === "closed" && connection.refusedByHost)
      ) {
        throw new Error("The page could not be opened");
      }
    },
    onError: () => toast.error(FAILED),
  });

  const streamClient = props.streamClient;
  if (
    deviceSupport === null ||
    epicId === null ||
    !editable ||
    !createSupported ||
    !releaseSupported ||
    tunnelSupport !== "supported" ||
    hostClient === null ||
    streamClient === null ||
    !isOpenableLoopbackPage(props.url, deviceSupport)
  ) {
    return null;
  }

  return (
    <TooltipWrapper
      label={LABEL}
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={LABEL}
        disabled={open.isPending}
        onClick={() =>
          open.mutate({
            bridge,
            epicId,
            hostClient,
            streamClient,
            url: props.url,
          })
        }
      >
        <Smartphone />
      </Button>
    </TooltipWrapper>
  );
}
