import { useEffect, useState } from "react";
import axios from "axios";
import "@/App.css";
import MergeClip, { MergeOutput } from "@/MergeClip";
import { Settings } from "lucide-react";
import { MAX_FILES, useMerger } from "@/useMerger";
import { useOnlineClipper } from "@/useOnlineClipper";
import { hasKey, loadConfig } from "@/aiConfig";
import ApiKeyModal from "@/ApiKeyModal";

const API = `${process.env.REACT_APP_BACKEND_URL}/api`;
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const STATUS = { analyzing: "Menganalisis video (Lokal bisa beberapa menit)...", cutting: "Memotong klip..." };

function Uploader({ onDone }) {
  const [progress, setProgress] = useState(null);
  const [err, setErr] = useState("");
  const upload = async (file) => {
    if (!file) return;
    setErr(""); setProgress(0);
    const fd = new FormData();
    fd.append("file", file);
    try {
      const { data } = await axios.post(`${API}/videos`, fd, {
        onUploadProgress: (e) => setProgress(Math.round((e.loaded / e.total) * 100)),
      });
      onDone(data, file);
    } catch (e) {
      setErr(e.response?.data?.detail || "Upload gagal");
    }
    setProgress(null);
  };
  return (
    <label className="drop" data-testid="upload-dropzone">
      <input type="file" accept="video/*" hidden data-testid="upload-input" onChange={(e) => upload(e.target.files[0])} />
      {progress === null ? <span>Klik untuk upload video <small>(maks. 30 menit)</small></span>
        : <span data-testid="upload-progress">{progress < 100 ? `Mengupload ${progress}%` : "Memeriksa video..."}</span>}
      {err && <p className="err" data-testid="upload-error">{err}</p>}
    </label>
  );
}

const PAGE = 24;
const shortName = (f) => f.replace(/^(\d+)_.*_(\d+m\d+s-\d+m\d+s\.mp4)$/, "$1_$2");

