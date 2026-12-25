import {
  ArtifactImageOperationUnknownError,
  commitArtifactImageWithRetry,
} from "@/hooks/artifacts/commit-artifact-image-with-retry";
import { ARTIFACT_IMAGE_PREPARE_RESPONSE_TIMEOUT_MS } from "@/lib/host-rpc-policy/artifact-image-prepare-response-timeout";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  FinishArtifactImageResponse,
  PrepareArtifactImageResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { useEffect, useRef, useState } from "react";
import type { Remote } from "../../../live/directory/rpc";
import type { Picked } from "../../chat/composer/attach";
import { prepareImage } from "../../chat/composer/prepare-image";
import { toast } from "../../parts";
import type { ArtifactBody } from "./body";
import { insertPicture, removePart } from "./document/edit";
import { nodeKey } from "./document/node";
import { remember } from "./document/pictures";

interface Target {
  readonly remote: Remote;
  readonly epicId: string;
  readonly artifactId: string;
  readonly write: ArtifactBody["write"];
}

type Prepared = Extract<PrepareArtifactImageResponse, { readonly ok: true }>;

export function canAddPictures(remote: Remote): boolean {
  return (
    remote.unaryVersion("epic.prepareArtifactImage") !== null &&
    remote.unaryVersion("epic.finishArtifactImage") !== null
  );
}

/** `null` when nothing was chosen. */
export async function choosePicture(): Promise<Picked | null> {
  const { assets } = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images"],
    quality: 1,
  });
  const asset = assets?.[0];
  return asset === undefined
    ? null
    : {
        uri: asset.uri,
        name: asset.fileName ?? "Image",
        mediaType: asset.mimeType ?? "image/jpeg",
      };
}

async function prepare(
  { remote, epicId }: Target,
  base64: string,
): Promise<Prepared> {
  const answer = await remote.session.sendUnary(
    "epic.prepareArtifactImage",
    { epicId, source: { kind: "bytes", base64 } },
    null,
    remote.signal,
    null,
    ARTIFACT_IMAGE_PREPARE_RESPONSE_TIMEOUT_MS,
    false,
    null,
  );
  if (!answer.ok) throw new Error(answer.message);
  return answer;
}

function finish(
  { remote, epicId, artifactId }: Target,
  operationId: string,
  commit: boolean,
  step: string,
): Promise<FinishArtifactImageResponse> {
  return remote.session.sendUnary(
    "epic.finishArtifactImage",
    { epicId, artifactId, operationId, commit },
    `artifact-image:${operationId}:${step}`,
    remote.signal,
    null,
    undefined,
    false,
    null,
  );
}

function keep(target: Target, operationId: string): Promise<void> {
  return commitArtifactImageWithRetry(async (attempt) => {
    const answer = await finish(
      target,
      operationId,
      true,
      `commit:${String(attempt)}`,
    );
    if ("status" in answer && answer.status === "aborted")
      throw new Error("The computer did not keep the image.");
    return answer;
  });
}

/**
 * Gives the computer a picture's bytes, puts the picture in the document, then
 * has the computer keep the bytes. A picture whose bytes were not kept leaves
 * the document again.
 */
async function addPicture(
  target: Target,
  picked: Picked,
  below: JsonContent | null,
  onAdded: () => void,
): Promise<void> {
  const { file, mimeType } = await prepareImage(new File(picked.uri));
  const base64 = await file.base64();
  const { operationId, src, attachmentHash, mediaType } = await prepare(
    target,
    base64,
  );
  remember(attachmentHash, {
    uri: file.uri,
    mediaType: mimeType,
    sizeBytes: file.size,
    width: null,
    height: null,
  });
  const added: { node: JsonContent | null } = { node: null };
  try {
    await target.write((fragment) => {
      added.node = insertPicture(fragment, below, {
        src,
        alt: picked.name,
        attachmentHash,
        mediaType,
      });
      onAdded();
    });
    try {
      await keep(target, operationId);
    } catch (error) {
      if (!(error instanceof ArtifactImageOperationUnknownError)) throw error;
      await keep(target, (await prepare(target, base64)).operationId);
    }
  } catch (error) {
    const { node } = added;
    if (node !== null)
      target
        .write((fragment) => void removePart(fragment, node))
        .catch(() => undefined);
    finish(target, operationId, false, "abort").catch(() => undefined);
    throw error;
  }
}

/** A picture on its way into the document. */
export interface Coming {
  readonly id: string;
  readonly uri: string;
  /** The part it goes below, by its key. `null` is the document's end. */
  readonly below: string | null;
}

export interface PictureAdder {
  readonly coming: readonly Coming[];
  readonly add: (picked: Picked, below: JsonContent | null) => void;
}

export function useAddPicture({
  remote,
  epicId,
  artifactId,
  write,
}: Omit<Target, "write"> & {
  readonly write: ArtifactBody["write"] | null;
}): PictureAdder {
  const [coming, setComing] = useState<readonly Coming[]>([]);
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  async function add(picked: Picked, below: JsonContent | null): Promise<void> {
    const id = crypto.randomUUID();
    const arrived = (): void =>
      setComing((now) => now.filter((picture) => picture.id !== id));
    setComing((now) => [
      ...now,
      { id, uri: picked.uri, below: below === null ? null : nodeKey(below) },
    ]);
    try {
      if (write === null) throw new Error("The document is unavailable.");
      await addPicture(
        { remote, epicId, artifactId, write },
        picked,
        below,
        arrived,
      );
    } catch {
      arrived();
      toast({
        message: "Couldn’t add the image to this artifact.",
        tone: "error",
        action: open.current
          ? { label: "Retry", onPress: () => void add(picked, below) }
          : undefined,
      });
    }
  }

  return { coming, add: (picked, below) => void add(picked, below) };
}
