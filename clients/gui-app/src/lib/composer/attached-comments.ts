import { canvasAnnotationCardText } from "@traycer/protocol/host/agent/gui/annotation-card-text";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";

/** The words of one attached comment, as its card draws them. */
export interface AttachedCommentText {
  /** What the person wrote or, on a canvas without that, what they marked; `null` for none. */
  readonly text: string | null;
  /** The words a canvas comment is on, unless they repeat `text`. */
  readonly detail: string | null;
  /** The page or artifact it was made on. */
  readonly place: string;
}

export function attachedCommentText(
  record: BrowserAnnotationRecord,
): AttachedCommentText {
  if ("tabId" in record) {
    const written = record.comment.trim();
    return {
      text: written.length > 0 ? written : null,
      detail: null,
      place: browserPlace(record.source),
    };
  }
  const { title, label } = canvasAnnotationCardText(record);
  const detail = label.trim();
  return {
    text: title,
    detail: detail.length === 0 || detail === title ? null : detail,
    place: record.source.artifactTitle || "Artifact",
  };
}

/** Comments made on one page or one artifact, in the order they were made. */
export interface AttachedCommentPlace {
  readonly key: string;
  readonly name: string;
  readonly records: ReadonlyArray<BrowserAnnotationRecord>;
}

export function attachedCommentPlaces(
  records: ReadonlyArray<BrowserAnnotationRecord>,
): ReadonlyArray<AttachedCommentPlace> {
  const places = new Map<
    string,
    { readonly name: string; readonly records: BrowserAnnotationRecord[] }
  >();
  for (const record of records) {
    const key = placeKey(record);
    const place = places.get(key);
    if (place === undefined) {
      places.set(key, {
        name: attachedCommentText(record).place,
        records: [record],
      });
    } else {
      place.records.push(record);
    }
  }
  return [...places].map(([key, place]) => ({ key, ...place }));
}

/** The two lines of the card several attached comments share. */
export function attachedCommentsSummary(
  records: ReadonlyArray<BrowserAnnotationRecord>,
): { readonly title: string; readonly preview: string | null } {
  const places = attachedCommentPlaces(records);
  const written = records.find((record) => record.comment.trim().length > 0);
  const noun = written === undefined ? "marked places" : "comments";
  return {
    title: `${records.length} ${noun} ${placesPhrase(places)}`,
    preview: written === undefined ? null : written.comment.trim(),
  };
}

function placesPhrase(places: ReadonlyArray<AttachedCommentPlace>): string {
  const [first] = places;
  if (places.length === 1) return `on ${first.name}`;
  const allPages = places.every((place) =>
    place.records.every((record) => "tabId" in record),
  );
  return allPages ? `on ${places.length} pages` : `in ${places.length} places`;
}

function placeKey(record: BrowserAnnotationRecord): string {
  if (!("tabId" in record)) return `canvas:${record.source.artifactId}`;
  const { pageUrl, origin, pageTitle } = record.source;
  return `page:${pageUrl || JSON.stringify([origin, pageTitle])}`;
}

function browserPlace(source: {
  readonly pageTitle: string;
  readonly pageUrl: string;
  readonly origin: string;
}): string {
  const title = source.pageTitle.trim();
  if (title.length > 0) return title;
  const address = source.pageUrl || source.origin;
  try {
    return new URL(address).host || "Browser page";
  } catch {
    return "Browser page";
  }
}
