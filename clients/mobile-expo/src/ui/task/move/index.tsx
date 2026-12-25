import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import type { ComputerClient, Task } from "../../../client";
import { AppText, EmptyState } from "../../shell/controls";
import { useNavigator, type Navigator } from "../../shell/navigator";
import { Group, Row, SkeletonRows } from "../../shell/rows";
import { useTaskLive } from "../live";
import { useMoveOffer, type TaskMoveTeam } from "./offer";
import { MoveToPerson } from "./Person";
import { openReview, type Destination } from "./reads";
import { MoveReview } from "./Review";

export { MoveBar } from "./Bar";
export { MoveRequest, openMoveRequest } from "./MoveRequest";
export { MoveSetup } from "./Setup";
export { useMoveOffer, type TaskMoveTeam };

type TaskRef = Pick<Task, "id" | "title">;

/** Asks where to move a task, over whatever is in front. */
export function openMove(
  navigator: Navigator,
  computer: ComputerClient,
  task: TaskRef,
): void {
  navigator.present({
    title: "Move to…",
    detents: "full",
    render: () => <MoveTask computer={computer} task={task} />,
  });
}

/** The review of a move to one team, over whatever is in front. */
export function openTaskMove(
  navigator: Navigator,
  computer: ComputerClient,
  input: {
    readonly taskId: string;
    readonly taskTitle: string | null;
    readonly environmentId: string;
    readonly teamName: string;
  },
): void {
  navigator.present({
    title: "Move",
    detents: "full",
    render: () => (
      <NewReview
        computer={computer}
        task={{ id: input.taskId, title: input.taskTitle ?? "this task" }}
        destination={{
          environmentId: input.environmentId,
          name: input.teamName,
          toPerson: false,
        }}
      />
    ),
  });
}

/**
 * The teams the person can move the task to now. Empty while that is being
 * read, and when they can't move it or the server moves no tasks.
 */
export function useTaskMoveTargets(
  computer: ComputerClient,
  taskId: string,
): readonly TaskMoveTeam[] {
  const { live } = useTaskLive(computer, taskId);
  return useMoveOffer(computer, taskId, live).targets;
}

/** One review for as long as its screen is open. */
function NewReview({
  computer,
  task,
  destination,
}: {
  computer: ComputerClient;
  task: TaskRef;
  destination: Destination;
}) {
  const [review] = useState(() =>
    openReview(computer, task, destination, globalThis.crypto.randomUUID()),
  );
  return <MoveReview review={review} asked={null} />;
}

/**
 * Where a task can move: the person's other teams, or a member of the team
 * that owns it. The content of a sheet. The task need not be open.
 */
export function MoveTask({
  computer,
  task,
}: {
  computer: ComputerClient;
  task: TaskRef;
}) {
  const go = useNavigator();
  const { live } = useTaskLive(computer, task.id);
  const offer = useMoveOffer(computer, task.id, live);
  const { targets, toPerson } = offer;
  if (offer.failed)
    return (
      <EmptyState
        symbol="exclamationmark.triangle"
        title="Couldn’t load where this task can move"
        action={{ label: "Try again", onPress: offer.retry }}
      />
    );
  if (offer.offered === false)
    return (
      <EmptyState
        symbol="arrow.right.square"
        title="This task can’t move now"
        detail="Its owner can move it to a team they are an Admin or Editor of. An Admin can move a team’s task."
      />
    );
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.page}
    >
      <View style={styles.words}>
        <AppText kind="subhead" tone="muted">
          Choose who will own and pay for “{task.title}”. You check the move
          before it starts.
        </AppText>
      </View>
      {offer.offered === null ? (
        <Group>
          <SkeletonRows count={3} />
        </Group>
      ) : (
        <>
          {targets.length > 0 && (
            <Group title="Teams">
              {targets.map((team) => (
                <Row
                  key={team.environmentId}
                  title={team.name}
                  symbol="person.3"
                  trailing="chevron"
                  onPress={() =>
                    go.push({
                      title: "Move",
                      render: () => (
                        <NewReview
                          computer={computer}
                          task={task}
                          destination={{
                            environmentId: team.environmentId,
                            name: team.name,
                            toPerson: false,
                          }}
                        />
                      ),
                    })
                  }
                />
              ))}
            </Group>
          )}
          {toPerson !== null && (
            <Group>
              <Row
                title="A person…"
                subtitle={`Someone in ${toPerson.name}, who must accept`}
                symbol="person"
                trailing="chevron"
                onPress={() =>
                  go.push({
                    title: "Move",
                    render: () => (
                      <MoveToPerson
                        computer={computer}
                        task={task}
                        team={toPerson}
                      />
                    ),
                  })
                }
              />
            </Group>
          )}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { paddingTop: 12, paddingBottom: 28, gap: 18 },
  words: { paddingHorizontal: 20 },
});
