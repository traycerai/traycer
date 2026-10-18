import { z } from "zod";

import type { JsonContent } from "../registry";

/**
 * The compact block tree the artifact image agreement fixture records: every
 * node's `type`, a text node's `text`, an image node's `src` and `alt`, and
 * `content` when it is not empty. Every other attribute and every mark is
 * dropped, so two readers that store the same block structure project to the
 * same tree even where their node attributes differ.
 */
export type ArtifactBlockProjection = {
  type: string;
  text?: string;
  src?: string;
  alt?: string;
  content?: ArtifactBlockProjection[];
};

export type ArtifactImageBlocksAgreementRow = {
  name: string;
  markdown: string;
  blocks: ArtifactBlockProjection;
};

export function projectArtifactBlocks(
  node: JsonContent,
): ArtifactBlockProjection {
  const projection: ArtifactBlockProjection = { type: node.type ?? "" };
  if (node.type === "text" && node.text !== undefined) {
    projection.text = node.text;
  }
  if (node.type === "image") {
    const src = node.attrs?.["src"];
    const alt = node.attrs?.["alt"];
    if (typeof src === "string") projection.src = src;
    if (typeof alt === "string") projection.alt = alt;
  }
  if (node.content !== undefined && node.content.length > 0) {
    projection.content = node.content.map(projectArtifactBlocks);
  }
  return projection;
}

const artifactBlockProjectionSchema: z.ZodType<ArtifactBlockProjection> =
  z.lazy(() =>
    z.object({
      type: z.string(),
      text: z.string().optional(),
      src: z.string().optional(),
      alt: z.string().optional(),
      content: z.array(artifactBlockProjectionSchema).optional(),
    }),
  );

const agreementFixtureSchema: z.ZodType<ArtifactImageBlocksAgreementRow[]> =
  z.array(
    z.object({
      name: z.string(),
      markdown: z.string(),
      blocks: artifactBlockProjectionSchema,
    }),
  );

/** Reads the parsed JSON of the agreement fixture, throwing on a bad shape. */
export function parseAgreementFixture(
  value: unknown,
): ArtifactImageBlocksAgreementRow[] {
  return agreementFixtureSchema.parse(value);
}
