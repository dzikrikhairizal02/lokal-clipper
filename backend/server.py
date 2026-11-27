import asyncio
import logging
import math
import os
import re
import shutil
import subprocess
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional

import imageio_ffmpeg
import requests
import tempfile
from dotenv import load_dotenv
from fastapi import APIRouter, BackgroundTasks, FastAPI, File, HTTPException, UploadFile
from fastapi.responses import Response
from motor.motor_asyncio import AsyncIOMotorClient
from pydantic import BaseModel, Field
from starlette.middleware.cors import CORSMiddleware


ROOT_DIR = Path(__file__).parent
load_dotenv(ROOT_DIR / '.env')

client = AsyncIOMotorClient(os.environ['MONGO_URL'])
db = client[os.environ['DB_NAME']]
LLM_KEY = os.environ['EMERGENT_LLM_KEY']
STORAGE = Path(tempfile.gettempdir()) / "autoclipper"
STORAGE.mkdir(parents=True, exist_ok=True)
STORAGE_URL = ((os.environ.get("INTEGRATION_PROXY_URL") or "").strip() or "https://integrations.emergentagent.com").rstrip("/") + "/objstore/api/v1/storage"
APP_NAME = "autoclipper"
_storage_key = None
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
MAX_SECONDS = 31 * 60
FRAME_INTERVAL = 5
VERTICAL = ("[0:v]split[a][b];[a]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,boxblur=20:2[bg];"
            "[b]scale=720:1280:force_original_aspect_ratio=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v]")

app = FastAPI()
api = APIRouter(prefix="/api")
log = logging.getLogger(__name__)


def now():
    return datetime.now(timezone.utc).isoformat()


def storage_key(force=False):
    global _storage_key
    if not _storage_key or force:
        r = requests.post(f"{STORAGE_URL}/init", json={"emergent_key": LLM_KEY}, timeout=30)
        r.raise_for_status()
        _storage_key = r.json()["storage_key"]
    return _storage_key


def put_stream(path: str, f, content_type: str):
    for attempt in (0, 1):
        f.seek(0)
        r = requests.put(f"{STORAGE_URL}/objects/{path}", data=f, timeout=1800,
                             headers={"X-Storage-Key": storage_key(attempt == 1), "Content-Type": content_type})
        if r.status_code != 404:
            break
    r.raise_for_status()
    return r.json()["path"]


def put_file(path: str, local: Path, content_type: str):
    with open(local, "rb") as f:
        return put_stream(path, f, content_type)


def fetch_file(path: str, local: Path):
    with requests.get(f"{STORAGE_URL}/objects/{path}", headers={"X-Storage-Key": storage_key()}, stream=True, timeout=1800) as r:
        r.raise_for_status()
        with open(local, "wb") as f:
            for chunk in r.iter_content(8 * 1024 * 1024):
                f.write(chunk)


def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)


def probe_duration(path: Path) -> float:
    out = run([FFMPEG, "-i", str(path)]).stderr
    m = re.search(r"Duration: (\d+):(\d+):(\d+\.?\d*)", out)
    if not m:
        return 0
    h, mi, s = m.groups()
    return int(h) * 3600 + int(mi) * 60 + float(s)


def stamp(sec: float) -> str:
    return f"{int(sec // 60):02d}m{int(sec % 60):02d}s"


def slugify(text: str, limit: int = 40) -> str:
    t = re.sub(r"\(.*?\)", " ", text or "")
    t = re.sub(r"[^0-9A-Za-z ]+", " ", t)
    t = "-".join(t.split())[:limit].strip("-")
    return t or "Momen"


class ClipRequest(BaseModel):
    query: str = ""
    mode: Literal["audio", "visual"] = "audio"
    engine: Literal["local"] = "local"
    clip_length: int = Field(6, ge=4, le=20)
    max_clips: int = Field(5, ge=1, le=100)


class AdjustRequest(BaseModel):
    start_delta: float = Field(0, ge=-30, le=30)
    end_delta: float = Field(0, ge=-30, le=30)
    start: Optional[float] = Field(None, ge=0)
    end: Optional[float] = Field(None, gt=0)


LOCAL_LOCK = asyncio.Lock()
_models = {}
EMBED_CACHE = str(Path.home() / ".cache" / "fastembed")


