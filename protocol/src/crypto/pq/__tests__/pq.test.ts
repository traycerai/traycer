import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  assertMlKem768PublicKey,
  assertXWingPublicKey,
  generateMlKem768KeyPair,
  generateXWingKeyPair,
  KEM_SHARED_SECRET_BYTES,
  MLKEM768_CIPHERTEXT_BYTES,
  MLKEM768_PUBLIC_KEY_BYTES,
  mlKem768Decapsulate,
  mlKem768Encapsulate,
  mlKem768EncapsulateDerand,
  mlKem768KeyPairFromSeed,
  PqKeyError,
  XWING_CIPHERTEXT_BYTES,
  XWING_PUBLIC_KEY_BYTES,
  XWING_SEED_BYTES,
  xwingDecapsulate,
  xwingEncapsulate,
  xwingEncapsulateDerand,
  xwingKeyPairFromSeed,
} from "@traycer/protocol/crypto/pq";
// The draft-connolly-cfrg-xwing-kem-11 test vectors, from
// github.com/dconnolly/draft-connolly-cfrg-xwing-kem `spec/test-vectors.json`.
import { xwingDraft11Vectors as draftVectors } from "./fixtures/xwing-draft-11";
import {
  coefficientBaseKey,
  lowOrderX25519Cases,
  outOfRangeCoefficientKeys,
  withCoefficient,
  xwingKeyWithMlKemHalf,
} from "./negative-vectors";

const MLKEM768_SECRET_KEY_BYTES = 2400;
/** Where `H(ek)` sits in a FIPS 203 ML-KEM-768 decapsulation key. */
const MLKEM768_SECRET_KEY_HASH_OFFSET = 2336;
const XWING_RANDOMNESS_BYTES = 64;

function fromHex(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex, "hex"));
}

/** `bytes` cut or zero-extended by `delta` bytes. */
function resized(bytes: Uint8Array, delta: number): Uint8Array {
  const out = new Uint8Array(bytes.length + delta);
  out.set(bytes.subarray(0, Math.min(bytes.length, out.length)));
  return out;
}

describe("X-Wing draft-11 vectors", () => {
  it.each(draftVectors)(
    "derives, encapsulates and decapsulates vector with seed $seed",
    (vector) => {
      const seed = fromHex(vector.seed);
      const publicKey = fromHex(vector.pk);
      const sharedSecret = fromHex(vector.ss);

      expect(xwingKeyPairFromSeed(seed)).toEqual({
        seed: fromHex(vector.sk),
        publicKey,
      });
      expect(xwingEncapsulateDerand(publicKey, fromHex(vector.eseed))).toEqual({
        ciphertext: fromHex(vector.ct),
        sharedSecret,
      });
      expect(xwingDecapsulate(seed, fromHex(vector.ct))).toEqual(sharedSecret);
    },
  );
});

describe("ML-KEM-768 known answers", () => {
  // C2SP's accumulated test as Go's crypto/mlkem `TestAccumulated` runs it in
  // short mode: every input is read from one SHAKE128 stream of empty input,
  // and every output is absorbed into a second SHAKE128.
  it("matches the 100-iteration accumulated digest", () => {
    const iterations = 100;
    const stream = createHash("shake128", {
      outputLength: iterations * (64 + 32 + MLKEM768_CIPHERTEXT_BYTES),
    }).digest();
    let offset = 0;
    const read = (length: number): Uint8Array => {
      const bytes = new Uint8Array(stream.subarray(offset, offset + length));
      offset += length;
      return bytes;
    };
    const accumulator = createHash("shake128", { outputLength: 32 });

    for (let i = 0; i < iterations; i += 1) {
      const { publicKey, secretKey } = mlKem768KeyPairFromSeed(read(64));
      accumulator.update(publicKey);

      const { ciphertext, sharedSecret } = mlKem768EncapsulateDerand(
        publicKey,
        read(32),
      );
      accumulator.update(ciphertext);
      accumulator.update(sharedSecret);
      expect(mlKem768Decapsulate(secretKey, ciphertext)).toEqual(sharedSecret);

      const randomCiphertext = read(MLKEM768_CIPHERTEXT_BYTES);
      accumulator.update(mlKem768Decapsulate(secretKey, randomCiphertext));
    }

    expect(accumulator.digest("hex")).toBe(
      "1114b1b6699ed191734fa339376afa7e285c9e6acf6ff0177d346696ce564415",
    );
  });
});

