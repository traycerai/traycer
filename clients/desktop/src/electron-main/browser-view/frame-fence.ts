/**
 * Settles on the second animation frame after it starts: by then the document
 * it runs in has committed a frame that includes every change made before the
 * fence.
 */
export const FRAME_FENCE_SCRIPT =
  "new Promise(function(resolve){requestAnimationFrame(function(){requestAnimationFrame(function(){resolve(true);});});})";
