# BARZ PROMOSI BOT

Web UBot promosi Telegram multi-user: login akun web (owner + user), login nomor HP / QR per sesi, kirim massal ke grup & channel, editor gaya Telegram, jadwal, riwayat, template, live view pesan, dan deteksi pintar target yang tidak bisa dikirim.

**Stack:** HTML + CSS + Vanilla JS • Node.js + Express • GramJS (`telegram`) • Railway

## Login Web (baru)

Panel sekarang pakai **akun web**, bukan langsung Telegram:

| Role | Hak akses |
|---|---|
| **Owner** (`barz` / `12345678910`) | Pakai **semua** sesi Telegram dari semua user, lihat **Live Sesi User** (buka chat siapa pun, pantau pesan baru saja — chat lama tidak ditampilkan), kelola user web |
| **User** | Hanya bisa pakai sesi Telegram yang mereka login sendiri |

- Owner utama otomatis dibuat saat pertama jalan: username `barz`, password `12345678910` (bisa dioverride lewat env `OWNER_USER` / `OWNER_PASS`).
- Akun web tambahan dibuat owner di tab **Kelola User** (pilih role user/owner).
- Alamat target tanpa akses kirim (grup di-mute/banned, bukan member, **channel yang bukan admin**) otomatis **disembunyikan** dari daftar target dan dilewati saat kirim — tidak buang jeda & tidak spam log gagal.
- Kalau `ACCESS_KEY` masih diisi di env, key itu tetap bisa dipakai sebagai master key via header `x-key`.

## Struktur

```
server.js          backend Express + GramJS (auth web, hak akses, filter akses kirim)
package.json
railway.json
public/
  index.html       login web + sambungkan sesi Telegram
  dashboard.html   dashboard (sidebar, tab owner: Live Sesi + Kelola User)
  style.css        tema glass aurora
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
   | `OWNER_USER` | (opsional, default `barz`) |
   | `OWNER_PASS` | (opsional, default `12345678910`) |
   | `ACCESS_KEY` | (opsional, master key alternatif) |

4. **Pasang Volume** (penting supaya login tidak hilang tiap deploy): Settings → Volumes → New Volume, mount path `/data`.
5. Settings → Networking → **Generate Domain**.
6. Buka domain → login `barz` / `12345678910` → sambungkan sesi Telegram (nomor HP + OTP, atau QR).

> Tanpa Volume, file session, user, template, dan riwayat terhapus setiap redeploy.

## 3. Jalan di komputer sendiri

```bash
npm install
npm start                # buka http://localhost:3000
```

## Cara pakai singkat

1. **Login web** pakai akun dari owner (owner default `barz`).
2. **Sambungkan sesi Telegram**: nomor HP → OTP → password 2 langkah (kalau ada), atau tab **QR Code**. Sesi jadi milik user yang login.
3. **Kirim:** pilih target (chat tanpa akses otomatis disembunyikan) → mode (Langsung / Forward / Copy) → teks, media, tombol → jeda → **KIRIM PROMOSI**.
4. **Owner — Live Sesi User:** tab 📡 → pilih sesi → pilih chat → pesan **baru** muncul live (chat lama tidak ditampilkan). Bisa langsung "Pakai Sesi Ini buat Kirim".
5. **Owner — Kelola User:** buat/hapus akun web untuk tim.
6. **Jadwal / Riwayat / Template** seperti biasa: jadwalkan, kirim ulang, simpan promosi.

## Catatan penting

- **Tombol inline:** akun Telegram biasa (UBot) tidak bisa mengirim inline keyboard asli. Tombol dikirim sebagai link teks yang bisa diklik di bawah pesan.
- **Anti-ban:** pakai jeda minimal 3 detik dengan *Acak jeda*. Telegram bisa membatasi akun (PEER_FLOOD / FLOOD_WAIT). Server menunggu otomatis bila FLOOD_WAIT ≤ 90 detik.
- **Keamanan:** sengaja dibuat simpel (bukan enterprise). Password web di-hash SHA-256, token login kedaluwarsa 7 hari, ada throttle login gagal. Tetap: siapa pun yang punya akun web bisa memakai sesi Telegram terkait — jangan bagikan akun ke orang luar.
- **Kepatuhan:** promosi massal ke grup yang tidak mengizinkan bisa melanggar aturan grup dan Terms of Service Telegram. Fitur filter akses membuat panel otomatis melewati grup/channel yang tidak bisa dikirim — pakai dengan bijak.
- Caption media maksimal 1024 karakter; lebih panjang dikirim sebagai pesan terpisah.
- "Hapus promo lama" hanya menghapus pesan yang sebelumnya dikirim lewat aplikasi ini ke target yang sama.
