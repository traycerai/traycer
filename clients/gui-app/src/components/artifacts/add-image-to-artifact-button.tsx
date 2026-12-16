import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { FilePlus2 } from "lucide-react";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import { MAX_ARTIFACT_IMAGE_BYTES } from "@traycer/protocol/host/epic/unary-schemas";
import * as Y from "yjs";
import { EPIC_INDEX_MAX_SEARCH_HITS } from "@traycer/protocol/host/epic/index-questions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { artifactDocumentBundle } from "@/editor-core/artifact-document-bundle";
import { commitArtifactImageWithRetry } from "@/hooks/artifacts/commit-artifact-image-with-retry";
import {
  FINISH_ARTIFACT_IMAGE_METHOD,
  PREPARE_ARTIFACT_IMAGE_METHOD,
  useArtifactImageOperations,
  type ArtifactImagePreparation,
} from "@/hooks/artifacts/use-artifact-image-operations";
import {
  isMarkdownArtifactKind,
  MARKDOWN_ARTIFACT_KINDS,
} from "@/lib/artifacts/node-display";
import { displayTitle } from "@/lib/display-title";
import { useEpicIndexSearchTitles } from "@/hooks/epic/use-epic-index-search-titles-query";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useDebouncedValue } from "@/hooks/ui/use-debounced-value";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  ArtifactBodyUnavailableError,
  holdArtifactBody,
  type ArtifactBodyHold,
} from "@/lib/epic-replica-reads";
import { useEpicArtifactRecords, useOpenEpicId } from "@/lib/epic-selectors";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { cn } from "@/lib/utils";
import { epicMutationKeys } from "@/lib/query-keys";
import {
  reportedSaveFailure,
  SettingsSaveSignInEndedError,
} from "@/lib/environment/settings-save-follow";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  failedOnPress,
  pressEndedError,
  sendOnPress,
  useWritePress,
  writePressEnded,
  type WritePress,
} from "@/hooks/use-write-press";
import {
  isUnsyncedExitFenceHeld,
  rollbackAdmittedBodyWrite,
  runEpicWrite,
} from "@/lib/windows/unsynced-exit-fence";

export type AddToArtifactImageSource =
  | { readonly kind: "client"; readonly url: string }
  | { readonly kind: "remote"; readonly url: string };

/**
 * Holds `artifactId`'s body on the task's session as mounted when the hold
 * completes, and starts `write` on that body in the same continuation as the
 * last check, so no replacement can land between them. The session can be
 * replaced in place while the image uploads or while its body is held, and an
 * image appended to a retired session's body never reaches its successor. The
 * session has to be on the computer that prepared the image, `handle`'s.
 *
 * A hold that a replacement overtook is released and taken again on the
 * successor, and so is one the retired session refused while it was torn
 * down. The body stays held until `write` settles.
 *
 * The write is refused while an exit has input fenced, and it is registered as
 * an admitted write otherwise, so an exit waits for its commit or rollback.
 */
async function writeToMountedBody(
  handle: OpenEpicStoreHandle,
  artifactId: string,
  write: (fragment: Y.XmlFragment) => Promise<void>,
): Promise<void> {
  const registry = getOpenEpicRegistry();
  let session = registry.peek(handle.epicId) ?? handle;
  for (;;) {
    if (session.hostId !== handle.hostId) {
      throw new Error(
        "The task moved while the image was uploading. Add it again.",
      );
    }
    let body: ArtifactBodyHold;
    try {
      body = await holdArtifactBody(
        session,
        artifactId,
        // An interactive edit on a body the user is looking at - exactly the
        // case the cooldown is a good bet for.
        "linger",
      );
    } catch (cause: unknown) {
      const mounted = registry.peek(handle.epicId) ?? session;
      if (mounted !== session) {
        session = mounted;
        continue;
      }
      if (cause instanceof ArtifactBodyUnavailableError) {
        throw new Error("This artifact is not available for editing.");
      }
      throw cause;
    }
    const mounted = registry.peek(handle.epicId) ?? session;
    if (mounted === session) {
      try {
        if (isUnsyncedExitFenceHeld()) throw new Error("Please try again.");
        await runEpicWrite(() => write(body.fragment));
      } finally {
        body.release();
      }
      return;
    }
    body.release();
    session = mounted;
  }
}

const ADD_FAILED = "Please try again.";

/** Matches the sidebar's search debounce: one request per typed word. */
const SEARCH_DEBOUNCE_MS = 200;

interface ArtifactChoice {
  readonly id: string;
  readonly title: string;
}

