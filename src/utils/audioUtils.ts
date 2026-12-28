import { Mp3Encoder } from "@breezystack/lamejs";
import type { DialogueTurn } from "../types/tts";

export function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

interface ParsedWav {
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
  pcmData: Uint8Array;
}

export function extractWavInfo(wavBytes: Uint8Array): ParsedWav {
  const view = new DataView(
    wavBytes.buffer,
    wavBytes.byteOffset,
    wavBytes.byteLength
  );

  // Fallback defaults matching Gemini 3.8 TTS unary output (24kHz, mono, 16-bit)
  let sampleRate = 24000;
  let numChannels = 1;
  let bitsPerSample = 16;

  if (
    wavBytes.length < 44 ||
    String.fromCharCode(wavBytes[0], wavBytes[1], wavBytes[2], wavBytes[3]) !==
      "RIFF"
  ) {
    return {
      sampleRate,
      numChannels,
      bitsPerSample,
      pcmData: wavBytes,
    };
  }

  let offset = 12;
  let dataStart = 44;
  let dataSize = Math.max(0, wavBytes.length - 44);

  while (offset + 8 <= wavBytes.length) {
    const chunkId = String.fromCharCode(
      wavBytes[offset],
      wavBytes[offset + 1],
      wavBytes[offset + 2],
      wavBytes[offset + 3]
    );
    const chunkSize = view.getUint32(offset + 4, true);

    if (chunkId === "fmt " && offset + 8 + 16 <= wavBytes.length) {
      numChannels = view.getUint16(offset + 10, true) || 1;
      sampleRate = view.getUint32(offset + 12, true) || 24000;
      bitsPerSample = view.getUint16(offset + 22, true) || 16;
    } else if (chunkId === "data") {
      dataStart = offset + 8;
      dataSize = Math.min(chunkSize, wavBytes.length - dataStart);
      break;
    }

    offset += 8 + chunkSize + (chunkSize % 2);
  }

  return {
    sampleRate,
    numChannels,
    bitsPerSample,
    pcmData: wavBytes.subarray(dataStart, dataStart + dataSize),
  };
}

export function estimateWavDurationSec(wavBytes: Uint8Array): number {
  const info = extractWavInfo(wavBytes);
  const bytesPerSec =
    info.sampleRate * info.numChannels * (info.bitsPerSample / 8);
  if (bytesPerSec <= 0) return 0;
  return info.pcmData.length / bytesPerSec;
}

export function mergeWavClips(clips: Uint8Array[]): Uint8Array {
  if (clips.length === 0) return new Uint8Array(0);
  if (clips.length === 1) return clips[0];

  const parsed = clips.map(extractWavInfo);
  const { sampleRate, numChannels, bitsPerSample } = parsed[0];
  const totalPcmLength = parsed.reduce((acc, p) => acc + p.pcmData.length, 0);

  const output = new Uint8Array(44 + totalPcmLength);
  const view = new DataView(output.buffer);

  const writeStr = (pos: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      output[pos + i] = str.charCodeAt(i);
    }
  };

  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + totalPcmLength, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeStr(36, "data");
  view.setUint32(40, totalPcmLength, true);

  let cursor = 44;
  for (const clip of parsed) {
    output.set(clip.pcmData, cursor);
    cursor += clip.pcmData.length;
  }

  return output;
}

