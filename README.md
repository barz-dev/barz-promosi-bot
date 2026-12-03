# UBOT BARZ — barz-promosi-bot

Web UBot promosi Telegram multi-user: **daftar + masuk akun web** (register mandiri, 1 akun per IP), multi-sesi Telegram per akun (nomor HP / QR), kirim massal ke grup & channel dengan **filter pintar**, editor gaya Telegram, tombol link, media, jadwal, riwayat, template, live view pesan user (khusus owner), dan dashboard **glassmorphism**.

**Stack:** HTML + CSS + Vanilla JS • Node.js + Express • GramJS (`telegram`) • Railway • Domain: `ubot.barz.web.id`

## Akun Web & Keamanan

- **Owner** = kontrol penuh 100%: memakai **semua** sesi Telegram milik user mana pun, melihat **Live Sesi User** (buka chat siapa pun, pantau pesan baru saja — chat lama tidak ditampilkan), mengelola akun web (buat / ganti password / hapus), serta statistik panel.
- **User** = hanya bisa memakai sesi Telegram yang dia login sendiri, plus riwayat/template miliknya.
- Akun owner utama dibuat otomatis saat pertama jalan dari env `OWNER_USER` / `OWNER_PASS` (lihat `.env.example`). **Kredensial tidak pernah ditulis di frontend** — semua diverifikasi di server dengan hash **scrypt + salt** per akun.
- **Register mandiri**: siapa pun bisa daftar di halaman login (tab *Daftar*), dengan aturan **1 akun per IP/jaringan**, rate-limit percobaan, dan daftar username terlarang.
- **Sesi login web bertahan 30 hari** (sliding) dan **tersimpan di disk** — deploy/restart Railway TIDAK me-logout user lagi.
- Proses login OTP/QR Telegram juga di-persist (15 menit) sehingga tidak gampang gagal di tengah jalan.
- Semua password disimpan sebagai hash (scrypt, timing-safe compare). Token acak 32 byte per sesi login.

## Filter Pintar (anti gagal kirim)

Target tanpa akses kirim otomatis **disembunyikan** dari daftar dan **dilewati (anon)** saat kirim, tanpa buang jeda:

- Channel yang bukan admin → dikunci (🔒 Bukan admin channel)
- Grup di-mute / dibanned / readonly → dikunci
- Bukan member grup / sudah keluar → dikunci
- Error saat kirim (`CHAT_WRITE_FORBIDDEN`, `CHANNEL_PRIVATE`, dll.) → dilewati dengan catatan "anon"

## Struktur

```
server.js          backend Express + GramJS (auth web, register, hak akses, filter pintar)
package.json
railway.json
.env.example       contoh variabel environment
public/
  index.html       masuk / daftar + sambungkan sesi Telegram (HP / QR)
  dashboard.html   dashboard glass (tab owner: Live Sesi User + Kelola User)
  style.css        tema glassmorphism aurora
  app.js           logika frontend
```

## 1. Ambil API_ID dan API_HASH

1. Buka https://my.telegram.org lalu login.
2. Pilih **API development tools** → buat aplikasi (nama bebas).
3. Salin **api_id** dan **api_hash**.

## 2. Deploy ke Railway (step-by-step)

1. Push repo ini ke GitHub.
2. Di https://railway.app klik **New Project → Deploy from GitHub repo**, pilih repo (kalau service sudah terhubung, setiap push = auto deploy).
3. Service → tab **Variables**:

   | Variable | Isi |
   |---|---|
   | `API_ID` | api_id dari my.telegram.org |
   | `API_HASH` | api_hash dari my.telegram.org |
   | `DATA_DIR` | `/data` |
   | `OWNER_USER` | username owner (default `barz`) |
   | `OWNER_PASS` | password owner — **isi sendiri, jangan disebar** |
   | `ACCESS_KEY` | (opsional, master key alternatif via header `x-key`) |

4. **Pasang Volume** (penting supaya sesi & data tidak hilang tiap deploy): Settings → Volumes → New Volume, mount path `/data`.
5. Settings → Networking → **Generate Domain**, lalu sambungkan custom domain `ubot.barz.web.id` (CNAME ke Railway).
6. Buka domain → masuk dengan akun owner → sambungkan sesi Telegram (nomor HP + OTP, atau QR).

> Tanpa Volume, file sesi/user/template/riwayat terhapus setiap redeploy. Semua state disimpan di folder `DATA_DIR`.

## 3. Jalan di komputer sendiri

```bash
npm install
npm start                # buka http://localhost:3000
```

## Cara pakai singkat

1. **Masuk / Daftar** di halaman login (user baru: tab *Daftar*, 1 akun per IP).
2. **Sambungkan sesi Telegram**: nomor HP → OTP → password 2 langkah (kalau ada), atau tab **QR Code**. Sesi jadi milik akun web yang login.
3. **Kirim:** pilih target (chat tanpa akses otomatis disembunyikan) → mode (Langsung / Forward / Copy) → teks, media, tombol → jeda → **KIRIM PROMOSI**.
4. **Owner — Live Sesi User:** tab 📡 → pilih sesi → pilih chat → pesan **baru** muncul live (chat lama tidak ditampilkan). Bisa langsung "Pakai Sesi Ini buat Kirim".
5. **Owner — Kelola User:** statistik panel, buat akun, **ganti password** (sekalian mengakhiri semua login lama user itu), hapus akun.
6. **Jadwal / Riwayat / Template**: jadwalkan kirim, kirim ulang, simpan promosi.

## Catatan penting

- **Tombol inline:** akun Telegram biasa (UBot) tidak bisa mengirim inline keyboard asli. Tombol dikirim sebagai link teks yang bisa diklik di bawah pesan.
- **Anti-ban:** pakai jeda minimal 3 detik dengan *Acak jeda*. Telegram bisa membatasi akun (PEER_FLOOD / FLOOD_WAIT). Server menunggu otomatis bila FLOOD_WAIT ≤ 90 detik.
- **Sesi mati:** kalau akun Telegram dilogout dari perangkat lain, sesi otomatis ditandai mati di daftar akun — hapus lalu login ulang.
- **Kepatuhan:** promosi massal ke grup yang tidak mengizinkan bisa melanggar aturan grup dan Terms of Service Telegram. Fitur filter akses membuat panel otomatis melewati grup/channel yang tidak bisa dikirim — pakai dengan bijak.
- Caption media maksimal 1024 karakter; lebih panjang dikirim sebagai pesan terpisah.
- "Hapus promo lama" hanya menghapus pesan yang sebelumnya dikirim lewat aplikasi ini ke target yang sama.