def model(name):
    if name not in _models:
        if name == "whisper":
            from faster_whisper import WhisperModel
            _models[name] = WhisperModel("small", device="cpu", compute_type="int8", cpu_threads=8)
        elif name == "text":
            from fastembed import TextEmbedding
            _models[name] = TextEmbedding("sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2", cache_dir=EMBED_CACHE)
        elif name == "clip_text":
            from fastembed import TextEmbedding
            _models[name] = TextEmbedding("Qdrant/clip-ViT-B-32-text", cache_dir=EMBED_CACHE)
        else:
            from fastembed import ImageEmbedding
            _models[name] = ImageEmbedding("Qdrant/clip-ViT-B-32-vision", cache_dir=EMBED_CACHE)
    return _models[name]


async def cached(vid: str, field: str, compute):
    doc = await db.videos.find_one({"id": vid}, {"_id": 0, field: 1})
    if doc and doc.get(field) is not None:
        return doc[field]
    value = await compute()
    await db.videos.update_one({"id": vid}, {"$set": {field: value}})
    return value


def extract_audio(vid: str, video: Path) -> Path:
    audio = STORAGE / vid / "audio.mp3"
    run([FFMPEG, "-y", "-i", str(video), "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", str(audio)])
    return audio


def extract_frames(vid: str, video: Path, interval: int, width: int):
    fdir = STORAGE / vid / f"frames{interval}"
    shutil.rmtree(fdir, ignore_errors=True)
    fdir.mkdir()
    run([FFMPEG, "-y", "-i", str(video), "-vf", f"fps=1/{interval},scale={width}:-2", "-q:v", "6", str(fdir / "f_%05d.jpg")])
    frames = sorted(fdir.glob("f_*.jpg"))
    return fdir, frames, [(int(p.stem.split("_")[1]) - 1) * interval for p in frames]


def transcript_local_sync(vid, video):
    audio = extract_audio(vid, video)
    segments, _ = model("whisper").transcribe(str(audio), vad_filter=True, beam_size=1)
    return [{"start": float(s.start), "end": float(s.end), "text": s.text.strip()} for s in segments]


def clip_embeds_sync(vid, video):
    fdir, frames, times = extract_frames(vid, video, FRAME_INTERVAL, 224)
    vecs = list(model("clip_image").embed([str(p) for p in frames], batch_size=32))
    shutil.rmtree(fdir, ignore_errors=True)
    return [{"t": t, "v": [round(float(x), 5) for x in v]} for t, v in zip(times, vecs)]


def rank(query_vec, items, limit, min_score, label):
    import numpy as np
    q = np.array(query_vec) / np.linalg.norm(query_vec)
    scored = []
    for it, v in items:
        v = np.array(v)
        scored.append((float(q @ (v / np.linalg.norm(v))), it))
    scored.sort(key=lambda x: -x[0])
    return [{"start": it, "reason": f"{label} (kemiripan {sc:.2f})"} for sc, it in scored[:limit * 3] if sc >= min_score]


def local_audio_search(segs, req):
    if not segs:
        return []
    vecs = list(model("text").embed([s["text"] for s in segs]))
    qv = list(model("text").embed([req.query]))[0]
    hits = rank(qv, [(i, v) for i, v in enumerate(vecs)], req.max_clips, 0.35, "")
    return [{"start": segs[h["start"]]["start"], "reason": f"\"{segs[h['start']]['text'][:80]}\" {h['reason'].strip()}"} for h in hits]


def local_visual_search(embeds, req):
    qv = list(model("clip_text").embed([req.query]))[0]
    return rank(qv, [(e["t"], e["v"]) for e in embeds], req.max_clips, 0.2, "Gambar cocok")


async def find_moments(vid: str, video: Path, req: ClipRequest):
    async with LOCAL_LOCK:
        if req.mode == "audio":
            segs = await cached(vid, "transcript_local", lambda: asyncio.to_thread(transcript_local_sync, vid, video))
            return await asyncio.to_thread(local_audio_search, segs, req)
        embeds = await cached(vid, "clip_local", lambda: asyncio.to_thread(clip_embeds_sync, vid, video))
        return await asyncio.to_thread(local_visual_search, embeds, req)


def dedupe(moments, length, limit, duration):
    picked = []
    for m in moments:
        s = max(0.0, min(float(m.get("start", 0)), max(0.0, duration - length)))
        if all(abs(s - p["start"]) >= length for p in picked):
            picked.append({"start": round(s, 1), "reason": str(m.get("reason", ""))})
    return sorted(picked[:limit], key=lambda p: p["start"])