/**
 * The markdown artifacts the image can go to. A task read through the index
 * lane holds no artifact list, so there they are the serving computer's
 * title-search hits for what the person typed, in its order; otherwise they
 * are the task's own markdown artifacts.
 */
type ArtifactChoices =
  | {
      readonly state: "listed";
      readonly artifacts: readonly ArtifactChoice[];
      /** What the person typed, `""` with no search field. */
      readonly query: string;
    }
  | { readonly state: "waiting" }
  | { readonly state: "failed" };

function useArtifactChoices(
  epicId: string,
  open: boolean,
  query: string,
): ArtifactChoices {
  const indexSession = useArtifactIndexSession();
  const sessionHostClient = useEpicSessionHostClient();
  const records = useEpicArtifactRecords();
  const debouncedQuery = useDebouncedValue(query.trim(), SEARCH_DEBOUNCE_MS);
  const titleSearch = useEpicIndexSearchTitles({
    session: indexSession,
    client: sessionHostClient,
    epicId,
    query: debouncedQuery,
    kinds: MARKDOWN_ARTIFACT_KINDS,
    limit: EPIC_INDEX_MAX_SEARCH_HITS,
    enabled: open,
  });
  const answer = titleSearch.data;
  const titleSearchFailed = titleSearch.isError;
  return useMemo((): ArtifactChoices => {
    if (indexSession === null) {
      return {
        state: "listed",
        artifacts: records.flatMap((record) =>
          isMarkdownArtifactKind(record.type)
            ? [{ id: record.id, title: record.name }]
            : [],
        ),
        query: "",
      };
    }
    if (answer?.kind === "answer") {
      return {
        state: "listed",
        artifacts: answer.hits.map(({ artifact }) => ({
          id: artifact.id,
          title: displayTitle(artifact.title, artifact.kind),
        })),
        query: debouncedQuery,
      };
    }
    return titleSearchFailed ? { state: "failed" } : { state: "waiting" };
  }, [answer, debouncedQuery, indexSession, records, titleSearchFailed]);
}

