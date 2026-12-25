import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { type Ref, useMemo } from "react";
import { pageHtml } from "../page/html";
import { useLook } from "../page/look";
import { PageView, type PageLink } from "../page/PageView";
import type { RelaySource } from "../page/relay";
import * as bundle from "./page/generated";
import type {
  Command,
  PageEvent,
  PageOptions,
  StreamRequest,
} from "./page/protocol";

export type PageHandle = PageLink<Command>;

const video = (
  client: IHostStreamClient<HostStreamRpcRegistry>,
): RelaySource<StreamRequest> => ({
  open: (request) => client.subscribe("simulator.stream", request),
  // Each JPEG is a whole picture. Any other unit builds on the one before it.
  paces: (frame) =>
    frame.kind === "video" && "unit" in frame && frame.unit === "jpeg",
});

/** The simulator's picture and the touches on it. */
export function SimulatorPage({
  client,
  options,
  visible,
  onFailed,
  onEvent,
  ref,
}: {
  client: IHostStreamClient<HostStreamRpcRegistry>;
  /** Read once. Another simulator needs a new page. */
  options: PageOptions;
  visible: boolean;
  onFailed: () => void;
  onEvent: (event: PageEvent) => void;
  ref: Ref<PageHandle>;
}) {
  const look = useLook();
  const source = useMemo(() => video(client), [client]);
  return (
    <PageView<StreamRequest, Command, PageEvent>
      ref={ref}
      html={() => pageHtml(bundle, options, look)}
      source={source}
      look={look}
      visible={visible}
      label={options.name}
      onReady={() => undefined}
      onFailed={onFailed}
      onEvent={onEvent}
    />
  );
}