def full_episode(duration: float, req: ClipRequest):
    length = req.clip_length
    needed = max(1, math.ceil(duration / length))
    count = min(needed, req.max_clips)
    step = length if needed <= req.max_clips else duration / count
    out = []
    for i in range(count):
        s = min(round(i * step, 1), max(0.0, round(duration - length, 1)))
        out.append({"start": s, "reason": f"Bagian {i + 1} dari {count} (episode penuh)"})
    return out


def render_clip(video: Path, start: float, length: float, dest: Path):
    return run([FFMPEG, "-y", "-ss", str(start), "-i", str(video), "-t", str(round(length, 1)),
                "-filter_complex", VERTICAL, "-map", "[v]", "-map", "0:a?",
                "-c:v", "libx264", "-preset", "veryfast", "-c:a", "aac", "-movflags", "+faststart", str(dest)])


async def process(vid: str, req: ClipRequest):
    doc = await db.videos.find_one({"id": vid}, {"_id": 0})
    (STORAGE / vid).mkdir(exist_ok=True)
    video = STORAGE / vid / "source"
    try:
        if not video.is_file():
            await asyncio.to_thread(fetch_file, doc["storage_path"], video)
        await db.videos.update_one({"id": vid}, {"$set": {"status": "analyzing", "clips": [], "error": None}})
        if req.query.strip():
            moments = dedupe(await find_moments(vid, video, req), req.clip_length, req.max_clips, doc["duration"])
        else:
            moments = full_episode(float(doc["duration"]), req)
        await db.videos.update_one({"id": vid}, {"$set": {"status": "cutting"}})
        clips = []
        for n, m in enumerate(moments, 1):
            end = round(m["start"] + req.clip_length, 1)
            reason = str(m.get("reason") or "")
            label = req.query if reason.startswith("Gambar cocok") or not reason.strip() else reason
            name = f"{n:02d}_{slugify(label)}_{stamp(m['start'])}-{stamp(end)}.mp4"
            await asyncio.to_thread(render_clip, video, m["start"], req.clip_length, STORAGE / vid / name)
            spath = await asyncio.to_thread(put_file, f"{APP_NAME}/clips/{vid}/{name}", STORAGE / vid / name, "video/mp4")
            (STORAGE / vid / name).unlink(missing_ok=True)
            clips.append({**m, "end": end, "file": name, "storage_path": spath})
        await db.videos.update_one({"id": vid}, {"$set": {"status": "done", "clips": clips}})
    except Exception as e:
        log.exception("process failed")
        await db.videos.update_one({"id": vid}, {"$set": {"status": "error", "error": str(e)[:300]}})


@api.post("/videos")
async def upload(file: UploadFile = File(...)):
    vid = uuid.uuid4().hex
    folder = STORAGE / vid
    folder.mkdir()
    path = folder / "source"
    ext = (Path(file.filename or "v.mp4").suffix or ".mp4").lstrip(".")
    spath = await asyncio.to_thread(put_stream, f"{APP_NAME}/uploads/{vid}.{ext}", file.file, file.content_type or "video/mp4")
    await asyncio.to_thread(fetch_file, spath, path)
    duration = await asyncio.to_thread(probe_duration, path)
    if duration <= 0 or duration > MAX_SECONDS:
        shutil.rmtree(folder, ignore_errors=True)
        raise HTTPException(400, "Video tidak valid atau durasi lebih dari 30 menit")
    doc = {"id": vid, "filename": file.filename, "storage_path": spath, "duration": duration,
           "status": "uploaded", "clips": [], "error": None, "created_at": now()}
    await db.videos.insert_one(doc)
    return {k: v for k, v in doc.items() if k not in ("_id", "storage_path")}


@api.post("/videos/{vid}/clip")
async def clip(vid: str, req: ClipRequest, bg: BackgroundTasks):
    doc = await db.videos.find_one({"id": vid}, {"_id": 0})
    if not doc:
        raise HTTPException(404, "Video tidak ditemukan")
    if doc["status"] in ("analyzing", "cutting"):
        raise HTTPException(409, "Video sedang diproses")
    await db.videos.update_one({"id": vid}, {"$set": {"status": "analyzing", "clips": [], "error": None}})
    bg.add_task(process, vid, req)
    return {"ok": True}


NAME_RE = re.compile(r"^(\d+)_(.+)_\d+m\d+s-\d+m\d+s\.mp4$")


