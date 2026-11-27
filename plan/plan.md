# Memakai Kredit AgentRouter di Auto Clipper

Usulan agar mode Online memakai kredit AgentRouter milik pengguna sendiri, bukan saldo Emergent. Mesin Lokal tetap gratis seperti sekarang.

## Untuk siapa
Pengguna Auto Clipper yang punya saldo AgentRouter ($225) dan ingin mode Online tidak memotong saldo Emergent.

## Fitur utama dan pengalaman
- Mode Online + Ucapan dan Online + Gambar memakai kunci AgentRouter milik pengguna.
- Tampilan tidak berubah.

## Alur pengguna
Sama seperti sekarang: upload → ketik momen → pilih Online → Buat klip → unduh.

## Nuansa tampilan
Tetap satu halaman sederhana.

## Tahap pengerjaan
- **Tahap 1**: uji coba kunci AgentRouter dulu (penyalin suara, model teks, model gambar). Kalau berhasil, mode Online dipindah ke AgentRouter.
- **Tahap 2**: pilihan di halaman untuk memakai saldo Emergent atau AgentRouter.
- **Tahap 3**: tampilan sisa saldo AgentRouter.

## Asumsi
- Perkiraan peluang berhasil: memilih momen dari teks sekitar 85%, mode Gambar sekitar 70%, penyalin suara (Whisper) sekitar 50%.
- Risiko terbesar: sebagian saldo AgentRouter hanya bisa dipakai lewat aplikasi coding tertentu (misalnya Claude Code atau Codex), dan bisa ditolak kalau dipanggil dari aplikasi lain.
- Kunci AgentRouter dimasukkan lewat kotak kunci yang aman, bukan lewat chat.
