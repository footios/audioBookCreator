import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import {
  Download,
  FileAudio,
  FileUp,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sparkles,
  Trash2,
  Volume2,
} from "lucide-react";
import { WaveformVisualizer } from "./components/WaveformVisualizer";
import {
  SAMPLE_TEXTS,
  STYLE_PRESETS,
  VOICE_OPTIONS,
} from "./data/voicesAndSamples";
import type {
  AudioSegment,
  ReadingHistoryItem,
  ReadingMode,
  SampleText,
  VoiceId,
} from "./types/tts";
import {
  base64ToUint8Array,
  countWords,
  encodeClipsToMp3Async,
  estimateReadingSeconds,
  estimateWavDurationSec,
  formatFileSize,
  formatTime,
  mergeWavClips,
  parseDialogueTurns,
  splitDialogueTurnsIntoChunks,
  splitTextIntoChunks,
} from "./utils/audioUtils";

const HISTORY_STORAGE_KEY = "ekfwnisi_reading_history_v1";
const PLAYBACK_RATES = [0.85, 1, 1.15, 1.25, 1.5] as const;

export default function App() {
  const [mode, setMode] = useState<ReadingMode>("single");
  const [viewTab, setViewTab] = useState<"edit" | "read">("edit");
  const [text, setText] = useState<string>(SAMPLE_TEXTS[0].content);

  // Voice & style state (single narrator)
  const [voiceId, setVoiceId] = useState<VoiceId>("Kore");
  const [styleId, setStyleId] = useState<string>("literary");
  const [customStyle, setCustomStyle] = useState<string>("");

  // Dialogue speakers state
  const [speakerAName, setSpeakerAName] = useState<string>("Ελένη");
  const [speakerAVoice, setSpeakerAVoice] = useState<VoiceId>("Kore");
  const [speakerBName, setSpeakerBName] = useState<string>("Νίκος");
  const [speakerBVoice, setSpeakerBVoice] = useState<VoiceId>("Charon");

  // Audio generation & playback state
  const [segments, setSegments] = useState<AudioSegment[]>([]);
  const [activeSegmentIndex, setActiveSegmentIndex] = useState<number>(0);
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [isAdaptingDialogue, setIsAdaptingDialogue] = useState<boolean>(false);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [segmentDuration, setSegmentDuration] = useState<number>(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [mp3File, setMp3File] = useState<{
    url: string;
    sizeBytes: number;
    filename: string;
  } | null>(null);
  const [isEncodingMp3, setIsEncodingMp3] = useState<boolean>(false);
  const [mp3Progress, setMp3Progress] = useState<number>(0);

  // Voice preview state
  const [previewingVoice, setPreviewingVoice] = useState<VoiceId | null>(null);
  const previewCacheRef = useRef<Partial<Record<VoiceId, string>>>({});
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  // Reading history (localStorage)
  const [history, setHistory] = useState<ReadingHistoryItem[]>(() => {
    try {
      const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  // Web Audio & main audio element refs
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const [analyserNode, setAnalyserNode] = useState<AnalyserNode | null>(null);

  const generationSessionRef = useRef<number>(0);
  const waitingForNextRef = useRef<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeParagraphRef = useRef<HTMLDivElement | null>(null);

  // Derived text metrics
  const wordCount = useMemo(() => countWords(text), [text]);
  const estimatedSec = useMemo(
    () => estimateReadingSeconds(wordCount),
    [wordCount]
  );

  const plannedChunks = useMemo(() => {
    if (!text.trim()) return [];
    if (mode === "dialogue") {
      return splitDialogueTurnsIntoChunks(
        text,
        speakerAName,
        speakerBName,
        12,
        1750
      );
    }
    return splitTextIntoChunks(text, 1750);
  }, [text, mode, speakerAName, speakerBName]);

  const activeStylePrompt = useMemo(() => {
    if (customStyle.trim()) return customStyle.trim();
    return STYLE_PRESETS.find((s) => s.id === styleId)?.prompt ?? "";
  }, [customStyle, styleId]);

  const readyClips = useMemo(
    () =>
      segments
        .filter((s) => s.status === "ready" && s.wavBytes)
        .map((s) => s.wavBytes as Uint8Array),
    [segments]
  );

  const totalKnownDuration = useMemo(() => {
    const sum = segments.reduce((acc, seg) => acc + (seg.durationSec || 0), 0);
    return sum > 0 ? sum : estimatedSec;
  }, [segments, estimatedSec]);

  const elapsedTotalSec = useMemo(() => {
    let prior = 0;
    for (let i = 0; i < activeSegmentIndex && i < segments.length; i++) {
      prior += segments[i]?.durationSec || 0;
    }
    return prior + currentTime;
  }, [segments, activeSegmentIndex, currentTime]);

  // Persist history changes safely (trim oldest entries if localStorage quota is tight)
  useEffect(() => {
    let items = [...history];
    while (items.length >= 0) {
      try {
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items));
        break;
      } catch {
        if (items.length === 0) break;
        items = items.slice(0, items.length - 1);
      }
    }
  }, [history]);

  // Smoothly keep the active paragraph visible while reading long texts
  useEffect(() => {
    if (viewTab === "read" && isPlaying && activeParagraphRef.current) {
      activeParagraphRef.current.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
    }
  }, [activeSegmentIndex, viewTab, isPlaying]);

  // Clean up object URLs on unmount or when segments reset
  const revokeSegments = useCallback((segs: AudioSegment[]) => {
    for (const seg of segs) {
      if (seg.objectUrl) {
        URL.revokeObjectURL(seg.objectUrl);
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      revokeSegments(segments);
      if (mp3File?.url) {
        URL.revokeObjectURL(mp3File.url);
      }
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
      }
      Object.values(previewCacheRef.current).forEach((url) => {
        if (url) URL.revokeObjectURL(url);
      });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ensure Web Audio analyser is wired to main <audio>
  const ensureAudioAnalyser = useCallback(async () => {
    const audioEl = audioRef.current;
    if (!audioEl) return;

    if (!audioCtxRef.current) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;

      const ctx = new AudioCtx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 128;
      analyser.smoothingTimeConstant = 0.78;

      const source = ctx.createMediaElementSource(audioEl);
      source.connect(analyser);
      analyser.connect(ctx.destination);

      audioCtxRef.current = ctx;
      analyserRef.current = analyser;
      mediaSourceRef.current = source;
      setAnalyserNode(analyser);
    }

    if (audioCtxRef.current?.state === "suspended") {
      await audioCtxRef.current.resume();
    }
  }, []);

  // Sync playbackRate with <audio>
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate]);

  // Save a reading to local history
  const saveToHistory = useCallback(
    (sourceText: string, readingMode: ReadingMode, usedVoice: VoiceId) => {
      const clean = sourceText.trim();
      if (!clean) return;
      const firstLine = clean.split(/\n+/)[0]?.trim() || "Ανάγνωση";
      const title =
        firstLine.length > 56 ? `${firstLine.slice(0, 56)}…` : firstLine;
      const words = countWords(clean);

      setHistory((prev) => {
        const filtered = prev.filter((item) => item.content !== clean);
        const entry: ReadingHistoryItem = {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          title,
          content: clean,
          mode: readingMode,
          voiceId: usedVoice,
          styleId,
          wordCount: words,
          createdAt: Date.now(),
        };
        return [entry, ...filtered].slice(0, 12);
      });
    },
    [styleId]
  );

  // Play a specific segment index once ready
  const playSegmentByIndex = useCallback(
    async (index: number, currentSegments: AudioSegment[]) => {
      const target = currentSegments[index];
      const audioEl = audioRef.current;
      if (!target || !target.objectUrl || !audioEl) return;

      try {
        waitingForNextRef.current = false;
        await ensureAudioAnalyser();
        setActiveSegmentIndex(index);
        audioEl.src = target.objectUrl;
        audioEl.playbackRate = playbackRate;
        await audioEl.play();
        setIsPlaying(true);
      } catch (err) {
        setIsPlaying(false);
        setErrorMessage(
          err instanceof Error
            ? `Αδυναμία αναπαραγωγής ήχου: ${err.message}`
            : "Αδυναμία αναπαραγωγής ήχου από τον περιηγητή."
        );
      }
    },
    [ensureAudioAnalyser, playbackRate]
  );

  // Synthesize single segment via server API
  const synthesizeChunk = useCallback(
    async (chunkText: string): Promise<Uint8Array> => {
      const payload =
        mode === "dialogue"
          ? {
              mode: "dialogue" as const,
              turns: parseDialogueTurns(chunkText, speakerAName, speakerBName),
              speakerA: {
                name: speakerAName.trim() || "Ομιλητής Α",
                voiceName: speakerAVoice,
                style: activeStylePrompt,
              },
              speakerB: {
                name: speakerBName.trim() || "Ομιλητής Β",
                voiceName: speakerBVoice,
                style: activeStylePrompt,
              },
            }
          : {
              mode: "single" as const,
              text: chunkText,
              voiceName: voiceId,
              style: activeStylePrompt,
            };

      const res = await fetch("/api/tts/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await res.json().catch(() => ({}))) as {
        audioBase64?: string;
        error?: string;
      };

      if (!res.ok || !data.audioBase64) {
        throw new Error(
          data.error || "Αποτυχία σύνθεσης φωνητικού ήχου."
        );
      }

      return base64ToUint8Array(data.audioBase64);
    },
    [
      mode,
      speakerAName,
      speakerAVoice,
      speakerBName,
      speakerBVoice,
      voiceId,
      activeStylePrompt,
    ]
  );

  // Core synthesis runner: generates all segments (with resume & 2x concurrency) and encodes offline MP3
  const runSynthesis = useCallback(
    async (autoPlay: boolean, resumeExisting = false) => {
      if (!text.trim()) {
        setErrorMessage("Εισάγετε ή επικολλήστε ένα κείμενο για ακρόαση.");
        return;
      }

      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        setPreviewingVoice(null);
      }

      const matchesCurrentText =
        segments.length > 0 &&
        segments.length === plannedChunks.length &&
        segments.every((s, idx) => s.text === plannedChunks[idx]);

      const allReady =
        matchesCurrentText && segments.every((s) => s.status === "ready");

      // If already synthesized and user clicked Listen, toggle play/pause
      if (allReady) {
        if (autoPlay) {
          const audioEl = audioRef.current;
          if (audioEl) {
            if (isPlaying) {
              waitingForNextRef.current = false;
              audioEl.pause();
              setIsPlaying(false);
            } else if (audioEl.src) {
              waitingForNextRef.current = false;
              await ensureAudioAnalyser();
              await audioEl.play();
              setIsPlaying(true);
            } else {
              await playSegmentByIndex(activeSegmentIndex, segments);
            }
          }
        }
        return;
      }

      const canResume =
        resumeExisting &&
        matchesCurrentText &&
        segments.some((s) => s.status === "ready");

      const sessionId = ++generationSessionRef.current;
      setErrorMessage(null);
      setViewTab("read");

      if (!canResume) {
        setIsPlaying(false);
        setCurrentTime(0);
        setSegmentDuration(0);
        setActiveSegmentIndex(0);

        if (audioRef.current) {
          audioRef.current.pause();
          audioRef.current.removeAttribute("src");
        }

        revokeSegments(segments);
      }

      setMp3File((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return null;
      });
      setMp3Progress(0);

      const workingSegments: AudioSegment[] = canResume
        ? segments.map((s) =>
            s.status === "error" || s.status === "loading"
              ? { ...s, status: "pending", error: undefined }
              : s
          )
        : plannedChunks.map((chunk, idx) => ({
            index: idx,
            text: chunk,
            status: idx === 0 ? "loading" : "pending",
          }));

      setSegments([...workingSegments]);
      setIsGenerating(true);

      if (!canResume) {
        saveToHistory(
          text,
          mode,
          mode === "dialogue" ? speakerAVoice : voiceId
        );
      }

      const synthesizeOne = async (idx: number) => {
        if (generationSessionRef.current !== sessionId) return;

        workingSegments[idx] = {
          ...workingSegments[idx],
          status: "loading",
          error: undefined,
        };
        setSegments([...workingSegments]);

        const wavBytes = await synthesizeChunk(workingSegments[idx].text);
        if (generationSessionRef.current !== sessionId) return;

        const blob = new Blob([wavBytes.slice().buffer], { type: "audio/wav" });
        const objectUrl = URL.createObjectURL(blob);
        const durationSec = estimateWavDurationSec(wavBytes);

        workingSegments[idx] = {
          ...workingSegments[idx],
          status: "ready",
          wavBytes,
          objectUrl,
          durationSec,
        };
        setSegments([...workingSegments]);
      };

      try {
        // Prioritize segment 0 first so playback begins right away
        if (workingSegments[0] && workingSegments[0].status !== "ready") {
          await synthesizeOne(0);
          if (generationSessionRef.current !== sessionId) return;
          if (autoPlay) {
            await playSegmentByIndex(0, workingSegments);
          }
        } else if (autoPlay && workingSegments[0]?.status === "ready" && !isPlaying) {
          const resumeIdx = Math.min(activeSegmentIndex, workingSegments.length - 1);
          if (workingSegments[resumeIdx]?.status === "ready") {
            await playSegmentByIndex(resumeIdx, workingSegments);
          }
        }

        // Synthesize remaining segments with controlled concurrency of 2
        const pendingIndices = workingSegments
          .map((s, idx) => (s.status !== "ready" ? idx : -1))
          .filter((idx) => idx >= 0);

        let cursor = 0;
        let firstError: unknown = null;

        const workerLoop = async () => {
          while (cursor < pendingIndices.length) {
            if (generationSessionRef.current !== sessionId || firstError) return;
            const targetIdx = pendingIndices[cursor++];
            try {
              await synthesizeOne(targetIdx);
            } catch (err) {
              const msg =
                err instanceof Error
                  ? err.message
                  : "Προέκυψε σφάλμα κατά την απόδοση του τμήματος.";
              workingSegments[targetIdx] = {
                ...workingSegments[targetIdx],
                status: "error",
                error: msg,
              };
              setSegments([...workingSegments]);
              if (!firstError) firstError = err;
              return;
            }
          }
        };

        const concurrency = Math.min(2, pendingIndices.length);
        await Promise.all(Array.from({ length: concurrency }, () => workerLoop()));

        if (firstError) {
          throw firstError;
        }

        // Encode complete MP3 file in background Web Worker
        if (generationSessionRef.current === sessionId) {
          setIsEncodingMp3(true);
          setMp3Progress(0);
          const allWav = workingSegments
            .map((s) => s.wavBytes)
            .filter((b): b is Uint8Array => Boolean(b));
          const mp3Blob = await encodeClipsToMp3Async(allWav, 128, (pct) => {
            if (generationSessionRef.current === sessionId) {
              setMp3Progress(pct);
            }
          });
          if (generationSessionRef.current !== sessionId) return;
          const mp3Url = URL.createObjectURL(mp3Blob);
          const dateSlug = new Date().toISOString().slice(0, 10);
          setMp3File({
            url: mp3Url,
            sizeBytes: mp3Blob.size,
            filename: `ekfwnisi-${dateSlug}.mp3`,
          });
          setIsEncodingMp3(false);
        }
      } catch (err) {
        if (generationSessionRef.current !== sessionId) return;
        setIsEncodingMp3(false);
        const msg =
          err instanceof Error
            ? err.message
            : "Προέκυψε σφάλμα κατά την απόδοση του κειμένου.";
        setErrorMessage(msg);
      } finally {
        if (generationSessionRef.current === sessionId) {
          setIsGenerating(false);
          setIsEncodingMp3(false);
        }
      }
    },
    [
      text,
      segments,
      plannedChunks,
      isPlaying,
      activeSegmentIndex,
      ensureAudioAnalyser,
      playSegmentByIndex,
      revokeSegments,
      saveToHistory,
      mode,
      speakerAVoice,
      voiceId,
      synthesizeChunk,
    ]
  );

  const handleStartNarration = useCallback(() => {
    const hasPartialProgress =
      segments.length === plannedChunks.length &&
      segments.some((s) => s.status === "ready") &&
      segments.some((s) => s.status === "error" || s.status === "pending");
    void runSynthesis(true, hasPartialProgress);
  }, [runSynthesis, segments, plannedChunks.length]);

  const handleCreateMp3 = useCallback(() => {
    const hasPartialProgress =
      segments.length === plannedChunks.length &&
      segments.some((s) => s.status === "ready") &&
      segments.some((s) => s.status === "error" || s.status === "pending");
    void runSynthesis(false, hasPartialProgress);
  }, [runSynthesis, segments, plannedChunks.length]);

  // Handle end of an audio segment -> advance automatically to next segment
  const handleAudioEnded = useCallback(() => {
    const nextIdx = activeSegmentIndex + 1;
    if (nextIdx < segments.length) {
      const nextSeg = segments[nextIdx];
      if (nextSeg.status === "ready" && nextSeg.objectUrl) {
        waitingForNextRef.current = false;
        void playSegmentByIndex(nextIdx, segments);
        return;
      }
      if (nextSeg.status === "pending" || nextSeg.status === "loading") {
        waitingForNextRef.current = true;
      }
    } else {
      waitingForNextRef.current = false;
    }
    setIsPlaying(false);
  }, [activeSegmentIndex, segments, playSegmentByIndex]);

  // If playback reached the end of segment N while segment N+1 was still generating, auto-continue when ready
  useEffect(() => {
    if (!waitingForNextRef.current || isPlaying) return;
    const nextIdx = activeSegmentIndex + 1;
    const nextSeg = segments[nextIdx];
    if (nextSeg?.status === "ready" && nextSeg.objectUrl) {
      waitingForNextRef.current = false;
      void playSegmentByIndex(nextIdx, segments);
    }
  }, [segments, activeSegmentIndex, isPlaying, playSegmentByIndex]);

  // Preview a single voice
  const handlePreviewVoice = useCallback(
    async (targetVoice: VoiceId) => {
      const voiceMeta = VOICE_OPTIONS.find((v) => v.id === targetVoice);
      if (!voiceMeta) return;

      if (previewingVoice === targetVoice && previewAudioRef.current) {
        previewAudioRef.current.pause();
        setPreviewingVoice(null);
        return;
      }

      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
      }

      setErrorMessage(null);
      setPreviewingVoice(targetVoice);

      try {
        let url = previewCacheRef.current[targetVoice];
        if (!url) {
          const res = await fetch("/api/tts/synthesize", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "single",
              text: voiceMeta.previewLine,
              voiceName: targetVoice,
              style: "Warm, natural, clear Greek voice.",
            }),
          });
          const data = (await res.json().catch(() => ({}))) as {
            audioBase64?: string;
            error?: string;
          };
          if (!res.ok || !data.audioBase64) {
            throw new Error(data.error || "Αδυναμία δοκιμής φωνής.");
          }
          const bytes = base64ToUint8Array(data.audioBase64);
          const blob = new Blob([bytes.slice().buffer], { type: "audio/wav" });
          url = URL.createObjectURL(blob);
          previewCacheRef.current[targetVoice] = url;
        }

        const audio = new Audio(url);
        previewAudioRef.current = audio;
        audio.onended = () => setPreviewingVoice(null);
        audio.onerror = () => setPreviewingVoice(null);
        await audio.play();
      } catch (err) {
        setPreviewingVoice(null);
        setErrorMessage(
          err instanceof Error ? err.message : "Σφάλμα κατά τη δοκιμή φωνής."
        );
      }
    },
    [previewingVoice]
  );

  // Optional AI dialogue formatter
  const handleAdaptToDialogue = useCallback(async () => {
    if (!text.trim()) {
      setErrorMessage("Εισάγετε πρώτα το κείμενο που θέλετε να μετατραπεί σε διάλογο.");
      return;
    }

    setErrorMessage(null);
    setIsAdaptingDialogue(true);
    try {
      const res = await fetch("/api/tts/adapt-dialogue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text,
          speakerA: speakerAName,
          speakerB: speakerBName,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        turns?: { speaker: string; text: string }[];
        error?: string;
      };

      if (!res.ok || !Array.isArray(data.turns) || data.turns.length === 0) {
        throw new Error(data.error || "Αδυναμία μετατροπής σε διάλογο.");
      }

      const formatted = data.turns
        .map((t) => `${t.speaker}: ${t.text}`)
        .join("\n");
      setText(formatted);
      invalidateAudio();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Σφάλμα μετατροπής σε διάλογο."
      );
    } finally {
      setIsAdaptingDialogue(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, speakerAName, speakerBName]);

  const invalidateAudio = useCallback(() => {
    generationSessionRef.current += 1;
    waitingForNextRef.current = false;
    setIsGenerating(false);
    setIsEncodingMp3(false);
    setIsPlaying(false);
    setCurrentTime(0);
    setSegmentDuration(0);
    setActiveSegmentIndex(0);
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute("src");
    }
    setMp3File((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });
    setSegments((prev) => {
      revokeSegments(prev);
      return [];
    });
  }, [revokeSegments]);

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setText(reader.result);
        setViewTab("edit");
        invalidateAudio();
      }
    };
    reader.readAsText(file, "UTF-8");
    e.target.value = "";
  };

  const handleLoadSample = (sample: SampleText) => {
    invalidateAudio();
    setMode(sample.mode);
    setText(sample.content);
    setVoiceId(sample.recommendedVoice);
    setStyleId(sample.recommendedStyleId);
    if (sample.speakerA) setSpeakerAName(sample.speakerA);
    if (sample.speakerB) setSpeakerBName(sample.speakerB);
    setViewTab("edit");
    setErrorMessage(null);
    document.getElementById("studio")?.scrollIntoView({ behavior: "smooth" });
  };

  const handleLoadHistory = (item: ReadingHistoryItem) => {
    invalidateAudio();
    setMode(item.mode);
    setText(item.content);
    setVoiceId(item.voiceId);
    setStyleId(item.styleId);
    setViewTab("edit");
    setErrorMessage(null);
    document.getElementById("studio")?.scrollIntoView({ behavior: "smooth" });
  };

  const handleDownloadMp3 = () => {
    if (!mp3File) return;
    const a = document.createElement("a");
    a.href = mp3File.url;
    a.download = mp3File.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const handleDownloadWav = () => {
    if (readyClips.length === 0) return;
    const merged = mergeWavClips(readyClips);
    const blob = new Blob([merged.slice().buffer], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ekfwnisi-${new Date().toISOString().slice(0, 10)}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSeekInSegment = (e: ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    if (audioRef.current && Number.isFinite(val)) {
      audioRef.current.currentTime = val;
      setCurrentTime(val);
    }
  };

  const hasReadyAudio = readyClips.length > 0;
  const activeVoiceMeta = VOICE_OPTIONS.find((v) => v.id === voiceId);

  return (
    <div className="min-h-screen bg-white text-slate-900 flex flex-col">
      {/* Hidden shared HTML5 audio element */}
      <audio
        ref={audioRef}
        onTimeUpdate={() => {
          if (audioRef.current) {
            setCurrentTime(audioRef.current.currentTime);
          }
        }}
        onLoadedMetadata={() => {
          if (audioRef.current && Number.isFinite(audioRef.current.duration)) {
            setSegmentDuration(audioRef.current.duration);
          }
        }}
        onEnded={handleAudioEnded}
        onPause={() => setIsPlaying(false)}
        onPlay={() => setIsPlaying(true)}
      />

      {/* Hidden file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept=".txt,.md,.srt,text/plain"
        onChange={handleFileUpload}
        className="hidden"
      />

      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-slate-200">
        <div className="max-w-[1360px] mx-auto px-6 h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="#studio"
            className="font-serif text-xl font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
          >
            Εκφώνηση
          </a>

          {/* Zone 2: Clean Single-Line Nav Links */}
          <nav className="hidden md:flex items-center gap-8 text-sm font-medium text-slate-600">
            <a
              href="#studio"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Ανάγνωση
            </a>
            <a
              href="#samples"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Δείγματα
            </a>
            <a
              href="#history"
              className="hover:text-slate-900 hover:underline underline-offset-4 transition-colors whitespace-nowrap shrink-0"
            >
              Ιστορικό
            </a>
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={handleStartNarration}
              disabled={!text.trim() || (isGenerating && !hasReadyAudio)}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
            >
              {isGenerating && !hasReadyAudio ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Προετοιμασία...</span>
                </>
              ) : isPlaying ? (
                <>
                  <Pause className="w-4 h-4" />
                  <span>Παύση</span>
                </>
              ) : (
                <>
                  <Play className="w-4 h-4" />
                  <span>Ακρόαση Κειμένου</span>
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Workspace */}
      <main id="studio" className="flex-1">
        {/* Editorial Intro Strip */}
        <section className="border-b border-slate-200 bg-slate-50/50">
          <div className="max-w-[1360px] mx-auto px-6 py-10 md:py-12">
            <div className="max-w-3xl">
              <p className="text-xs font-medium tracking-wide text-slate-500 mb-2">
                Φωνητική Ανάγνωση & Ηχητική Απόδοση
              </p>
              <h1 className="font-serif text-3xl md:text-4xl font-semibold tracking-tight text-slate-900 leading-tight">
                Μετατρέψτε κάθε κείμενο σε καθαρή, εκφραστική φωνητική ακρόαση.
              </h1>
              <p className="mt-3 text-base text-slate-600 leading-relaxed max-w-2xl">
                Επικολλήστε ένα άρθρο, λογοτεχνικό απόσπασμα ή διάλογο, επιλέξτε τη φωνή και το ύφος αφήγησης, και παρακολουθήστε την ανάγνωση παράγραφο προς παράγραφο.
              </p>
            </div>
          </div>
        </section>

        {/* Two-Column Studio */}
        <section className="max-w-[1360px] mx-auto px-6 py-8 md:py-10">
          {errorMessage && (
            <div
              role="alert"
              className="mb-6 flex items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
            >
              <span>{errorMessage}</span>
              <button
                type="button"
                onClick={() => setErrorMessage(null)}
                className="text-xs font-semibold text-red-700 hover:text-red-900 whitespace-nowrap shrink-0"
              >
                Κλείσιμο
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Left Column: Text Input & Synchronized Reading Pane */}
            <div className="lg:col-span-7 xl:col-span-8 flex flex-col gap-4">
              {/* Workspace Controls Row */}
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200">
                {/* Mode Segmented Control */}
                <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => {
                      if (mode !== "single") {
                        setMode("single");
                        invalidateAudio();
                      }
                    }}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      mode === "single"
                        ? "bg-white text-slate-900 shadow-sm"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Μονόλογος / Αφήγηση
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (mode !== "dialogue") {
                        setMode("dialogue");
                        invalidateAudio();
                      }
                    }}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      mode === "dialogue"
                        ? "bg-white text-slate-900 shadow-sm"
                        : "text-slate-600 hover:text-slate-900"
                    }`}
                  >
                    Διάλογος Δύο Φωνών
                  </button>
                </div>

                {/* Edit / Reading View Toggle + File Actions */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg">
                    <button
                      type="button"
                      onClick={() => setViewTab("edit")}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        viewTab === "edit"
                          ? "bg-white text-slate-900 shadow-sm"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      Επεξεργασία
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewTab("read")}
                      className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 ${
                        viewTab === "read"
                          ? "bg-white text-slate-900 shadow-sm"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      Ανάγνωση
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                  >
                    <FileUp className="w-3.5 h-3.5" />
                    <span>Αρχείο .txt</span>
                  </button>

                  {mode === "dialogue" && (
                    <button
                      type="button"
                      onClick={handleAdaptToDialogue}
                      disabled={isAdaptingDialogue || !text.trim()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      {isAdaptingDialogue ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>Μετατροπή σε Διάλογο</span>
                    </button>
                  )}

                  {text && (
                    <button
                      type="button"
                      onClick={() => {
                        setText("");
                        setViewTab("edit");
                        invalidateAudio();
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-red-700 transition-colors whitespace-nowrap shrink-0"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Καθαρισμός</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Editor or Interactive Reading Pane */}
              {viewTab === "edit" ? (
                <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden focus-within:border-blue-500 transition-colors">
                  <textarea
                    value={text}
                    onChange={(e) => {
                      setText(e.target.value);
                      if (segments.length > 0) {
                        invalidateAudio();
                      }
                    }}
                    placeholder={
                      mode === "dialogue"
                        ? `Γράψτε ή επικολλήστε τον διάλογο (έως 5.000+ λέξεις), π.χ.\n${speakerAName}: Καλησπέρα!\n${speakerBName}: Καλώς ήρθες στην ακρόαση.`
                        : "Επικολλήστε ή πληκτρολογήστε εδώ το κείμενο που θέλετε να ακούσετε (υποστήριξη μεγάλων κειμένων 5.000+ λέξεων)..."
                    }
                    aria-label="Κείμενο προς φωνητική ανάγνωση"
                    className="w-full min-h-[420px] p-6 md:p-8 font-serif text-[18px] leading-[1.75] text-slate-900 placeholder:text-slate-400 resize-y focus:outline-none"
                  />
                </div>
              ) : (
                <div className="rounded-2xl border border-slate-200 bg-slate-50/40 p-6 md:p-8 min-h-[420px] max-h-[640px] overflow-y-auto">
                  {plannedChunks.length === 0 ? (
                    <div className="h-[340px] flex flex-col items-center justify-center text-center">
                      <p className="font-serif text-lg text-slate-600">
                        Δεν υπάρχει ακόμη κείμενο προς ανάγνωση.
                      </p>
                      <button
                        type="button"
                        onClick={() => setViewTab("edit")}
                        className="mt-4 px-4 py-2 text-sm font-semibold text-blue-600 hover:text-blue-700"
                      >
                        Επιστροφή στην επεξεργασία
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-4">
                      {plannedChunks.map((chunkText, idx) => {
                        const seg = segments[idx];
                        const isActive =
                          segments.length > 0 && idx === activeSegmentIndex;
                        const isReady = seg?.status === "ready";
                        const isLoading = seg?.status === "loading";
                        const isError = seg?.status === "error";

                        return (
                          <div
                            key={idx}
                            ref={isActive ? activeParagraphRef : null}
                            onClick={() => {
                              if (isReady) {
                                void playSegmentByIndex(idx, segments);
                              }
                            }}
                            role={isReady ? "button" : undefined}
                            tabIndex={isReady ? 0 : undefined}
                            onKeyDown={(e) => {
                              if (
                                isReady &&
                                (e.key === "Enter" || e.key === " ")
                              ) {
                                e.preventDefault();
                                void playSegmentByIndex(idx, segments);
                              }
                            }}
                            className={`rounded-xl p-4 transition-colors ${
                              isActive
                                ? "bg-blue-50/80 ring-1 ring-blue-200 text-slate-950"
                                : isError
                                ? "bg-red-50/70 ring-1 ring-red-200 text-slate-800"
                                : isReady
                                ? "hover:bg-white text-slate-700 cursor-pointer"
                                : "text-slate-600"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-4 mb-1.5 text-xs text-slate-500">
                              <span className="font-mono tabular-nums">
                                Τμήμα {idx + 1} / {plannedChunks.length}
                              </span>
                              <span>
                                {isError
                                  ? "Σφάλμα σύνθεσης"
                                  : isLoading
                                  ? "Γίνεται φωνητική απόδοση..."
                                  : isActive && isPlaying
                                  ? "Αναπαραγωγή"
                                  : isReady && seg.durationSec
                                  ? formatTime(seg.durationSec)
                                  : "Αναμονή"}
                              </span>
                            </div>
                            <p className="font-serif text-[18px] leading-[1.8] whitespace-pre-line">
                              {chunkText}
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {/* Quiet Unboxed Text Metadata */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 pt-1">
                <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                  <span>{wordCount} λέξεις</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {plannedChunks.length}{" "}
                    {plannedChunks.length === 1 ? "τμήμα" : "τμήματα"}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>~{formatTime(estimatedSec)} εκτίμηση</span>
                </div>
                <span>
                  {mode === "single"
                    ? `Φωνή: ${activeVoiceMeta?.greekName ?? voiceId}`
                    : `Διάλογος: ${speakerAName} & ${speakerBName}`}
                </span>
              </div>
            </div>

            {/* Right Column: Audio Player + Voice & Delivery Controls */}
            <aside className="lg:col-span-5 xl:col-span-4 flex flex-col gap-6">
              {/* Unified Audio Player Surface */}
              <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-6">
                <div className="flex items-center justify-between gap-3 mb-4">
                  <h2 className="text-sm font-semibold text-slate-900">
                    Ηχητική Απόδοση
                  </h2>
                  <span className="text-xs font-mono tabular-nums text-slate-500">
                    {formatTime(elapsedTotalSec)} /{" "}
                    {formatTime(totalKnownDuration)}
                  </span>
                </div>

                {/* Real Web Audio Waveform */}
                <div className="rounded-xl bg-white border border-slate-200 px-3 py-2 mb-4">
                  <WaveformVisualizer
                    analyser={analyserNode}
                    isPlaying={isPlaying}
                  />
                </div>

                {/* Current Segment Scrubbing Bar */}
                <div className="mb-4">
                  <input
                    type="range"
                    min={0}
                    max={segmentDuration > 0 ? segmentDuration : 1}
                    step={0.05}
                    value={Math.min(currentTime, segmentDuration || 1)}
                    onChange={handleSeekInSegment}
                    disabled={!hasReadyAudio}
                    aria-label="Χρονική θέση αναπαραγωγής"
                    className="w-full h-1.5 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-blue-600 disabled:opacity-40"
                  />
                  <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-slate-500 mt-1.5">
                    <span>
                      {segments.length > 0
                        ? `Τμήμα ${activeSegmentIndex + 1} από ${segments.length}`
                        : "Έτοιμο για ακρόαση"}
                    </span>
                    <span>
                      {formatTime(currentTime)} / {formatTime(segmentDuration)}
                    </span>
                  </div>
                </div>

                {/* Transport Controls */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (activeSegmentIndex > 0) {
                          void playSegmentByIndex(
                            activeSegmentIndex - 1,
                            segments
                          );
                        }
                      }}
                      disabled={activeSegmentIndex <= 0 || !hasReadyAudio}
                      aria-label="Προηγούμενο τμήμα"
                      className="p-2.5 rounded-lg text-slate-700 hover:bg-white border border-transparent hover:border-slate-200 disabled:opacity-35 transition-colors"
                    >
                      <SkipBack className="w-4 h-4" />
                    </button>

                    <button
                      type="button"
                      onClick={handleStartNarration}
                      disabled={!text.trim() || (isGenerating && !hasReadyAudio)}
                      className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-blue-600 rounded-xl hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                    >
                      {isGenerating && !hasReadyAudio ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>Σύνθεση...</span>
                        </>
                      ) : isPlaying ? (
                        <>
                          <Pause className="w-4 h-4" />
                          <span>Παύση</span>
                        </>
                      ) : (
                        <>
                          <Play className="w-4 h-4" />
                          <span>{hasReadyAudio ? "Συνέχεια" : "Ακρόαση"}</span>
                        </>
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const next = activeSegmentIndex + 1;
                        if (
                          next < segments.length &&
                          segments[next]?.status === "ready"
                        ) {
                          void playSegmentByIndex(next, segments);
                        }
                      }}
                      disabled={
                        activeSegmentIndex + 1 >= segments.length ||
                        segments[activeSegmentIndex + 1]?.status !== "ready"
                      }
                      aria-label="Επόμενο τμήμα"
                      className="p-2.5 rounded-lg text-slate-700 hover:bg-white border border-transparent hover:border-slate-200 disabled:opacity-35 transition-colors"
                    >
                      <SkipForward className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Speed & MP3 Action */}
                  <div className="flex items-center gap-2">
                    <select
                      aria-label="Ταχύτητα αναπαραγωγής"
                      value={playbackRate}
                      onChange={(e) => setPlaybackRate(Number(e.target.value))}
                      className="px-2.5 py-2 text-xs font-mono tabular-nums font-medium text-slate-700 bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                    >
                      {PLAYBACK_RATES.map((rate) => (
                        <option key={rate} value={rate}>
                          {rate}×
                        </option>
                      ))}
                    </select>

                    {mp3File ? (
                      <button
                        type="button"
                        onClick={handleDownloadMp3}
                        title="Λήψη αρχείου MP3 για ακρόαση εκτός σύνδεσης"
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors whitespace-nowrap shrink-0"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Λήψη MP3</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={handleCreateMp3}
                        disabled={!text.trim() || isGenerating || isEncodingMp3}
                        title="Δημιουργία αρχείου MP3 για ακρόαση εκτός σύνδεσης"
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0"
                      >
                        {isGenerating || isEncodingMp3 ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <FileAudio className="w-3.5 h-3.5" />
                        )}
                        <span>MP3</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Synthesis & Encoding Progress for Large Texts */}
                {isGenerating && segments.length > 1 && (
                  <div className="mt-4 pt-3 border-t border-slate-200">
                    <div className="flex items-center justify-between text-xs text-slate-600 mb-1.5 font-mono tabular-nums">
                      <span>Πρόοδος σύνθεσης</span>
                      <span>
                        {readyClips.length} / {segments.length} τμήματα
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-blue-600 transition-all duration-300"
                        style={{
                          width: `${Math.round(
                            (readyClips.length / segments.length) * 100
                          )}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* Resume Button if Partially Failed */}
                {!isGenerating &&
                  segments.length > 0 &&
                  segments.some((s) => s.status === "error") && (
                    <div className="mt-4 pt-3 border-t border-slate-200 flex items-center justify-between gap-3">
                      <span className="text-xs text-red-700">
                        Διακόπηκε στο τμήμα{" "}
                        {segments.findIndex((s) => s.status === "error") + 1} από{" "}
                        {segments.length}
                      </span>
                      <button
                        type="button"
                        onClick={handleStartNarration}
                        className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap"
                      >
                        Συνέχεια σύνθεσης
                      </button>
                    </div>
                  )}

                {/* Offline MP3 Ready Bar */}
                {(mp3File || isEncodingMp3) && (
                  <div className="mt-4 pt-4 border-t border-slate-200 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-900">
                        {isEncodingMp3
                          ? `Κωδικοποίηση αρχείου MP3 (${mp3Progress}%)...`
                          : "Έτοιμο για ακρόαση χωρίς ίντερνετ"}
                      </p>
                      {mp3File && (
                        <p className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5 truncate">
                          {mp3File.filename} · {formatFileSize(mp3File.sizeBytes)}
                        </p>
                      )}
                    </div>

                    {mp3File && (
                      <div className="flex items-center gap-2 shrink-0">
                        <a
                          href={mp3File.url}
                          download={mp3File.filename}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Λήψη .mp3</span>
                        </a>
                        <button
                          type="button"
                          onClick={handleDownloadWav}
                          title="Λήψη ασυμπίεστου ήχου (.wav)"
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 transition-colors whitespace-nowrap"
                        >
                          WAV
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Voice & Delivery Configuration */}
              <div className="rounded-2xl border border-slate-200 bg-white p-6">
                {mode === "single" ? (
                  <div className="space-y-6">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 mb-3">
                        Επιλογή Φωνής
                      </h2>
                      <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                        {VOICE_OPTIONS.map((v) => {
                          const selected = voiceId === v.id;
                          const isPreviewing = previewingVoice === v.id;
                          return (
                            <div
                              key={v.id}
                              onClick={() => {
                                if (voiceId !== v.id) {
                                  setVoiceId(v.id);
                                  invalidateAudio();
                                }
                              }}
                              role="radio"
                              aria-checked={selected}
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  setVoiceId(v.id);
                                  invalidateAudio();
                                }
                              }}
                              className={`flex items-center justify-between gap-3 px-4 py-3 cursor-pointer transition-colors ${
                                selected
                                  ? "bg-blue-50/70"
                                  : "bg-white hover:bg-slate-50"
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span
                                    className={`text-sm font-semibold ${
                                      selected
                                        ? "text-blue-700"
                                        : "text-slate-900"
                                    }`}
                                  >
                                    {v.greekName}
                                  </span>
                                  <span className="text-xs text-slate-400">
                                    ·
                                  </span>
                                  <span className="text-xs text-slate-600 truncate">
                                    {v.timbre}
                                  </span>
                                </div>
                                <p className="text-xs text-slate-500 mt-0.5 truncate">
                                  {v.bestFor}
                                </p>
                              </div>

                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handlePreviewVoice(v.id);
                                }}
                                aria-label={`Δοκιμή φωνής ${v.greekName}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                              >
                                {isPreviewing ? (
                                  <>
                                    <Pause className="w-3 h-3 text-blue-600" />
                                    <span>Παύση</span>
                                  </>
                                ) : (
                                  <>
                                    <Volume2 className="w-3 h-3" />
                                    <span>Δοκιμή</span>
                                  </>
                                )}
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="style-preset"
                        className="block text-sm font-semibold text-slate-900 mb-2"
                      >
                        Ύφος Εκφώνησης
                      </label>
                      <select
                        id="style-preset"
                        value={styleId}
                        onChange={(e) => {
                          setStyleId(e.target.value);
                          invalidateAudio();
                        }}
                        className="w-full px-3.5 py-2.5 text-sm text-slate-900 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600"
                      >
                        {STYLE_PRESETS.map((preset) => (
                          <option key={preset.id} value={preset.id}>
                            {preset.label} — {preset.description}
                          </option>
                        ))}
                      </select>

                      <label
                        htmlFor="custom-style"
                        className="block text-xs font-medium text-slate-600 mt-3 mb-1.5"
                      >
                        Προαιρετική οδηγία τόνου ή ρυθμού
                      </label>
                      <input
                        id="custom-style"
                        type="text"
                        value={customStyle}
                        onChange={(e) => {
                          setCustomStyle(e.target.value);
                          if (segments.length > 0) invalidateAudio();
                        }}
                        placeholder="π.χ. Αργή, ζεστή αφήγηση με καθαρές παύσεις"
                        className="w-full px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 bg-white border border-slate-200 rounded-xl focus:outline-none focus:border-blue-600"
                      />
                    </div>
                  </div>
                ) : (
                  /* Two-Speaker Dialogue Configuration */
                  <div className="space-y-5">
                    <div>
                      <h2 className="text-sm font-semibold text-slate-900 mb-1">
                        Ρυθμίσεις Ομιλητών
                      </h2>
                      <p className="text-xs text-slate-500">
                        Χρησιμοποιήστε τη μορφή «Όνομα: κείμενο» σε κάθε γραμμή.
                      </p>
                    </div>

                    <div className="space-y-3 pt-2 border-t border-slate-100">
                      <span className="text-xs font-semibold text-slate-700">
                        Ομιλητής Α
                      </span>
                      <div className="grid grid-cols-2 gap-2.5">
                        <input
                          type="text"
                          value={speakerAName}
                          onChange={(e) => {
                            setSpeakerAName(e.target.value);
                            invalidateAudio();
                          }}
                          aria-label="Όνομα Ομιλητή Α"
                          className="px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                        />
                        <select
                          value={speakerAVoice}
                          onChange={(e) => {
                            setSpeakerAVoice(e.target.value as VoiceId);
                            invalidateAudio();
                          }}
                          aria-label="Φωνή Ομιλητή Α"
                          className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-blue-600"
                        >
                          {VOICE_OPTIONS.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.greekName}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="space-y-3 pt-3 border-t border-slate-100">
                      <span className="text-xs font-semibold text-slate-700">
                        Ομιλητής Β
                      </span>
                      <div className="grid grid-cols-2 gap-2.5">
                        <input
                          type="text"
                          value={speakerBName}
                          onChange={(e) => {
                            setSpeakerBName(e.target.value);
                            invalidateAudio();
                          }}
                          aria-label="Όνομα Ομιλητή Β"
                          className="px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                        />
                        <select
                          value={speakerBVoice}
                          onChange={(e) => {
                            setSpeakerBVoice(e.target.value as VoiceId);
                            invalidateAudio();
                          }}
                          aria-label="Φωνή Ομιλητή Β"
                          className="px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white focus:outline-none focus:border-blue-600"
                        >
                          {VOICE_OPTIONS.map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.greekName}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </aside>
          </div>
        </section>

        {/* Sample Texts Section */}
        <section id="samples" className="border-t border-slate-200 bg-slate-50/50">
          <div className="max-w-[1360px] mx-auto px-6 py-12">
            <div className="mb-8">
              <h2 className="font-serif text-2xl font-semibold text-slate-900">
                Επιλεγμένα Δείγματα Κειμένων
              </h2>
              <p className="text-sm text-slate-600 mt-1">
                Φορτώστε ένα έτοιμο ελληνικό κείμενο για άμεση ακρόαση και δοκιμή φωνών.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
              {SAMPLE_TEXTS.map((sample) => (
                <article
                  key={sample.id}
                  className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6"
                >
                  <div>
                    <div className="flex items-center gap-2 text-xs text-slate-500 mb-2">
                      <span>{sample.category}</span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {sample.mode === "dialogue" ? "Διάλογος" : "Αφήγηση"}
                      </span>
                    </div>
                    <h3 className="font-serif text-lg font-semibold text-slate-900 leading-snug mb-2">
                      {sample.title}
                    </h3>
                    <p className="text-sm text-slate-600 line-clamp-3 leading-relaxed">
                      {sample.content}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleLoadSample(sample)}
                    className="mt-5 inline-flex items-center justify-center px-4 py-2 text-xs font-semibold text-slate-900 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap"
                  >
                    Φόρτωση στο αναγνωστήριο
                  </button>
                </article>
              ))}
            </div>
          </div>
        </section>

        {/* Local Reading History Section */}
        <section id="history" className="border-t border-slate-200 bg-white">
          <div className="max-w-[1360px] mx-auto px-6 py-12">
            <div className="flex items-center justify-between gap-4 mb-6">
              <div>
                <h2 className="font-serif text-2xl font-semibold text-slate-900">
                  Πρόσφατες Αναγνώσεις
                </h2>
                <p className="text-sm text-slate-600 mt-1">
                  Κείμενα που αποδόθηκαν πρόσφατα σε αυτόν τον περιηγητή.
                </p>
              </div>
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={() => setHistory([])}
                  className="text-xs font-medium text-slate-500 hover:text-red-700 transition-colors whitespace-nowrap shrink-0"
                >
                  Εκκαθάριση ιστορικού
                </button>
              )}
            </div>

            {history.length === 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-slate-50/50 px-6 py-10 text-center">
                <p className="text-sm text-slate-600">
                  Δεν υπάρχουν ακόμη αποθηκευμένες αναγνώσεις. Πατήστε «Ακρόαση Κειμένου» για να αποθηκευτεί αυτόματα η πρώτη σας ανάγνωση.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-2xl overflow-hidden">
                {history.map((item) => {
                  const voiceLabel =
                    VOICE_OPTIONS.find((v) => v.id === item.voiceId)
                      ?.greekName ?? item.voiceId;
                  return (
                    <div
                      key={item.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-5 py-4 bg-white hover:bg-slate-50/70 transition-colors"
                    >
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-slate-900 truncate">
                          {item.title}
                        </h3>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1 font-mono tabular-nums">
                          <span>{item.wordCount} λέξεις</span>
                          <span aria-hidden="true">·</span>
                          <span>{voiceLabel}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {new Date(item.createdAt).toLocaleDateString(
                              "el-GR",
                              {
                                day: "2-digit",
                                month: "short",
                                hour: "2-digit",
                                minute: "2-digit",
                              }
                            )}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleLoadHistory(item)}
                          className="px-3.5 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 rounded-lg hover:bg-blue-100 transition-colors whitespace-nowrap"
                        >
                          Επαναφορά
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setHistory((prev) =>
                              prev.filter((h) => h.id !== item.id)
                            )
                          }
                          aria-label="Διαγραφή από το ιστορικό"
                          className="p-1.5 text-slate-400 hover:text-red-600 transition-colors"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-200 bg-white py-6">
        <div className="max-w-[1360px] mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <span>Εκφώνηση — Στούντιο Φωνητικής Ανάγνωσης Κειμένου</span>
          <span>Υποστήριξη μονολόγου, διαλόγου δύο φωνών και λήψης MP3 εκτός σύνδεσης</span>
        </div>
      </footer>
    </div>
  );
}
