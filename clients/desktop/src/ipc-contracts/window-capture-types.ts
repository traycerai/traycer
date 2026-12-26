/** CSS pixels in the requesting GUI window's viewport. */
export interface WindowCaptureRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /**
   * A screenshot is made of whole pixels, and an edge can fall inside one.
   * `cover` takes that pixel too, so nothing of the rectangle is missing;
   * `inside` leaves it out, so nothing beside the rectangle is in the picture,
   * and answers with no bytes when no whole pixel is left.
   */
  readonly edges: "cover" | "inside";
}
