import { useState } from "react";
import { MAX_FILES, useMerger } from "@/useMerger";

export function MergeOutput({ out, prefix = "merge" }) {
  if (!out) return null;
  return (
    <div className="result" data-testid={`${prefix}-result`}>
      <video src={out.url} controls data-testid={`${prefix}-preview`} />
      <a className="primary dl" href={out.url} download="merged-clip.mp4" data-testid={`${prefix}-download-btn`}>
        Unduh MP4 ({(out.size / 1048576).toFixed(1)} MB)
      </a>
    </div>
  );
}

export default function MergeClip() {
  const [items, setItems] = useState([]);
  const [mode, setMode] = useState("reencode");
  const { busy, step, pct, err, out, merge, setErr } = useMerger();

  const addFiles = (list) => {
    setErr("");
    const picked = Array.from(list || []);
    setItems((prev) => {
      const room = MAX_FILES - prev.length;
      if (picked.length > room) setErr(`Maksimal ${MAX_FILES} klip. ${picked.length - Math.max(room, 0)} file diabaikan.`);
      return [...prev, ...picked.slice(0, Math.max(room, 0)).map((f) => ({ file: f, id: `${f.name}-${f.size}-${Math.random()}` }))];
    });
  };

  const move = (i, d) => setItems((p) => {
    const n = [...p];
    const j = i + d;
    if (j < 0 || j >= n.length) return p;
    [n[i], n[j]] = [n[j], n[i]];
    return n;
  });

  return (
    <section className="card" data-testid="merge-panel">
      <p className="meta" style={{ margin: 0 }}>Gabungkan hingga {MAX_FILES} klip jadi satu video. Diproses berurutan per 10 klip di browser Anda, tanpa upload ke server.</p>

      <label className="drop small" data-testid="merge-dropzone">
        <input type="file" accept="video/*" multiple hidden data-testid="merge-input"
          onChange={(e) => { addFiles(e.target.files); e.target.value = ""; }} />
        <span>Pilih file klip <small>({items.length}/{MAX_FILES})</small></span>
      </label>

      {!!items.length && (
        <ol className="qlist" data-testid="merge-list">
          {items.map((it, i) => (
            <li key={it.id} data-testid={`merge-item-${i}`}>
              <span className="qname">{i + 1}. {it.file.name}</span>
              <button type="button" data-testid={`merge-up-${i}`} disabled={busy || i === 0} onClick={() => move(i, -1)}>↑</button>
              <button type="button" data-testid={`merge-down-${i}`} disabled={busy || i === items.length - 1} onClick={() => move(i, 1)}>↓</button>
              <button type="button" data-testid={`merge-remove-${i}`} disabled={busy} onClick={() => setItems((p) => p.filter((_, k) => k !== i))}>✕</button>
            </li>
          ))}
        </ol>
      )}

      <label>Cara menggabungkan</label>
      <div className="seg">
        {[["reencode", "Samakan ke 9:16", "720x1280, selalu berhasil, lebih lambat"], ["copy", "Gabung cepat", "tanpa encode ulang, format harus sama"]].map(([v, l, d]) => (
          <button type="button" key={v} data-testid={`merge-mode-${v}`} className={mode === v ? "on" : ""} disabled={busy} onClick={() => setMode(v)}>
            {l} <small>· {d}</small></button>
        ))}
      </div>

      <button className="primary" disabled={busy} data-testid="merge-start-btn" onClick={() => merge(items.map((it) => it.file), mode)}>
        {busy ? "Memproses..." : "Gabungkan klip"}
      </button>

      {busy && <p className="meta" data-testid="merge-status">{step} {pct > 0 && `${pct}%`}</p>}
      {err && <p className="err" data-testid="merge-error">{err}</p>}

      <MergeOutput out={out} />
    </section>
  );
}
