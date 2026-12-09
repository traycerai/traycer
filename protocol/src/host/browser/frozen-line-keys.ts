/** Every key of any member of `T`, not only the keys its members share. */
type KeyOfUnion<T> = T extends unknown ? keyof T : never;

/** `T[Key]` over every member of `T` that has `Key`. */
type PropertyOfUnion<T, Key extends PropertyKey> = T extends unknown
  ? Key extends keyof T
    ? T[Key]
    : never
  : never;

type ElementOf<T> = T extends readonly (infer Element)[] ? Element : never;

/**
 * Whether `A` and `B` are the same type, optional keys included. Two-way
 * assignability is not enough: a frozen object is assignable to a live one
 * that only added an optional key.
 */
type IsSameType<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

/** Whether `T` is a single string, number or boolean literal type. */
type IsLiteral<T> = [T] extends [string]
  ? string extends T
    ? false
    : true
  : [T] extends [number]
    ? number extends T
      ? false
      : true
    : [T] extends [boolean]
      ? boolean extends T
        ? false
        : true
      : false;

/** The properties of `T` whose type is a single literal: its discriminants. */
type LiteralFields<T> = {
  [Key in keyof T as IsLiteral<T[Key]> extends true ? Key : never]: T[Key];
};

/**
 * The members of the `Frozen` union that share `Live`'s discriminants, or
 * every member when none does. Comparing one member of a large union (a CDP
 * command, say) with the member it corresponds to, rather than with all of
 * them, keeps the check within the compiler's instantiation budget.
 */
type CorrespondingMembers<Live, Frozen> = [
  Extract<Frozen, LiteralFields<Live>>,
] extends [never]
  ? Frozen
  : Extract<Frozen, LiteralFields<Live>>;

type LiveOnlyKeyPathsOfObject<Live, Frozen, Path extends string> = {
  [Key in keyof Live & string]: Key extends KeyOfUnion<Frozen>
    ? LiveOnlyKeyPaths<
        Live[Key],
        PropertyOfUnion<Frozen, Key>,
        `${Path}.${Key}`
      >
    : `${Path}.${Key}`;
}[keyof Live & string];

/**
 * Every key path a `Live` value can carry that `Frozen` has no key for,
 * through nested objects and array elements: `never` when `Frozen` knows
 * every one.
 *
 * A frozen line's schemas are `.strict()` at every depth, so a key the live
 * line adds anywhere inside a frame makes an older peer drop the whole frame.
 * A projection that passes a frame through gets no help from the compiler
 * there: an object with an extra key is assignable to a narrower type, at any
 * depth. Each member of a live union is held to the frozen members that share
 * its discriminants, or to all of them when none does, so this names added
 * keys, not reshaped values.
 *
 * Held to several frozen members at once, a live member passes any key one of
 * them has, so two shapes go unseen. In a nested union with no literal
 * discriminant, a key only a sibling frozen member has is masked: live
 * `{ a; extra } | { b }` against frozen `{ a } | { b; extra }` names nothing.
 * A live member whose literals match no frozen member falls back to every
 * member the same way: live `{ t: "new"; z }` against frozen
 * `{ t: "one" } | { t: "two"; z }` names nothing.
 */
export type LiveOnlyKeyPaths<
  Live,
  Frozen,
  Path extends string,
> = unknown extends Frozen
  ? never
  : // A part both lines share as one type has nothing to add, and stopping
    // there is what ends the walk through a recursive type (`z.json()`).
    IsSameType<Live, Frozen> extends true
    ? never
    : Live extends readonly (infer LiveElement)[]
      ? LiveOnlyKeyPaths<LiveElement, ElementOf<Frozen>, `${Path}[]`>
      : Live extends object
        ? LiveOnlyKeyPathsOfObject<
            Live,
            CorrespondingMembers<Live, Frozen>,
            Path
          >
        : never;

/**
 * {@link LiveOnlyKeyPaths} for the frames of `Kinds` that a projection hands
 * to a frozen line as they are, each path starting at its frame's kind.
 */
export type LiveOnlyKeyPathsOfFrames<
  Live extends { readonly kind: string },
  Frozen extends { readonly kind: string },
  Kinds extends Live["kind"],
> = {
  [Kind in Kinds]: LiveOnlyKeyPaths<
    Extract<Live, { readonly kind: Kind }>,
    Extract<Frozen, { readonly kind: Kind }>,
    Kind
  >;
}[Kinds];
