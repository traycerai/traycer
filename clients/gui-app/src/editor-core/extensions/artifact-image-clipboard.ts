import {
  DOMParser,
  type DOMOutputSpec,
  type Node,
  type Schema,
} from "@tiptap/pm/model";
import { imageSha256HexSchema } from "@traycer/protocol/persistence/epic/images";
import { z } from "zod";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { classifyHref } from "@/markdown/links/classify-href";

export function allowedClipboardLink(href: string): boolean {
  // Browsers can discard controls inside a scheme before navigation.
  return !/\p{Cc}/u.test(href) && classifyHref(href).kind !== "ignore";
}

export const ARTIFACT_IMAGE_ATTRIBUTE = "data-traycer-image";

const clipboardImage = z.object({
  epicId: z.string().min(1),
  src: z.string().nullable(),
  alt: z.string().nullable(),
  title: z.string().nullable(),
  href: z
    .string()
    .transform((value) => (allowedClipboardLink(value) ? value : null))
    .nullable(),
  linkTitle: z.string().nullable(),
  attachmentHash: imageSha256HexSchema
    .or(z.literal("").transform(() => null))
    .nullable(),
  mediaType: z.string().nullable(),
});

function readImage(encoded: string) {
  try {
    const value: unknown = JSON.parse(encoded);
    return clipboardImage.safeParse(value).data;
  } catch {
    return undefined;
  }
}

export function reportOtherTaskPicture(): void {
  reportableErrorToast(
    "A picture from another task can't be pasted. Add the picture file instead.",
    undefined,
    {
      title: "Could not paste artifact image",
      message: null,
      code: null,
      source: "Artifact editor",
    },
  );
}

export function dropsOtherTaskPicture(html: string, epicId: string): boolean {
  if (!html.includes(ARTIFACT_IMAGE_ATTRIBUTE)) return false;
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const element of template.content.querySelectorAll(
    `img[${ARTIFACT_IMAGE_ATTRIBUTE}]`,
  )) {
    const image = readImage(
      element.getAttribute(ARTIFACT_IMAGE_ATTRIBUTE) ?? "",
    );
    if (image && image.epicId !== epicId) return true;
  }
  return false;
}

export function artifactImageClipboard(schema: Schema, epicId: string | null) {
  // ProseMirror parses each paste or external drop in a fresh detached document.
  const warned = new WeakSet<Document>();
  return {
    image: ({ attrs }: Node): DOMOutputSpec => {
      return [
        "img",
        {
          src: typeof attrs.src === "string" ? attrs.src : null,
          alt: typeof attrs.alt === "string" ? attrs.alt : null,
          [ARTIFACT_IMAGE_ATTRIBUTE]:
            epicId === null ? null : JSON.stringify({ ...attrs, epicId }),
        },
      ];
    },
    clipboardParser: new DOMParser(schema, [
      {
        tag: `img[${ARTIFACT_IMAGE_ATTRIBUTE}]`,
        node: "image",
        getAttrs(element) {
          if (epicId === null) return false;
          const image = readImage(
            element.getAttribute(ARTIFACT_IMAGE_ATTRIBUTE) ?? "",
          );
          if (!image) return false;
          const { epicId: source, ...attrs } = image;
          // Attachment bytes are shared by all the pages of one task.
          if (source === epicId) return attrs;
          if (!warned.has(element.ownerDocument)) {
            warned.add(element.ownerDocument);
            reportOtherTaskPicture();
          }
          return false;
        },
      },
      ...DOMParser.fromSchema(schema).rules,
    ]),
  };
}
