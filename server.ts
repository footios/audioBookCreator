import "dotenv/config";
import express from "express";
import type { Request, Response } from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoogleGenAI, Type } from "@google/genai";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const ALLOWED_VOICES = ["Kore", "Puck", "Charon", "Fenrir", "Zephyr"] as const;
type AllowedVoice = (typeof ALLOWED_VOICES)[number];

const isAllowedVoice = (v: unknown): v is AllowedVoice =>
  typeof v === "string" && (ALLOWED_VOICES as readonly string[]).includes(v);

// Standard Gemini client for optional text formatting (e.g., dialogue adaptation)
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

// Dedicated v1beta client required for speechMetadata and speechConfig in @google/genai >= 3.0.0
const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: "v1beta",
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

interface SingleSynthesizeBody {
  mode: "single";
  text: string;
  voiceName: string;
  style?: string;
}

interface DialogueTurn {
  speaker: string;
  text: string;
}

interface DialogueSynthesizeBody {
  mode: "dialogue";
  turns: DialogueTurn[];
  speakerA: { name: string; voiceName: string; style?: string };
  speakerB: { name: string; voiceName: string; style?: string };
}

type SynthesizeBody = SingleSynthesizeBody | DialogueSynthesizeBody;

function parseApiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  const statusMatch =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: number }).status)
      : NaN;

  if (
    raw.includes("PERMISSION_DENIED") ||
    raw.includes("API_KEY_INVALID") ||
    statusMatch === 403
  ) {
    return {
      status: 403,
      message:
        "Το κλειδί API δεν είναι έγκυρο ή δεν έχει δικαιώματα πρόσβασης. Ελέγξτε το στο μενού Settings > Secrets.",
    };
  }
  if (raw.includes("RESOURCE_EXHAUSTED") || statusMatch === 429) {
    return {
      status: 429,
      message:
        "Ξεπεράστηκε το όριο αιτημάτων (quota). Δοκιμάστε ξανά σε λίγα δευτερόλεπτα.",
    };
  }
  if (raw.includes("NOT_FOUND") || statusMatch === 404) {
    return {
      status: 404,
      message: "Το μοντέλο φωνητικής σύνθεσης δεν βρέθηκε.",
    };
  }
  if (raw.includes("INVALID_ARGUMENT") || statusMatch === 400) {
    return {
      status: 400,
      message:
        "Μη έγκυρη μορφή αιτήματος για φωνητική απόδοση. Ελέγξτε το κείμενο και προσπαθήστε ξανά.",
    };
  }

  return {
    status: Number.isFinite(statusMatch) && statusMatch >= 400 ? statusMatch : 500,
    message: raw || "Προέκυψε σφάλμα κατά τη φωνητική σύνθεση.",
  };
}

function isRetryableError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  const statusMatch =
    typeof err === "object" && err !== null && "status" in err
      ? Number((err as { status?: number }).status)
      : NaN;

  if (statusMatch === 400 || statusMatch === 401 || statusMatch === 403 || statusMatch === 404) {
    return false;
  }
  if (
    raw.includes("API_KEY_INVALID") ||
    raw.includes("PERMISSION_DENIED") ||
    raw.includes("INVALID_ARGUMENT") ||
    raw.includes("NOT_FOUND")
  ) {
    return false;
  }
  return (
    statusMatch === 429 ||
    statusMatch === 500 ||
    statusMatch === 502 ||
    statusMatch === 503 ||
    statusMatch === 504 ||
    raw.includes("RESOURCE_EXHAUSTED") ||
    raw.includes("UNAVAILABLE") ||
    raw.includes("DEADLINE_EXCEEDED") ||
    raw.includes("ECONNRESET") ||
    raw.includes("ETIMEDOUT") ||
    raw.includes("fetch failed")
  );
}