export function AddImageToArtifactButton(props: {
  readonly source: AddToArtifactImageSource;
  readonly alt: string;
  readonly className: string | undefined;
}): ReactNode {
  const epicId = useOpenEpicId();
  const handle = useOpenEpicHandle();
  const operations = useArtifactImageOperations(epicId);
  const searchable = useArtifactIndexSession() !== null;
  const [open, setOpenState] = useState(false);
  const [query, setQuery] = useState("");
  const choices = useArtifactChoices(epicId, open, query);
  // Each opening starts a fresh search.
  const setOpen = (next: boolean): void => {
    setOpenState(next);
    if (!next) setQuery("");
  };

  const capturePress = useWritePress();
  // Every leg waits for the one before it, so each goes out only on the
  // sign-in the person added the image on.
  const addMutation = usePressCapturedMutation<void, Error, string, WritePress>(
    capturePress,
    {
      mutationKey: epicMutationKeys.addImageToArtifact(),
      mutationFn: (artifactId, write) =>
        failedOnPress(write, PREPARE_ARTIFACT_IMAGE_METHOD, ADD_FAILED, () =>
          addOnPress(artifactId, write),
        ),
      onSuccess: () => setOpen(false),
    },
  );
  async function addOnPress(
    artifactId: string,
    write: WritePress,
  ): Promise<void> {
    const client = operations.client;
    const prepare = (
      run: () => Promise<ArtifactImagePreparation>,
    ): Promise<ArtifactImagePreparation> =>
      sendOnPress(write, PREPARE_ARTIFACT_IMAGE_METHOD, null, run);
    let operationId: string | null = null;
    try {
      const prepared =
        props.source.kind === "remote"
          ? await prepare(() =>
              operations.prepareRemote(client, props.source.url),
            )
          : await prepareClientImage(props.source.url, (bytes) =>
              prepare(() => operations.prepareBytes(client, bytes)),
            );
      operationId = prepared.operationId;
      await writeToMountedBody(handle, artifactId, async (fragment) => {
        // The image joins the shared body only while the press's sign-in holds.
        if (writePressEnded(write))
          throw pressEndedError(
            write,
            PREPARE_ARTIFACT_IMAGE_METHOD,
            ADD_FAILED,
            null,
          );
        const rollback = appendArtifactImage(fragment, {
          src: prepared.src,
          alt: props.alt,
          attachmentHash: prepared.attachmentHash,
          mediaType: prepared.mediaType,
        });
        try {
          await commitArtifactImageWithRetry((attempt) =>
            sendOnPress(write, FINISH_ARTIFACT_IMAGE_METHOD, null, () =>
              operations.commit(
                client,
                artifactId,
                prepared.operationId,
                attempt,
              ),
            ),
          );
        } catch (error) {
          rollbackAdmittedBodyWrite(rollback);
          throw error;
        }
      });
      operationId = null;
    } catch (reason) {
      if (operationId !== null) {
        const prepared = operationId;
        await sendOnPress(write, FINISH_ARTIFACT_IMAGE_METHOD, null, () =>
          operations.abort(client, artifactId, prepared),
        ).catch(() => {});
      }
      // A leg its own press refused is this press's, in this popover's words.
      if (reason instanceof SettingsSaveSignInEndedError)
        throw pressEndedError(
          write,
          PREPARE_ARTIFACT_IMAGE_METHOD,
          ADD_FAILED,
          reason.answer,
        );
      throw reason instanceof Error ? reason : new Error(ADD_FAILED);
    }
  }

  if (!operations.supported) return null;
  const addError =
    addMutation.error === null
      ? null
      : reportedSaveFailure(addMutation.error, addMutation.error.message);

  const stopImageClick = (event: MouseEvent): void => event.stopPropagation();

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="icon-sm"
          className={cn(
            "pointer-events-none opacity-0 shadow-sm transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100",
            props.className,
          )}
          aria-label="Add image to artifact"
          onClick={stopImageClick}
        >
          <FilePlus2 className="size-4" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[min(85vw,20rem)]"
        onClick={stopImageClick}
      >
        <p className="px-2 pb-2 text-ui-sm font-medium">Add to artifact</p>
        {searchable ? (
          <div className="px-2 pb-2">
            <Input
              size="sm"
              type="search"
              placeholder="Search artifacts"
              aria-label="Search artifacts"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        ) : null}
        <div className="max-h-[min(50vh,20rem)] overflow-y-auto">
          <ArtifactChoiceList
            choices={choices}
            addingId={addMutation.isPending ? addMutation.variables : null}
            onPick={(artifactId) => addMutation.mutate(artifactId)}
          />
        </div>
        {addError === null ? null : (
          <p
            className="mt-2 border-t border-border px-2 pt-2 text-ui-xs text-destructive"
            role="alert"
          >
            {addError.message}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

function ArtifactChoiceList(props: {
  readonly choices: ArtifactChoices;
  /** The artifact the image is being added to, while it is. */
  readonly addingId: string | null;
  readonly onPick: (artifactId: string) => void;
}): ReactNode {
  const { choices, addingId } = props;
  if (choices.state === "waiting") {
    return (
      <div className="flex justify-center px-2 py-3">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      </div>
    );
  }
  if (choices.state === "failed" || choices.artifacts.length === 0) {
    let notice = "Couldn’t load artifacts.";
    if (choices.state === "listed") {
      notice =
        choices.query.length === 0
          ? "No artifacts available."
          : "No matching artifacts.";
    }
    return (
      <p className="px-2 py-3 text-ui-sm text-muted-foreground">{notice}</p>
    );
  }
  return choices.artifacts.map((artifact) => (
    <button
      key={artifact.id}
      type="button"
      className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-ui-sm hover:bg-accent disabled:opacity-60"
      disabled={addingId !== null}
      onClick={() => props.onPick(artifact.id)}
    >
      <span className="truncate">{artifact.title}</span>
      {addingId === artifact.id ? (
        <AgentSpinningDots
          className="ml-auto"
          testId={undefined}
          variant={undefined}
          tone="muted"
        />
      ) : null}
    </button>
  ));
}

async function prepareClientImage(
  url: string,
  prepareBytes: (bytes: Uint8Array) => Promise<ArtifactImagePreparation>,
): Promise<ArtifactImagePreparation> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("The image bytes are no longer available.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_ARTIFACT_IMAGE_BYTES) {
    throw new Error("The image exceeds the 30 MB artifact image limit.");
  }
  return prepareBytes(bytes);
}

function appendArtifactImage(
  fragment: Y.XmlFragment,
  attrs: {
    readonly src: string;
    readonly alt: string;
    readonly attachmentHash: string;
    readonly mediaType: string;
  },
): () => void {
  const templateDoc = new Y.Doc();
  const template = templateDoc.getXmlFragment("artifact-image");
  prosemirrorJSONToYXmlFragment(
    artifactDocumentBundle.schema,
    { type: "doc", content: [{ type: "image", attrs }] },
    template,
  );
  const node = template.get(0);
  if (!(node instanceof Y.XmlElement)) {
    throw new Error("The artifact image node could not be created.");
  }
  const inserted = node.clone();
  fragment.push([inserted]);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const index = fragment.toArray().indexOf(inserted);
    if (index >= 0) fragment.delete(index, 1);
  };
}
