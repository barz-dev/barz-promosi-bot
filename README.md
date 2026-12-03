# BARZ PROMOSI BOT

Web UBot promosi Telegram: login nomor HP / QR, multi-akun, kirim massal ke grup & channel, editor gaya Telegram, jadwal, riwayat, dan template.

**Stack:** HTML + CSS + Vanilla JS • Node.js + Express • GramJS (`telegram`) • Railway

## Struktur

```
server.js          backend Express + GramJS
package.json
railway.json
.env.example
public/
  index.html       login
  dashboard.html   dashboard
  style.css
  app.js
```

## 1. Ambil API_ID dan API_HASH

1. Buka https://my.telegram.org lalu login.
2. Pilih **API development tools** → buat aplikasi (nama bebas).
3. Salin **api_id** dan **api_hash**.

## 2. Deploy ke Railway (step-by-step)

1. Upload folder project ini ke repo GitHub (file `.env` jangan ikut, sudah ada di `.gitignore`).
2. Di https://railway.app klik **New Project → Deploy from GitHub repo**, pilih repo tadi.
3. Buka service → tab **Variables**, tambahkan:

   | Variable | Isi |
   |---|---|
   | `API_ID` | api_id dari my.telegram.org |
   | `API_HASH` | api_hash dari my.telegram.org |
   | `ACCESS_KEY` | kunci rahasia buatanmu (wajib disarankan, lihat catatan keamanan) |
   | `DATA_DIR` | `/data` |

4. **Pasang Volume** (penting supaya login tidak hilang tiap deploy): service → **Settings → Volumes → New Volume**, mount path `/data`.
5. Tab **Settings → Networking → Generate Domain**.
6. Tunggu deploy selesai (hijau), buka domain Railway, masukkan `ACCESS_KEY` saat diminta, lalu login Telegram.

> Tanpa Volume, file session, template, dan riwayat terhapus setiap redeploy dan kamu harus login ulang.

## 3. Jalan di komputer sendiri

```bash
npm install
cp .env.example .env     # isi API_ID, API_HASH
npm start                # buka http://localhost:3000
```

## Cara pakai singkat

1. **Login:** nomor HP → OTP → password 2 langkah (kalau ada), atau tab **QR Code**. Tambah akun lain lewat tab **Akun**.
2. **Kirim:** pilih target → pilih mode (Send Langsung / Forward / Send as Copy) → tulis teks, tambah media dan tombol → atur jeda → **KIRIM PROMOSI**.
3. **Forward / Copy:** pilih chat sumber lalu pesannya, atau tempel link pesan (`https://t.me/channel/123`).
4. **Jadwal / berulang:** pilih di panel Pengaturan Kirim, kelola di tab **Jadwal**.
5. **Riwayat:** kirim ulang promosi lama dengan 1 klik. **Template:** simpan, pakai, edit, hapus.

## Catatan penting

- **Tombol inline:** akun Telegram biasa (UBot) tidak bisa mengirim inline keyboard asli, itu fitur khusus bot. Tombol dikirim sebagai link teks yang bisa diklik di bawah pesan. Preview tampil seperti tombol, hasil akhirnya berupa link.
- **Anti-ban:** pakai jeda minimal 3 detik dengan *Acak jeda*, jangan kirim ke ratusan grup sekaligus dengan akun baru. Telegram bisa membatasi akun (PEER_FLOOD / FLOOD_WAIT). Server menunggu otomatis bila FLOOD_WAIT ≤ 90 detik.
- **Keamanan:** siapa pun yang bisa membuka web ini bisa memakai akun Telegram yang tersimpan. Selalu isi `ACCESS_KEY`. Jangan bagikan URL ke orang lain.
- **Kepatuhan:** promosi massal ke grup yang tidak mengizinkan bisa melanggar aturan grup dan Terms of Service Telegram. Pakai dengan bijak.
- Caption media maksimal 1024 karakter. Jika lebih panjang, teks otomatis dikirim sebagai pesan terpisah setelah media.
- "Hapus promo lama" hanya menghapus pesan yang sebelumnya dikirim lewat aplikasi ini ke target yang sama.
