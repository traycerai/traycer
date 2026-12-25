import type { ConnectorFailureLine } from "@traycer/protocol/environment/connector-list";
import { attemptFailure } from "@/components/settings/environment/connector-list-model";
import type { ReturnView } from "@/components/settings/environment/connector-return-broker";

/** Where the card's service is connected, by name and on the dashboard. */
export interface ConnectorPlace {
  readonly environment: string | null;
  /** Null in Personal, which is one person's. */
  readonly connectorsUrl: string | null;
}

function askText(input: {
  readonly name: string;
  readonly environmentLabel: string;
  readonly bot: string;
  readonly forNotes: boolean;
  readonly endedSince: string | null;
}): string {
  const { name, environmentLabel, bot, endedSince } = input;
  if (endedSince !== null)
    return `Can you reconnect ${name} for ${environmentLabel}? ${bot} has seen no incidents since ${endedSince}`;
  return input.forNotes
    ? `Can you connect ${name} again for ${environmentLabel}? ${bot} needs permission to add notes`
    : `Can you connect ${name} to ${environmentLabel}? ${bot} needs it`;
}

/**
 * What a person who can't connect the service sends to one who can. `note` is
 * how the card shows it.
 */
export function askToConnect(input: {
  readonly name: string;
  readonly environmentLabel: string;
  readonly bot: string;
  readonly forNotes: boolean;
  /** Since when its access has ended; null while that isn't why. */
  readonly endedSince: string | null;
  readonly connectorsUrl: string | null;
}): { readonly message: string; readonly note: string } {
  const { connectorsUrl } = input;
  const text = askText(input);
  return connectorsUrl === null
    ? { message: `${text}.`, note: `${text}.` }
    : {
        message: `${text}: ${connectorsUrl}`,
        note: `${text}: ${connectorsUrl.replace(/^https?:\/\//, "")}`,
      };
}

/** PagerDuty's failures read here as in the list. The others keep the attempt's own line. */
export function failsAsInList(view: ReturnView, catalogueId: string): boolean {
  return view.state.kind === "failed" && catalogueId === "pagerduty";
}

/** An attempt that ended no longer says itself which service it was for. */
export function failureInList(
  view: ReturnView,
  catalogueId: string,
  place: ConnectorPlace,
): ConnectorFailureLine {
  return attemptFailure(view, { catalogueId, name: view.name, ...place });
}

/** Somebody else has to act, or the person has to in the service itself. */
export function actsElsewhere(failure: ConnectorFailureLine): boolean {
  return failure.note !== null || failure.site !== null;
}

/** Whether a failed attempt has buttons of its own, in place of the card's. */
export function failureHasActions(
  view: ReturnView | null,
  catalogueId: string,
): boolean {
  return (
    view !== null &&
    failsAsInList(view, catalogueId) &&
    actsElsewhere(
      failureInList(view, catalogueId, {
        environment: null,
        connectorsUrl: null,
      }),
    )
  );
}
