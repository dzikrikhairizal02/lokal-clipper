import { useRef, useState } from "react";
import { fetchFile } from "@ffmpeg/util";

export const MAX_FILES = 100;
const CHUNK = 10;
export const FF_BASE = `${window.location.origin}/ffmpeg`;
const NORM_VF = "scale=720:1280:force_original_aspect_ratio=decrease,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30";

export const loadScript = () => new Promise((resolve, reject) => {
  if (window.FFmpegWASM) return resolve(window.FFmpegWASM);
  const s = document.createElement("script");
  s.src = `${FF_BASE}/ffmpeg.js`;
  s.onload = () => resolve(window.FFmpegWASM);
  s.onerror = () => reject(new Error("Gagal memuat mesin video"));
  document.body.appendChild(s);
});

export function useMerger() {
  const ffRef = useRef(null);
  const [step, setStep] = useState("");
  const [pct, setPct] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [out, setOut] = useState(null);

  const getFFmpeg = async () => {
    if (ffRef.current) return ffRef.current;
    setStep("Memuat mesin video di browser...");
    const { FFmpeg } = await loadScript();
    const ff = new FFmpeg();
    ff.on("progress", ({ progress }) => setPct(Math.min(99, Math.max(0, Math.round(progress * 100)))));
    await ff.load({ coreURL: `${FF_BASE}/ffmpeg-core.js`, wasmURL: `${FF_BASE}/ffmpeg-core.wasm` });
    ffRef.current = ff;
    return ff;
  };

  const normalize = async (ff, src, dst) => {
    const withAudio = [
      "-i", src, "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
      "-filter_complex", `[0:v]${NORM_VF}[v];[0:a][1:a]amix=inputs=2:duration=first:dropout_transition=0[a]`,
      "-map", "[v]", "-map", "[a]", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26",
      "-c:a", "aac", "-ar", "44100", "-ac", "2", "-shortest", "-y", dst,
    ];
    const silent = [
      "-i", src, "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=44100",
      "-vf", NORM_VF, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26",
      "-c:a", "aac", "-ar", "44100", "-ac", "2", "-shortest", "-y", dst,
    ];
    if (await ff.exec(withAudio) !== 0) {
      if (await ff.exec(silent) !== 0) throw new Error(`Gagal memproses ${src}`);
    }
  };

  const concatTo = async (ff, names, dst, mode) => {
    await ff.writeFile("list.txt", names.map((n) => `file '${n}'`).join("\n"));
    const code = await ff.exec(["-f", "concat", "-safe", "0", "-i", "list.txt", "-c", "copy", "-movflags", "+faststart", "-y", dst]);
    await ff.deleteFile("list.txt").catch(() => {});
    if (code !== 0) throw new Error(mode === "copy"
      ? "Gabung cepat gagal: format klip tidak sama. Pakai mode \"Samakan ke 9:16\"."
      : "Penggabungan gagal.");
  };

  const reset = () => {
    setOut((o) => { if (o) URL.revokeObjectURL(o.url); return null; });
    setErr(""); setStep(""); setPct(0);
  };

  // sources: array of File atau URL string, diproses berurutan sesuai urutan array
  const merge = async (sources, mode = "reencode") => {
    if (sources.length < 2) { setErr("Pilih minimal 2 klip untuk digabung."); return; }
    setErr(""); setBusy(true); setPct(0);
    reset();
    try {
      const ff = await getFFmpeg();
      const parts = [];
      let buf = [];
      for (let i = 0; i < sources.length; i++) {
        setStep(`Menyiapkan klip ${i + 1}/${sources.length}...`);
        const raw = `in${i}.mp4`;
        await ff.writeFile(raw, await fetchFile(sources[i]));
        if (mode === "reencode") {
          setStep(`Menyamakan klip ${i + 1}/${sources.length} ke 9:16...`);
          await normalize(ff, raw, `n${i}.mp4`);
          await ff.deleteFile(raw).catch(() => {});
          buf.push(`n${i}.mp4`);
        } else {
          buf.push(raw);
        }
        if (buf.length >= CHUNK && i !== sources.length - 1) {
          setStep(`Menggabungkan kelompok ${parts.length + 1}...`);
          const p = `part${parts.length}.mp4`;
          await concatTo(ff, buf, p, mode);
          for (const n of buf) await ff.deleteFile(n).catch(() => {});
          parts.push(p);
          buf = [];
          setPct(0);
        }
      }
      setStep("Menggabungkan klip...");
      setPct(0);
      let tail = buf;
      if (parts.length && buf.length > 1) {
        const p = `part${parts.length}.mp4`;
        await concatTo(ff, buf, p, mode);
        for (const n of buf) await ff.deleteFile(n).catch(() => {});
        tail = [p];
      }
      const finalNames = [...parts, ...tail];
      await concatTo(ff, finalNames, "merged.mp4", mode);
      const data = await ff.readFile("merged.mp4");
      const blob = new Blob([data.buffer || data], { type: "video/mp4" });
      setOut({ url: URL.createObjectURL(blob), size: blob.size });
      setStep("Selesai");
      setPct(100);
      await Promise.all([...finalNames, "merged.mp4"].map((n) => ff.deleteFile(n).catch(() => {})));
    } catch (e) {
      setErr(e.message || "Terjadi kesalahan saat menggabungkan.");
      setStep("");
    }
    setBusy(false);
  };

  return { busy, step, pct, err, out, merge, reset, setErr };
}