export function mergeWavClipsToMp3(clips: Uint8Array[], kbps = 128): Blob {
  if (clips.length === 0) {
    return new Blob([], { type: "audio/mpeg" });
  }

  const parsed = clips.map(extractWavInfo);
  const { sampleRate, numChannels } = parsed[0];
  const totalBytes = parsed.reduce((acc, p) => acc + p.pcmData.length, 0);
  const evenTotalBytes = totalBytes - (totalBytes % 2);

  // Copy into a 2-byte-aligned buffer so Int16Array never throws on odd offsets
  const mergedPcmBytes = new Uint8Array(evenTotalBytes);
  let offset = 0;
  for (const clip of parsed) {
    const remaining = evenTotalBytes - offset;
    if (remaining <= 0) break;
    const sliceLen = Math.min(clip.pcmData.length, remaining);
    mergedPcmBytes.set(clip.pcmData.subarray(0, sliceLen), offset);
    offset += sliceLen;
  }

  const samples = new Int16Array(mergedPcmBytes.buffer);
  const channels = numChannels === 2 ? 2 : 1;
  const encoder = new Mp3Encoder(channels, sampleRate, kbps);
  const mp3Chunks: Uint8Array<ArrayBuffer>[] = [];
  const blockSize = 1152;

  if (channels === 1) {
    for (let i = 0; i < samples.length; i += blockSize) {
      const chunk = samples.subarray(i, i + blockSize);
      const encoded = encoder.encodeBuffer(chunk);
      if (encoded.length > 0) {
        mp3Chunks.push(new Uint8Array(encoded));
      }
    }
  } else {
    const halfLen = Math.floor(samples.length / 2);
    const left = new Int16Array(halfLen);
    const right = new Int16Array(halfLen);
    for (let i = 0; i < halfLen; i++) {
      left[i] = samples[i * 2];
      right[i] = samples[i * 2 + 1];
    }
    for (let i = 0; i < halfLen; i += blockSize) {
      const lChunk = left.subarray(i, i + blockSize);
      const rChunk = right.subarray(i, i + blockSize);
      const encoded = encoder.encodeBuffer(lChunk, rChunk);
      if (encoded.length > 0) {
        mp3Chunks.push(new Uint8Array(encoded));
      }
    }
  }

  const flushed = encoder.flush();
  if (flushed.length > 0) {
    mp3Chunks.push(new Uint8Array(flushed));
  }

  return new Blob(mp3Chunks, { type: "audio/mpeg" });
}

