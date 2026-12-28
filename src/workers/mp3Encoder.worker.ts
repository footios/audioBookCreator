import { Mp3Encoder } from "@breezystack/lamejs";

interface EncodeRequest {
  pcmBuffer: ArrayBuffer;
  sampleRate: number;
  numChannels: number;
  kbps: number;
}

self.onmessage = (event: MessageEvent<EncodeRequest>) => {
  const { pcmBuffer, sampleRate, numChannels, kbps } = event.data;
  const samples = new Int16Array(pcmBuffer);
  const channels = numChannels === 2 ? 2 : 1;
  const encoder = new Mp3Encoder(channels, sampleRate, kbps);
  const mp3Chunks: ArrayBuffer[] = [];
  const blockSize = 1152;
  const reportEveryBlocks = 40;

  if (channels === 1) {
    const total = samples.length || 1;
    let blockIndex = 0;
    for (let i = 0; i < samples.length; i += blockSize) {
      const chunk = samples.subarray(i, i + blockSize);
      const encoded = encoder.encodeBuffer(chunk);
      if (encoded.length > 0) {
        const copy = new Uint8Array(encoded);
        mp3Chunks.push(copy.buffer);
      }
      blockIndex++;
      if (blockIndex % reportEveryBlocks === 0) {
        self.postMessage({
          type: "progress",
          progress: Math.min(99, Math.round((i / total) * 100)),
        });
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
    const total = halfLen || 1;
    let blockIndex = 0;
    for (let i = 0; i < halfLen; i += blockSize) {
      const lChunk = left.subarray(i, i + blockSize);
      const rChunk = right.subarray(i, i + blockSize);
      const encoded = encoder.encodeBuffer(lChunk, rChunk);
      if (encoded.length > 0) {
        const copy = new Uint8Array(encoded);
        mp3Chunks.push(copy.buffer);
      }
      blockIndex++;
      if (blockIndex % reportEveryBlocks === 0) {
        self.postMessage({
          type: "progress",
          progress: Math.min(99, Math.round((i / total) * 100)),
        });
      }
    }
  }

  const flushed = encoder.flush();
  if (flushed.length > 0) {
    const copy = new Uint8Array(flushed);
    mp3Chunks.push(copy.buffer);
  }

  const blob = new Blob(mp3Chunks, { type: "audio/mpeg" });
  self.postMessage({ type: "done", blob });
};
