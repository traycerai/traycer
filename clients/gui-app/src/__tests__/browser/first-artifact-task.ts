import type {} from "./first-artifact-probe";
import { proofCanvasSession } from "@/components/canvas-artifact/canvas-proof-fixture";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import * as Y from "yjs";
import { artifactBodyFragmentName } from "@traycer/protocol/persistence/epic/artifacts";
import { artifactSubscribeServerFrameSchemaV15 } from "@traycer/protocol/host/epic/artifact-subscribe";
import { CANVAS_SUBSCRIBE_METHOD } from "@traycer/protocol/host/epic/canvas-subscribe";
import type { CanvasLayoutSnapshot } from "@traycer/protocol/persistence/epic/canvas-layout";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type { ArtifactStreamClientFactory } from "@traycer-clients/shared/epic-lanes";
import { handleStreamClients } from "@/lib/registries/epic-session-registry";
import { createFakeIndexExportStreamClient } from "@/lib/host/test-support/fake-index-export-stream-client";

import { encodeDocStateVectorBase64 } from "@/stores/epics/open-epic/runtime/dirty-watermark";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  servePagedTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";

const markdown: ArtifactStreamClientFactory = ({
  artifactId,
  callbacks,
  authorityEpoch,
}) => {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  paragraph.insert(0, [new Y.XmlText("A robin nested by the gate.")]);
  doc
    .getXmlFragment(artifactBodyFragmentName(artifactId))
    .insert(0, [paragraph]);
  const seed = artifactSubscribeServerFrameSchemaV15.parse({
    kind: "doc",
    hasBinaryPayload: true,
    authorityEpoch,
    artifactId,
    docGuid: doc.guid,
    stateVectorBase64: encodeDocStateVectorBase64(doc),
  });
  if (seed.kind !== "doc") throw new Error("Missing document");
  queueMicrotask(() => {
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onDoc(seed, Y.encodeStateAsUpdate(doc));
  });
  return {
    applyUpdate: () => undefined,
    awareness: () => undefined,
    close: () => doc.destroy(),
  };
};

/** Only the host is simulated. The task starts with an empty projection and no pins. */
export function freshTask(
  epicId: string,
  userId: string,
  artifacts: readonly ArtifactProjection[],
  layout: CanvasLayoutSnapshot,
) {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([entryOf("notes", { kind: "spec", title: "Notes" })]);
  for (const { id, title, kind, head } of artifacts) {
    if (!head || (kind !== "html" && kind !== "canvas")) continue;
    const { artifact } = entryOf(id, { kind, title });
    lane.upsert([
      {
        artifact: { ...artifact, layout: "folder" },
        content: { refs: "head", head },
      },
    ]);
  }

  const driver = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: () =>
      queueMicrotask(() => servePagedTask(driver, lane.authorityEpoch)),
  });
  const session = openStoreForTest({
    epicId,
    userId,
    writeCommand: null,
    factories: {
      laneSelection: {
        ...driver.factories.laneSelection,
        artifactStreamClientFactory: markdown,
      },
    },
  });
  handleStreamClients.set(session, {
    ...createFakeIndexExportStreamClient().stream,
    subscribeWithParamsProvider(method) {
      if (method !== CANVAS_SUBSCRIBE_METHOD) throw new Error(method);
      return proofCanvasSession("canvas", layout);
    },
  });
  window.__firstArtifact = {
    hold: () => {
      lane.mode = "queued";
    },
    requested: () => lane.session.sentOfKind("pin").length > 0,
    answer() {
      lane.mode = "sync";
      lane.flush();
    },
    confirmed: (id) =>
      getEpicSessionController()
        .readArtifactIndexSession(epicId)
        ?.pinAnswerConfirmed(id) ?? false,
  };
  return { session, lane };
}