describe("round trips", () => {
  it("generates a fresh X-Wing key pair derived from its seed", () => {
    const first = generateXWingKeyPair();
    const second = generateXWingKeyPair();

    expect(first.seed).toHaveLength(XWING_SEED_BYTES);
    expect(first.publicKey).toHaveLength(XWING_PUBLIC_KEY_BYTES);
    expect(first.publicKey).toEqual(xwingKeyPairFromSeed(first.seed).publicKey);
    expect(second.seed).not.toEqual(first.seed);
    expect(second.publicKey).not.toEqual(first.publicKey);
  });

  it("decapsulates what X-Wing encapsulated", () => {
    const { seed, publicKey } = generateXWingKeyPair();
    const { ciphertext, sharedSecret } = xwingEncapsulate(publicKey);

    expect(ciphertext).toHaveLength(XWING_CIPHERTEXT_BYTES);
    expect(sharedSecret).toHaveLength(KEM_SHARED_SECRET_BYTES);
    expect(xwingDecapsulate(seed, ciphertext)).toEqual(sharedSecret);
  });

  it("decapsulates what ML-KEM-768 encapsulated", () => {
    const { publicKey, secretKey } = generateMlKem768KeyPair();
    const { ciphertext, sharedSecret } = mlKem768Encapsulate(publicKey);

    expect(publicKey).toHaveLength(MLKEM768_PUBLIC_KEY_BYTES);
    expect(secretKey).toHaveLength(MLKEM768_SECRET_KEY_BYTES);
    expect(ciphertext).toHaveLength(MLKEM768_CIPHERTEXT_BYTES);
    expect(sharedSecret).toHaveLength(KEM_SHARED_SECRET_BYTES);
    expect(mlKem768Decapsulate(secretKey, ciphertext)).toEqual(sharedSecret);
  });
});

describe("implicit rejection", () => {
  it("gives an unrelated secret for an X-Wing ciphertext made for another key", () => {
    const own = generateXWingKeyPair();
    const { ciphertext, sharedSecret } = xwingEncapsulate(
      generateXWingKeyPair().publicKey,
    );

    expect(xwingDecapsulate(own.seed, ciphertext)).not.toEqual(sharedSecret);
  });

  it("gives an unrelated secret for an ML-KEM-768 ciphertext made for another key", () => {
    const own = generateMlKem768KeyPair();
    const { ciphertext, sharedSecret } = mlKem768Encapsulate(
      generateMlKem768KeyPair().publicKey,
    );

    expect(mlKem768Decapsulate(own.secretKey, ciphertext)).not.toEqual(
      sharedSecret,
    );
  });

  it("never refuses random ML-KEM-768 ciphertext bytes of the right length", () => {
    const { secretKey } = generateMlKem768KeyPair();
    const ciphertext = globalThis.crypto.getRandomValues(
      new Uint8Array(MLKEM768_CIPHERTEXT_BYTES),
    );

    expect(mlKem768Decapsulate(secretKey, ciphertext)).toHaveLength(
      KEM_SHARED_SECRET_BYTES,
    );
  });
});

