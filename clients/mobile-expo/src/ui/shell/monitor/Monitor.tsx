import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { ActivityIndicator, ScrollView, StyleSheet, View } from "react-native";
import { useWatchHostStore } from "@/stores/host-scope/watch-host-store";
import type { ComputerClient } from "../../../client";
import { hostDirectory } from "../../../live/directory/hosts";
import { useOwner } from "../../tools/terminal/computers";
import type { MenuItem } from "../bar";
import { AppText, EmptyState, Symbol } from "../controls";
import { useAppearance } from "../../appearance";
import { useFrame } from "../frame-context";
import { MenuButton } from "../menu";
import { useStage } from "../navigator";
import { end } from "./act";
import { chatKey, type Target } from "./model";
import { Processes } from "./Processes";
import { useChatTitles, useReading } from "./reading";
import { sampleReading, type SampleReading } from "./sample";

/** What a computer's tasks and processes use now. */
export function Monitor() {
  const { computer } = useStage();
  return computer.remote ? (
    <Watched computer={computer} />
  ) : (
    <Sample computer={computer} />
  );
}

const nothing = () => () => undefined;

function Watched({ computer }: { computer: ComputerClient }) {
  const { hostId: servingId } = useFrame();
  const pick = useWatchHostStore((state) => state.scopedHostId);
  const pickName = useWatchHostStore((state) => state.scopedHostName);
  const select = useWatchHostStore((state) => state.selectHost);
  const follow = useWatchHostStore((state) => state.setScopedHostId);
  const directory = computer.accountReads ? hostDirectory(computer) : null;
  const listing = useSyncExternalStore(directory?.subscribe ?? nothing, () =>
    directory?.getSnapshot(),
  );
  const hosts = listing?.hosts ?? [];
  const watchedId = pick ?? servingId;
  const found = hosts.find((host) => host.hostId === watchedId);
  const name =
    found?.name ?? (pick === null ? computer.name : pickName) ?? "that host";
  const picker = (hosts.length > 1 || pick !== null) && (
    <HostPicker
      name={watchedId === null ? "Choose a host" : name}
      items={hosts.map((host) => ({
        title: host.name,
        subtitle: host.connectable ? undefined : "Offline",
        symbol: "desktopcomputer",
        selected: host.hostId === watchedId,
        disabled: !host.connectable,
        onPress: () =>
          host.hostId === servingId ? follow(null) : select(host),
      }))}
    />
  );
  const back =
    pick !== null && servingId !== null
      ? { label: "Show the connected host", onPress: () => follow(null) }
      : undefined;
  if (watchedId === null)
    return (
      <Instead picker={picker}>
        <EmptyState
          symbol="desktopcomputer"
          title="No host connected"
          detail="Choose a host to see what runs on it."
        />
      </Instead>
    );
  if (pick !== null && !found && listing?.status === "ready")
    return (
      <Instead picker={picker}>
        <EmptyState
          symbol="desktopcomputer.trianglebadge.exclamationmark"
          title={`${name} is no longer connected`}
          detail="It was removed or signed out, so its processes can’t be read."
          action={back}
        />
      </Instead>
    );
  return (
    <Reached
      key={watchedId}
      computer={computer}
      hostId={watchedId}
      name={name}
      picker={picker}
      back={back}
    />
  );
}

interface HostProps {
  name: string;
  picker: ReactNode;
  /** Returns to the computer the app works through, from another one. */
  back: { label: string; onPress: () => void } | undefined;
}

function Reached({
  computer,
  hostId,
  ...props
}: HostProps & { computer: ComputerClient; hostId: string }) {
  const { owner, unreachable, retry } = useOwner(computer, hostId);
  if (unreachable)
    return (
      <Instead picker={props.picker}>
        <EmptyState
          symbol="desktopcomputer.trianglebadge.exclamationmark"
          title={`Can’t reach ${props.name}`}
          detail="Its processes can’t be read while it’s offline."
          action={{ label: "Try again", onPress: retry }}
        />
      </Instead>
    );
  if (!owner?.remote)
    return <Wait picker={props.picker} words={`Finding ${props.name}…`} />;
  return <Read {...props} computer={owner} remote={owner.remote} />;
}

function Read({
  computer,
  remote,
  name,
  picker,
  back,
}: HostProps & {
  computer: ComputerClient;
  remote: NonNullable<ComputerClient["remote"]>;
}) {
  const { reading, unsupported } = useReading(remote);
  const chats = useChatTitles(computer, reading);
  const stop = useCallback(
    (targets: readonly Target[]) => end(computer, targets),
    [computer],
  );
  if (unsupported)
    return (
      <Instead picker={picker}>
        <EmptyState
          symbol="exclamationmark.arrow.triangle.2.circlepath"
          title={`${name} can’t report its processes`}
          detail="It’s running an older Traycer host. Update it to see its processes here."
          action={back}
        />
      </Instead>
    );
  if (reading.sampledAt === null)
    return <Wait picker={picker} words={`Waiting for ${name}…`} />;
  return (
    <Processes
      reading={reading}
      hostId={remote.hostId}
      chats={chats}
      picker={picker}
      end={stop}
    />
  );
}

function Sample({ computer }: { computer: ComputerClient }) {
  const [sample, setSample] = useState<SampleReading | null>(null);
  useEffect(() => {
    let active = true;
    void sampleReading(computer).then((value) => {
      if (active) setSample(value);
    });
    return () => {
      active = false;
    };
  }, [computer]);
  const chats = useMemo(
    () =>
      new Map(
        sample?.busy.flatMap((entry) =>
          entry.chats.map((chat): [string, string] => [
            chatKey(entry.task.id, chat.id),
            chat.title,
          ]),
        ),
      ),
    [sample],
  );
  return sample ? (
    <Processes
      reading={sample.reading}
      hostId="sample"
      chats={chats}
      picker={null}
      end={null}
    />
  ) : null;
}

function HostPicker({
  name,
  items,
}: {
  name: string;
  items: readonly MenuItem[];
}) {
  const { colors } = useAppearance();
  return (
    <MenuButton items={items} style={styles.picker}>
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={`Host, ${name}`}
        style={styles.host}
      >
        <Symbol name="desktopcomputer" size={15} color={colors.muted} />
        <AppText kind="subhead" weight="600" numberOfLines={1}>
          {name}
        </AppText>
        <Symbol
          name="chevron.up.chevron.down"
          size={11}
          weight="semibold"
          color={colors.muted}
        />
      </View>
    </MenuButton>
  );
}

/** What stands in the sheet when there is no reading to show. */
function Instead({
  picker,
  children,
}: {
  picker: ReactNode;
  children: ReactNode;
}) {
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic">
      {picker}
      {children}
    </ScrollView>
  );
}
function Wait({ picker, words }: { picker: ReactNode; words: string }) {
  return (
    <Instead picker={picker}>
      <View style={styles.wait}>
        <ActivityIndicator />
        <AppText kind="subhead" tone="muted">
          {words}
        </AppText>
      </View>
    </Instead>
  );
}

const styles = StyleSheet.create({
  picker: { alignSelf: "flex-start", marginLeft: 16 },
  host: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 44,
  },
  wait: { alignItems: "center", gap: 10, paddingVertical: 48 },
});
