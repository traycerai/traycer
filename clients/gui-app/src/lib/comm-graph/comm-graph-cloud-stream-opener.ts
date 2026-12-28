import { hostCommunicationGraphCloudFeedSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/communication-graph";
import type { DurableStreamTransport } from "@/lib/host/durable-stream-transport";
import type { StreamCloseReason } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { appLogger } from "@/lib/logger";
import type {
  CommGraphCloudSubscriptionHandle,
  CommGraphCloudSubscriptionOpener,
  CommGraphCloudSubscriptionRequest,
} from "@/lib/comm-graph/comm-graph-cloud-subscription";

const COMM_GRAPH_CLOUD_METHOD = "host.communicationGraph.subscribe";

export function createCommGraphCloudSubscriptionOpener(
  openTransport: (hostId: string) => DurableStreamTransport,
): CommGraphCloudSubscriptionOpener {
  return (request) => openCommGraphCloudSubscription(openTransport, request);
}

function openCommGraphCloudSubscription(
  openTransport: (hostId: string) => DurableStreamTransport,
  request: CommGraphCloudSubscriptionRequest,
): CommGraphCloudSubscriptionHandle {
  const { handlers, hostId } = request;
  const transport = openTransport(hostId);
  const client = transport.wsStreamClient;
  let closed = false;
  try {
    const session = client.subscribeWithParamsProvider(
      COMM_GRAPH_CLOUD_METHOD,
      () => ({
        epicId: request.epicId,
        sinceCursor: request.readSinceCursor(),
      }),
    );
    session.onServerFrame((envelope) => {
      if (closed) return;
      const parsed =
        hostCommunicationGraphCloudFeedSubscribeServerFrameSchemaV11.safeParse(
          envelope,
        );
      if (!parsed.success) {
        appLogger.warn("[comm-graph] unparsable cloud server frame", {
          hostId,
        });
        handlers.onStatus("unsupported");
        return;
      }
      const frame = parsed.data;
      if (frame.kind === "availability") {
        handlers.onStatus("live");
        handlers.onAvailability(frame.availability);
      } else if (frame.kind === "snapshot") {
        handlers.onStatus("live");
        handlers.onSnapshot(
          frame.events,
          frame.headVersion,
          frame.frontier ?? null,
        );
      } else if (frame.kind === "event") {
        handlers.onStatus("live");
        handlers.onEvent(frame.event);
      } else if (frame.kind === "caughtUp") {
        handlers.onStatus("live");
        handlers.onCaughtUp(frame.cursor, frame.headVersion);
      } else if (frame.kind === "connectionState") {
        handlers.onStatus("reconnecting");
      }
    });
    session.onStatusChange((status, reason, _retryCause, continuity) => {
      if (closed) return;
      if (status === "connecting") handlers.onStatus("connecting");
      else if (status === "open")
        handlers.onStatus(continuity === "continued" ? "continued" : "live");
      else if (status === "reconnecting")
        handlers.onStatus(continuity === "held" ? "held" : "reconnecting");
      else {
        handlers.onStatus(
          reason === null
            ? "unreachable"
            : classifyCloudStreamClose(
                client.getMethodSupport(COMM_GRAPH_CLOUD_METHOD),
                reason,
              ),
        );
      }
    });
    return {
      close: () => {
        if (closed) return;
        closed = true;
        try {
          session.close();
        } finally {
          transport.close();
        }
      },
    };
  } catch (cause) {
    transport.close();
    throw cause;
  }
}

export function classifyCloudStreamClose(
  methodSupport: StreamMethodSupport,
  reason: StreamCloseReason,
): "unsupported" | "unreachable" | "denied" {
  if (methodSupport === "unsupported") return "unsupported";
  if (reason.kind !== "fatalError") return "unreachable";
  const { code, doorReason } = reason.details;
  // Remote mux transports cannot cache per-method support, but they preserve
  // the logical stream's terminal compatibility result in the close reason.
  if (code === "INCOMPATIBLE") return "unsupported";
  // With a door reason it is the host that refuses the app, not the cloud that
  // refuses the person.
  return code === "FORBIDDEN" && doorReason === undefined
    ? "denied"
    : "unreachable";
}