describe("length refusals", () => {
  const xwing = generateXWingKeyPair();
  const xwingCiphertext = xwingEncapsulate(xwing.publicKey).ciphertext;
  const mlKem = generateMlKem768KeyPair();
  const mlKemCiphertext = mlKem768Encapsulate(mlKem.publicKey).ciphertext;
  const randomness = new Uint8Array(XWING_RANDOMNESS_BYTES).fill(7);

  const message = new Uint8Array(32).fill(9);
  const keySeed = new Uint8Array(64).fill(5);

  const cases: ReadonlyArray<{
    readonly name: string;
    readonly run: (delta: number) => void;
  }> = [
    {
      name: "xwingKeyPairFromSeed seed",
      run: (delta) => {
        xwingKeyPairFromSeed(resized(xwing.seed, delta));
      },
    },
    {
      name: "assertXWingPublicKey public key",
      run: (delta) => {
        assertXWingPublicKey(resized(xwing.publicKey, delta));
      },
    },
    {
      name: "assertMlKem768PublicKey public key",
      run: (delta) => {
        assertMlKem768PublicKey(resized(mlKem.publicKey, delta));
      },
    },
    {
      name: "mlKem768KeyPairFromSeed seed",
      run: (delta) => {
        mlKem768KeyPairFromSeed(resized(keySeed, delta));
      },
    },
    {
      name: "mlKem768EncapsulateDerand public key",
      run: (delta) => {
        mlKem768EncapsulateDerand(resized(mlKem.publicKey, delta), message);
      },
    },
    {
      name: "mlKem768EncapsulateDerand message",
      run: (delta) => {
        mlKem768EncapsulateDerand(mlKem.publicKey, resized(message, delta));
      },
    },
    {
      name: "xwingEncapsulate public key",
      run: (delta) => {
        xwingEncapsulate(resized(xwing.publicKey, delta));
      },
    },
    {
      name: "xwingEncapsulateDerand public key",
      run: (delta) => {
        xwingEncapsulateDerand(resized(xwing.publicKey, delta), randomness);
      },
    },
    {
      name: "xwingEncapsulateDerand randomness",
      run: (delta) => {
        xwingEncapsulateDerand(xwing.publicKey, resized(randomness, delta));
      },
    },
    {
      name: "xwingDecapsulate seed",
      run: (delta) => {
        xwingDecapsulate(resized(xwing.seed, delta), xwingCiphertext);
      },
    },
    {
      name: "xwingDecapsulate ciphertext",
      run: (delta) => {
        xwingDecapsulate(xwing.seed, resized(xwingCiphertext, delta));
      },
    },
    {
      name: "mlKem768Encapsulate public key",
      run: (delta) => {
        mlKem768Encapsulate(resized(mlKem.publicKey, delta));
      },
    },
    {
      name: "mlKem768Decapsulate secret key",
      run: (delta) => {
        mlKem768Decapsulate(resized(mlKem.secretKey, delta), mlKemCiphertext);
      },
    },
    {
      name: "mlKem768Decapsulate ciphertext",
      run: (delta) => {
        mlKem768Decapsulate(mlKem.secretKey, resized(mlKemCiphertext, delta));
      },
    },
  ];

  describe.each(cases)("$name", ({ run }) => {
    // The message is asserted because the library's own refusal is also
    // reported as a PqKeyError.
    it.each([-1, 1])("refuses a length off by %i", (delta) => {
      expect(() => run(delta)).toThrow(PqKeyError);
      expect(() => run(delta)).toThrow(/must be \d+ bytes/);
    });
  });
});

describe("coefficient at or above the modulus", () => {
  it("accepts the largest coefficient below it", () => {
    expect(() =>
      assertMlKem768PublicKey(withCoefficient(coefficientBaseKey, 0, 3328)),
    ).not.toThrow();
  });

  describe.each(outOfRangeCoefficientKeys)("$name", ({ publicKey }) => {
    it("is refused in an ML-KEM-768 public key", () => {
      const message = new Uint8Array(32);

      expect(() => assertMlKem768PublicKey(publicKey)).toThrow(PqKeyError);
      expect(() => mlKem768Encapsulate(publicKey)).toThrow(PqKeyError);
      expect(() => mlKem768EncapsulateDerand(publicKey, message)).toThrow(
        PqKeyError,
      );
    });

    it("is refused in the ML-KEM half of an X-Wing public key", () => {
      const xwingKey = xwingKeyWithMlKemHalf(publicKey);
      const randomness = new Uint8Array(XWING_RANDOMNESS_BYTES);

      expect(() => assertXWingPublicKey(xwingKey)).toThrow(PqKeyError);
      expect(() => xwingEncapsulate(xwingKey)).toThrow(PqKeyError);
      expect(() => xwingEncapsulateDerand(xwingKey, randomness)).toThrow(
        PqKeyError,
      );
    });
  });
});

describe("low-order X25519 point", () => {
  it.each(lowOrderX25519Cases)(
    "is refused in a ciphertext and in a public key: $name",
    ({ seed, publicKey, ciphertext }) => {
      expect(() => xwingDecapsulate(seed, ciphertext)).toThrow(PqKeyError);
      expect(() => xwingEncapsulate(publicKey)).toThrow(PqKeyError);
    },
  );

  it.each(lowOrderX25519Cases)(
    "makes an X-Wing public key unusable: $name",
    ({ publicKey }) => {
      expect(() => assertXWingPublicKey(publicKey)).toThrow(PqKeyError);
    },
  );

  it("leaves the draft vector's public key usable", () => {
    expect(() =>
      assertXWingPublicKey(fromHex(draftVectors[0].pk)),
    ).not.toThrow();
  });
});

describe("secret key check refusal", () => {
  it("refuses an ML-KEM-768 secret key whose public key hash is altered", () => {
    const { publicKey, secretKey } = generateMlKem768KeyPair();
    const { ciphertext } = mlKem768Encapsulate(publicKey);
    const altered = Uint8Array.from(secretKey);
    altered[MLKEM768_SECRET_KEY_HASH_OFFSET] ^= 1;

    expect(() => mlKem768Decapsulate(altered, ciphertext)).toThrow(PqKeyError);
  });
});
