import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Chip, EmptyState } from "../../../parts";
import { useBar } from "../../../shell/bar";
import { SandboxTile } from "../../../tools/sandbox";
import { useSession } from "../../segments/cards/session";
import { BackgroundList } from "./BackgroundList";
import {
  type SectionKey,
  useBackground,
  useChangedFiles,
  useGoal,
  useSandboxes,
  useTodo,
  useWork,
  useWorkers,
  type WorkPlace,
} from "./data";
import { FileList } from "./FileList";
import { GoalView, TodoList } from "./Plan";
import { PullList } from "./PullList";
import { usePulls } from "./pulls";
import { WorkerList } from "./WorkerList";

/** The chat's work, one list at a time. It stays current while it is open. */
export function WorkSheet({
  place,
  first,
}: {
  place: WorkPlace;
  first: SectionKey;
}) {
  const sections = useWork(place, useSession());
  const [picked, pick] = useState(first);
  const section =
    sections.find(({ key }) => key === picked) ?? sections.at(0) ?? null;
  useBar({ title: section?.name ?? "Work" });
  if (section === null)
    return <EmptyState symbol="checkmark.circle" title="Nothing left here" />;
  return (
    <View style={styles.fill}>
      {sections.length > 1 && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          accessibilityRole="tablist"
          style={styles.tabs}
          contentContainerStyle={styles.tabRow}
        >
          {sections.map(({ key, name, symbol, words, tone }) => (
            <Chip
              key={key}
              label={
                key === "files" || key === "todo" || key === "goal"
                  ? name
                  : words
              }
              symbol={symbol}
              tone={tone}
              selected={key === section.key}
              onPress={() => pick(key)}
            />
          ))}
        </ScrollView>
      )}
      <Section place={place} section={section.key} />
    </View>
  );
}

function Section({
  place,
  section,
}: {
  place: WorkPlace;
  section: SectionKey;
}) {
  switch (section) {
    case "failed":
    case "working":
      return <Workers place={place} section={section} />;
    case "files":
      return <Files place={place} />;
    case "pulls":
      return <Pulls place={place} />;
    case "background":
      return <Background place={place} />;
    case "sandboxes":
      return <Sandboxes place={place} />;
    case "todo":
      return <Todo />;
    case "goal":
      return <Goal place={place} />;
  }
}

function Workers({
  place,
  section,
}: {
  place: WorkPlace;
  section: "failed" | "working";
}) {
  const lists = useWorkers(place, true);
  return <WorkerList place={place} workers={lists[section]} />;
}

function Files({ place }: { place: WorkPlace }) {
  return <FileList place={place} files={useChangedFiles(useSession())} />;
}

function Pulls({ place }: { place: WorkPlace }) {
  return <PullList place={place} pulls={usePulls(place, true)} />;
}

function Background({ place }: { place: WorkPlace }) {
  return (
    <BackgroundList place={place} background={useBackground(useSession())} />
  );
}

function Sandboxes({ place }: { place: WorkPlace }) {
  const sandboxes = useSandboxes(place, true);
  return (
    <ScrollView contentContainerStyle={styles.tiles}>
      {sandboxes.map((sandbox) => (
        <SandboxTile
          key={sandbox.id}
          taskId={place.taskId}
          sandbox={{
            sandboxId: sandbox.id,
            hostId: sandbox.hostId,
            name: sandbox.displayName,
            os: sandbox.os,
            cpus: sandbox.cpus,
            memoryMb: sandbox.memoryMb,
          }}
        />
      ))}
    </ScrollView>
  );
}

function Todo() {
  const todo = useTodo(useSession());
  return todo === null ? null : <TodoList items={todo.items} />;
}

function Goal({ place }: { place: WorkPlace }) {
  const goal = useGoal(useSession());
  return goal === null ? null : <GoalView place={place} goal={goal} />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  tabs: { flexGrow: 0 },
  tabRow: { paddingHorizontal: 16, paddingBottom: 10, gap: 8 },
  tiles: { padding: 16, gap: 12 },
});