export function encodeClipsToMp3Async(
  clips: Uint8Array[],
  kbps = 128,
  onProgress?: (percent: number) => void
): Promise<Blob> {
  if (clips.length === 0) {
    return Promise.resolve(new Blob([], { type: "audio/mpeg" }));
  }

  const parsed = clips.map(extractWavInfo);
  const { sampleRate, numChannels } = parsed[0];
  const totalBytes = parsed.reduce((acc, p) => acc + p.pcmData.length, 0);
  const evenTotalBytes = totalBytes - (totalBytes % 2);

  const mergedPcmBytes = new Uint8Array(evenTotalBytes);
  let offset = 0;
  for (const clip of parsed) {
    const remaining = evenTotalBytes - offset;
    if (remaining <= 0) break;
    const sliceLen = Math.min(clip.pcmData.length, remaining);
    mergedPcmBytes.set(clip.pcmData.subarray(0, sliceLen), offset);
    offset += sliceLen;
  }

  if (typeof Worker !== "undefined") {
    return new Promise((resolve) => {
      try {
        const worker = new Worker(
          new URL("../workers/mp3Encoder.worker.ts", import.meta.url),
          { type: "module" }
        );
        worker.onmessage = (
          e: MessageEvent<
            | { type: "progress"; progress: number }
            | { type: "done"; blob: Blob }
          >
        ) => {
          if (e.data.type === "progress") {
            onProgress?.(e.data.progress);
          } else if (e.data.type === "done") {
            onProgress?.(100);
            worker.terminate();
            resolve(e.data.blob);
          }
        };
        worker.onerror = () => {
          worker.terminate();
          resolve(mergeWavClipsToMp3(clips, kbps));
        };
        const transferableBuffer = mergedPcmBytes.buffer;
        worker.postMessage(
          {
            pcmBuffer: transferableBuffer,
            sampleRate,
            numChannels,
            kbps,
          },
          [transferableBuffer]
        );
      } catch {
        resolve(mergeWavClipsToMp3(clips, kbps));
      }
    });
  }

  return Promise.resolve(mergeWavClipsToMp3(clips, kbps));
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Splits long text into natural paragraph-sized chunks (~1,750 chars max per chunk)
 * so 5,000+ words synthesize cleanly in ~20-24 requests with synchronized reading.
 */
export function splitTextIntoChunks(rawText: string, maxChunkChars = 1750): string[] {
  const paragraphs = rawText
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  const chunks: string[] = [];

  for (const paragraph of paragraphs) {
    if (paragraph.length <= maxChunkChars) {
      // Group very short consecutive paragraphs together if both fit comfortably?
      // Keeping each paragraph as its own block preserves exact visual paragraph sync,
      // unless there are tiny single-line fragments under 140 chars.
      const prev = chunks[chunks.length - 1];
      if (
        prev &&
        prev.length < 220 &&
        prev.length + paragraph.length + 2 <= maxChunkChars
      ) {
        chunks[chunks.length - 1] = `${prev}\n\n${paragraph}`;
      } else {
        chunks.push(paragraph);
      }
      continue;
    }

    // Split overly long paragraph along lines or sentence boundaries (Greek/Latin punctuation)
    const sentences = paragraph.match(/[^.!;·\n]+(?:[.!;·\n]+|$)/g) || [paragraph];
    let current = "";
    for (const sentence of sentences) {
      const trimmed = sentence.trim();
      if (!trimmed) continue;
      if (current.length + trimmed.length + 1 <= maxChunkChars) {
        current = current ? `${current} ${trimmed}` : trimmed;
      } else {
        if (current) chunks.push(current);
        if (trimmed.length <= maxChunkChars) {
          current = trimmed;
        } else {
          // Hard split on word boundaries if a single sentence exceeds maxChunkChars
          let remaining = trimmed;
          while (remaining.length > maxChunkChars) {
            let cut = remaining.lastIndexOf(" ", maxChunkChars);
            if (cut < maxChunkChars * 0.5) cut = maxChunkChars;
            chunks.push(remaining.slice(0, cut).trim());
            remaining = remaining.slice(cut).trim();
          }
          current = remaining;
        }
      }
    }
    if (current) chunks.push(current);
  }

  return chunks;
}

export function splitDialogueTurnsIntoChunks(
  rawText: string,
  speakerA: string,
  speakerB: string,
  maxTurns = 12,
  maxChars = 1750
): string[] {
  const turns = parseDialogueTurns(rawText, speakerA, speakerB);
  const groups: string[] = [];
  let currentLines: string[] = [];
  let currentLen = 0;

  for (const turn of turns) {
    const line = `${turn.speaker}: ${turn.text}`;
    if (
      currentLines.length > 0 &&
      (currentLines.length >= maxTurns || currentLen + line.length + 1 > maxChars)
    ) {
      groups.push(currentLines.join("\n"));
      currentLines = [];
      currentLen = 0;
    }
    currentLines.push(line);
    currentLen += line.length + 1;
  }

  if (currentLines.length > 0) {
    groups.push(currentLines.join("\n"));
  }
  return groups;
}

export function parseDialogueTurns(
  rawText: string,
  speakerA: string,
  speakerB: string
): DialogueTurn[] {
  const lines = rawText
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);

  const turns: DialogueTurn[] = [];
  const escapedA = speakerA.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const escapedB = speakerB.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const explicitSpeakerRegex = new RegExp(
    `^(${escapedA}|${escapedB}|[^:\\n]{1,24})\\s*:\\s*(.+)$`,
    "i"
  );

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const match = line.match(explicitSpeakerRegex);
    if (match) {
      const label = match[1].trim();
      const speech = match[2].trim();
      const isB =
        label.toLowerCase() === speakerB.toLowerCase() ||
        (label.toLowerCase() !== speakerA.toLowerCase() && turns.length % 2 === 1);
      turns.push({
        speaker: isB ? speakerB : speakerA,
        text: speech,
      });
    } else {
      turns.push({
        speaker: i % 2 === 0 ? speakerA : speakerB,
        text: line,
      });
    }
  }

  return turns;
}

export function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}

export function estimateReadingSeconds(wordCount: number): number {
  // ~135 Greek words per minute spoken pace
  return Math.max(1, Math.round((wordCount / 135) * 60));
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}
