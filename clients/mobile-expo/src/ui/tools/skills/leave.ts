import { useIsFocused } from "@react-navigation/native";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { sayChangedWhileLooking } from "@/lib/skill-store/skill-store-words";
import { useSkillPages } from "./scope";

/**
 * Leaves a page whose subject is gone from the store, and says so when it went
 * under the person's eyes. The returned call leaves without a word, once.
 */
export function useLeaveWhenGone(gone: boolean): () => void {
  const { back } = useSkillPages();
  const focused = useIsFocused();
  const left = useRef(false);
  const unseen = useRef(false);
  useEffect(() => {
    if (!gone) unseen.current = false;
    else if (!focused) unseen.current = true;
    else if (!left.current) {
      left.current = true;
      if (!unseen.current) sayChangedWhileLooking();
      back();
    }
  }, [gone, focused, back]);
  return useCallback(() => {
    if (left.current) return;
    left.current = true;
    back();
  }, [back]);
}

/**
 * `value`, or while `held` the last one before that. A write takes what it
 * changes out of the lists before its answer arrives.
 */
export function useHeldWhile<T>(
  value: T | undefined,
  held: boolean,
): T | undefined {
  const [last, setLast] = useState(value);
  if (!held && value !== undefined && value !== last) setLast(value);
  return held ? (last ?? value) : value;
}

export function confirm({
  title,
  message,
  action,
  onConfirm,
}: {
  title: string;
  message: string;
  action: string;
  onConfirm: () => void;
}): void {
  Alert.alert(title, message, [
    { text: "Cancel", style: "cancel" },
    { text: action, onPress: onConfirm },
  ]);
}
