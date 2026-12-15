import { describe, expect, it } from "vitest";
import { workerStopRoots } from "@/components/courier/courier-worker-stop";

describe("workerStopRoots", () => {
  it("terminates when childrenByParent contains cycles and returns only owned active roots", () => {
    const roots = workerStopRoots({
      botId: "bot",
      childrenByParent: {
        bot: ["owned-loop", "other-loop", "other-bridge"],
        "owned-loop": ["owned-child"],
        "owned-child": ["owned-loop", "bot"],
        "other-loop": ["other-loop", "bot"],
        "other-bridge": ["owned-grandchild", "other-bridge"],
        "owned-grandchild": ["other-bridge"],
      },
      owned: (id) =>
        id === "bot" ||
        id === "owned-loop" ||
        id === "owned-child" ||
        id === "owned-grandchild",
      active: (id) => id === "owned-child" || id === "owned-grandchild",
    });

    expect(roots).toEqual(["owned-loop", "owned-grandchild"]);
  });
});
