import { useRef, useState } from "react";
import { fetchFile } from "@ffmpeg/util";
import { FF_BASE, loadScript } from "@/useMerger";
import { ask, parseMoments, transcribe } from "@/aiConfig";

const VERTICAL = "[0:v]split[a][b];[a]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,boxblur=20:2[bg];"
  + "[b]scale=720:1280:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v]";
const TILE = 16;

const stamp = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}m${String(Math.floor(s % 60)).padStart(2, "0")}s`;
const slug = (t) => (String(t || "").replace(/\(.*?\)/g, " ").replace(/[^0-9A-Za-z ]+/g, " ").trim().split(/\s+/).join("-").slice(0, 40).replace(/-+$/, "") || "Momen");
const r1 = (n) => Math.round(n * 10) / 10;
const prefixOf = (file) => file.split("_")[0];

const dedupe = (moments, len, limit, dur) => {
  const picked = [];
  for (const m of moments) {
    const s = Math.max(0, Math.min(Number(m.start) || 0, Math.max(0, dur - len)));
    if (picked.every((p) => Math.abs(s - p.start) >= len)) picked.push({ start: r1(s), reason: String(m.reason || "") });
  }
  return picked.slice(0, limit).sort((a, b) => a.start - b.start);
};

const fullEpisode = (dur, len, max) => {
  const needed = Math.max(1, Math.ceil(dur / len));
  const count = Math.min(needed, max);
  const step = needed <= max ? len : dur / count;
  return Array.from({ length: count }, (_, i) => ({
    start: Math.min(r1(i * step), Math.max(0, r1(dur - len))), reason: `Bagian ${i + 1} dari ${count} (episode penuh)`,
  }));
};

export function useOnlineClipper() {
  const ffRef = useRef(null);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState("");
  const [err, setErr] = useState("");
  const [clips, setClips] = useState(null);
  const [runId, setRunId] = useState(0);

  const getFF = async () => {
    if (ffRef.current) return ffRef.current;
    setStep("Memuat mesin video di browser...");
    const { FFmpeg } = await loadScript();
    const ff = new FFmpeg();
    await ff.load({ coreURL: `${FF_BASE}/ffmpeg-core.js`, wasmURL: `${FF_BASE}/ffmpeg-core.wasm` });
    ffRef.current = ff;
    return ff;
  };

  const withInput = async (ff, file, fn) => {
    let path = `/src/${file.name}`;
    let mounted = false;
    try {
      await ff.createDir("/src").catch(() => {});
      await ff.mount("WORKERFS", { files: [file] }, "/src");
      mounted = true;
    } catch {
      path = "input.bin";
      await ff.writeFile(path, await fetchFile(file));
    }
    try { return await fn(path); } finally {
      if (mounted) await ff.unmount("/src").catch(() => {});
      else await ff.deleteFile(path).catch(() => {});
    }
  };

  const readOut = async (ff, name, type) => {
    const data = await ff.readFile(name);
    await ff.deleteFile(name).catch(() => {});
    return new Blob([data.buffer || data], { type });
  };

  const cut = async (ff, path, start, len, name) => {
    const code = await ff.exec(["-ss", String(start), "-i", path, "-t", String(r1(len)), "-filter_complex", VERTICAL,
      "-map", "[v]", "-map", "0:a?", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26", "-c:a", "aac",
      "-movflags", "+faststart", "-y", "clip.mp4"]);
    if (code !== 0) throw new Error(`Gagal memotong klip ${name}`);
    return URL.createObjectURL(await readOut(ff, "clip.mp4", "video/mp4"));
  };

  const findAudio = async (ff, path, o) => {
    setStep("Mengekstrak audio di browser...");
    if (await ff.exec(["-i", path, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "24k", "-y", "audio.mp3"]) !== 0) throw new Error("Video tidak memiliki audio");
    const audio = await readOut(ff, "audio.mp3", "audio/mpeg");
    const tail = `Find up to ${o.max} moments matching: "${o.query}". Return ONLY a JSON array: [{"start": seconds, "reason": "short reason in Indonesian"}]. Return [] if nothing matches.`;
    setStep("Mentranskrip ucapan dengan API Key Anda...");
    const transcript = await transcribe(o.cfg, audio);
    setStep("AI mencari momen dengan API Key Anda...");
    if (transcript !== null) return ask(o.cfg, `Transcript with timestamps (seconds):\n${transcript}\n\n${tail}`);
    return ask(o.cfg, `This is the audio track of a ${Math.round(o.duration)}-second video. Listen to the speech. ${tail}`, [{ blob: audio, kind: "audio" }]);
  };

  const findVisual = async (ff, path, o) => {
    const iv = Math.max(2, Math.ceil(o.duration / 80));
    setStep("Mengambil sampel gambar di browser...");
    const vf = `fps=1/${iv},scale=256:144:force_original_aspect_ratio=decrease,pad=256:144:(ow-iw)/2:(oh-ih)/2,tile=4x4`;
    if (await ff.exec(["-i", path, "-vf", vf, "-q:v", "5", "-y", "sheet_%03d.jpg"]) !== 0) throw new Error("Gagal mengambil sampel gambar");
    const sheets = [];
    for (let n = 1; ; n++) {
      const name = `sheet_${String(n).padStart(3, "0")}.jpg`;
      try { sheets.push({ blob: await readOut(ff, name, "image/jpeg"), kind: "image" }); } catch { break; }
    }
    setStep("AI menganalisis gambar dengan API Key Anda...");
    const prompt = `You get ${sheets.length} contact-sheet images from a ${Math.round(o.duration)}-second video. Each sheet is a 4x4 grid of ${TILE} frames `
      + `(read left-to-right, top-to-bottom). Frame number k (starting at 0 and continuing across sheets) was taken at second k*${iv}. `
      + `Find up to ${o.max} moments matching: "${o.query}". Return ONLY a JSON array: [{"start": seconds, "reason": "short reason in Indonesian"}]. Return [] if nothing matches.`;
    return ask(o.cfg, prompt, sheets);
  };

  const run = async (o) => {
    setBusy(true); setErr("");
    setClips((old) => { (old || []).forEach((c) => URL.revokeObjectURL(c.url)); return null; });
    try {
      const ff = await getFF();
      const out = await withInput(ff, o.file, async (path) => {
        let moments;
        if (o.query.trim()) {
          const text = await (o.mode === "audio" ? findAudio : findVisual)(ff, path, o);
          moments = dedupe(parseMoments(text), o.len, o.max, o.duration);
        } else {
          moments = fullEpisode(o.duration, o.len, o.max);
        }
        const res = [];
        for (let i = 0; i < moments.length; i++) {
          const m = moments[i];
          const end = Math.min(r1(m.start + o.len), r1(o.duration));
          const file = `${String(i + 1).padStart(2, "0")}_${slug(m.reason)}_${stamp(m.start)}-${stamp(end)}.mp4`;
          setStep(`Memotong klip ${i + 1}/${moments.length} di browser...`);
          res.push({ ...m, end, file, url: await cut(ff, path, m.start, end - m.start, file) });
        }
        return res;
      });
      setClips(out);
      setRunId((n) => n + 1);
      setStep("");
    } catch (e) {
      setErr(e.message || "Terjadi kesalahan pada Mode Online");
      setStep("");
    }
    setBusy(false);
  };

  const recut = async (file, { start, end }, srcFile, duration) => {
    const old = clips.find((c) => c.file === file);
    const s = r1(start); const e = r1(end);
    if (e > r1(duration)) throw new Error(`Waktu selesai melebihi durasi video (${r1(duration)}s)`);
    if (e <= s) throw new Error("Waktu selesai harus lebih besar dari waktu mulai");
    if (e - s > 60) throw new Error("Durasi klip maksimal 60 detik");
    if (e - s < 2) throw new Error("Durasi klip terlalu pendek (minimal 2 detik)");
    const label = file.split("_").slice(1, -1).join("_") || "Klip";
    const name = `${prefixOf(file)}_${label}_${stamp(s)}-${stamp(e)}.mp4`;
    const ff = await getFF();
    const url = await withInput(ff, srcFile, (path) => cut(ff, path, s, e - s, name));
    URL.revokeObjectURL(old.url);
    setClips((list) => list.map((c) => (c.file === file ? { ...c, start: s, end: e, file: name, url } : c)));
    return name;
  };

  return { busy, step, err, clips, runId, run, recut };
}
