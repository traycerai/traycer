import { useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  Keyboard,
  Linking,
  StyleSheet,
  View,
} from "react-native";
import { isEditableRole } from "@/lib/epic-permissions";
import { emitTerminalCrashedNotification } from "@/stores/notifications/app-local-notifications-store";
import type { ComputerClient, Task } from "../../../client";
import { openTask } from "../../../live/directory/task";
import { common } from "../../appearance";
import { AppText, EmptyState, toast } from "../../parts";
import { useBar, type MenuItem } from "../../shell/bar";
import { useNavigator, type Navigator } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { openHostLink } from "../browser/open";
import { terminalActions } from "./actions";
import { scopeOf, terminalAuthority, type Remote } from "./authority";
import { useHostNames, useOwner } from "./computers";
import { LiveTerminalView } from "./LiveTerminalView";
import { terminalName } from "./names";
import { originOf, startSignIn } from "./origins";
import { SendTo } from "./SendTo";

export interface TerminalTarget {
  hostId: string;
  terminalId: string;
  /** Kept by its computer across restarts, unlike setup and sign-in shells. */
  durable: boolean;
  title: string;
}

const nothing = () => () => undefined;

/**
 * Whether the person may only look: until their role on the task is known.
 * Live while the calling screen is in front. False without a task.
 */
export function useViewer(computer: ComputerClient, taskId: string | null) {
  const active = useScreenActive();
  const task = taskId === null ? null : openTask(computer, taskId);
  return useSyncExternalStore(
    active && task ? task.subscribe : nothing,
    () => task !== null && !isEditableRole(task.get().role),
  );
}

/**
 * Over the whole app: a sheet would take the grid's drags for its own. `task`
 * is null for a terminal of the start page.
 */
export function openTerminal(
  navigator: Navigator,
  computer: ComputerClient,
  task: Task | null,
  target: TerminalTarget,
) {
  navigator.pushRoot({
    title: target.title,
    render: () => (
      <TerminalScreen computer={computer} task={task} target={target} />
    ),
  });
}

function TerminalScreen({
  computer,
  task,
  target: opened,
}: {
  computer: ComputerClient;
  task: Task | null;
  target: TerminalTarget;
}) {
  // Starting a sign-in again puts its new terminal in this screen.
  const [target, setTarget] = useState(opened);
  const { owner, unreachable, retry } = useOwner(computer, target.hostId);
  const name = useHostNames(computer, unreachable).get(target.hostId);
  if (unreachable)
    return (
      <EmptyState
        symbol="desktopcomputer.trianglebadge.exclamationmark"
        title="Can’t open this terminal right now"
        detail={`${name ?? "Its computer"} isn’t reachable. Try again when it’s back online.`}
        action={{ label: "Try again", onPress: retry }}
      />
    );
  if (!owner?.remote)
    return (
      <View style={[common.fill, styles.middle]}>
        <ActivityIndicator />
        <AppText kind="subhead" tone="muted">
          Connecting to its computer…
        </AppText>
      </View>
    );
  return (
    <OpenTerminal
      key={target.terminalId}
      computer={computer}
      remote={owner.remote}
      hostName={owner.name}
      task={task}
      target={target}
      replace={setTarget}
    />
  );
}

function OpenTerminal({
  computer,
  remote,
  hostName,
  task,
  target,
  replace,
}: {
  computer: ComputerClient;
  remote: Remote;
  hostName: string;
  task: Task | null;
  target: TerminalTarget;
  replace: (target: TerminalTarget) => void;
}) {
  const navigator = useNavigator();
  const active = useScreenActive();
  const viewer = useViewer(computer, task?.id ?? null);
  const [authority] = useState(() => terminalAuthority(remote, scopeOf(task)));
  const [origin] = useState(() => originOf(target.hostId, target.terminalId));
  const { rows, canMutate } = useSyncExternalStore(
    active ? authority.subscribe : nothing,
    authority.getState,
  );
  const [finding, setFinding] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const row = rows.find((item) => item.session.sessionId === target.terminalId);
  const title =
    row && origin?.kind !== "sign-in"
      ? terminalName(row, task?.id ?? null, hostName)
      : target.title;
  const actions =
    row &&
    terminalActions({
      authority,
      row,
      owner: () => Promise.resolve(remote),
      name: title,
      canMutate,
      viewer,
    });
  const menu: MenuItem[] = [
    {
      title: "Find",
      symbol: "magnifyingglass",
      onPress: () => setFinding(true),
    },
  ];
  if (actions) {
    if (actions.rename) menu.push(actions.rename);
    menu.push(actions.copy);
    if (actions.close)
      menu.push({ title: "", inline: true, children: [actions.close] });
  }
  useBar({
    title,
    right: [
      ...(keyboard
        ? [
            {
              label: "Hide keyboard",
              symbol: "keyboard.chevron.compact.down" as const,
              onPress: Keyboard.dismiss,
            },
          ]
        : []),
      { label: "Terminal actions", symbol: "ellipsis", menu },
    ],
  });
  return (
    <LiveTerminalView
      authority={authority}
      terminalId={target.terminalId}
      durable={target.durable}
      title={title}
      origin={origin}
      signInAgain={async (providerId) =>
        replace(await startSignIn(computer, task, target.hostId, providerId))
      }
      onDeath={(cause) => {
        if (task)
          emitTerminalCrashedNotification({
            // A phone shows one terminal at a time, so the terminal is its own
            // tab and tile.
            instanceId: target.terminalId,
            hostId: target.hostId,
            terminalName: title,
            target: {
              kind: "terminal",
              epicId: task.id,
              terminalId: target.terminalId,
              tabId: target.terminalId,
              paneId: target.terminalId,
              tileInstanceId: target.terminalId,
            },
            cause,
          });
      }}
      openLink={(url) => {
        if (task)
          openHostLink(navigator, {
            computer,
            hostId: target.hostId,
            taskId: task.id,
            url,
          });
        else
          Linking.openURL(url).catch(() =>
            toast({ tone: "error", message: "Couldn’t open this link." }),
          );
      }}
      finding={finding}
      endFind={() => setFinding(false)}
      onClosed={navigator.back}
      onKeyboard={setKeyboard}
      quote={
        viewer || !task
          ? null
          : (text) =>
              navigator.present({
                title: "Send to",
                detents: "half",
                render: () => (
                  <SendTo
                    computer={computer}
                    task={task}
                    hostId={target.hostId}
                    quote={{
                      epicId: task.id,
                      terminalId: target.terminalId,
                      terminalTitle: title,
                      terminalCwd: row?.session.cwd ?? null,
                      text,
                    }}
                  />
                ),
              })
      }
    />
  );
}

const styles = StyleSheet.create({
  middle: { alignItems: "center", justifyContent: "center", gap: 10 },
});
