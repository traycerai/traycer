import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { FilePlus2 } from "lucide-react";
import { prosemirrorJSONToYXmlFragment } from "@tiptap/y-tiptap";
import { MAX_ARTIFACT_IMAGE_BYTES } from "@traycer/protocol/host/epic/unary-schemas";
import * as Y from "yjs";
import { Button } from "@/components/ui/button";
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
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
import {
  artifactImageRefusal,
  finishOwedArtifactImage,
  finishOwedArtifactImageAfterReadOnly,
  isReadOnlyAnswer,
  type OwedArtifactImage,
} from "@/lib/artifacts/owed-artifact-images";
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

export function AddImageToArtifactButton(props: {
  readonly source: AddToArtifactImageSource;
  readonly alt: string;
  readonly className: string | undefined;
}): ReactNode {
  const epicId = useOpenEpicId();
  const handle = useOpenEpicHandle();
  const operations = useArtifactImageOperations(epicId);
  const records = useEpicArtifactRecords();
  const artifacts = useMemo(
    () => records.filter((record) => isMarkdownArtifactKind(record.type)),
    [records],
  );
  const [open, setOpen] = useState(false);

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
    const clientBytes: { value: Uint8Array | null } = { value: null };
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
          : await prepareClientImage(props.source.url, (bytes) => {
              clientBytes.value = bytes;
              return prepare(() => operations.prepareBytes(client, bytes));
            });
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
          const bytes = clientBytes.value;
          if (
            !writePressEnded(write) &&
            artifactImageRefusal({ error }) === null &&
            bytes !== null
          ) {
            const owed: OwedArtifactImage = {
              epicId,
              artifactId,
              userId: handle.userId,
              bytes,
              src: prepared.src,
              attachmentHash: prepared.attachmentHash,
            };
            if (isReadOnlyAnswer(error))
              void finishOwedArtifactImageAfterReadOnly(owed, client);
            else void finishOwedArtifactImage(owed);
            return;
          }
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
        <div className="max-h-[min(50vh,20rem)] overflow-y-auto">
          {artifacts.length === 0 ? (
            <p className="px-2 py-3 text-ui-sm text-muted-foreground">
              No artifacts available.
            </p>
          ) : (
            artifacts.map((artifact) => (
              <button
                key={artifact.id}
                type="button"
                className="flex w-full items-center rounded-md px-2 py-1.5 text-left text-ui-sm hover:bg-accent disabled:opacity-60"
                disabled={addMutation.isPending}
                onClick={() => addMutation.mutate(artifact.id)}
              >
                <span className="truncate">{artifact.name}</span>
                {addMutation.isPending &&
                addMutation.variables === artifact.id ? (
                  <AgentSpinningDots
                    className="ml-auto"
                    testId={undefined}
                    variant={undefined}
                    tone="muted"
                  />
                ) : null}
              </button>
            ))
          )}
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
