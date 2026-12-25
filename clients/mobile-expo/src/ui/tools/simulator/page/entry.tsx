import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import { useEffect } from "react";
import { SimulatorSurface } from "@/components/simulator-tile/simulator-surface";
import { useSimulatorStream } from "@/components/simulator-tile/use-simulator-stream";
import { setMobileApp, setMobileAppPlatform } from "@/lib/mobile-app";
import { linkTo, PageStream, useValue, visible } from "../../page/host";
import { mountPage } from "../../page/mount";
import type {
  Command,
  PageEvent,
  PageOptions,
  StreamRequest,
} from "./protocol";

const options = window.appPage.options as PageOptions;
const { post, onCommand } = linkTo<Command, PageEvent>();

setMobileApp(true);
setMobileAppPlatform(options.appPlatform);

/** The one member the simulator's stream uses of its computer's connection. */
const client = {
  subscribe: (method: string, request: StreamRequest) => {
    if (method !== "simulator.stream")
      throw new Error(`This page does not stream ${method}.`);
    return new PageStream(request);
  },
} as Pick<IHostStreamClient<HostStreamRpcRegistry>, "subscribe">;

function Page() {
  const { controller, state, sink } = useSimulatorStream({
    client: client as IHostStreamClient<HostStreamRpcRegistry>,
    epicId: options.epicId,
    simulatorId: options.simulatorId,
    platform: options.platform,
    hostId: options.hostId,
    visible: useValue(visible),
  });
  const input = state.input.connected;
  const orientation = state.config?.orientation ?? "portrait";
  useEffect(
    () => post({ type: "facts", facts: { input, orientation } }),
    [input, orientation],
  );
  useEffect(
    () =>
      onCommand((command) => {
        if (command.type === "button") controller?.pressButton(command.button);
        else if (command.type === "rotate") controller?.rotate();
        else if (command.type === "restart") controller?.restart();
      }),
    [controller],
  );
  return (
    <div className="flex h-full">
      <SimulatorSurface
        platform={options.platform}
        simulatorName={options.name}
        controller={controller}
        state={state}
        sink={sink}
        onReconnect={() => {
          post({ type: "reconnect" });
          controller?.restart();
        }}
      />
    </div>
  );
}

mountPage(<Page />);
