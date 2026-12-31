import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Smartphone } from "lucide-react";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type {
  HostPageCloseReason,
  HostPageViewBridge,
} from "@traycer-clients/shared/platform/host-page-view";
import { isSandboxHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { LOOPBACK_SESSION_TUNNEL_OPEN_METHOD } from "@traycer/protocol/host/tunnel-stream";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useHostPageViewSupportQuery } from "@/hooks/runner/use-host-page-view-support-query";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { HostPageConnection } from "@/lib/browser-view/open-on-phone/host-page-connector";
import { isOpenableLoopbackPage } from "@/lib/browser-view/open-on-phone/loopback-page";
import { isEditableRole } from "@/lib/epic-permissions";
import { useStreamMethodSupportFor } from "@/lib/host/stream-runtime-context";
import { browserMutationKeys } from "@/lib/query-keys/browser-mutation-keys";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";

const LABEL = "Open on this phone";
const FAILED = "Couldn't open the page on this phone.";

class PageRefusal extends Error {
  constructor(readonly port: number | null) {
    super("The page could not be opened");
  }
}

/**
 * Opens a browser tab's page in the phone's own web view, at the page's exact
 * origin, when the page is one its host serves on its own loopback. Shown
 * only where all of it can work: an installed app whose OS and web view can
 * route the page through the in-app proxy, a task the person may edit, and a
 * host that offers the session's loopback tunnel.
 */
export function OpenOnThisPhoneButton(props: OpenOnThisPhoneProps) {
  // Ahead of every host hook: a shell with no native view mounts none of them.
  const bridge = useRunnerHostOrNull()?.hostPageView ?? null;
  if (bridge === null) return null;
  return (
    <OpenOnThisPhoneAction
      key={JSON.stringify([props.hostId, props.url])}
      {...props}
      bridge={bridge}
    />
  );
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
  const entry = useHostDirectoryEntry(props.hostId);
  const epicId = props.scope.kind === "epic" ? props.scope.epicId : null;
  const editable = isEditableRole(
    useMaybeEpicStore((state) => state.permissionRole, null),
  );
  const tunnelSupport = useStreamMethodSupportFor(
    props.streamClient,
    LOOPBACK_SESSION_TUNNEL_OPEN_METHOD,
  );
  const deviceSupport = useHostPageViewSupportQuery(bridge).data ?? null;
  const open = useMutation({
    mutationKey: browserMutationKeys.openOnPhone(props.hostId),
    retry: false,
    mutationFn: async (target: {
      readonly bridge: HostPageViewBridge;
      readonly streamClient: IHostStreamClient<HostStreamRpcRegistry>;
      readonly url: string;
    }) => {
      const { bridge, streamClient } = target;
      const connection = new HostPageConnection({
        openStream: (request) =>
          streamClient.subscribe(LOOPBACK_SESSION_TUNNEL_OPEN_METHOD, request),
      });
      let reason: HostPageCloseReason;
      try {
        reason = await bridge.open(target.url, connection.connect);
      } finally {
        // The button settles with dismissal; orderly tunnels drain after it.
        void connection.release();
      }
      if (reason === "closed" && connection.refusedByHost) {
        throw new PageRefusal(null);
      }
      if (reason === "first-load-failed") {
        const port = connection.refusedOpeningPort(target.url);
        if (port !== null) throw new PageRefusal(port);
      }
      if (reason === "failed" || reason === "first-load-failed") {
        throw new Error("The page could not be opened");
      }
    },
  });

  // A per-tap callback captures the computer name and is detached when
  // another tile target replaces this action.
  function showFailure(error: Error) {
    if (!(error instanceof PageRefusal)) {
      toast.error(FAILED);
      return;
    }
    const name = hostNameFromLabel(entry?.label.trim() ?? null, props.hostId);
    const kind =
      entry !== null && isSandboxHostDirectoryEntry(entry)
        ? "sandbox"
        : "computer";
    if (error.port === null) {
      toast.error(
        `${name === UNNAMED_HOST_LABEL ? `That ${kind}` : name} refused this connection.`,
      );
    } else {
      toast.error(
        `Can't reach port ${error.port} on ${name === UNNAMED_HOST_LABEL ? `that ${kind}` : name}.`,
      );
    }
  }

  const streamClient = props.streamClient;
  if (
    deviceSupport === null ||
    epicId === null ||
    !editable ||
    tunnelSupport !== "supported" ||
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
          open.mutate(
            {
              bridge,
              streamClient,
              url: props.url,
            },
            { onError: showFailure },
          )
        }
      >
        <Smartphone />
      </Button>
    </TooltipWrapper>
  );
}
