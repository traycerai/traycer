import { useSyncExternalStore } from "react";
import { ActivityIndicator, FlatList } from "react-native";
import { LANDING_TERMINAL_HOST_UPDATE_GUIDANCE } from "@/components/home/terminal-panel/landing-terminal-host-context";
import { workspaceFolderName } from "@/lib/worktree/workspace-folder-name";
import type { ComputerClient } from "../../../client";
import { common } from "../../appearance";
import { useHosts } from "../../create/computers/placement";
import {
  restingSandbox,
  SandboxTerminal,
} from "../../create/sandbox/SandboxTerminal";
import {
  startKey,
  useTerminalStarts,
} from "../../create/sandbox/terminal-start";
import { EmptyState, haptic, Row } from "../../parts";
import { useNavigator, type Navigator } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { scopeOf, terminalAuthority, type Remote } from "./authority";
import { useOwner } from "./computers";
import { SampleTerminals } from "./SampleTerminals";
import { likelyGrid } from "./session";
import { TerminalRows } from "./TerminalList";
import { openTerminal } from "./TerminalScreen";

export interface StartPlace {
  /** The computer the draft will run on. */
  hostId: string;
  /** The draft's folders, its main one first. */
  folders: readonly string[];
}

const NONE_SHARED: readonly never[] = [];
const nothing = () => () => undefined;

/** The person's terminals that belong to no task. */
export function openStartTerminals(
  navigator: Navigator,
  computer: ComputerClient,
  place: StartPlace,
) {
  navigator.push({
    title: "Terminals",
    render: () => <StartTerminals computer={computer} place={place} />,
  });
}

function StartTerminals({
  computer,
  place,
}: {
  computer: ComputerClient;
  place: StartPlace;
}) {
  const { hosts } = useHosts(computer);
  const start = useTerminalStarts(({ running }) => running[startKey(null)]);
  const host = hosts.find(({ hostId }) => hostId === place.hostId);
  const sandbox = restingSandbox(host);
  if (computer.remote === null) return <SampleTerminals computer={computer} />;
  if (start !== undefined || sandbox !== null)
    return (
      <SandboxTerminal
        computer={computer}
        task={null}
        sandbox={sandbox}
        host={host ?? null}
        header={null}
      />
    );
  return <Terminals computer={computer} place={place} />;
}

function Terminals({
  computer,
  place,
}: {
  computer: ComputerClient;
  place: StartPlace;
}) {
  const { owner, unreachable, retry } = useOwner(computer, place.hostId);
  if (unreachable)
    return (
      <EmptyState
        symbol="desktopcomputer.trianglebadge.exclamationmark"
        title="This computer isn’t reachable."
        action={{ label: "Try again", onPress: retry }}
      />
    );
  if (!owner?.remote) return <ActivityIndicator style={common.fill} />;
  return (
    <TerminalRows
      computer={computer}
      remote={owner.remote}
      task={null}
      viewer={false}
      shared={NONE_SHARED}
      header={
        <NewStartTerminal
          computer={computer}
          remote={owner.remote}
          folders={place.folders}
        />
      }
    />
  );
}

function NewStartTerminal({
  computer,
  remote,
  folders,
}: {
  computer: ComputerClient;
  remote: Remote;
  folders: readonly string[];
}) {
  const navigator = useNavigator();
  const authority = terminalAuthority(remote, scopeOf(null));
  const { loading, homeCwd, error } = useSyncExternalStore(
    useScreenActive() ? authority.subscribe : nothing,
    authority.getState,
  );
  const only = folders.length ? folders[0] : homeCwd;
  function launch(cwd: string) {
    haptic("tap");
    openTerminal(navigator, computer, null, {
      hostId: remote.hostId,
      terminalId: authority.create(cwd, likelyGrid()),
      durable: true,
      title: "New Terminal",
    });
  }
  return (
    <Row
      symbol="plus"
      title="New terminal"
      tone="accent"
      subtitle={
        only || loading || error
          ? undefined
          : LANDING_TERMINAL_HOST_UPDATE_GUIDANCE
      }
      disabled={!only}
      onPress={() => {
        if (folders.length > 1)
          navigator.present({
            title: "Create terminal in folder",
            detents: "half",
            render: () => <Folders folders={folders} pick={launch} />,
          });
        else if (only) launch(only);
      }}
    />
  );
}

function Folders({
  folders,
  pick,
}: {
  folders: readonly string[];
  pick: (path: string) => void;
}) {
  return (
    <FlatList
      data={folders}
      keyExtractor={(path) => path}
      contentInsetAdjustmentBehavior="automatic"
      renderItem={({ item }) => (
        <Row
          symbol="folder"
          title={workspaceFolderName(item)}
          subtitle={item}
          onPress={() => pick(item)}
        />
      )}
    />
  );
}
