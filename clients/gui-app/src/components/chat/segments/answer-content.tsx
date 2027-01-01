import { use, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  ComposerContentRenderer,
  type ComposerContentRenderVariant,
} from "@/components/chat/composer/content-renderer";
import {
  answerMentionDoc,
  NO_TASK_TITLES,
  unnamedTaskIds,
} from "@/components/chat/segments/answer-mention-doc";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useTaskTitles } from "@/components/settings/panels/use-worktree-task-titles";
import { subscribeToMentionNames } from "@/hooks/composer/use-mention-names-in-text";
import { useTaskRecordRequester } from "@/hooks/epic/use-task-record-requester";
import { subscribeToBrowserSessionsCoordinators } from "@/lib/browser-view/sessions/browser-sessions-coordinator";
import { subscribeToCloudTaskListCaches } from "@/lib/cloud-epic-tasks-query/cache";
import {
  useHostBinding,
  useOptionalHostClient,
  type HostRpcRegistry,
} from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { queryClient } from "@/lib/query-client";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

interface AnswerContentProps {
  /** The answer as the host recorded it. */
  readonly text: string;
  readonly variant: ComposerContentRenderVariant;
  readonly className: string | undefined;
  /** What an answer that mentions nothing draws. */
  readonly plain: ReactNode;
}

/** The tile's computer in a tile, and the app's own outside one. */
function useSurfaceHostClient(): HostClient<HostRpcRegistry> | null {
  const tileHostId = use(TabHostContext);
  const binding = useHostBinding();
  const appClient = useOptionalHostClient();
  return useMemo(
    () =>
      tileHostId === null
        ? appClient
        : resolveNamedHostClient(binding, tileHostId),
    [appClient, binding, tileHostId],
  );
}

/** A sent answer, with each mention in it as its chip. */
export function AnswerContent(props: AnswerContentProps): ReactNode {
  const doc = useAnswerMentionDoc(props.text, NO_TASK_TITLES);
  const hasQueryClient = use(QueryClientContext) !== undefined;
  if (doc === null) return props.plain;
  const taskIds = unnamedTaskIds(doc);
  // A sample transcript has no query client to look a title up through.
  return taskIds.length > 0 && hasQueryClient ? (
    <UnnamedAnswerContent {...props} doc={doc} taskIds={taskIds} />
  ) : (
    <AnswerDoc {...props} doc={doc} />
  );
}

interface UnnamedAnswerContentProps extends AnswerContentProps {
  readonly doc: JsonContent;
  readonly taskIds: ReadonlyArray<string>;
}

/** An answer that mentions a task this window holds no title for. */
function UnnamedAnswerContent(props: UnnamedAnswerContentProps): ReactNode {
  const hostClient = useTaskRecordRequester(useSurfaceHostClient());
  return hostClient === null ? (
    <AnswerDoc {...props} />
  ) : (
    <LookedUpAnswerContent {...props} hostClient={hostClient} />
  );
}

function LookedUpAnswerContent(
  props: UnnamedAnswerContentProps & {
    readonly hostClient: HostClient<HostRpcRegistry>;
  },
): ReactNode {
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const titles = useTaskTitles(
    props.hostClient,
    props.taskIds,
    cloudAuthorized,
  );
  const doc = useAnswerMentionDoc(props.text, titles);
  return <AnswerDoc {...props} doc={doc ?? props.doc} />;
}

function AnswerDoc(
  props: AnswerContentProps & { readonly doc: JsonContent },
): ReactNode {
  return (
    <ComposerContentRenderer
      content={props.doc}
      variant={props.variant}
      className={props.className}
      testId={undefined}
    />
  );
}

/** `answerMentionDoc`, following the names it reads; the same doc while they stand. */
function useAnswerMentionDoc(
  text: string,
  titles: ReadonlyMap<string, string>,
): JsonContent | null {
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  const mentions = answerMentionDoc(text, titles) !== null;
  const subscribe = useCallback(
    (listener: () => void): (() => void) => {
      if (!mentions) return () => undefined;
      const stops = [
        subscribeToBrowserSessionsCoordinators(listener),
        subscribeToMentionNames(text, listener),
        ...(userId === null
          ? []
          : [
              subscribeToCloudTaskListCaches(
                queryClient,
                { hostId: null, userId },
                listener,
              ),
            ]),
      ];
      return () => {
        for (const stop of stops) stop();
      };
    },
    [mentions, text, userId],
  );
  const heldRef = useRef<{
    readonly key: string;
    readonly doc: JsonContent | null;
  } | null>(null);
  const getSnapshot = useCallback((): JsonContent | null => {
    const doc = answerMentionDoc(text, titles);
    const key = JSON.stringify(doc);
    if (heldRef.current?.key === key) return heldRef.current.doc;
    heldRef.current = { key, doc };
    return doc;
  }, [text, titles]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
