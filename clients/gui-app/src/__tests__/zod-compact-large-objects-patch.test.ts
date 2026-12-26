import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { contentBlockSchema } from "@traycer/protocol/persistence/epic/content-blocks";

// The app's content policy forbids eval, which `jitless` reproduces here. Zod
// then builds each object key by key, and V8 keeps a large one as a hash table
// of several times its size. `patches/zod@4.6.7.patch` hands back a compact
// copy: a long chat holds tens of thousands of tool steps.
setFlagsFromString("--allow-natives-syntax");

function isCompact(value: object): unknown {
  return runInNewContext("%HasFastProperties(value)", { value });
}

const withoutEval = { jitless: true };

describe("zod large object patch", () => {
  it("keeps a parsed tool step compact, with its keys in schema order", () => {
    const raw = {
      blockId: "block-1",
      status: "completed",
      timestamp: 1,
      parentBlockId: null,
      type: "tool_call",
      toolName: "Bash",
      error: null,
    };
    const parsed = contentBlockSchema.parse(raw, withoutEval);

    expect(isCompact(parsed)).toBe(true);
    expect(JSON.stringify(parsed)).toBe(
      JSON.stringify(contentBlockSchema.parse(raw)),
    );
  });

  it("keeps a recursive schema's reference cycle closed on one object", () => {
    const fields = Object.fromEntries(
      Array.from({ length: 20 }, (_, index) => [`field${index}`, z.number()]),
    );
    const node: z.ZodType<object> = z.object({
      ...fields,
      get self() {
        return node.optional();
      },
    });
    const raw: Record<string, unknown> = Object.fromEntries(
      Object.keys(fields).map((key) => [key, 1]),
    );
    raw.self = raw;
    const parsed = node.parse(raw, withoutEval);

    expect(Reflect.get(parsed, "self")).toBe(parsed);
  });
});
