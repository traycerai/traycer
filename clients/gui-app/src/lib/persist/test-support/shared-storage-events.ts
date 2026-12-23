/** Broadcasts same-realm writes for one key as browser storage events. */
interface StorageSetItemDescriptor extends PropertyDescriptor {
  readonly value: (this: Storage, key: string, value: string) => void;
}

function isStorageSetItemDescriptor(
  descriptor: PropertyDescriptor | undefined,
): descriptor is StorageSetItemDescriptor {
  return descriptor !== undefined && typeof descriptor.value === "function";
}

export function installSharedStorageEventBridge(key: string): () => void {
  const original = Object.getOwnPropertyDescriptor(
    Storage.prototype,
    "setItem",
  );
  if (!isStorageSetItemDescriptor(original))
    throw new Error("expected Storage.setItem");
  const originalSetItem = original.value;
  Storage.prototype.setItem = function setItem(
    this: Storage,
    name: string,
    value: string,
  ): void {
    Reflect.apply(originalSetItem, this, [name, value]);
    if (name === key)
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: name,
          newValue: value,
          storageArea: this,
          url: window.location.href,
        }),
      );
  };
  return () => {
    Object.defineProperty(Storage.prototype, "setItem", original);
  };
}
