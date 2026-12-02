import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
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
  useArtifactImageOperations,
  type ArtifactImagePreparation,
} from "@/hooks/artifacts/use-artifact-image-operations";
import { isMarkdownArtifactKind } from "@/lib/artifacts/node-display";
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

export type AddToArtifactImageSource =
  | { readonly kind: "client"; readonly url: string }
  | { readonly kind: "remote"; readonly url: string };

/** An append to a held body: the hold to release, and the append's undo. */
interface AppendedToBody {
  readonly hold: ArtifactBodyHold;
  readonly rollback: () => void;
}

/**
 * Holds `artifactId`'s body on the task's session as mounted when the hold
 * completes, and runs `append` on that body in the same continuation as the
 * last check, so no replacement can land between them. The session can be
 * replaced in place while the image uploads or while its body is held, and an
 * image appended to a retired session's body never reaches its successor. The
 * session has to be on the computer that prepared the image, `handle`'s.
 *
 * A hold that a replacement overtook is released and taken again on the
 * successor, and so is one the retired session refused while it was torn
 * down. The returned hold is the caller's to release.
 */
async function appendToMountedSessionBody(
  handle: OpenEpicStoreHandle,
  artifactId: string,
  append: (fragment: Y.XmlFragment) => () => void,
): Promise<AppendedToBody> {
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
        return { hold: body, rollback: append(body.fragment) };
      } catch (error: unknown) {
        body.release();
        throw error;
      }
    }
    body.release();
    session = mounted;
  }
}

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

  const addMutation = useMutation<void, Error, string>({
    mutationKey: epicMutationKeys.addImageToArtifact(),
    mutationFn: async (artifactId) => {
      let operationId: string | null = null;
      let rollback: (() => void) | null = null;
      try {
        const prepared =
          props.source.kind === "remote"
            ? await operations.prepareRemote(props.source.url)
            : await prepareClientImage(
                props.source.url,
                operations.prepareBytes,
              );
        operationId = prepared.operationId;
        const appended = await appendToMountedSessionBody(
          handle,
          artifactId,
          (fragment) =>
            appendArtifactImage(fragment, {
              src: prepared.src,
              alt: props.alt,
              attachmentHash: prepared.attachmentHash,
              mediaType: prepared.mediaType,
            }),
        );
        rollback = appended.rollback;
        try {
          await commitArtifactImageWithRetry(
            operations.commit,
            artifactId,
            prepared.operationId,
          );
          operationId = null;
        } finally {
          appended.hold.release();
        }
      } catch (reason) {
        rollback?.();
        if (operationId !== null) {
          await operations.abort(artifactId, operationId).catch(() => {});
        }
        throw reason instanceof Error ? reason : new Error("Please try again.");
      }
    },
    onSuccess: () => setOpen(false),
  });

  if (!operations.supported) return null;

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
        {addMutation.error === null ? null : (
          <p
            className="mt-2 border-t border-border px-2 pt-2 text-ui-xs text-destructive"
            role="alert"
          >
            {addMutation.error.message}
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
