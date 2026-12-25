/**
 * Bounds the pictures kept for showing again. Without this both grow until iOS
 * steps in, which on a small phone can mean closing the app.
 */
import { Image } from "expo-image";

const MEGABYTE = 1024 * 1024;

Image.configureCache({
  // Decoded, a picture that fills the largest iPhone takes about 15 MB.
  maxMemoryCost: 64 * MEGABYTE,
  maxDiskSize: 200 * MEGABYTE,
});