function ClipCard({ clip, i, url, order, wait, busy, onToggle, onApply }) {
  const [s, setS] = useState(clip.start);
  const [e, setE] = useState(clip.end);
  useEffect(() => { setS(clip.start); setE(clip.end); }, [clip.start, clip.end]);
  const changed = Number(s) !== clip.start || Number(e) !== clip.end;
  const short = shortName(clip.file);
  return (
    <div className={`clip${order ? " picked" : ""}`} data-testid={`clip-${i}`} title={clip.reason}>
      <div className="clip-head">
        <label className="pick">
          <input type="checkbox" checked={!!order} disabled={busy} data-testid={`select-clip-${i}`} onChange={onToggle} />
          <span>Pilih</span>
        </label>
        {!!order && <span className="badge" data-testid={`order-badge-${i}`}>#{order}</span>}
      </div>
      <video src={url} controls preload="metadata" disablePictureInPicture controlsList="nodownload noplaybackrate" />
      <p className="clip-name" data-testid={`clip-name-${i}`}>{short}</p>
      <p className="clip-time" data-testid={`clip-time-${i}`}>{fmt(clip.start)} - {fmt(clip.end)}</p>
      <div className="manual" data-testid={`manual-trim-${i}`}>
        <label>Start<input type="number" min="0" step="0.1" value={s} disabled={wait || busy} data-testid={`manual-start-${i}`} onChange={(ev) => setS(ev.target.value)} /></label>
        <label>End<input type="number" min="0" step="0.1" value={e} disabled={wait || busy} data-testid={`manual-end-${i}`} onChange={(ev) => setE(ev.target.value)} /></label>
      </div>
      <div className="actions">
        <button type="button" disabled={wait || busy || !changed || s === "" || e === ""} data-testid={`manual-apply-${i}`}
          onClick={() => onApply({ start: Number(s), end: Number(e) })}>{wait ? "Render..." : "Potong Ulang"}</button>
        <a href={url} download={short} data-testid={`download-clip-${i}`}>Unduh</a>
      </div>
    </div>
  );
}

function Pager({ page, pages, onPage }) {
  if (pages < 2) return null;
  return (
    <nav className="pager" data-testid="clips-pagination">
      <button type="button" disabled={page === 0} data-testid="page-prev" onClick={() => onPage(page - 1)}>Sebelumnya</button>
      {Array.from({ length: pages }, (_, n) => (
        <button type="button" key={n} className={n === page ? "on" : ""} data-testid={`page-${n + 1}`} onClick={() => onPage(n)}>{n + 1}</button>
      ))}
      <button type="button" disabled={page === pages - 1} data-testid="page-next" onClick={() => onPage(page + 1)}>Selanjutnya</button>
    </nav>
  );
}

function EnginePicker({ engine, setEngine, cfg, onSettings }) {
  const ready = hasKey(cfg);
  return (
    <div className="engine-row">
      <div className="seg">
        {[["local", "Mode Lokal", "Offline - Gratis"], ["online", "Mode Online", "AI - Perlu API Key"]].map(([v, l, d]) => (
          <button type="button" key={v} data-testid={`engine-${v}`} className={engine === v ? "on" : ""}
            onClick={() => { setEngine(v); if (v === "online" && !ready) onSettings(); }}>
            {l} <small>({d})</small></button>
        ))}
      </div>
      <button type="button" className="key-btn" data-testid="api-key-settings-btn" onClick={onSettings}>
        <Settings size={14} /> Atur API Key
        <span className={`dot${ready ? " ok" : ""}`} data-testid="api-key-status-dot" data-status={ready ? "saved" : "empty"} />
      </button>
    </div>
  );
}

function ClipForm({ video, onStart, onOnline, onlineBusy, onlineStep }) {
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState("audio");
  const [engine, setEngine] = useState("local");
  const [len, setLen] = useState(6);
  const [max, setMax] = useState(5);
  const [cfg, setCfg] = useState(loadConfig);
  const [modal, setModal] = useState(false);
  const [err, setErr] = useState("");
  const serverBusy = ["analyzing", "cutting"].includes(video.status);
  const busy = serverBusy || onlineBusy;
  const submit = async (e) => {
    e.preventDefault();
    setErr("");
    if (engine === "online") {
      if (!hasKey(cfg)) { setErr("API Key belum diatur. Isi dulu di Pengaturan API Key."); setModal(true); return; }
      onOnline({ query, mode, len, max, cfg });
      return;
    }
    await axios.post(`${API}/videos/${video.id}/clip`, { query, mode, engine, clip_length: len, max_clips: max });
    onStart();
  };
  const label = onlineBusy ? (onlineStep || "Memproses di browser...") : serverBusy ? STATUS[video.status]
    : (query.trim() ? "Buat klip" : "Buat klip (episode penuh)");
  return (
    <>
    <form className="card" onSubmit={submit} data-testid="clip-form">
      <p className="meta" data-testid="video-info">{video.filename} · {fmt(video.duration)}</p>
      <label>Momen yang dicari <small>(kosongkan = bagi seluruh episode merata)</small></label>
      <input data-testid="query-input" value={query} onChange={(e) => setQuery(e.target.value)}
        placeholder="mis. saat pembicara tertawa / kosongkan untuk episode penuh" />
      <label>Mesin AI</label>
      <EnginePicker engine={engine} setEngine={setEngine} cfg={cfg} onSettings={() => setModal(true)} />
      <label>Cari berdasarkan</label>
      <div className="seg">
        {[["audio", "Ucapan"], ["visual", "Gambar"]].map(([v, l]) => (
          <button type="button" key={v} data-testid={`mode-${v}`} className={mode === v ? "on" : ""} onClick={() => setMode(v)}>{l}</button>
        ))}
      </div>
      <div className="row">
        <div><label>Durasi klip: {len} detik</label>
          <input type="range" min="4" max="20" value={len} data-testid="length-slider" onChange={(e) => setLen(+e.target.value)} /></div>
        <div><label>Jumlah klip maks: {max} (maks 100)</label>
          <input type="range" min="1" max="100" value={max} data-testid="max-slider" onChange={(e) => setMax(+e.target.value)} /></div>
      </div>
      {err && <p className="err" data-testid="clip-form-error">{err}</p>}
      <button className="primary" disabled={busy} data-testid="start-clip-btn">{label}</button>
    </form>
    {modal && <ApiKeyModal onClose={() => setModal(false)} onSaved={(c) => { setCfg(c); setModal(false); setErr(""); }} />}
    </>
  );
}

function Clips({ clips, resetKey, onTune }) {
  const [picked, setPicked] = useState([]);
  const [tuning, setTuning] = useState("");
  const [page, setPage] = useState(0);
  const { busy, step, pct, err, out, merge, reset, setErr } = useMerger();
  useEffect(() => { setPicked([]); setPage(0); reset(); }, [resetKey]); // eslint-disable-line

  if (!clips.length) return <p className="meta" data-testid="no-clips">Tidak ada momen yang cocok. Coba kata kunci lain.</p>;

  const toggle = (file) => {
    setErr("");
    setPicked((p) => {
      if (p.includes(file)) return p.filter((f) => f !== file);
      if (p.length >= MAX_FILES) { setErr(`Maksimal ${MAX_FILES} klip bisa digabung.`); return p; }
      return [...p, file];
    });
  };

  const tune = async (file, body) => {
    setErr(""); setTuning(file);
    try {
      const name = await onTune(file, body);
      setPicked((p) => p.map((f) => (f === file ? name : f)));
    } catch (e) {
      setErr(e.message || "Gagal menyesuaikan klip");
    }
    setTuning("");
  };

  const start = () => merge(picked.map((f) => clips.find((c) => c.file === f).url), "reencode");

  const pages = Math.ceil(clips.length / PAGE);
  const first = page * PAGE;

  return (
    <>
      <MergeOutput out={out} prefix="direct-merge" />
      <div className="grid" data-testid="clips-list">
        {clips.slice(first, first + PAGE).map((c, k) => {
          const i = first + k;
          return (
            <ClipCard key={c.file} clip={c} i={i} url={c.url} order={picked.indexOf(c.file) + 1}
              wait={tuning === c.file} busy={busy} onToggle={() => toggle(c.file)} onApply={(body) => tune(c.file, body)} />
          );
        })}
      </div>
      <Pager page={page} pages={pages} onPage={(n) => { setPage(n); window.scrollTo({ top: 0, behavior: "smooth" }); }} />
      <div className="merge-bar" data-testid="direct-merge-bar">
        <div className="merge-info">
          <span data-testid="selected-count"><b>{picked.length}</b> klip dipilih (urutan sesuai klik)</span>
          {busy && <small data-testid="direct-merge-status">{step} {pct > 0 && `${pct}%`}</small>}
          {err && <small className="err" data-testid="direct-merge-error">{err}</small>}
        </div>
        <button type="button" className="ghost" disabled={busy || !picked.length} data-testid="clear-selection-btn" onClick={() => setPicked([])}>Kosongkan</button>
        <button className="primary" disabled={busy || picked.length < 2} data-testid="merge-selected-btn" onClick={start}>
          {busy ? "Memproses..." : `Merge Selected Clips (${picked.length})`}
        </button>
      </div>
    </>
  );
}

function ServerResults({ video, refresh }) {
  if (video.status === "error") return <p className="err" data-testid="process-error">Gagal: {video.error}</p>;
  if (video.status !== "done") return null;
  const clips = video.clips.map((c) => ({ ...c, url: `${API}/clips/${video.id}/${c.file}` }));
  const onTune = async (file, body) => {
    try {
      const { data } = await axios.post(`${API}/videos/${video.id}/clips/${encodeURIComponent(file)}/adjust`, body);
      await refresh();
      return data.file;
    } catch (e) {
      throw new Error(e.response?.data?.detail || "Gagal menyesuaikan klip");
    }
  };
  return <Clips clips={clips} resetKey={`${video.id}-${video.status}`} onTune={onTune} />;
}

function OnlineResults({ online, file, duration }) {
  if (online.err) return <p className="err" data-testid="online-error">Gagal (Mode Online): {online.err}</p>;
  if (online.busy) return <p className="meta" data-testid="online-status">{online.step}</p>;
  if (!online.clips) return null;
  return (
    <>
      <p className="meta" data-testid="online-note">Klip Mode Online dibuat di browser Anda dan hilang jika halaman di-refresh. Unduh atau merge sebelum menutup.</p>
      <Clips clips={online.clips} resetKey={`online-${online.runId}`} onTune={(f, body) => online.recut(f, body, file, duration)} />
    </>
  );
}

export default function App() {
  const [tab, setTab] = useState("clip");
  const [video, setVideo] = useState(null);
  const [file, setFile] = useState(null);
  const [source, setSource] = useState("server");
  const online = useOnlineClipper();
  const refresh = async () => {
    const { data } = await axios.get(`${API}/videos/${video.id}`);
    setVideo(data);
  };
  useEffect(() => {
    if (!video || !["analyzing", "cutting"].includes(video.status)) return;
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [video]); // eslint-disable-line
  const runOnline = (o) => { setSource("online"); online.run({ ...o, file, duration: Number(video.duration) }); };

  return (
    <main className="wrap">
      <a className="src-btn" href={`${API}/source-zip`} download="auto-clipper-source.zip" data-testid="download-source-btn">Download Source Code ZIP</a>
      <h1>Auto Clipper</h1>
      <p className="meta">Upload video, tulis momen yang dicari, dapatkan klip pendek.</p>
      <nav className="seg tabs" data-testid="main-tabs">
        {[["clip", "Auto Clip"], ["merge", "Merge Clip"]].map(([v, l]) => (
          <button type="button" key={v} data-testid={`tab-${v}`} className={tab === v ? "on" : ""} onClick={() => setTab(v)}>{l}</button>
        ))}
      </nav>
      {tab === "merge" ? <MergeClip /> : !video ? <Uploader onDone={(v, f) => { setVideo(v); setFile(f); setSource("server"); }} /> : (
        <>
          <ClipForm video={video} onStart={() => { setSource("server"); refresh(); }} onOnline={runOnline} onlineBusy={online.busy} onlineStep={online.step} />
          {source === "online" ? <OnlineResults online={online} file={file} duration={Number(video.duration)} /> : <ServerResults video={video} refresh={refresh} />}
          <button className="link" data-testid="new-video-btn" onClick={() => setVideo(null)}>Ganti video</button>
        </>
      )}
    </main>
  );
}
