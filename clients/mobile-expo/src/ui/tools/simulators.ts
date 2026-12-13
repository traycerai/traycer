import type { SimulatorSessionEndReason } from "@traycer/protocol/host/simulator/catalog-contracts";
import type { SimulatorPlatform } from "@traycer/protocol/host/simulator/schemas";
import { read, unsupported, type ReadContext } from "./read";

export interface Device {
  id: string;
  hostId: string;
  simulatorId: string;
  platform: SimulatorPlatform;
  name: string;
  version: string;
  driven: boolean;
  idleUntil: number | null;
  ended: SimulatorSessionEndReason | null;
  booting: boolean;
}

const endedLabels: Record<SimulatorSessionEndReason, string> = {
  idle: "Powered off after being idle",
  powerOff: "Powered off",
  shutdown: "Powered off",
  archived: "Ended when its agent was archived",
  switchOff: "Ended when mobile simulators were turned off",
  cold: "Shut down outside Traycer",
  rebooted: "Restarted outside Traycer",
};

export function deviceLabel(device: Device, now: number) {
  if (device.booting) return "Booting";
  if (device.ended) return endedLabels[device.ended];
  const os = device.platform === "ios" ? "iOS" : "Android";
  const version = device.version.trim();
  const label = version.toLowerCase().startsWith(os.toLowerCase())
    ? version
    : (os + " " + version).trim();
  if (device.idleUntil === null) return label;
  const minutes = Math.ceil((device.idleUntil - now) / 60000);
  return (
    label +
    " · Idle · " +
    (minutes > 0 ? "powers off in " + minutes + " min" : "powering off")
  );
}

export async function simulators(ctx: ReadContext): Promise<Device[] | null> {
  const { epicId, remote } = ctx;
  if (!(await read(ctx, "config.simulator.get", {})).enabled) return null;
  const state = await read(ctx, "simulator.list", { epicId });
  if (state.hostId !== remote.hostId) throw new Error("Unavailable");
  if (state.packState.kind === "off") return null;
  if (state.packState.kind !== "ready") throw new Error("Unavailable");
  const catalog = await read(ctx, "simulator.catalog.read", { epicId }).catch(
    (error: unknown) => {
      if (unsupported(error)) return null;
      throw error;
    },
  );
  if (catalog?.kind === "inaccessible" || catalog?.kind === "unavailable")
    throw new Error("Unavailable");
  const rows = new Map<string, Device>();
  const records =
    catalog?.kind === "available"
      ? catalog.snapshot.records
          .filter((r) => r.epicId === epicId)
          .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
      : [];
  for (const session of state.sessions) {
    if (session.epicId !== epicId || session.hostId !== remote.hostId) continue;
    const instanceKey = session.instanceKey ?? session.simulatorId;
    const id = JSON.stringify([remote.hostId, instanceKey]);
    const info = state.simulators.find(
      (d) =>
        d.simulatorId === session.simulatorId ||
        d.instances?.some((i) => i.instanceKey === instanceKey),
    );
    if (info?.physical) continue;
    const instance = info?.instances?.find(
      (i) => i.instanceKey === instanceKey,
    );
    const record = records.find(
      (r) =>
        r.hostId === session.hostId &&
        r.sessionId === session.sessionId &&
        !r.endedReason,
    );
    rows.set(id, {
      id,
      hostId: session.hostId,
      simulatorId: session.simulatorId,
      platform: session.platform,
      name: instance?.name || record?.name || info?.name || "Mobile simulator",
      version: info?.version ?? record?.version ?? "",
      driven: Boolean(
        rows.get(id)?.driven ||
        session.agentId ||
        instance?.drivenByAgent ||
        record?.drivenByAgent,
      ),
      idleUntil: instance?.idleUntil ?? record?.idleUntil ?? null,
      ended: null,
      booting: false,
    });
  }
  for (const simulatorId of state.booting) {
    if (
      state.sessions.some(
        (s) => s.epicId === epicId && s.simulatorId === simulatorId,
      )
    )
      continue;
    const info = state.simulators.find((d) => d.simulatorId === simulatorId);
    if (!info || info.physical) continue;
    const id = JSON.stringify([remote.hostId, "booting", simulatorId]);
    rows.set(id, {
      id,
      hostId: remote.hostId,
      simulatorId,
      platform: info.platform,
      name: info.name,
      version: info.version,
      driven: false,
      idleUntil: null,
      ended: null,
      booting: true,
    });
  }
  for (const r of records) {
    if (r.hostId === remote.hostId && !r.endedReason) continue;
    const id = r.endedReason
      ? JSON.stringify([r.hostId, "ended", r.sessionId])
      : JSON.stringify([r.hostId, r.instanceKey]);
    if (rows.has(id)) continue;
    rows.set(id, {
      id,
      hostId: r.hostId,
      simulatorId: r.simulatorId,
      platform: r.platform,
      name: r.name,
      version: r.version,
      driven: r.drivenByAgent,
      idleUntil: r.idleUntil,
      ended: r.endedReason,
      booting: false,
    });
  }
  return [...rows.values()];
}

export async function deviceImage(ctx: ReadContext, device: Device) {
  if (device.hostId !== ctx.remote.hostId || device.ended || device.booting)
    throw new Error("Unavailable");
  if (!(await read(ctx, "config.simulator.get", {})).enabled)
    throw new Error("Disabled");
  const result = await read(ctx, "simulator.screenshot", {
    epicId: ctx.epicId,
    simulatorId: device.simulatorId,
  });
  if (
    result.simulatorId !== device.simulatorId ||
    result.platform !== device.platform ||
    !result.pngBase64
  )
    throw new Error("Unavailable");
  return "data:image/png;base64," + result.pngBase64;
}
