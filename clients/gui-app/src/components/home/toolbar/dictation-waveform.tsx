import { useEffect, useRef, type ReactNode } from "react";
import { appLogger, describeLogError } from "@/lib/logger";
import { cn } from "@/lib/utils";

const SAMPLE_MS = 10;
const WINDOW_MS = 4000;
const BAR_WIDTH = 2;
const BAR_GAP = 2;
const BAR_RADIUS = 2;
// AGC'd speech peaks only reach ~0.1–0.3 of full scale. Exaggerate them for
// display only, letting the canvas clip loud peaks.
const BAR_HEIGHT_SCALE = 4;

function paint(ctx: CanvasRenderingContext2D, peaks: Float32Array): void {
  const { canvas } = ctx;
  const ratio = Math.max(1, window.devicePixelRatio);
  const width = Math.round(canvas.clientWidth * ratio);
  const height = Math.round(canvas.clientHeight * ratio);
  const color = getComputedStyle(canvas).color;
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = color;
  ctx.beginPath();

  // Keep the time axis tied to the full strip. Only draw samples covered
  // by complete bars, without stretching the last bar into the right margin.
  const step = (BAR_WIDTH + BAR_GAP) * ratio;
  const bars = Math.floor(width / step);
  if (bars === 0) return;
  const count = Math.floor(((bars * step) / width) * peaks.length);
  const scale = bars / count;
  const middle = height / 2;
  let bar = 0;
  let peak = 0;
  for (let i = 0; i <= count; i++) {
    const next = Math.round(i * scale);
    if (next > bar) {
      const h = Math.round(peak * middle * BAR_HEIGHT_SCALE);
      const x = bar * step;
      const w = BAR_WIDTH * ratio;
      if (typeof ctx.roundRect === "function") {
        ctx.roundRect(x, middle - h, w, 2 * h || 1, BAR_RADIUS);
      } else {
        ctx.rect(x, middle - h, w, 2 * h || 1);
      }
      bar = next;
      peak = 0;
    }
    peak = Math.max(peak, peaks[i] ?? 0);
  }
  ctx.fill();
}

interface DictationWaveformProps {
  readonly getStream: () => MediaStream | null;
  readonly className: string | undefined;
}

function watchStream(
  canvas: HTMLCanvasElement,
  getStream: () => MediaStream | null,
): () => void {
  let audio: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let analyser: AnalyserNode | undefined;
  let timer: number | undefined;
  let frame: number | undefined;

  // Only the capture hook owns the tracks. A failed visualizer must leave
  // recognition running, even if setup stopped partway through.
  const dispose = (): void => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    window.clearInterval(timer);
    source?.disconnect();
    analyser?.disconnect();
    void audio?.close().catch((error: unknown) => {
      appLogger.warn("[voice-dictation] waveform close failed", {
        error: describeLogError(error),
      });
    });
    audio = undefined;
    source = undefined;
    analyser = undefined;
    frame = undefined;
    timer = undefined;
  };

  const fail = (error: unknown): void => {
    dispose();
    appLogger.warn("[voice-dictation] waveform unavailable", {
      error: describeLogError(error),
    });
  };

  const attach = (): void => {
    try {
      const stream = getStream();
      if (stream === null) {
        frame = requestAnimationFrame(attach);
        return;
      }
      frame = undefined;
      const ctx = canvas.getContext("2d");
      if (ctx === null) return;
      audio = new AudioContext();
      source = audio.createMediaStreamSource(stream);
      analyser = audio.createAnalyser();
      analyser.fftSize = 32;
      source.connect(analyser);
      if (audio.state === "suspended") void audio.resume().catch(fail);

      const samples = new Float32Array(analyser.frequencyBinCount);
      const peaks = new Float32Array(WINDOW_MS / SAMPLE_MS);
      const draw = (): void => {
        frame = undefined;
        if (document.hidden) return;
        try {
          paint(ctx, peaks);
        } catch (error) {
          fail(error);
        }
      };

      // Keep the same sampling cadence independently of display refresh.
      timer = window.setInterval(() => {
        if (!stream.active || !analyser) {
          dispose();
          return;
        }
        try {
          analyser.getFloatTimeDomainData(samples);
          let peak = 0;
          for (const value of samples) peak = Math.max(peak, Math.abs(value));
          peaks.copyWithin(0, 1);
          peaks[peaks.length - 1] = peak;
          if (frame === undefined && !document.hidden) {
            frame = requestAnimationFrame(draw);
          }
        } catch (error) {
          fail(error);
        }
      }, SAMPLE_MS);
    } catch (error) {
      fail(error);
    }
  };
  attach();
  return dispose;
}

export function DictationWaveform({
  getStream,
  className,
}: DictationWaveformProps): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) return;
    return watchStream(canvas, getStream);
  }, [getStream]);

  return (
    <canvas
      ref={canvasRef}
      className={cn("block h-full w-full", className)}
      aria-hidden
    />
  );
}
