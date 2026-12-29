import {
  COPY_ROW,
  created,
  expectHighlighted,
  FIRST_ROW,
  follow,
  highlightedIn,
  mountGraphCanvas,
  SECOND_ROW,
  shownIn,
  START_LINK,
  watchHighlights,
} from "./comm-graph-link-landing-test-support";
import { useGraph } from "./comm-graph-link-landing-graph";

import { describe, expect, it } from "vitest";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";

describe("which tab a graph link moves beside another owner's", () => {
  const graph = mountGraphCanvas();
  const { canvas, othersTab: others, recordOwnersChat } = graph;
  const { OWNER_NODE } = canvas;

  it("leaves another owner's copy still while the chat loads, and lands in the chat", async () => {
    canvas.createCanvasAuthority("ready");
    const fork = graph.otherOwnersCopy("u-2", OWNER_NODE.hostId);
    graph.openSideBySide(OWNER_NODE, fork);
    useGraph.setState({ events: [created(1)] });
    await graph.renderTask();
    await canvas.waitForCanvasHandle(OWNER_NODE, "owner");
    await shownIn(fork.instanceId, COPY_ROW.text);
    const highlights = watchHighlights();

    await follow(START_LINK);
    await settleLegendList();
    expect(highlights).toEqual([]);

    graph.deliverRows(canvas.canvasStreamCallbacks[0], [FIRST_ROW, SECOND_ROW]);
    await expectHighlighted(OWNER_NODE.instanceId, FIRST_ROW.text);
    expect(highlights.filter((text) => !text.includes(FIRST_ROW.text))).toEqual(
      [],
    );
  });

  describe.each([
    { created: "another computer", hostId: "host-origin" },
    { created: "the chat's computer", hostId: OWNER_NODE.hostId },
  ])("with the creation recorded on $created", ({ hostId }) => {
    it("moves nothing in another owner's tab, the only one on the chat", async () => {
      canvas.createCanvasAuthority("ready");
      recordOwnersChat(hostId);
      canvas.openCanvasChat(others);
      await graph.renderTask();
      await canvas.waitForCanvasHandle(others, "owner");
      graph.deliverOwnersRows("u-2", canvas.canvasStreamCallbacks[0], [
        FIRST_ROW,
        SECOND_ROW,
      ]);
      await shownIn(others.instanceId, FIRST_ROW.text);
      const highlights = watchHighlights();

      await follow(START_LINK);
      await settleLegendList();

      expect(graph.frontTab()).toBe(others.instanceId);
      expect(highlights).toEqual([]);
    });

    it("lands in the owner's own tab beside another owner's", async () => {
      canvas.createCanvasAuthority("ready");
      recordOwnersChat(hostId);
      const own = { ...OWNER_NODE, ownerUserId: "u-1", instanceId: "own-tab" };
      graph.openSideBySide(own, others);
      await graph.renderTask();
      await canvas.waitForCanvasHandle(own, "owner");
      for (const callbacks of canvas.canvasStreamCallbacks) {
        graph.deliverRows(callbacks, [FIRST_ROW, SECOND_ROW]);
      }
      await shownIn(own.instanceId, FIRST_ROW.text);
      await shownIn(others.instanceId, FIRST_ROW.text);

      await follow(START_LINK);

      expect(graph.frontTab()).toBe(own.instanceId);
      await expectHighlighted(own.instanceId, FIRST_ROW.text);
      expect(highlightedIn(others.instanceId)).toBeNull();
    });
  });

  it("moves only the chat's tab while it shows its own copy", async () => {
    canvas.createCanvasAuthority("ready");
    const fork = graph.otherOwnersCopy("u-2", OWNER_NODE.hostId);
    graph.openSideBySide(OWNER_NODE, fork);
    useGraph.setState({ events: [created(1)] });
    await graph.renderTask();
    await graph.refuseLiveStream(OWNER_NODE);
    await shownIn(fork.instanceId, COPY_ROW.text);
    await settleLegendList();

    await follow(START_LINK);
    await settleLegendList();

    expect(graph.frontTab()).toBe(OWNER_NODE.instanceId);
    expect(canvas.canvasChatNode(OWNER_NODE.id)?.type).toBe("chat");
    expect(highlightedIn(OWNER_NODE.instanceId)).not.toBeNull();
    expect(highlightedIn(fork.instanceId)).toBeNull();
  });
});
