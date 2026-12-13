export type VoiceId = "Kore" | "Puck" | "Charon" | "Fenrir" | "Zephyr";

export type ReadingMode = "single" | "dialogue";

export interface VoiceOption {
  id: VoiceId;
  greekName: string;
  timbre: string;
  bestFor: string;
  previewLine: string;
}

export interface StylePreset {
  id: string;
  label: string;
  prompt: string;
  description: string;
}

export interface DialogueTurn {
  speaker: string;
  text: string;
}

export interface SampleText {
  id: string;
  title: string;
  category: string;
  mode: ReadingMode;
  recommendedVoice: VoiceId;
  recommendedStyleId: string;
  content: string;
  speakerA?: string;
  speakerB?: string;
}

export interface AudioSegment {
  index: number;
  text: string;
  status: "pending" | "loading" | "ready" | "error";
  wavBytes?: Uint8Array;
  objectUrl?: string;
  durationSec?: number;
  error?: string;
}

export interface ReadingHistoryItem {
  id: string;
  title: string;
  content: string;
  mode: ReadingMode;
  voiceId: VoiceId;
  styleId: string;
  wordCount: number;
  createdAt: number;
}
