import { useEffect, useState } from "react";
import {
  queryOptions,
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  TaskMove,
  TaskMoveStatus,
} from "@traycer/protocol/environment/environment-operations";
import { authorizedHomes } from "@/components/environments/authorized-homes";
import { environmentLabel } from "@/components/environments/environment-view";
import type { TaskHome } from "@/components/environments/task-environment-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useVerifiedSession } from "@/hooks/auth/use-verified-session";
import { scopedIdentity } from "@/hooks/environment/scoped-authn";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { useHostBinding } from "@/lib/host";
import {
  taskMoveMutationKeys,
  taskMoveQueryKeys,
} from "@/lib/query-keys/task-move-query-keys";
import { rereadMovedTask } from "@/lib/task-move/reread-moved-task";
import {
  canConfirmMove,
  confirmTaskMove,
  currentMoveSession,
  previewTaskMove,
  readMoveComputers,
  readMoveStatus,
  type MoveRoute,
  type MoveSession,
} from "@/lib/task-move/scoped-task-move";
import { taskMoveRefusalSentence } from "@/lib/task-move/task-move-overview";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  useTaskMoveDialogStore,
  type TaskMoveDialogTarget,
} from "@/stores/task-move/task-move-dialog-store";
import {
  EnvironmentMoveDialog,
  type TaskDestinationPreview,
} from "./environment-move-dialog";
import {
  moveDestinations,
  moveDisclosure,
} from "./environment-move-disclosure";

interface ReviewProps {
  readonly target: TaskMoveDialogTarget;
  readonly sourceId: string;
  readonly title: string;
  readonly onClose: () => void;
  readonly openTask: () => void;
}

const readFailure = "This move couldn't be checked. Check again in a moment.";

export function EnvironmentMoveReview(props: ReviewProps) {
  const auth = useHostBinding()?.auth;
  const sessionKey = useVerifiedSession();
  const [opening] = useState(sessionKey);
  const identity = scopedIdentity(
    useAuthStore((state) => state.contextMetadata),
  );
  const teams = useAuthStore((state) => state.shareableTeams);
  if (!auth || !identity || !sessionKey || sessionKey !== opening)
    return (
      <MoveNotice message={readFailure} close={props.onClose} retry={null} />
    );
  const homes = authorizedHomes(identity.directory, teams, identity.userId);
  return (
    <MoveForm
      {...props}
      session={{ identity, auth, sessionKey }}
      homes={homes}
    />
  );
}

function resolveMoveRoute(
  { homes, session, sourceId, target }: MoveFormProps,
  destinationId: string,
) {
  const { taskId } = target;
  const { identity } = session;
  const source = homes.find((row) => row.id === sourceId);
  const destinations = source
    ? moveDestinations(homes, source, target.personalDestinationId)
    : [];
  const destination = destinations.find((row) => row.id === destinationId);
  const from = identity.directory.authorized.find(
    (entry) => entry.environmentId === sourceId,
  );
  const to = identity.directory.authorized.find(
    (entry) => entry.environmentId === destinationId,
  );
  const route: MoveRoute | null =
    source &&
    destination &&
    from &&
    to &&
    sourceId !== destinationId &&
    from.capabilities.includes("moveTaskOut") &&
    to.capabilities.includes("moveTaskIn") &&
    to.capabilities.includes("useComputer")
      ? { source: from, destination: to, taskId }
      : null;
  return { source, destination, destinations, route };
}

interface PreviewInput {
  session: MoveSession;
  route: MoveRoute | null;
  locked: boolean;
  selectedHostId: string | null;
  attempt: number;
}

function useMoveComputers({
  session,
  route,
  locked,
  selectedHostId,
  attempt,
}: PreviewInput) {
  const { identity, sessionKey } = session;
  const key = [
    ...taskMoveQueryKeys.previews(),
    "environment",
    sessionKey,
    identity.actingEnvironmentId,
    route,
    attempt,
  ];
  const meta = signInReadMeta(identity.userId, null);
  const computers = useQuery(
    queryOptions({
      queryKey: [...key, "computers"],
      meta,
      enabled: !locked && route !== null,
      retry: false,
      gcTime: 0,
      queryFn: route ? readMoveComputers.bind(null, session, route) : skipToken,
    }),
  );
  const options = computers.data?.options ?? [];
  const hostId =
    selectedHostId ??
    options.find((row) => row.dotKind === "online")?.hostId ??
    options.at(0)?.hostId;
  const receiver = options.some((row) => row.hostId === hostId)
    ? computers.data?.bindings.find((row) => row.hostId === hostId)
    : undefined;
  return { computers, receiver, key, meta, options, hostId };
}

