import type {
  BodyTarget,
  WriteBinding,
} from "@traycer-clients/shared/replica-runtime/worker/bridge-protocol";
import type {
  BodyProgressDestination,
  BodyProgressProducer,
} from "../../artifact-body-convergence";

type Destination<Cut, Origin> = BodyProgressDestination<
  Cut,
  BodyTarget,
  Origin
>;

interface DestinationOptions<Cut, Origin> {
  readonly readBinding: () => WriteBinding | null;
  readonly readTarget: () => BodyTarget | null;
  /** What refused the room's last seed install, when this app cannot read it. */
  readonly readUnreadable: () => string | null;
  readonly observeNamedRoom: (listener: () => void) => () => void;
  readonly observePlacement: (
    listener: (producer: BodyProgressProducer) => void,
  ) => () => void;
  readonly acquire: () => () => void;
  readonly place: Destination<Cut, Origin>["place"];
}

function sameTarget(
  current: BodyTarget | null,
  next: BodyTarget | null,
): boolean {
  return (
    current === next ||
    (current !== null &&
      next !== null &&
      current.attachment === next.attachment &&
      current.docGuid === next.docGuid &&
      current.hold === next.hold)
  );
}

/** A destination handle's live room proof and its independent demand token. */
export function createBodyProgressDestination<Cut, Origin>(
  options: DestinationOptions<Cut, Origin>,
): Destination<Cut, Origin> {
  let binding: WriteBinding | null = null;
  let snapshot: {
    readonly demand: object | null;
    readonly proof: BodyTarget | null;
  } = {
    demand: null,
    proof: null,
  };

  function read(): typeof snapshot {
    const previousBinding = binding;
    binding = options.readBinding();
    const target = binding === null ? null : options.readTarget();
    let { demand, proof } = snapshot;
    if (binding !== previousBinding) {
      demand = binding === null ? null : {};
      proof = target === null ? null : { ...target };
    } else if (!sameTarget(proof, target)) {
      proof = target === null ? null : { ...target };
    }
    if (demand !== snapshot.demand || proof !== snapshot.proof) {
      snapshot = { demand, proof };
    }
    return snapshot;
  }

  return {
    subscribe(wake) {
      let demand: object | null = null;
      let proof: BodyTarget | null = null;
      let unreadable: string | null = null;
      const stopNamedRoom = options.observeNamedRoom(() => {
        const current = read();
        const refused = options.readUnreadable();
        const demandChanged = demand !== current.demand;
        // A refused seed is a seed edge too: the room answered, and the
        // answer is that this app cannot read it.
        const proofChanged = proof !== current.proof || unreadable !== refused;
        ({ demand, proof } = current);
        unreadable = refused;
        if (demandChanged) wake("demand");
        if (proofChanged) wake("proof");
      });
      const stopPlacement = options.observePlacement(wake);
      ({ demand, proof } = read());
      unreadable = options.readUnreadable();
      return () => {
        stopNamedRoom();
        stopPlacement();
      };
    },
    read,
    readUnreadable: options.readUnreadable,
    acquire: options.acquire,
    place: options.place,
  };
}
