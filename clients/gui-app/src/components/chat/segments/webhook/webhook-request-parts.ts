import { connectorHeaderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { WebhookRequestDrawing } from "@traycer/protocol/environment/connector-webhooks";

/** What a request without a title of its own is called. */
const UNTITLED_REQUEST = "Request";

/** What a request says in place of the sender's own words, having none. */
export const WEBHOOK_REQUEST_NO_TEXT = "No text in this request";

/** Marks that turn the direction of the text after them. */
const DIRECTION_MARKS = /[\u202a-\u202e\u2066-\u2069]/g;

/** A sender's text on its own lines, in the order it is written. */
function senderText(text: string): string {
  return text.replace(DIRECTION_MARKS, "");
}

/** What a request's box shows, open and closed. */
export interface WebhookRequestParts {
  readonly name: string;
  readonly title: string;
  readonly fields: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
  }>;
  /**
   * The body's start, where it stands on its own: one with no fields that says
   * more than the title.
   */
  readonly text: string | null;
  /** The full body for Copy whenever Show all is offered. */
  readonly whole: string | null;
  /**
   * What Show all adds beneath `text`: only the remainder when `text` shows
   * the start, or the full body when fields stood in for it.
   */
  readonly revealed: string | null;
  /**
   * Whether the box shows none of the sender's own words: no fields, and a
   * body that is empty or is not text, which a request does not tell apart.
   */
  readonly noText: boolean;
}

/** How much of a body without fields is shown before Show all. */
const SHOWN_LINES = 8;
const SHOWN_CHARACTERS = 600;

export function webhookRequestParts(
  request: WebhookRequestDrawing,
): WebhookRequestParts {
  const title = connectorHeaderLabel(request.title ?? "");
  const fields = request.fields.map((field) => ({
    label: connectorHeaderLabel(field.label),
    value: connectorHeaderLabel(field.value),
  }));
  const body = drawnBody(request);
  const alone = fields.length === 0;
  const more = saysMore(request);
  const split = alone && more && body !== null ? splitBody(body) : null;
  const hasMore = split !== null ? split.rest !== null : more;
  const whole = body !== null && hasMore ? body : null;
  return {
    name: connectorHeaderLabel(request.name),
    title: title === "" ? UNTITLED_REQUEST : title,
    fields,
    text: split === null ? null : split.start,
    whole,
    revealed: split === null ? whole : split.rest,
    noText: alone && body === null,
  };
}

function drawnBody({ raw, cut }: WebhookRequestDrawing): string | null {
  const body = senderText(raw).trimEnd();
  if (body === "") return null;
  return cut ? `${body}…` : body;
}

function splitBody(body: string): {
  readonly start: string;
  readonly rest: string | null;
} {
  const prefix = body
    .split("\n")
    .slice(0, SHOWN_LINES)
    .join("\n")
    .slice(0, SHOWN_CHARACTERS);
  if (prefix.length >= body.length) return { start: body, rest: null };
  const start = prefix.trimEnd();
  // A newline right at the cut is already the break between `<p>` and `<pre>`.
  const restStart = body.startsWith("\n", prefix.length)
    ? prefix.length + 1
    : start.length;
  return { start, rest: body.slice(restStart) };
}

/** Whether the body holds a value that neither the title nor a field shows. */
function saysMore(request: WebhookRequestDrawing): boolean {
  const values = jsonValues(request.raw);
  if (values === null) return true;
  const shown = request.fields.map((field) => field.value);
  if (request.title !== null) shown.push(request.title);
  return values.some((value) => {
    const at = shown.indexOf(value);
    if (at === -1) return true;
    // Two keys may hold the same value, and a field shows only one of them.
    shown.splice(at, 1);
    return false;
  });
}

/** Every value in a JSON body as its text, or `null` for any other body. */
function jsonValues(raw: string): ReadonlyArray<string> | null {
  const values: string[] = [];
  try {
    JSON.parse(raw, (_key, value: unknown) => {
      if (value === null || typeof value !== "object")
        values.push(String(value));
      return value;
    });
  } catch {
    return null;
  }
  return values;
}

/** The words find counts in a request's box: what it shows while closed. */
export function webhookRequestFindText(parts: WebhookRequestParts): string {
  const shown =
    parts.text !== null && parts.revealed !== null
      ? `${parts.text}…`
      : parts.text;
  return [
    parts.title,
    ...parts.fields.flatMap((field) => [field.label, field.value]),
    ...(parts.noText ? [WEBHOOK_REQUEST_NO_TEXT] : []),
    ...(shown === null ? [] : [shown]),
  ].join("\n");
}

/** A request as text to copy: what its box shows, the whole body included. */
export function webhookRequestCopyText(parts: WebhookRequestParts): string {
  return [
    parts.title,
    ...parts.fields.map((field) => `${field.label}: ${field.value}`),
    ...(parts.noText ? [WEBHOOK_REQUEST_NO_TEXT] : []),
    ...[parts.whole ?? parts.text].filter((text) => text !== null),
  ].join("\n");
}