async function withRetry<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === maxRetries || !isRetryableError(err)) {
        throw err;
      }
      const delayMs = 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 400);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastErr;
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "4mb" }));

  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post("/api/tts/synthesize", async (req: Request, res: Response) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({
        error:
          "Δεν έχει οριστεί το GEMINI_API_KEY στον διακομιστή. Προσθέστε το στο Settings > Secrets.",
      });
      return;
    }

    const body = req.body as Partial<SynthesizeBody> | undefined;
    if (!body || (body.mode !== "single" && body.mode !== "dialogue")) {
      res.status(400).json({ error: "Μη έγκυρη λειτουργία ανάγνωσης." });
      return;
    }

    try {
      if (body.mode === "single") {
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) {
          res.status(400).json({ error: "Το κείμενο προς ανάγνωση είναι κενό." });
          return;
        }
        if (text.length > 6000) {
          res.status(400).json({
            error: "Το τμήμα κειμένου υπερβαίνει το μέγιστο επιτρεπτό όριο (6.000 χαρακτήρες).",
          });
          return;
        }

        const voiceName: AllowedVoice = isAllowedVoice(body.voiceName)
          ? body.voiceName
          : "Kore";
        const style =
          typeof body.style === "string" && body.style.trim().length > 0
            ? body.style.trim().slice(0, 240)
            : undefined;

        const response = await withRetry(() =>
          ttsAi.models.generateContent({
            model: "gemini-3.8-flash-lite-tts",
            contents: [
              {
                role: "user",
                parts: [
                  {
                    text,
                    ...(style ? { speechMetadata: { style } } : {}),
                  },
                ],
              },
            ],
            config: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
            },
          })
        );

        const base64Audio =
          response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

        if (!base64Audio) {
          res.status(502).json({
            error: "Η υπηρεσία δεν επέστρεψε ηχητικά δεδομένα για το συγκεκριμένο κείμενο.",
          });
          return;
        }

        res.json({
          audioBase64: base64Audio,
          mimeType: "audio/wav",
        });
        return;
      }

      // Dialogue mode (2 speakers via gemini-3.8-flash-tts)
      const dialogueBody = body as Partial<DialogueSynthesizeBody>;
      const turns = Array.isArray(dialogueBody.turns)
        ? dialogueBody.turns.filter(
            (t): t is DialogueTurn =>
              typeof t?.speaker === "string" &&
              t.speaker.trim().length > 0 &&
              typeof t?.text === "string" &&
              t.text.trim().length > 0
          )
        : [];

      if (turns.length === 0) {
        res.status(400).json({
          error: "Δεν βρέθηκαν ατάκες διαλόγου προς εκφώνηση.",
        });
        return;
      }

      const speakerAName = dialogueBody.speakerA?.name?.trim() || "Ομιλητής Α";
      const speakerBName = dialogueBody.speakerB?.name?.trim() || "Ομιλητής Β";
      const voiceA: AllowedVoice = isAllowedVoice(dialogueBody.speakerA?.voiceName)
        ? dialogueBody.speakerA!.voiceName
        : "Puck";
      const voiceB: AllowedVoice = isAllowedVoice(dialogueBody.speakerB?.voiceName)
        ? dialogueBody.speakerB!.voiceName
        : "Kore";

      const styleA = dialogueBody.speakerA?.style?.trim().slice(0, 200);
      const styleB = dialogueBody.speakerB?.style?.trim().slice(0, 200);

      const parts = turns.slice(0, 30).map((turn) => {
        const isA = turn.speaker.trim() === speakerAName;
        const resolvedSpeaker = isA ? speakerAName : speakerBName;
        const resolvedStyle = isA ? styleA : styleB;
        return {
          text: `${resolvedSpeaker}: ${turn.text.trim()}`,
          speechMetadata: {
            speaker: resolvedSpeaker,
            ...(resolvedStyle ? { style: resolvedStyle } : {}),
          },
        };
      });

      const response = await withRetry(() =>
        ttsAi.models.generateContent({
          model: "gemini-3.8-flash-tts",
          contents: [
            {
              role: "user",
              parts,
            },
          ],
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              multiSpeakerVoiceConfig: {
                speakerVoiceConfigs: [
                  {
                    speaker: speakerAName,
                    voiceConfig: {
                      prebuiltVoiceConfig: { voiceName: voiceA },
                    },
                  },
                  {
                    speaker: speakerBName,
                    voiceConfig: {
                      prebuiltVoiceConfig: { voiceName: voiceB },
                    },
                  },
                ],
              },
            },
          },
        })
      );

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

      if (!base64Audio) {
        res.status(502).json({
          error: "Δεν επιστράφηκε ήχος για τον διάλογο.",
        });
        return;
      }

      res.json({
        audioBase64: base64Audio,
        mimeType: "audio/wav",
      });
    } catch (err) {
      const parsed = parseApiError(err);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  app.post("/api/tts/adapt-dialogue", async (req: Request, res: Response) => {
    if (!process.env.GEMINI_API_KEY) {
      res.status(500).json({
        error: "Δεν έχει οριστεί το GEMINI_API_KEY στον διακομιστή.",
      });
      return;
    }

    const { text, speakerA, speakerB } = (req.body || {}) as {
      text?: string;
      speakerA?: string;
      speakerB?: string;
    };

    const cleanText = typeof text === "string" ? text.trim() : "";
    if (!cleanText) {
      res.status(400).json({ error: "Εισάγετε κείμενο για μετατροπή σε διάλογο." });
      return;
    }

    const nameA = speakerA?.trim() || "Ελένη";
    const nameB = speakerB?.trim() || "Νίκος";

    try {
      const response = await withRetry(() =>
        ai.models.generateContent({
          model: "gemini-4-hydrogen",
          contents: `Μετάτρεψε το παρακάτω κείμενο σε φυσικό, ζωντανό διάλογο στα Ελληνικά ανάμεσα σε δύο ομιλητές (${nameA} και ${nameB}) ώστε να διαβαστεί ευχάριστα σε φωνητική ακρόαση. Κράτησε πιστά το νόημα και τις πληροφορίες του κειμένου.\n\nΚείμενο:\n${cleanText.slice(0, 45000)}`,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              turns: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    speaker: {
                      type: Type.STRING,
                      description: `Πρέπει να είναι είτε "${nameA}" είτε "${nameB}".`,
                    },
                    text: {
                      type: Type.STRING,
                      description: "Η ατάκα του ομιλητή.",
                    },
                  },
                  required: ["speaker", "text"],
                },
              },
            },
            required: ["turns"],
          },
        },
      })
      );

      const parsed = JSON.parse((response.text ?? "{}").trim()) as {
        turns?: DialogueTurn[];
      };

      res.json({ turns: Array.isArray(parsed.turns) ? parsed.turns : [] });
    } catch (err) {
      const parsed = parseApiError(err);
      res.status(parsed.status).json({ error: parsed.message });
    }
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, "dist");
    app.use(express.static(distPath));
    app.get("/{*splat}", (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
