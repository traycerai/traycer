import { describe, expect, it, vi } from "vitest";
import { makeCtx } from "./command-test-helpers";
import { buildHostLogsCommand } from "../host-logs";

vi.mock("../../store/paths", () => ({ hostLogPath: () => "/test/host.log" }));
vi.mock("node:fs/promises", () => ({
  readFile: () => Promise.resolve("first\nlast\n"),
}));

describe("host logs", () => {
  it("returns the last newline-terminated line for --tail 1", async () => {
    const context = makeCtx();

    const result = await buildHostLogsCommand({ follow: false, tailLines: 1 })(
      context,
    );

    expect.soft(result.data).toMatchObject({ tail: "last\n" });
    expect(context.output.human).toHaveBeenCalledWith("last");
  });
});
