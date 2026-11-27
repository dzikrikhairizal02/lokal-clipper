const KEY = "autoclipper.ai";

export const PROVIDERS = {
  gemini: { label: "Google Gemini (Gratis / AI Studio)", model: "gemini-2.5-flash", base: "https://generativelanguage.googleapis.com",
    help: "Buat gratis di aistudio.google.com/apikey", link: "https://aistudio.google.com/apikey" },
  openai: { label: "OpenAI", model: "gpt-4o-mini", base: "https://api.openai.com/v1", stt: "whisper-1",
    help: "Buat di platform.openai.com/api-keys", link: "https://platform.openai.com/api-keys" },
  openrouter: { label: "OpenRouter", model: "google/gemini-2.0-flash-exp:free", base: "https://openrouter.ai/api/v1",
    help: "Buat di openrouter.ai/keys", link: "https://openrouter.ai/keys" },
  groq: { label: "Groq", model: "meta-llama/llama-4-scout-17b-16e-instruct", base: "https://api.groq.com/openai/v1", stt: "whisper-large-v3-turbo",
    help: "Buat gratis di console.groq.com/keys", link: "https://console.groq.com/keys" },
  custom: { label: "Custom (OpenAI-Compatible)", model: "", base: "",
    help: "Pakai API Key dari penyedia OpenAI-compatible Anda", link: "" },
};

export const loadConfig = () => {
  try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch { return null; }
};
export const saveConfig = (cfg) => localStorage.setItem(KEY, JSON.stringify(cfg));
export const hasKey = (cfg) => !!(cfg && cfg.apiKey && cfg.model && cfg.base);

const toB64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",")[1]);
  r.onerror = () => reject(new Error("Gagal membaca data"));
  r.readAsDataURL(blob);
});

const fail = async (res) => {
  let msg = `${res.status}`;
  try { const j = await res.json(); msg = j.error?.message || j.message || JSON.stringify(j).slice(0, 200); } catch { /* ignore */ }
  throw new Error(`API ${res.status === 401 || res.status === 403 ? "Key ditolak" : "error"}: ${msg}`);
};

const base = (cfg) => cfg.base.replace(/\/+$/, "");

const call = async (url, opts) => {
  try { return await fetch(url, opts); } catch {
    throw new Error("Tidak bisa menghubungi penyedia AI. Periksa API Key & Base URL (key yang salah sering ditolak tanpa pesan oleh browser).");
  }
};

export async function transcribe(cfg, audio) {
  const stt = PROVIDERS[cfg.provider]?.stt;
  if (!stt) return null;
  const fd = new FormData();
  fd.append("file", audio, "audio.mp3");
  fd.append("model", stt);
  fd.append("response_format", "verbose_json");
  const res = await call(`${base(cfg)}/audio/transcriptions`, { method: "POST", headers: { Authorization: `Bearer ${cfg.apiKey}` }, body: fd });
  if (!res.ok) await fail(res);
  const data = await res.json();
  return (data.segments || []).map((s) => `[${s.start.toFixed(1)}-${s.end.toFixed(1)}] ${s.text.trim()}`).join("\n");
}

// media: [{ blob, kind: "image" | "audio" }]
export async function ask(cfg, prompt, media = []) {
  const data = await Promise.all(media.map(async (m) => ({ ...m, b64: await toB64(m.blob) })));
  if (cfg.provider === "gemini") {
    const parts = [{ text: prompt }, ...data.map((m) => ({ inline_data: { mime_type: m.kind === "audio" ? "audio/mp3" : "image/jpeg", data: m.b64 } }))];
    const res = await call(`${base(cfg)}/v1beta/models/${cfg.model}:generateContent?key=${encodeURIComponent(cfg.apiKey)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { temperature: 0.2 } }),
    });
    if (!res.ok) await fail(res);
    const j = await res.json();
    return (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("");
  }
  const content = [{ type: "text", text: prompt }, ...data.map((m) => (m.kind === "audio"
    ? { type: "input_audio", input_audio: { data: m.b64, format: "mp3" } }
    : { type: "image_url", image_url: { url: `data:image/jpeg;base64,${m.b64}` } }))];
  const res = await call(`${base(cfg)}/chat/completions`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify({ model: cfg.model, temperature: 0.2, messages: [{ role: "user", content }] }),
  });
  if (!res.ok) await fail(res);
  const j = await res.json();
  return j.choices?.[0]?.message?.content || "";
}

export const parseMoments = (text) => {
  const m = String(text).match(/\[[\s\S]*\]/);
  try { return m ? JSON.parse(m[0]) : []; } catch { return []; }
};
