import type {
  CourierWorker,
  CourierWorkerLists,
} from "@/components/courier/courier-worker-lists";

/** A worker as the lists above the message box hold it. */
export function courierWorker(
  id: string,
  overrides: Partial<CourierWorker>,
): CourierWorker {
  return {
    id,
    title: `Worker ${id}`,
    hostId: "host-1",
    updatedAt: 1,
    harnessId: null,
    pendingMove: false,
    activity: "working",
    failed: false,
    ...overrides,
  };
}

/** `working` workers in a turn, `waiting` in the background, `failed` failed. */
export function courierWorkerLists(input: {
  readonly working: number;
  readonly waiting: number;
  readonly failed: number;
}): CourierWorkerLists {
  const make = (
    prefix: string,
    count: number,
    overrides: Partial<CourierWorker>,
  ): ReadonlyArray<CourierWorker> =>
    Array.from({ length: count }, (_unused, index) =>
      courierWorker(`${prefix}-${String(index)}`, overrides),
    );
  return {
    working: [
      ...make("turn", input.working, { activity: "working" }),
      ...make("bg", input.waiting, { activity: "waiting" }),
    ],
    failed: make("bad", input.failed, { activity: null, failed: true }),
  };
}
