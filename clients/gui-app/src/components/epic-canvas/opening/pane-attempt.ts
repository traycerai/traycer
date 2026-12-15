import { purgeOpeningDrafts } from "@/lib/persist/opening-chat-drafts";
import type { AppLogFields } from "@/lib/logger";
import type { FatalErrorDetails } from "@traycer/protocol/framework/ws-protocol";
import {
  OpenViewClient,
  type OpenViewEvent,
} from "@traycer-clients/shared/host-transport/open-view-client";
import type {
  OpenViewBinding,
  OpenViewConfirmation,
  OpenViewCut,
  OpenViewRead,
  OpenViewResource,
} from "@traycer/protocol/host/open-view";
import type { TaskAdmission } from "@/lib/registries/task-presentation";
import { openingPaneStage } from "@/lib/perf/task-open";
import type { PanePreparation, SelectedPaneProps } from "./selected-pane";

type Reservation = Extract<OpenViewEvent, { kind: "reserved" }>;
type Offer = Extract<OpenViewEvent, { kind: "offer" }>;
export type PaneInputs = Pick<
  PanePreparation,
  "request" | "client" | "node" | "epicId" | "tileId" | "viewTabId" | "isActive"
> & {
  readonly task?: TaskAdmission;
  readonly registerDiagnostics?: (diagnose: () => AppLogFields) => () => void;
};

export type PaneStatus =
  | "checking"
  | "granted"
  | "withdrawn"
  | "unsupported"
  | "unavailable"
  | "terminalEnded";

export interface PaneSnapshot {
  readonly status: PaneStatus;
  readonly surface: Omit<SelectedPaneProps, "retry"> | null;
  readonly hostUpdate?: FatalErrorDetails;
}

interface Applied {
  readonly cut: OpenViewCut;
  readonly payload: unknown;
  readonly hasPaintableContent: boolean;
}

function sameBinding(a: OpenViewBinding, b: OpenViewBinding) {
  return a.attemptId === b.attemptId && a.viewId === b.viewId;
}

function sameCut(a: OpenViewCut, b: OpenViewCut) {
  return (
    a.revision === b.revision &&
    a.anchor === b.anchor &&
    a.anchorOrdinal === b.anchorOrdinal &&
    a.window === b.window &&
    a.empty === b.empty
  );
}

function cutAnchorKind(cut: OpenViewCut | null): string | null {
  if (cut === null) return null;
  try {
    const parsed: unknown = JSON.parse(cut.anchor);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "kind" in parsed &&
      typeof parsed.kind === "string"
    ) {
      return parsed.kind;
    }
    return null;
  } catch {
    return null;
  }
}

function cutDiagnosticFields(cut: OpenViewCut | null): AppLogFields {
  return {
    cutEmpty: cut === null ? null : cut.empty,
    cutAnchorOrdinal: cut?.anchorOrdinal ?? null,
    cutAnchorKind: cutAnchorKind(cut),
  };
}

function usesViewportPaint(
  resource: OpenViewResource,
  nodeKind: PaneInputs["node"]["type"],
): boolean {
  const { kind } = resource;
  return (
    (kind === "chat" && nodeKind !== "snapshot-diff") ||
    kind === "published" ||
    kind === "blank" ||
    (kind === "artifact" && resource.read === true) ||
    kind === "terminal" ||
    kind === "managed"
  );
}

/** The control client owns coverage, renewal and the one resync deadline.
 * This consumer owns only what was actually installed in this slot. */