function useMovePreview(input: PreviewInput) {
  const { session, route, locked } = input;
  const { computers, receiver, key, meta, options, hostId } =
    useMoveComputers(input);
  const review = useQuery(
    queryOptions({
      queryKey: [...key, "preview", receiver],
      meta,
      enabled: !!route && !!receiver && !computers.isError && !locked,
      retry: false,
      gcTime: 0,
      structuralSharing: false,
      queryFn:
        route && receiver
          ? previewTaskMove.bind(null, session, route, receiver)
          : skipToken,
    }),
  );

  return { computers, review, receiver, options, hostId };
}

function reviewDisplay(
  source: TaskHome,
  destination: TaskHome,
  route: MoveRoute,
  {
    data,
    failed,
    loading,
    empty,
  }: {
    data: TaskMove | undefined;
    failed: boolean;
    loading: boolean;
    empty: boolean;
  },
) {
  const preview = failed || loading ? undefined : data;
  const disclosure =
    preview &&
    moveDisclosure(source, destination, route.destination.audience, preview);
  const approved = !!preview && !!disclosure && canConfirmMove(preview);
  let description = "";
  if (failed) description = readFailure;
  else if (disclosure && approved) description = disclosure.description;
  else if (!loading)
    description = taskMoveRefusalSentence(
      preview?.canAdopt === false || empty ? "TARGET_HOST_INVALID" : "UNKNOWN",
      destination.name,
    );
  return { description, approved, preview, disclosure };
}

function reviewDetails(
  disclosure:
    | Pick<TaskDestinationPreview, "audience" | "changes" | "bots">
    | null
    | undefined,
  preview: TaskMove | undefined,
) {
  return {
    audience: disclosure?.audience ?? "",
    changes: disclosure?.changes ?? "",
    bots: disclosure?.bots ?? [],
    hasSandboxes: (preview?.excludedSandboxes.length ?? 0) > 0,
  };
}

type MoveFormProps = ReviewProps & {
  session: MoveSession;
  homes: readonly TaskHome[];
};
function MoveForm(props: MoveFormProps) {
  const { session, target } = props;
  const [attempt, setAttempt] = useState(0);
  const [selection, pick] = useState<{
    environmentId: string;
    hostId: string | null;
  }>({ environmentId: target.environmentId, hostId: null });
  const destinationId = selection.environmentId;
  const { source, destination, destinations, route } = resolveMoveRoute(
    props,
    destinationId,
  );
  const slot = useWriteSlot<"confirm">();
  const write = useMutation({
    mutationKey: taskMoveMutationKeys.send(),
    gcTime: 0,
    retry: false,
    mutationFn: ({
      session,
      route,
      preview,
    }: {
      op: "start";
      session: MoveSession;
      route: MoveRoute;
      preview: TaskMove;
    }) => confirmTaskMove(session, route, preview),
  });
  const locked = slot.holder !== null || write.isPending || write.isSuccess;
  const { computers, review, receiver, options, hostId } = useMovePreview({
    session,
    route,
    locked: locked || write.isError,
    selectedHostId: selection.hostId,
    attempt,
  });
  if (write.isSuccess)
    return (
      <MoveFollow
        {...props}
        session={session}
        preview={write.variables.preview}
        initial={write.data}
        retryPreview={() => {
          write.reset();
          setAttempt((value) => value + 1);
        }}
        destination={destination}
      />
    );
  if (!source || !destination || !route)
    return (
      <MoveNotice
        message={taskMoveRefusalSentence("UNKNOWN", target.teamName)}
        close={props.onClose}
        retry={null}
      />
    );
  const failed = computers.isError || review.isError || write.isError;
  const loading = computers.isFetching || review.isFetching;
  const { description, preview, approved, disclosure } = reviewDisplay(
    source,
    destination,
    route,
    {
      data: receiver ? review.data : undefined,
      failed,
      loading,
      empty: options.length === 0,
    },
  );
  return (
    <EnvironmentMoveDialog
      title={props.title}
      source={source}
      destinations={destinations}
      pending={locked}
      loading={loading}
      onRetry={
        failed
          ? () => {
              write.reset();
              if (computers.isError || write.isError || !receiver)
                void computers.refetch();
              else void review.refetch();
            }
          : null
      }
      preview={{
        destinationId,
        computerId: hostId ?? "",
        computers: options,
        adoptionAllowed: approved,
        description,
        ...reviewDetails(disclosure, preview),
      }}
      onClose={() => {
        if (!slot.isHeld() && !locked) props.onClose();
      }}
      onTarget={(environmentId) => {
        if (!slot.isHeld()) {
          write.reset();
          pick({ environmentId, hostId: null });
        }
      }}
      onComputer={(hostId) => {
        if (!slot.isHeld()) {
          write.reset();
          pick({ environmentId: destinationId, hostId });
        }
      }}
      onConfirm={() => {
        if (!approved || !preview || locked || !currentMoveSession(session))
          return;
        const release = slot.take("confirm");
        if (!release) return;
        write.mutate(
          { op: "start", session, route, preview },
          { onSettled: release },
        );
      }}
    />
  );
}

