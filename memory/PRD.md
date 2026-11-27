
## 2026-06 Merge Clip fix
- Fixed "Cannot find module .../ffmpeg/worker.js": ffmpeg.wasm now loaded via UMD script from /public/ffmpeg (ffmpeg.js, 814.ffmpeg.js, ffmpeg-core.js/.wasm self-hosted), bypassing Webpack. Tested: 2 clips merged in-browser -> 720x1280 MP4, preview + Blob download OK.

## 2026-06-23 Batas 100 klip + penamaan deskriptif
- Backend: ClipRequest.max_clips le=100; nama file klip kini `NN_slug-momen_00m00s-00m05s.mp4` (slug dari reason; fallback ke query bila reason generik "Gambar cocok"). Tested: validasi 100 OK, 101 ditolak; proses lokal visual menghasilkan nama benar.
- Frontend Auto Clip: slider maks 100, nama klip tampil di kartu hasil (data-testid clip-name-N) dan dipakai sebagai nama unduhan.
- Merge Clip: MAX_FILES 100, penggabungan bertahap per 10 klip (concat per kelompok, file sementara ffmpeg.wasm dihapus tiap klip/kelompok) agar browser tidak kehabisan memori. Tested: 12 klip -> output 12.02s 720x1280.

## 2026-06-23 Direct Merge dari daftar hasil Auto Clip
- Logika ffmpeg.wasm dipindah ke hook reusable `/app/frontend/src/useMerger.js` (dipakai MergeClip tab + daftar hasil).
- Daftar hasil Auto Clip: checkbox pilih per klip (maks 100), badge nomor urut sesuai urutan klik (#1,#2,...), tombol "Merge Selected Clips (X)" menggabungkan klip terpilih langsung di browser dari URL klip (tanpa upload ulang), plus preview + tombol unduh MP4. testids: select-clip-N, order-badge-N, merge-selected-btn, clear-selection-btn, direct-merge-result/preview/download-btn.
- Tested: pilih klip #2 lalu #1 -> badge benar, hasil gabungan 12.02s 720x1280; tab Merge Clip tetap berfungsi (3 file) dan tidak ada overflow di 390px.

## 2026-06-23 Durasi 4-20s, Episode Penuh, penyesuaian cepat per klip
- Backend: clip_length le=20; `query` kini opsional -> bila kosong, `full_episode()` memotong video berurutan dari awal ke akhir (step = clip_length; jika klip yang dibutuhkan > max_clips, disebar merata), reason "Bagian N dari M (episode penuh)". Tested: video 20s, len 5, max 10 -> 4 klip menutupi 0-20s penuh.
- Endpoint baru `POST /api/videos/{vid}/clips/{name}/adjust` body {start_delta,end_delta}: render ulang hanya 1 klip, nama & timestamp diperbarui, dokumen clips di-update. Tested: -2s awal & +2s akhir -> klip 9 detik 720x1280; penolakan saat melewati batas video.
- Frontend: slider durasi 4-20, hint "kosongkan = bagi seluruh episode merata", tombol `-2s Awal` / `+2s Akhir` per kartu (testid trim-start-N, extend-end-N). Tested end-to-end di preview.
- 2026-06: Manual Start/End input + Potong Ulang per clip (POST /api/videos/{id}/clips/{name}/adjust with {start,end})
- 2026-06: Compact results UI — 6-col grid (auto-scaled by viewport height, 9:16 video), card order: Pilih+badge / video / short name 01_00m00s-00m04s.mp4 + time / Start-End inputs / Potong Ulang + Unduh; -2s/+2s removed; pagination 24 per page (Sebelumnya|1..n|Selanjutnya) keeps selection; floating fixed merge bar at bottom
- 2026-06: Online mode = 100% client-side BYOK. Removed all Emergent LLM/STT calls from backend (engine only "local"; EMERGENT_LLM_KEY now only used for Object Storage init). Frontend: aiConfig.js (providers Gemini/OpenAI/OpenRouter/Groq/Custom, localStorage key `autoclipper.ai`, direct fetch), ApiKeyModal.js, useOnlineClipper.js (ffmpeg.wasm WORKERFS mount, audio mp3 / 4x4 frame contact sheets, AI timestamps, local 9:16 cut, recut). Online clips are browser-only blob URLs (lost on refresh). Video still uploaded for Local mode (user choice).
