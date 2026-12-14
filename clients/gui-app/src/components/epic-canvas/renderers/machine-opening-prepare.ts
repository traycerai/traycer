import { shallow } from "zustand/shallow";
import { WORKSPACE_ASSET_TARGET } from "@traycer/protocol/host/open-view-machine";
import { prepareWorkspaceAsset } from "./workspace-opening-asset";
import { prepareChatOpening } from "./chat-opening-prepare";
import { ManagedCommandOutputStreamClient } from "@traycer-clients/shared/host-transport/managed-command-output-stream-client";
import { TerminalStreamClient } from "@traycer-clients/shared/host-transport/terminal-stream-client";
import type { StatusChangeHandler } from "@traycer-clients/shared/host-transport/i-stream-session";
import type { OpenViewConfirmation } from "@traycer/protocol/host/open-view";
import type { OpenViewResource } from "@traycer/protocol/host/open-view";
import type { PanePreparation } from "@/components/epic-canvas/opening/selected-pane";
import {
  createManagedCommandOutputStore,
  type ManagedCommandOutputStoreHandle,
} from "@/stores/managed-commands/managed-command-output-store";
import {
  createTerminalSessionStore,
  type TerminalSessionStoreHandle,
} from "@/stores/terminals/terminal-session-store";
import {
  machineOpeningResource,
  type MachineTile,
} from "./machine-opening-resource";

type Preparation = PanePreparation<MachineTile>;

// Keep the ordinary stores private to this subscriber. The pane only receives
// one through apply + the ordered confirmation after its snapshot was installed.
export class TerminalOutput {
  constructor(readonly handle: TerminalSessionStoreHandle) {}
}
export class CommandOutput {
  constructor(readonly handle: ManagedCommandOutputStoreHandle) {}
}

function boundStatus(
  props: Preparation,
  receive: StatusChangeHandler,
): StatusChangeHandler {
  return (status, reason, cause, continuity) => {
    if (props.signal.aborted) return;
    if (status === "closed" || status === "reconnecting") {
      props.fail();
      return;
    }
    receive(status, reason, cause, continuity);
  };
}

export function prepareMachineOpening(props: Preparation): void {
  const { node, request, signal, opening, client, epicId, fail } = props;
  if (props.signal.aborted) return;
  const expected = machineOpeningResource(node, props.viewTabId);
  if (
    !expected ||
    request.hostId !== node.hostId ||
    request.epicId !== epicId ||
    !sameMachineResource(expected, request.resource)
  ) {
    fail();
    return;
  }
  if (expected.kind === "chat") {
    prepareChatOpening({
      ...props,
      node: {
        ...node,
        type: "chat",
        id: expected.chatId,
        ownerUserId: expected.ownerUserId,
      },
    });
    return;
  }
  if (expected.kind === "file" && expected.target === WORKSPACE_ASSET_TARGET) {
    if (props.readId !== null) fail();
    else if (node.type === "workspace-file")
      prepareWorkspaceAsset({ ...props, node });
    return;
  }
  if (node.type !== "terminal" && node.type !== "managed-command-output") {
    if (!props.readId) fail();
    return;
  }
  if (props.readId !== null) {
    fail();
    return;
  }

  let output: TerminalOutput | CommandOutput;
  const apply = (frame: OpenViewConfirmation) => {
    if (signal.aborted || !opening.permits()) return;
    if (
      frame.binding.attemptId !== props.binding.attemptId ||
      frame.binding.viewId !== props.binding.viewId ||
      frame.readId !== null ||
      frame.subscriberId !== props.subscriberId ||
      frame.cut.window !== 0 ||
      (output instanceof TerminalOutput
        ? !output.handle.store.getState().snapshotLoaded ||
          frame.cut.anchor !== "tail"
        : output.handle.store.getState().command?.id !== node.id ||
          frame.cut.anchorOrdinal === undefined)
    ) {
      fail();
      return;
    }
    props.apply(props.subscriberId, frame.cut, output);
  };
  if (node.type === "terminal") {
    output = new TerminalOutput(
      createTerminalSessionStore({
        scope: { kind: "epic", epicId },
        sessionId: node.id,
        cols: 80,
        rows: 24,
        viewer: "cache",
        reattachMode: "live",
        opening: { canAct: () => !signal.aborted && opening.canAct(), fail },
        streamClientFactory: ({ callbacks, ...params }) =>
          new TerminalStreamClient({
            ...params,
            wsStreamClient: client,
            opening,
            callbacks: {
              ...callbacks,
              onOpeningConfirmed: apply,
              onConnectionStatus: boundStatus(
                props,
                callbacks.onConnectionStatus,
              ),
            },
          }),
      }),
    );
  } else {
    output = new CommandOutput(
      createManagedCommandOutputStore({
        epicId,
        commandId: node.id,
        streamClientFactory: (task, commandId, callbacks) => {
          const stream = new ManagedCommandOutputStreamClient({
            epicId: task,
            commandId,
            wsStreamClient: client,
            opening: { client: opening, apply, fail },
            callbacks: {
              ...callbacks,
              onConnectionStatus: boundStatus(
                props,
                callbacks.onConnectionStatus,
              ),
            },
          });
          return {
            streamMethodSupport: client,
            close: () => stream.close(),
            loadOlder: (frame) => stream.loadOlder(frame),
            resnapshot: () => stream.resnapshot(),
          };
        },
      }),
    );
  }
  disposeOnLeave(signal, output.handle.dispose);
}

function sameMachineResource(
  expected: OpenViewResource,
  actual: OpenViewResource,
): boolean {
  if (expected.kind !== "chat" || actual.kind !== "chat")
    return shallow(expected, actual);
  const { target, snapshot, ...destination } = expected;
  const {
    target: requested,
    snapshot: selected,
    ...requestedDestination
  } = actual;
  return (
    target.kind === "tail" &&
    requested.kind === "tail" &&
    JSON.stringify(snapshot) === JSON.stringify(selected) &&
    shallow(destination, requestedDestination)
  );
}

function disposeOnLeave(signal: AbortSignal, dispose: () => void) {
  if (signal.aborted) dispose();
  else signal.addEventListener("abort", dispose, { once: true });
}
