// One copy the host and the app both draw a held change's line from. Each line
// reaches only the person's screen: the review and move sheets, and the host's
// `environment.review` answer to the app. Nothing writes one down.
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

export const PIECE_SEPARATORS = /[\s=&?:,;"']+/;

const SHOWN_MAX = 8192;

function shown(text: string): string | null {
  const bounded = text.slice(0, SHOWN_MAX);
  return bounded.trim().length === 0 ? null : bounded;
}

export { shown as heldText };

export interface HeldFacts {
  readonly command: string | null;
  readonly description: string | null;
  readonly harness: string | null;
  readonly value: string | null;
}

const NO_FACTS: HeldFacts = {
  command: null,
  description: null,
  harness: null,
  value: null,
};

const heldStdioDefinitionSchema = lazySchema(() =>
  z.object({
    definition: z.object({
      transport: z.literal("stdio"),
      command: z.string().min(1),
      args: z.array(z.string()),
    }),
  }),
);

/** Only the fields each line reads. */
const heldShellValueSchema = lazySchema(() =>
  z.object({ path: z.string(), args: z.array(z.string()) }),
);
const heldSetupScriptValueSchema = lazySchema(() =>
  z.object({ text: z.string() }),
);
const heldStringValueSchema = lazySchema(() => z.object({ value: z.string() }));

/**
 * A value that does not parse for its kind has no facts. A skill's description and
 * a definition's harness are never filled: nothing on this host knows them.
 */
export function heldFactsOf(entry: {
  readonly kind: string;
  readonly key: string;
  readonly value: unknown;
}): HeldFacts {
  switch (entry.kind) {
    case "mcp_server": {
      const parsed = heldStdioDefinitionSchema.safeParse(entry.value);
      if (!parsed.success) return NO_FACTS;
      const { command, args } = parsed.data.definition;
      // The definition carries no env, so no env value can reach the line.
      return { ...NO_FACTS, command: shown([command, ...args].join(" ")) };
    }
    case "shell": {
      const parsed = heldShellValueSchema.safeParse(entry.value);
      if (!parsed.success) return NO_FACTS;
      const { path, args } = parsed.data;
      return { ...NO_FACTS, command: shown([path, ...args].join(" ")) };
    }
    case "setup_script": {
      const parsed = heldSetupScriptValueSchema.safeParse(entry.value);
      if (!parsed.success) return NO_FACTS;
      const lines = parsed.data.text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      return { ...NO_FACTS, command: shown(lines.join("; ")) };
    }
    case "variable":
    case "env_override": {
      const parsed = heldStringValueSchema.safeParse(entry.value);
      if (!parsed.success) return NO_FACTS;
      const separator = entry.key.indexOf(":");
      return {
        ...NO_FACTS,
        // An env setting's key is `<harness>:<NAME>`.
        harness:
          entry.kind === "env_override" && separator > 0
            ? entry.key.slice(0, separator)
            : null,
        value: shown(parsed.data.value),
      };
    }
    default:
      return NO_FACTS;
  }
}
