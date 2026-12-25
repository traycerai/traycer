import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { ResponseOfMethod } from "@traycer/protocol/host-transport/remote/rpc-types";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatSandboxUsageMinutes } from "@/lib/sandboxes/format-usage-duration";
import { formatSandboxMillicredits } from "@/lib/usage-analytics/format-sandbox-millicredits";
import { getViewerTimeZone } from "@/lib/usage-analytics/viewer-timezone";
import type { ComputerClient } from "../../../client";
import { request } from "../../create/creation";
import { Group, Row } from "../../shell/rows";
import { useSandboxNames } from "../live";

type Page = ResponseOfMethod<HostRpcRegistry, "host.usage.sandboxSummary">;

const PAGE_ROWS = 10;

/**
 * The sandboxes the task was charged for, dearest first. Nothing at all for a
 * task that was charged for none.
 */
export function SandboxUsage({
  computer,
  taskId,
  windowDays,
}: {
  computer: ComputerClient;
  taskId: string;
  windowDays: number;
}) {
  const { remote } = computer;
  const names = useSandboxNames(computer);
  const [pages, setPages] = useState<readonly Page[]>([]);
  const [state, setState] = useState<"idle" | "reading" | "failed">("idle");
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const readPage = useCallback(
    async (cursor: string | null) => {
      if (!remote?.unaryVersion("host.usage.sandboxSummary")) return;
      setState("reading");
      try {
        const page = await request(remote, "host.usage.sandboxSummary", {
          epicId: taskId,
          owner: null,
          timezone: getViewerTimeZone(),
          windowDays,
          page: { limit: PAGE_ROWS, cursor, sortBy: "charge" },
          sandboxId: null,
        });
        if (cursor !== null && page.coverage === "unavailable")
          throw new Error("The charges cannot be read now.");
        if (!shown.current) return;
        setPages((held) => (cursor === null ? [page] : [...held, page]));
        setState("idle");
      } catch {
        if (shown.current) setState("failed");
      }
    },
    [remote, taskId, windowDays],
  );
  useEffect(() => void readPage(null), [readPage]);

  const last = pages.at(-1);
  const rows = pages.flatMap((page) => page.sandboxes);
  const next = last?.nextCursor ?? null;
  const partial = last?.coverage === "partial";
  if (state !== "failed" && rows.length === 0 && !partial && next === null)
    return null;
  const total = pages.at(0)?.totals?.settledAmountMc ?? null;
  return (
    <Group
      title={
        total === null
          ? "Sandboxes"
          : `Sandboxes · ${formatSandboxMillicredits(total)}`
      }
      footer={[
        "A sandbox shared with other tasks shows its full charge.",
        ...(partial ? ["Sandbox charges are still catching up."] : []),
      ].join(" ")}
    >
      {rows.map((row) => (
        <Row
          key={row.sandboxId}
          symbol="shippingbox"
          title={names.get(row.sandboxId) ?? "Sandbox"}
          subtitle={`Awake ${minutes(row.awakeMinutes)} · Suspended ${minutes(row.suspendedMinutes)}`}
          value={
            row.settledAmountMc === null
              ? "Unavailable"
              : formatSandboxMillicredits(row.settledAmountMc)
          }
        />
      ))}
      {rows.length === 0 && state !== "failed" && (
        <Row title="No sandbox charges yet" tone="muted" />
      )}
      {state === "failed" ? (
        <Row
          title={
            rows.length
              ? "Couldn’t load more sandboxes"
              : "Couldn’t load sandbox usage"
          }
          value="Try again"
          onPress={() => void readPage(next)}
        />
      ) : (
        next !== null && (
          <Row
            title={state === "reading" ? "Loading…" : "Show more"}
            tone="accent"
            disabled={state === "reading"}
            onPress={() => void readPage(next)}
          />
        )
      )}
    </Group>
  );
}

function minutes(value: number | null): string {
  return value === null ? "unavailable" : formatSandboxUsageMinutes(value);
}