export function openPaneAttempt(
  input: PaneInputs,
  prepare: (props: PanePreparation) => void,
  publish: (snapshot: PaneSnapshot) => void,
): () => void {
  const abort = new AbortController();
  let reservation: Reservation | null = null;
  let preparation: PanePreparation | null = null;
  let grant: SelectedPaneProps["grant"] | null = null;
  let offer: Offer | null = null;
  let installed = false;
  let pendingRead: SelectedPaneProps["pendingRead"] = null;
  let applied: Applied | null = null;
  let barrier: OpenViewConfirmation | null = null;
  let expectedWindow = 0;
  let confirmed: OpenViewConfirmation | null = null;
  let painted = false;
  let unavailable = false;
  let ready = false;
  let pendingAnchor: string | null = null;
  let pendingPage = false;
  let disposed = false;
  const token = Symbol();
  const { task } = input;
  const unregisterDiagnostics = input.registerDiagnostics?.(
    (): AppLogFields => {
      const activeCut = confirmed?.cut ?? barrier?.cut ?? applied?.cut ?? null;
      const binding = reservation?.binding ?? null;
      return {
        reserved: reservation !== null,
        granted: grant !== null,
        attemptId: binding === null ? null : binding.attemptId,
        viewId: binding === null ? null : binding.viewId,
        hasOffer: offer !== null,
        offerInstalled: installed,
        hasPendingRead: pendingRead !== null,
        hasApplied: applied !== null,
        hasBarrier: barrier !== null,
        hasConfirmed: confirmed !== null,
        painted,
        ready,
        unavailable,
        expectedWindow,
        appliedWindow: applied === null ? null : applied.cut.window,
        barrierWindow: barrier === null ? null : barrier.cut.window,
        pendingPage,
        hasPendingAnchor: pendingAnchor !== null,
        ...cutDiagnosticFields(activeCut),
      };
    },
  );
  const canRead = () =>
    !disposed &&
    grant !== null &&
    opening.permits() &&
    (task === undefined || (!task.signal.aborted && task.opening.permits()));
  const canAct = () => ready && painted && canRead() && opening.canAct();
  const dispatch = {
    begin: () => (canAct() ? token : null),
    allows: (gesture: symbol | null) => gesture === token && canAct(),
  };

  function close(
    reason: Exclude<PaneStatus, "checking" | "granted"> | "left",
    hostUpdate: FatalErrorDetails | null,
  ) {
    if (disposed) return;
    disposed = true;
    unregisterDiagnostics?.();
    if (
      reason === "withdrawn" &&
      reservation === null &&
      input.node.type === "chat"
    ) {
      void purgeOpeningDrafts(input.epicId, {
        hostId: input.node.hostId,
        chatId: input.node.id,
      }).catch(() => undefined);
    }
    if (reason === "withdrawn" || reason === "unsupported")
      openingPaneStage(input, reason === "withdrawn" ? "refused" : reason);
    task?.signal.removeEventListener("abort", leave);
    barrier = null;
    offer = null;
    applied = null;
    confirmed = null;
    pendingRead = null;
    grant = null;
    abort.abort(reason);
    opening.close();
    if (reason !== "left")
      publish({
        status: reason,
        surface: null,
        ...(hostUpdate && { hostUpdate }),
      });
  }

  function acceptsPosition(cut: OpenViewCut) {
    return (
      pendingAnchor === null ||
      cut.anchor === pendingAnchor ||
      (input.request.resource.kind === "chat" &&
        cut.anchor === JSON.stringify({ kind: "removed" }))
    );
  }

  function match() {
    if (
      !barrier ||
      !applied ||
      pendingPage ||
      confirmed !== null ||
      (offer !== null && !installed) ||
      barrier.cut.window !== expectedWindow ||
      !acceptsPosition(barrier.cut)
    )
      return;
    // A read may already be installed when the source accepts a new position.
    // Only its window changes. The source must still confirm the identical cut.
    const cut =
      reservation !== null && reservation.readId !== null
        ? { ...applied.cut, window: expectedWindow }
        : applied.cut;
    if (!sameCut(cut, barrier.cut)) return;
    confirmed = barrier;
    openingPaneStage(input, "confirmed");
    pendingRead = null;
    render();
  }

  function advanceWindow() {
    expectedWindow++;
    const wasConfirmed = confirmed !== null;
    confirmed = null;
    barrier = null;
    if (reservation?.readId === null) applied = null;
    // The task handle can arrive while this preview is still being read.
    // Withdraw the old cut before the subscriber can answer the new window.
    if (wasConfirmed) render();
  }

  function markPaint() {
    // Virtualized rows, xterm and the empty opener have their own
    // viewport checks. Their container can paint before the content.
    const resource = input.request.resource;
    const { kind } = resource;
    if (kind === "browser" || kind === "simulator")
      openingPaneStage(input, "live-frame");
    if (!usesViewportPaint(resource, input.node.type)) {
      openingPaneStage(input, "useful-paint");
      if (kind !== "graph" && kind !== "deleted")
        openingPaneStage(input, "live-paint");
    }
  }

  function acknowledgeResult(current: OpenViewConfirmation, content: boolean) {
    if (painted && (!unavailable || !content)) return;
    unavailable = !content;
    if (content && applied?.hasPaintableContent) markPaint();
    if (painted) {
      if (ready) openingPaneStage(input, "live-ready");
      return;
    }
    painted = true;
    opening.painted(current);
  }

  function reportPaint(
    current: OpenViewConfirmation | null,
    shown: Offer | null,
    content: boolean,
  ) {
    if (!canRead() || confirmed !== current || shown !== offer) return;
    if (current !== null) return acknowledgeResult(current, content);
    if (content && shown !== null && !installed) {
      installed = true;
      if (shown.page.content.kind === "lastView")
        openingPaneStage(input, "still-b");
      // A chat receipt installs the window even if a newer jump is pending.
      // Only the focused text observer can credit its selected occurrence.
      if (!shown.page.cut.empty && shown.page.content.kind !== "chat")
        openingPaneStage(input, "useful-paint");
      const anchor = pendingAnchor;
      if (anchor !== null) advanceWindow();
      opening.receipt(shown.offerId, true);
      if (anchor !== null && canRead()) opening.anchor(anchor);
    }
  }

  function phase(): SelectedPaneProps["phase"] {
    if (ready) return "live";
    if (confirmed) return "confirmed";
    return offer ? "preview" : "waiting";
  }

  function render() {
    if (!canRead() || preparation === null || grant === null) return;
    const shown = offer;
    const current = confirmed;
    publish({
      status: "granted",
      surface: {
        ...preparation,
        ...preparation.binding,
        grant,
        dispatch,
        phase: phase(),
        preview: shown?.page ?? null,
        pendingRead,
        authoritative: current === null ? null : applied?.payload,
        cut: current?.cut ?? null,
        onPaint: () => reportPaint(current, shown, true),
        onUnavailable: () => reportPaint(current, shown, false),
        discard() {
          if (
            !canRead() ||
            shown === null ||
            offer !== shown ||
            installed ||
            confirmed !== null
          )
            return;
          offer = null;
          pendingAnchor = null;
          render();
          opening.receipt(shown.offerId, false);
        },
        page(cursor) {
          if (
            !canRead() ||
            shown === null ||
            offer !== shown ||
            !installed ||
            painted ||
            pendingPage ||
            (cursor !== shown.page.before && cursor !== shown.page.after)
          )
            return;
          pendingPage = true;
          advanceWindow();
          opening.page(cursor);
        },
        anchor(anchor) {
          if (
            !canRead() ||
            shown === null ||
            offer !== shown ||
            pendingPage ||
            painted ||
            pendingAnchor === anchor ||
            !anchor
          )
            return;
          pendingAnchor = anchor;
          if (!installed) return;
          advanceWindow();
          opening.anchor(anchor);
        },
      },
    });
  }

  function apply(subscriberId: string, cut: OpenViewCut, payload: unknown) {
    if (
      !canRead() ||
      reservation === null ||
      reservation.readId !== null ||
      subscriberId !== reservation.subscriberId ||
      confirmed !== null ||
      payload === null ||
      payload === undefined ||
      cut.window !== expectedWindow
    )
      return;
    applied = { cut, payload, hasPaintableContent: true };
    openingPaneStage(input, "content-ready");
    match();
  }

  function stage(read: OpenViewRead, payload: unknown) {
    if (
      !canRead() ||
      reservation?.readId !== read.readId ||
      pendingRead?.read !== read ||
      confirmed !== null ||
      payload === null ||
      payload === undefined
    )
      return;
    const { material } = pendingRead;
    // A checked artifact ref can activate the ordinary viewer. Its loading
    // copy is not useful content. The viewport observer measures the viewer.
    const hasPaintableContent =
      material.kind !== "artifact" || material.text !== null;
    applied = { cut: read.cut, payload, hasPaintableContent };
    openingPaneStage(input, "content-ready");
    pendingRead = null;
    render();
    opening.installed(read);
    match();
  }

  function setBarrier(frame: OpenViewConfirmation, reserved: Reservation) {
    if (
      confirmed !== null ||
      (offer !== null && !installed) ||
      frame.cut.window !== expectedWindow ||
      frame.subscriberId !== reserved.subscriberId ||
      frame.readId !== reserved.readId ||
      (reserved.readId !== null && applied === null)
    )
      return;
    // A page miss on the control stream can trail the ordinary answer.
    // The source cannot confirm this window while an offer is outstanding.
    pendingPage = false;
    barrier = frame;
    match();
  }

  function replaceRead(
    event: Extract<OpenViewEvent, { kind: "read" }>,
    reserved: Reservation,
  ) {
    if (
      confirmed !== null ||
      reserved.readId !== event.read.readId ||
      event.read.cut.window > expectedWindow ||
      event.material.kind !== input.request.resource.kind
    )
      return;
    barrier = null;
    applied = null;
    pendingRead = { read: event.read, material: event.material };
    render();
  }

  function decide(event: SelectedPaneProps["grant"]) {
    if (grant !== null) {
      if (
        grant.canDraft !== event.canDraft ||
        grant.environmentId !== event.environmentId ||
        JSON.stringify(grant.home) !== JSON.stringify(event.home)
      )
        close("unavailable", null);
      return;
    }
    grant = event;
    if (canRead()) {
      openingPaneStage(input, "resource-role");
      openingPaneStage(input, "watch-coverage");
      openingPaneStage(input, "fresh-covered-decision");
    }
    render();
  }

  function receive(event: OpenViewEvent) {
    if (disposed) return;
    if (event.kind === "reserved") {
      if (reservation !== null) return;
      reservation = event;
      preparation = {
        ...input,
        binding: event.binding,
        opening,
        signal: abort.signal,
        subscriberId: event.subscriberId,
        readId: event.readId,
        apply,
        stage,
        fail: () => close("unavailable", null),
      };
      try {
        prepare(preparation);
      } catch {
        close("unavailable", null);
      }
      return;
    }
    const binding =
      event.kind === "confirmed" ? event.confirmation.binding : event.binding;
    if (reservation === null || !sameBinding(binding, reservation.binding))
      return;
    if (event.kind === "granted") return decide(event);
    if (!canRead()) return;
    if (event.kind === "confirmed")
      return setBarrier(event.confirmation, reservation);
    if (event.kind === "read") return replaceRead(event, reservation);
    if (event.kind === "ready") return activate(event.confirmationId);
    present(event, reservation);
  }

  function activate(confirmationId: string) {
    if (!painted || confirmed?.confirmationId !== confirmationId) return;
    ready = true;
    if (!unavailable) openingPaneStage(input, "live-ready");
    offer = null;
    render();
  }

  function present(
    event: Extract<OpenViewEvent, { kind: "offer" | "absent" | "resync" }>,
    reserved: Reservation,
  ) {
    if (confirmed !== null) return;
    switch (event.kind) {
      case "offer":
        if (
          barrier !== null ||
          event.page.cut.window !== expectedWindow ||
          (offer !== null && event.page.cut.window <= offer.page.cut.window)
        )
          return;
        offer = event;
        if (event.page.content.kind !== "lastView")
          openingPaneStage(input, "content-ready");
        installed = false;
        pendingPage = false;
        pendingAnchor = null;
        break;
      case "absent":
        if (event.window !== expectedWindow) return;
        pendingPage = false;
        break;
      case "resync":
        barrier = null;
        pendingRead = null;
        if (reserved.readId === null) applied = null;
        break;
    }
    render();
  }

  const opening = new OpenViewClient({
    client: input.client,
    request: input.request,
    onEvent: receive,
    onClose: close,
  });
  function leave() {
    const reason: unknown = task?.signal.reason;
    close(
      reason === "withdrawn" || reason === "unavailable" ? reason : "left",
      null,
    );
  }
  if (task?.signal.aborted) leave();
  else task?.signal.addEventListener("abort", leave, { once: true });
  return () => close("left", null);
}
