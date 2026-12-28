import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { HostCommunicationGraphEventDetailsV10 } from "@traycer/protocol/host/epic/communication-graph";
import {
  CommGraphDetailsContext,
  type CommGraphDetailsReader,
  type CommGraphDetailsSource,
} from "@/components/epic-canvas/comm-graph/comm-graph-details-context";
import { useCommGraphPanelDetails } from "@/components/epic-canvas/comm-graph/use-comm-graph-panel-details";
import { paged } from "@/lib/comm-graph/__tests__/held-stretch-fixture";
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";

afterEach(cleanup);

type Details = ReadonlyMap<string, HostCommunicationGraphEventDetailsV10>;

function textOf(eventId: string, messageText: string): Details {
  return new Map([
    [
      eventId,
      {
        eventId,
        messageText,
        originKind: null,
        originChatId: null,
        originRefId: null,
      },
    ],
  ]);
}

function DetailRows(props: { readonly rows: ReadonlyArray<CommGraphEvent> }) {
  const { events, retry } = useCommGraphPanelDetails(props.rows, true);
  return (
    <>
      {events.map(({ id, messageText }) => (
        <p key={id}>{messageText}</p>
      ))}
      {retry === null ? null : (
        <button type="button" onClick={retry}>
          Try again
        </button>
      )}
    </>
  );
}

function detailView(
  source: CommGraphDetailsSource,
  rows: ReadonlyArray<CommGraphEvent>,
) {
  return (
    <CommGraphDetailsContext value={source}>
      <DetailRows rows={rows} />
    </CommGraphDetailsContext>
  );
}

it.each([true, false])(
  "reissues a failed old read on the new relay while preserving the new relay's status (second read succeeds: %s)",
  async (secondSucceeds) => {
    const first = paged("first", 1, 1);
    const second = paged("second", 2, 2);
    const held = Promise.withResolvers<Details>();
    const old = vi.fn<CommGraphDetailsReader>(() => held.promise);
    const relay = vi
      .fn<CommGraphDetailsReader>()
      .mockImplementationOnce(() =>
        secondSucceeds
          ? Promise.resolve(textOf("second", "Second text"))
          : Promise.reject(new Error("second row unavailable")),
      )
      .mockResolvedValueOnce(textOf("first", "First text from the new relay"));
    const scope = {};
    const view = render(detailView({ scope, read: old }, [first]));
    expect(old).toHaveBeenCalledTimes(1);

    view.rerender(detailView({ scope, read: relay }, [first, second]));
    if (secondSucceeds) await screen.findByText("Second text");
    else await screen.findByRole("button", { name: "Try again" });
    expect(relay.mock.calls.map(([ids]) => ids)).toEqual([["second"]]);
    expect(old.mock.calls[0][1].aborted).toBe(false);

    await act(async () => {
      held.reject(new Error("first relay unavailable"));
      await held.promise.catch(() => undefined);
    });

    expect(
      await screen.findByText("First text from the new relay"),
    ).toBeTruthy();
    expect(relay.mock.calls.map(([ids]) => ids)).toEqual([
      ["second"],
      ["first"],
    ]);
    expect(screen.queryByRole("button", { name: "Try again" }) !== null).toBe(
      !secondSucceeds,
    );
  },
);

it("limits outstanding reads and gathers new rows for the next free slot", async () => {
  const rows = Array.from({ length: 24 }, (_, id) => paged(String(id), id, id));
  const first = Promise.withResolvers<Details>();
  const held = Promise.withResolvers<Details>();
  const read = vi
    .fn<CommGraphDetailsReader>(() => held.promise)
    .mockImplementationOnce(() => first.promise);
  const scope = {};
  const source = { scope, read };
  const view = render(detailView(source, rows.slice(0, 1)));

  for (let count = 2; count <= 23; count++) {
    view.rerender(detailView(source, rows.slice(0, count)));
  }

  expect(read.mock.calls.map(([ids]) => ids)).toEqual([["0"], ["1"]]);
  await act(async () => {
    first.resolve(textOf("0", "First text"));
    await first.promise;
  });

  const gathered = rows.slice(2, 23).map(({ eventId }) => eventId);
  await waitFor(() =>
    expect(read.mock.calls.map(([ids]) => ids)).toEqual([
      ["0"],
      ["1"],
      gathered,
    ]),
  );

  const next = vi.fn<CommGraphDetailsReader>(() => held.promise);
  view.rerender(detailView({ scope, read: next }, rows));
  expect(next.mock.calls.map(([ids]) => ids)).toEqual([["23"]]);

  view.rerender(detailView({ scope, read: next }, rows.slice(-1)));
  expect(read.mock.calls.slice(1).every(([, signal]) => signal.aborted)).toBe(
    true,
  );
  expect(next.mock.calls[0][1].aborted).toBe(false);
});