function finished(status: TaskMoveStatus | null | undefined) {
  return (
    status?.state === "ready" ||
    status?.state === "blocked" ||
    status?.state === "cancelled"
  );
}

function MoveFollow(
  props: ReviewProps & {
    session: MoveSession;
    preview: TaskMove;
    initial: TaskMoveStatus | null;
    retryPreview: () => void;
    destination: TaskHome | undefined;
  },
) {
  const { session, preview, initial, destination, openTask, target } = props;
  const queryClient = useQueryClient();
  const {
    operation: { operationId },
    moveId,
    home: { taskId },
  } = preview;
  const viewer = session.identity.userId;
  const status = useQuery(
    queryOptions<TaskMoveStatus>({
      queryKey: [
        ...taskMoveQueryKeys.move(viewer, taskId),
        "status",
        session.sessionKey,
        operationId,
        moveId,
      ],
      meta: signInReadMeta(viewer, null),
      enabled: !finished(initial) && !!destination,
      queryFn: readMoveStatus.bind(null, session, preview),
      retry: false,
      gcTime: 0,
      refetchInterval: (query) =>
        finished(query.state.data) || query.state.status === "error"
          ? false
          : 2000,
    }),
  );
  const result = status.data ?? initial;
  useEffect(() => {
    if (
      result?.state !== "ready" ||
      !destination ||
      !currentMoveSession(session)
    )
      return;
    const store = useTaskMoveDialogStore.getState();
    if (store.target !== target) return;
    store.showStarted({
      viewerId: viewer,
      taskId,
      moveId,
      teamName: environmentLabel(destination),
    });
    rereadMovedTask(queryClient, taskId, viewer);
    void queryClient.invalidateQueries({
      queryKey: taskMoveQueryKeys.move(viewer, taskId),
      exact: true,
    });
    openTask();
  }, [
    result,
    destination,
    session,
    target,
    taskId,
    moveId,
    queryClient,
    viewer,
    openTask,
  ]);
  if (result?.state === "cancelled")
    return (
      <MoveNotice
        message="The move didn't start. Check it, then press Move again."
        close={props.onClose}
        retry={props.retryPreview}
      />
    );
  if (!destination || status.isError)
    return (
      <MoveNotice
        message={readFailure}
        close={props.onClose}
        retry={destination ? () => void status.refetch() : null}
      />
    );
  if (result?.state === "blocked")
    return (
      <MoveNotice
        message={readFailure}
        close={props.onClose}
        retry={() => void status.refetch()}
      />
    );
  return (
    <MoveNotice
      message={`Moving to ${destination.name}…`}
      close={null}
      retry={null}
    />
  );
}

function MoveNotice(props: {
  message: string;
  close: (() => void) | null;
  retry: (() => void) | null;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.close?.();
      }}
    >
      <DialogContent showCloseButton={props.close !== null}>
        <DialogHeader>
          <DialogTitle>Move</DialogTitle>
          <DialogDescription>{props.message}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          {props.close ? (
            <Button variant="ghost" onClick={props.close}>
              Close
            </Button>
          ) : (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          )}
          {props.retry ? (
            <Button onClick={props.retry}>Check again</Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
