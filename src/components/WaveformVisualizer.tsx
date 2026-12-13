import { useEffect, useRef } from "react";

interface WaveformVisualizerProps {
  analyser: AnalyserNode | null;
  isPlaying: boolean;
}

export function WaveformVisualizer({
  analyser,
  isPlaying,
}: WaveformVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const prefersReducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    let rafId = 0;
    const barCount = 44;
    const dataArray = analyser
      ? new Uint8Array(analyser.frequencyBinCount)
      : new Uint8Array(barCount);

    const draw = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const targetW = Math.round(rect.width * dpr);
        const targetH = Math.round(rect.height * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }
      }

      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      if (analyser && isPlaying && !prefersReducedMotion) {
        analyser.getByteFrequencyData(dataArray);
      } else {
        dataArray.fill(0);
      }

      const gap = Math.max(2 * dpr, width * 0.008);
      const barWidth = (width - gap * (barCount - 1)) / barCount;
      const midY = height / 2;

      for (let i = 0; i < barCount; i++) {
        const binIndex = Math.min(
          dataArray.length - 1,
          Math.floor((i / barCount) * Math.min(dataArray.length, 64))
        );
        const rawVal = isPlaying && !prefersReducedMotion ? dataArray[binIndex] / 255 : 0;
        const barH = Math.max(2 * dpr, rawVal * (height * 0.85));

        const x = i * (barWidth + gap);
        const y = midY - barH / 2;

        ctx.fillStyle = isPlaying && rawVal > 0.05 ? "#2563EB" : "#CBD5E1";
        ctx.beginPath();
        const radius = Math.min(barWidth / 2, 3 * dpr);
        ctx.roundRect(x, y, barWidth, barH, radius);
        ctx.fill();
      }

      if (isPlaying && !prefersReducedMotion) {
        rafId = requestAnimationFrame(draw);
      }
    };

    draw();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [analyser, isPlaying]);

  return (
    <canvas
      ref={canvasRef}
      className="h-12 w-full block"
      aria-hidden="true"
    />
  );
}