@api.post("/videos/{vid}/clips/{name}/adjust")
async def adjust_clip(vid: str, name: str, req: AdjustRequest):
    doc = await db.videos.find_one({"id": vid}, {"_id": 0})
    if not doc:
        raise HTTPException(404, "Video tidak ditemukan")
    if doc["status"] in ("analyzing", "cutting"):
        raise HTTPException(409, "Video sedang diproses")
    idx = next((i for i, c in enumerate(doc["clips"]) if c["file"] == name), None)
    if idx is None:
        raise HTTPException(404, "Klip tidak ditemukan")
    old = doc["clips"][idx]
    total = round(float(doc["duration"]), 1)
    manual = req.start is not None or req.end is not None
    if manual:
        start = round(old["start"] if req.start is None else req.start, 1)
        end = round(old["end"] if req.end is None else req.end, 1)
        if end > total:
            raise HTTPException(400, f"Waktu selesai melebihi durasi video ({total}s)")
        if end <= start:
            raise HTTPException(400, "Waktu selesai harus lebih besar dari waktu mulai")
        if end - start > 60:
            raise HTTPException(400, "Durasi klip maksimal 60 detik")
    else:
        start = max(0.0, round(old["start"] + req.start_delta, 1))
        end = min(total, round(old["end"] + req.end_delta, 1))
    if end - start < 2:
        raise HTTPException(400, "Durasi klip terlalu pendek (minimal 2 detik)")
    if start == old["start"] and end == old["end"]:
        raise HTTPException(400, "Waktu tidak berubah" if manual else "Sudah mencapai batas awal/akhir video")
    m = NAME_RE.match(name)
    prefix, label = (m.group(1), m.group(2)) if m else (f"{idx + 1:02d}", "Klip")
    new_name = f"{prefix}_{label}_{stamp(start)}-{stamp(end)}.mp4"
    (STORAGE / vid).mkdir(exist_ok=True)
    video = STORAGE / vid / "source"
    if not video.is_file():
        await asyncio.to_thread(fetch_file, doc["storage_path"], video)
    local = STORAGE / vid / new_name
    await asyncio.to_thread(render_clip, video, start, end - start, local)
    if not local.is_file() or local.stat().st_size == 0:
        raise HTTPException(500, "Gagal merender ulang klip")
    spath = await asyncio.to_thread(put_file, f"{APP_NAME}/clips/{vid}/{uuid.uuid4().hex[:6]}_{new_name}", local, "video/mp4")
    local.unlink(missing_ok=True)
    clip = {**old, "start": start, "end": end, "file": new_name, "storage_path": spath}
    await db.videos.update_one({"id": vid}, {"$set": {f"clips.{idx}": clip}})
    return {k: v for k, v in clip.items() if k != "storage_path"}


@api.get("/videos/{vid}")
async def get_video(vid: str):
    doc = await db.videos.find_one({"id": vid}, {"_id": 0, "storage_path": 0, "clips.storage_path": 0, "transcript_online": 0,
                                                 "transcript_local": 0, "captions_online": 0, "clip_local": 0})
    if not doc:
        raise HTTPException(404, "Video tidak ditemukan")
    return doc


@api.get("/clips/{vid}/{name}")
async def get_clip(vid: str, name: str):
    doc = await db.videos.find_one({"id": vid}, {"_id": 0, "clips": 1})
    clip = next((c for c in (doc or {}).get("clips", []) if c["file"] == name), None)
    if not clip:
        raise HTTPException(404, "Klip tidak ditemukan")
    r = await asyncio.to_thread(requests.get, f"{STORAGE_URL}/objects/{clip['storage_path']}",
                                headers={"X-Storage-Key": storage_key()}, timeout=120)
    r.raise_for_status()
    return Response(r.content, media_type="video/mp4", headers={"Content-Disposition": f'attachment; filename="{name}"'})


SKIP_DIRS = {"node_modules", ".git", "build", "dist", "__pycache__", ".ruff_cache", ".emergent"}


@api.get("/source-zip")
async def source_zip():
    import io
    import zipfile
    root = ROOT_DIR.parent
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for dirpath, dirs, files in os.walk(root):
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
            for f in files:
                if f == ".env" or f.startswith(".env."):
                    continue
                p = Path(dirpath) / f
                z.write(p, Path("auto-clipper") / p.relative_to(root))
    return Response(buf.getvalue(), media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="auto-clipper-source.zip"'})


app.include_router(api)
app.add_middleware(CORSMiddleware, allow_credentials=True,
                   allow_origins=os.environ.get('CORS_ORIGINS', '*').split(','), allow_methods=["*"], allow_headers=["*"])


@app.on_event("shutdown")
async def shutdown():
    client.close()
