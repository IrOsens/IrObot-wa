# IrO WhatsApp Bot

Bot WhatsApp pribadi berbasis Baileys. Login memakai QR di terminal, command memakai prefix koma, dan akun yang sedang login menjadi owner/superuser bot.

## Ringkas

- Cocok dipindah ke Linux atau Windows lain.
- Data runtime berada di `data/`, credential di `.env` dan `auth/`.
- Tool sistem opsional dipakai untuk fitur media dan PDF.
- Backup `data/` default dikirim ke destination WhatsApp `backup`; opsi lokal tersedia melalui `,setup backup`.

## Persiapan

Wajib:

- Node.js `>= 20`
- npm

Opsional untuk fitur penuh:

- `ffmpeg`
- `ffprobe`
- `libreoffice` atau `soffice`
- `pdftoppm` dari Poppler atau ImageMagick `magick` untuk fallback `,toimg`

## Setup Cepat

```bash
npm run setup
```

Jika PowerShell Windows memblokir `npm` karena execution policy:

```powershell
npm.cmd run setup
```

Setup dan startup bot akan membuat folder runtime, `.env`, `data/config.json`, dan file JSON awal seperti `bot-state`, `command-access`, `changed-messages`, `status-save`, `tasks`, `notes`, `links`, `reminders`, dan `wol` jika hilang.

Penting:

- Cek `data/config.json` atau pakai `,config` bila nama grup target/default bukan `IrOBot`, `logs`, `changedmsg`, `saved`, atau `backup`.
- Isi `LINUX_SUDO_PASSWORD` di `.env` jika `,update` perlu restart service systemd lewat sudo.

Untuk mencoba memasang tool sistem otomatis:

```bash
npm run setup:full
```

Di Linux/Armbian, setup akan menawarkan pemasangan systemd service agar bot auto-start setelah reboot/crash. Untuk non-interactive:

```bash
npm run setup -- --no-service
npm run setup -- --service
npm run setup -- --user-service
sudo npm run setup -- --system-service
```

## Konfigurasi

`.env`:

```env
LINUX_SUDO_PASSWORD=
BACKUP_PART_SIZE_MB=45
KLIPY_API_KEY=
GIPHY_API_KEY=
```

`KLIPY_API_KEY` dan `GIPHY_API_KEY` untuk tab **Cari GIF** di Web UI. Keduanya gratis ([KLIPY](https://partner.klipy.com/api-keys), [GIPHY](https://developers.giphy.com)) dan boleh diisi salah satu saja. Variabel lain dijelaskan di `.env.example`.

`data/config.json` dibuat dari `config.example.json` dan berisi target grup, default sticker, nama PDF default, WOL broadcast/port, timeout sesi, destination `logs/changedmsg/saved/backup`, backup otomatis, dan setting update/restart service. Owner bisa melihat/mengubah key aman dengan `,config`.

## Cek Kesiapan

```bash
npm run doctor
npm run check
npm test
```

Di PowerShell Windows, gunakan `npm.cmd run check` dan `npm.cmd test` bila `npm.ps1` diblokir.

## Jalankan Bot

```bash
npm start
```

Scan QR yang muncul di terminal. Session WhatsApp disimpan di `auth/`.

### Systemd Service

Linux/Armbian:

```bash
npm run service:install
npm run service:status
npm run service:logs
npm run service:start
npm run service:stop
npm run service:restart
npm run service:disable
```

System service manual:

```bash
sudo systemctl status irobot-wa --no-pager
sudo journalctl -u irobot-wa -f
sudo systemctl start irobot-wa
sudo systemctl stop irobot-wa
sudo systemctl restart irobot-wa
sudo systemctl disable --now irobot-wa
```

User service:

```bash
systemctl --user status irobot-wa --no-pager
journalctl --user -u irobot-wa -f
systemctl --user start irobot-wa
systemctl --user stop irobot-wa
systemctl --user restart irobot-wa
systemctl --user disable --now irobot-wa
```

System service berjalan sebagai **user pemilik folder project** (bukan root), supaya semua file yang ditulis bot tetap bisa diedit user itu. Installer juga membuat `/etc/sudoers.d/irobot-wa` yang hanya mengizinkan user itu me-restart service ini tanpa password, jadi `,update`/`,restartbot` tidak lagi butuh `LINUX_SUDO_PASSWORD`. Pindah dari service lama yang jalan sebagai root:

```bash
sudo chown -R $USER:$USER /home/iro/projects/IrObot-wa /home/iro/hdd35/services/Irobot-wa
sudo "$(command -v node)" scripts/install-systemd.mjs install
```

(`sudo npm …` bisa memakai npm/Node sistem yang berbeda versi; memanggil `node` milik user lebih aman.)

Pakai `npm run service:install -- --as-root` kalau memang ingin tetap root. Saat SIGTERM/SIGINT bot menyimpan semua data yang masih di memori, menutup koneksi WhatsApp dan server web, lalu keluar.

`Restart=always` menjaga bot hidup lagi setelah crash. Jika internet mati lalu hidup lagi, reconnect tetap mengandalkan logic Baileys di bot; service hanya memastikan prosesnya menyala.

## Command

- Media: `,s`, `,stext`, `,smeme`, `,sb`, `,m`, `,resend`, `,qr`, `,topdf`, `,toimg`, `,tovideo`, `,stimpa`, `,dl` (alias `,yt`, `,ig`, `,tt`)
- Progres command yang butuh waktu (`,s`, `,smeme`, `,sb`, `,m`, `,rs`, `,stext`, `,toimg`, `,dl`/`,yt`/`,ig`/`,tt`, `,end` sesi stiker/video/PDF) tampil sebagai reaction di pesan command: 🤔 menunggu → 1️⃣…🔟 berjalan → ✅ selesai (❌ gagal, pesan error tetap dikirim). Tidak ada lagi pesan "⏳ …" yang diedit.
- `,m <judul> | <lirik>` memotong lagu mulai dari baris lirik itu sampai selesai (lirik bertimestamp dari lrclib.net); `,m <judul> -start 1:05 -end 2:10` memotong berdasarkan waktu. `,dl <link> | <lirik>` juga bisa untuk video/audio lagu.
- `,s -m <judul lagu>` (reply gambar/video/stiker) memakai lagu dari `,m` sebagai audio stiker; `-start`/`-end` memilih bagian lagunya. Judul untuk `-m`/`-sb` tidak perlu dikutip.
- Reminder/task: `,task list|add|loop|repeat|record|test|pause|stop|resume|del`, `,remindme <teks> -duration <durasi>`
- Save: `,save`, `,save update`, `,load`, `,load <id|judul>`, `,load del <id|judul>`, `,load rename <id|judul> <judul-baru>`
- Note/link: `,note list|add|get|del|rename`, `,link list|add|get|del|rename`
- Game: `,game kata [-easy|-normal|-hard]`, `,game join|keluar|ready|stop`, `,kbbi <kata>`
- Hiburan: `,waifu [genre]` dan pintasan per genre (`,hug`, `,pat`, `,slap`, ...), `,waifu -list`, `,waifu nsfw on|off`, `,jokes`, `,jokes today`
- Utility: `,info`, `,typing`, `,status`, `,status bot`, `,health`, `,serverinfo`, `,services`, `,wol`, `,backup`, `,backup auth`, `,restore`, `,clear`, `,update`, `,pull`, `,restartbot`, `,allow`, `,admin`, `,pause`, `,resume`, `,anticall`, `,changedmsg`, `,statussave`, `,config`, `,webhook`, `,log`, `,net`, `,button`
- Worker: `,jadibot`, `,jadibot -kode`, `,worker list|info|session|exit|service|default|key`, `,cinta`
- Session: `,end`, `,cancel`, `,confirm`

## Catatan Fitur

View-once/media:

- Reply media atau view-once lalu ketik `,resend`.
- Bot mengirim media itu kembali ke chat tempat command dijalankan.
- Jika `,resend` dipakai pada sticker, sticker statis dikirim sebagai PNG dan sticker bergerak dikirim sebagai GIF.
- Legacy `,rs` tetap didukung.
- Jika owner membalas media view-once dengan pesan biasa, bot otomatis mengirim medianya ke grup target `IrOBot`. Owner juga bisa memberi reaksi emoji apa pun pada pesan view-once yang sama untuk meneruskannya (sekali per pesan). Reaksi pada pesan biasa tidak diteruskan.
- Teks balasan dipakai sebagai caption baru jika media mendukung caption; balasan berupa command tidak memicu pengiriman otomatis.

Gambar anime dan jokes (`,waifu`, `,hug`, `,jokes`):

- `,waifu` mengirim gambar acak; `,waifu hug` atau `,waifu -genre hug` memilih genre. Tiap genre juga jadi command sendiri, mis. `,hug`. Daftarnya di `,waifu -list`. Yang baru dikirim tidak langsung berulang di chat yang sama.
- `,s -waifu <genre>` langsung membuat stikernya, dan bisa digabung dengan opsi `,s` lain: `,s -waifu hug -sb bonk`, `,s -waifu dance -m <judul lagu>`. `,smeme`, `,tovideo`, dan `,stimpa` bisa dipakai dengan me-reply hasilnya.
- `-nsfw` (`,waifu -nsfw -genre neko`, `,s -waifu neko -nsfw`) selalu bisa dipakai owner dan admin bot. Untuk yang lain mati secara default; owner atau admin bot membukanya per chat dengan `,waifu nsfw on` dan menutupnya dengan `,waifu nsfw off`; operator worker tidak bisa. Selama terbuka, semua orang yang boleh memakai command di chat itu bisa memakainya.
- Sumber: nekos.best dan purrbot.site, tanpa API key. (waifu.pics tidak dipakai karena API-nya sudah mati.)
- `,jokes` mengirim gambar jokes bapak-bapak acak dari jokesbapak2.reinaldyrafli.com; `,jokes today` untuk jokes hari ini.

Sticker:

- `,s` memakai kualitas maksimum secara default dan membuat canvas 512x512 dengan padding transparan.
- Opsi command memakai `-nama nilai`, atau `-nama` untuk sakelar. Gunakan kutip untuk nilai berspasi. Subcommand, URL, target, dan isi pesan tetap ditulis langsung. Sintaks lama tetap diterima.
- `,s -crop` memotong gambar, video, atau stiker menjadi 1:1 pas di tengah (sisi yang lebih panjang dibuang sama rata). Bisa digabung dengan opsi lain, misalnya `,s -crop -q 50`.
- Contoh metadata stiker: `,s -author "Nama Kreator" -title "Judul Pack"`.
- `,s`, `,stimpa` (link audio), `,dl` (beserta alias), dan `,tovideo` menerima `-start 1:05` dan `-end 1:12`. Kedua waktu menunjuk posisi pada sumber dan boleh ditulis sendiri. Misalnya `,s https://youtu.be/VIDEO -start 1:05 -end 1:12` mengambil detik 65–72 sebelum perubahan tempo.
- Gunakan `-q 1-99` di semua command pembuat stiker (`,s`, `,smeme`, `,stext`, `,stimpa`) untuk menurunkan bitrate gambar/video stiker (resolusi tetap 512) sekaligus audionya, contoh `,s -q 80`, `,smeme -up halo -q 20`, `,stext -q 5 halo`, `,stimpa -q 1`. `-q 99` hampir bersih, `-q 1` hancur total dengan suara kresek. Tanpa `q` = kualitas penuh.
- Stiker dari link TikTok/IG/YouTube otomatis membuang frame hitam (letterbox) di sekitar video.
- `,smeme -up <teks atas> -bottom <teks bawah>` membuat meme dengan teks atas dan bawah sekaligus; `,smeme up <teks>` / `,smeme down <teks>` tetap didukung.
- Judul stiker default `:3` (`sticker.defaultTitle`); judul yang ditulis manual lewat `,s Judul,Author` tetap dipakai. `,stext` memakai teks yang diketik.
- Bot hanya menurunkan kualitas/resolusi lebih lanjut jika diperlukan agar ukuran sticker dapat dikirim WhatsApp.
- Jika stiker sumber punya audio, `,s` membawa audio itu. Untuk reply ke stiker lama yang audionya belum pernah diterima bot, kirim ulang stiker ke chat sebelum memakai `,s`.

Sambung kata (`,game kata`):

- Di grup atau DM, satu permainan per chat, 1–6 pemain. Main sendiri berlangsung sampai nyawa habis dan menampilkan skor. `,game kata` membuka lobi dan penyelenggara otomatis jadi pemain pertama; lobi tutup sendiri setelah 10 menit.
- Ikut dengan reaction `✅`/`👍`/`❤️` di pesan lobi atau `,game join`; keluar dengan `❌`/`👎`/`❎` atau `,game keluar`.
- `,game ready` memulai (penyelenggara, owner, admin bot, atau operator worker `important`). `,game stop` menghentikan (penyelenggara, owner, admin bot, atau operator worker yang menjalankan game).
- Pemain yang sedang giliran mengetik satu kata KBBI tanpa command. Kata harus sesuai awalan, minimal 3 huruf, dan belum dipakai siapa pun. Salah diberi reaction: 🔤 awalan, 🔁 sudah dipakai, ❌ bukan kata KBBI.
- 3 nyawa per pemain. Salah jawab boleh coba lagi; nyawa hanya berkurang saat waktu habis. Waktu per giliran memendek: easy 30→15 detik, normal 25→10, hard 20→7; akhiran 2–3 huruf makin sering sampai 30 kata.
- Game dijalankan akun yang membuka lobi (akun utama atau worker); akun bot lain diam. Worker dengan service `important` selalu bisa memakai `,game` walau command default-nya mati. Giliran tidak dihitung dalam batas balasan worker. Permainan hilang saat bot restart.
- Daftar kata diunduh sekali dari GitHub ke `data/kbbi-words.txt`. `,kbbi <kata>` mengambil arti dari API tidak resmi `kbbi.raf555.dev`.

QR code:

- Langsung: `,qr <pesan>`. Hasil dikirim sebagai reply pada pesan command.
- Sesi: kirim `,qr`, lanjutkan dengan beberapa pesan terpisah, lalu `,end`. Setiap pesan dibuat menjadi QR tersendiri dan hasilnya membalas pesan sumber masing-masing.
- Sesi juga dapat diselesaikan dengan reaction `✅`/`👍`/`❤️`, atau dibatalkan dengan `,cancel` dan reaction `❌`/`👎`/`❎`.
- Style opsional: `-style square`, `-style dot`, atau `-style rounded`.
- Background opsional: `-bg white|black|red|blue|green|yellow|purple|orange` atau hex `-bg #RRGGBB`. Warna modul QR otomatis dibuat hitam/putih dengan kontras terbaik.
- Contoh: `,qr -style dot -bg blue halo dunia` atau mulai sesi dengan `,qr -style rounded -bg #ffcc00`.
- Lampirkan gambar/GIF pada pesan yang memiliki teks/caption untuk menjadikannya ikon tengah QR. GIF memakai frame pertama; media tanpa teks ditolak.

Operasional:

- Owner adalah akun WhatsApp yang sedang login.
- `,typing <nomor|nama-grup|jid>` menyalakan indikator sedang mengetik terus-menerus pada target. Nomor menerima format `08...`, `8...`, `62...`, `+62...`, spasi, dan tanda hubung.
- Beberapa target bisa aktif sekaligus. `,typing` menampilkan target aktif dan `,typing stop` menghentikan semuanya. Target disimpan dan dilanjutkan setelah reconnect/restart sampai dihentikan manual.
- `,allow here on|off` membuka/menutup akses publik di chat/grup tempat command dikirim.
- `,allow all on|off` membuka/menutup akses publik di semua chat/grup.
- Legacy `true|false` tetap didukung untuk `,allow`.
- Akses publik berlaku untuk `,help`, `,s`, `,stext`, `,smeme`, `,sb`, `,m`, `,resend`/`,rs`, `,qr`, `,tovideo`, `,stimpa`, `,dl`/`,yt`/`,ig`/`,tt`, `,game`, `,kbbi`, `,waifu` (beserta pintasannya), `,jokes`, dan `,jadibot` (balasan `,allow` menampilkan daftar ini).
- `,help` dinamis: publik hanya melihat command publik, admin tambahan melihat command yang boleh dia pakai, owner melihat semuanya. `,help <command|prefix>` menampilkan detail atau kandidat command.
- `,admin list|add|del <nomor|id>` mengelola admin tambahan. Hanya owner/session WhatsApp yang bisa menjalankannya.
- Admin tambahan hanya aktif saat akses publik chat/all terbuka, dan tetap tidak bisa memakai command server/security seperti `,admin`, `,pause`, `,worker`, `,backup`, `,restore`, `,update`, dan `,restartbot`.
- `,pause` mem-pause command, session, scheduler, backup otomatis, changedmsg, statussave, dan anticall akun utama; hanya owner bisa `,resume`. Worker tetap berjalan saat akun utama di-pause.
- `,status bot` menampilkan status fitur bot, destination, scheduler, dan warning jika nama grup duplikat atau destination tidak valid.
- Semua destination grup disimpan sebagai JID + nama saat disimpan. Jika nama grup sama lebih dari satu, bot menolak auto-pilih dan meminta JID.

PDF:

- Ketik `,topdf` atau `,topdf laporan`.
- Ketik `,topdf split laporan` untuk membuat setiap media dalam sesi menjadi PDF terpisah saat `,end`.
- Jika nama kosong, nama PDF default memakai format WIB seperti `23_5_2026_115700_IrOBot.pdf`.
- Format utama: `,topdf -name "laporan" -max-size 1MB` untuk batas maksimum ukuran file.
- Ukuran tepat: `,topdf -name "laporan" -target-size 2MB`; file yang terlalu besar dikompres, yang lebih kecil ditambah padding PDF valid. Padding tidak meningkatkan kualitas.
- Split: `,topdf -split -name "scan" -max-size 500KB`; batas/target berlaku per PDF keluaran.
- `-max-size` dan `-target-size` tidak boleh digabung. Target tepat maksimal 100MB. Satuan biner: 1KB = 1024 byte, 1MB = 1048576 byte; pecahan dibulatkan ke bawah, minimal 1 byte.
- Nama berspasi memakai kutip dengan `-name`, termasuk nama seperti `"split max laporan"`. Opsi boleh diurutkan bebas; opsi duplikat/tidak dikenal ditolak. Jangan campur format flag dan format lama.
- Format lama `,topdf laporan max 1MB` dan `,topdf split scan max 1MB` tetap didukung.
- Legacy `,topdf laporan,1MB` tetap didukung.
- Kirim/reply beberapa media atau dokumen.
- Saat media ditambahkan, bot mengedit satu pesan progress berisi item terbaru, total saat ini, daftar file, dan instruksi `,end`/`,cancel`.
- Caption/teks angka dipakai sebagai urutan PDF.
- Jika nomor sudah terisi, bot memberi warning dan media tidak ditambahkan.
- Audio, video, GIF, dan animasi dilewati dengan pesan alasan.
- Pengaturan ukuran mendukung gambar, PDF yang sudah ada, dan hasil konversi Office. Jika perlu, seluruh halaman PDF dirasterisasi dengan Sharp/Poppler pdftoppm/ImageMagick magick; teks tidak lagi bisa diseleksi dan kualitas bisa turun. Jumlah, urutan, serta dimensi halaman dipertahankan.
- Jika renderer tidak tersedia, PDF tidak dapat dibaca, atau ukuran tidak tercapai, bot memberi error dan tidak mengirim hasil yang melanggar batas/target. Dimensi kertas tidak diubah oleh parameter ukuran file.
- Ketik `,end` untuk membuat PDF.

PDF ke image:

- Reply/kirim dokumen PDF lalu ketik `,toimg`.
- Bot mengirim setiap halaman PDF sebagai image PNG.

Video dari gambar atau video:

- Kirim gambar/video dengan caption `,tovideo`, atau reply gambar/video/stiker dengan command yang sama. Jika stiker dikirim lebih dulu, lanjutkan dengan gambar/video template yang sudah menampilkan stiker pada posisi tujuan.
- Tanpa `duration`, gambar menjadi 5 detik dan video mengikuti durasi aslinya (dibagi faktor kecepatan bila dipakai). Gunakan `-duration 3s`, `-duration 2m`, atau gabungan satuan untuk menetapkan durasi hasil, termasuk saat sesi berlangsung.
- `-speed 2` mempercepat video dan audio sumber 2×, `-slow 2` memperlambat 2×; rentang `-speed 0.25-4` atau `-slow 1-4`. Contoh: reply video dengan `,tovideo -speed 2`, lalu `,end`. Gambar statis tetap statis; musik tambahan tidak diubah temponya. `-duration ...` tetap menentukan durasi keluaran (video dipotong/diulang jika perlu).
- Default MP4 dan `-q 100`. Pakai `-format gif` untuk tampilan GIF WhatsApp tanpa audio, atau `-q 80` untuk kualitas lebih rendah.
- Bot membuka sesi. Kirim beberapa stiker WhatsApp yang sudah terlihat pada gambar/frame awal, audio musik, atau instruksi teks `-duration 2m`, `-speed 2`, `-slow 2`, `-sync`, `-mute`, `-unmute`, `-vvol 50%`, `-mvol 50%`, dan `-format gif`.
- `-sync` mengikuti durasi musik. Video dan audio yang lebih pendek diulang, sedangkan yang lebih panjang dipotong. Musik dan suara video dicampur kecuali `-mute` dipakai. Musik pada mode GIF diabaikan.
- Selesaikan dengan `,end` atau reaction ✅/👍/❤️; batalkan dengan `,cancel` atau ❌/👎/❎. Setelah konfirmasi bot mengirim satu pesan progres yang diedit sampai hasil terkirim.
- Posisi, ukuran, dan rotasi stiker dicocokkan otomatis dari beberapa frame animasi, termasuk jika stiker memiliki ruang transparan. Area latar yang tertutup stiker diperkirakan. Jika tidak cocok, hasil tidak dikirim dan sesi bisa diperbaiki.
- Jika runtime sharp tidak bisa render PDF langsung, fallback butuh Poppler `pdftoppm` atau ImageMagick `magick`.

Stiker bergerak dengan gambar edit:

- Reply stiker bergerak dengan `,stimpa`. Bot mengirim frame pertama sebagai kanvas gambar 512×512.
- Edit kanvas itu di WhatsApp dengan teks, coretan, atau gambar; kirim satu atau beberapa gambar hasil edit tanpa memotong gambar. Bot hanya menerima gambar yang cocok dengan kanvas sesi dan menumpuk edit dari semuanya. Gambar yang tidak cocok dilewati.
- Ketik `,end` atau beri reaksi ✅/👍/❤️ pada prompt sesi. Bot menaruh gabungan perubahan pada setiap frame asli, lalu mengirim stiker WebP bergerak. `,cancel` atau ❌/👎/❎ membatalkan. Pemilik sesi dan nomor admin/host dapat mengakhiri/membatalkan sesi; pengguna lain tidak bisa.
- Lapisan edit tetap pada posisi yang sama sementara animasi asli berjalan. Menghapus bagian asli atau menggerakkan lapisan edit secara terpisah belum didukung.
- Audio stiker bisa diambil dari link: `,stimpa <link>` sambil reply stiker, atau kirim link di dalam sesi. Link bisa file mp3/video langsung, atau link sosmed (TikTok, Instagram, YouTube, X, Facebook, Threads, SoundCloud, dll.) yang diunduh dengan `yt-dlp`. Pakai `-start` dan/atau `-end` untuk mengambil bagian tertentu, misalnya `,stimpa https://youtu.be/xxxx -start 1:05 -end 1:12`.
- Di dalam sesi, kirim stiker beraudio (atau reply stiker beraudio) untuk memakai audionya. Boleh hanya ganti audio tanpa edit gambar: kirim audio/VN/video/stiker beraudio/link, lalu `,end`.
- `,s <link Instagram>` membuat satu stiker per foto atau video sesuai urutan carousel, hingga 10 item. `,s -audio <link>` menyertakan suara video jika tersedia. Untuk Reel atau video sosmed lain, tambahkan waktu mulai jika perlu, misalnya `,s -audio <link> -start 1:05`.
- `,s http://minipc:8790/api/w/<worker>/media/<id>` membuat stiker dari arsip Important. Owner memakainya di chat sendiri, admin bot lewat DM. URL harus memakai alamat dan port Important milik bot.
- `,s -audio <link mp3 / TikTok / IG / YouTube> [-start 1:05] [-end 1:12]` sambil kirim/reply gambar, stiker, atau video memakai link sebagai sumber suara.
- Pakai `-fx chipmunk` untuk pitch tinggi, `-fx deep` untuk pitch rendah, atau `-fx earrape` untuk distorsi dengan pembatas puncak. Tambahkan level 2–5 jika perlu, misalnya `-fx chipmunk3` atau `-fx deep4`. Contoh `,s -audio -fx deep2 -q 80` sambil reply video, atau `,stimpa -fx chipmunk` sambil reply stiker beraudio. Di sesi `,stimpa`, kirim opsi efek sebagai teks. `-fx off` menghapus efek yang dipilih.
- `-speed 2` mempercepat animasi dan audionya, `-slow 2` memperlambat keduanya. Rentang faktor 1–4. Pada stiker diam beraudio, opsi ini mengubah tempo audionya.
- Khusus owner dan admin bot, reply video dengan `,s -full -audio` atau sertakan URL. Bot mempercepat sumber dari awal hingga akhir supaya muat dalam 10 detik. Hapus waktu mulai, `-speed`, atau `-slow` saat memakai `-full`.
- `,dl <link>` mengunduh video (maks 720p, 64 MB) atau semua foto carousel (maks 10) dari TikTok, Instagram, YouTube, dll. lalu mengirimnya ke chat. `,dl -mp3 <link>` hanya audio. Bisa juga reply pesan berisi link. Folder unduhan langsung dihapus setelah terkirim.
- Bot menghapus file sementara setelah selesai atau gagal. `npm run setup:full` memasang `yt-dlp`, termasuk untuk foto dan carousel Instagram. `gallery-dl` dapat dipasang lewat `pipx install gallery-dl` sebagai unduhan cadangan. Cek keduanya dengan `npm run doctor`. Jika Instagram meminta login, isi `INSTAGRAM_COOKIES_FILE` di `.env` dengan path absolut ke file cookie Instagram format Netscape yang hanya bisa dibaca akun bot. Simpan file cookie di luar repo.

Anticall:

- `,anticall new|on|off` mengatur pesan dan status anticall.
- `,anticall except list|add|del <nomor|id>` mengelola nomor yang tetap boleh menelepon walaupun anticall aktif.
- Format nomor menerima contoh `08123431212`, `+62 123-1234-1234`, dan `+6212312341234`.

Save/load:

- Judul `,save`, `,note`, dan `,link` wajib unik.
- Judul dengan spasi bisa memakai quote, contoh: `,save "judul panjang"`.
- Tambahkan isi dengan `,save update <id|"judul lama"> ["judul baru"]`. Bot mengirim ulang dua item terakhir sebagai pratinjau (atau satu jika hanya ada satu), lalu mulai sesi: kirim konten tambahan dan akhiri dengan `,end`. Isi lama tetap ada, konten baru diletakkan di bawahnya, dan ID tidak berubah. `,cancel` membatalkan tanpa mengubah save.
- Ganti nama tanpa mengubah isi/urutan dengan `,load rename <id|"judul lama"> "judul baru"`; legacy `,load change` tetap didukung.
- ID save yang masih ada tidak berubah setelah save lain dihapus; angka yang sudah dipakai tidak digunakan ulang.
- Note: `,note add <judul> <teks>`, `,note get <id|judul>`, `,note del <id|judul>`, `,note rename <id|judul> <judul-baru>`.
- Link: `,link add <nama> <https://link>`, `,link get <id|nama>`, `,link del <id|nama>`, `,link rename <id|nama> <nama-baru>`.

Reminder:

- `,remindme minum -duration 10m`
- Durasi mendukung `10s`, `5m`, `2h`, `1d`, dan `1h30m`.
- Reminder dikirim ke grup target `IrOBot`. `,remindme -duration <durasi>` membuka listening untuk merekam isi reminder.
- Task: `,task add "backup server" -at 23:00`, `,task loop "cek koneksi" -at 08:00`, `,task repeat 3 "ingatkan minum" -at 21:00`, `,task record 08123431212 -at 21:00`, `,task record Tim Produksi -at 21:00`, `,task record Grup TA -at 21:00`, `,task record 08123431212 -forever -at 08:00`, `,task test 2`, `,task pause 2`/`,task stop 2`, `,task resume 2`, `,task del 2`.
- `,task record` membuka sesi rekam untuk nomor, nama kontak, atau nama grup tujuan (tanpa tanda petik; nama yang sama/ambigu akan ditolak): kirim teks, gambar, video, dokumen, audio, sticker, lokasi, kontak, poll, atau event; ketik `,end` untuk menjadwalkan. Batalkan dengan `,cancel` atau reaction ❌/👎/❎ pada prompt sesi.
- `,task test <id>` mengirim isi task ke chat ini persis seperti yang nanti diterima, tanpa mengirim ke tujuan dan tanpa mengubah jadwal atau sisa kiriman. Tanpa id: dipakai kalau task cuma satu, atau saat sesi `,task record` untuk melihat isi rekaman sejauh ini.
- Legacy `,ltask`, `,ltask true|false|del <id>` tetap didukung.

Backup/restore:

- `,backup` membuat zip folder `data/` dan menyimpannya ke tujuan backup aktif (default WhatsApp `dest.backup`).
- Backup otomatis berjalan setiap `00:00` WIB secara default dengan mekanisme yang sama seperti `,backup`.
- Jika zip terlalu besar, bot mengirim part seperti `PART1-2026-05-15-18_12_49.zip`.
- Tujuan backup bisa group atau nomor: `,config set dest.backup <nama-grup|jid|nomor>`.
- `,restore` dimulai dari WhatsApp, lalu kirim file zip/part sebagai dokumen.
- Setelah semua part terkirim, ketik `,end`, lalu `,confirm`; folder `data/` akan ditimpa dari isi zip.
- `,restore save` memulihkan hanya koleksi `,save` dari ZIP/part backup lama. Setelah `,end`, pilih semua save atau pilih beberapa lewat angka (1–10 per halaman, 11/12 pindah halaman, `0` kembali). Dalam daftar, ketik `,end` setelah menandai pilihan.
- Pilih `timpa` untuk mengganti seluruh koleksi save sekarang dengan pilihan backup, atau `gabung` untuk menambahkan pilihan sebagai save baru. Judul yang sama dalam mode gabung diberi akhiran `(backup)`; ID baru dialokasikan. Keduanya memerlukan `,confirm` dan tidak mengubah data fitur lain.
- Backup tidak mencakup `auth/`, `.env`, `logs/`, atau `temp/`.

Konfirmasi:

- Aksi hapus, `,clear`, final `,restore`, `,update`, `,restartbot`, dan perubahan admin wajib dikonfirmasi dengan `,confirm`.
- Ketik `,cancel` untuk membatalkan konfirmasi pending atau sesi aktif.
- Konfirmasi dan prompt session juga menerima reaction `👍`, `❤️`, `✅` untuk lanjut/end/confirm dan `❌`, `👎`, `❎` untuk cancel.
- Reaction hanya diterima dari user yang memicu command. Konfirmasi/item daftar kedaluwarsa setelah 1 menit; prompt listening mengikuti masa aktif sesi.
- List seperti `,load`, `,note`, `,link`, `,task list`, `,wol`, `,admin list`, dan `,anticall except list` dikirim per item. React `❌`, `👎`, atau `❎` pada item untuk memulai konfirmasi hapus.
- Legacy `,ltask` dan `,won` tetap didukung.

Changed message, logs, dan status:

- Default destination: grup/target `logs`, `changedmsg`, dan `saved`. Bisa diganti ke grup atau nomor lewat `,config set dest.logs|dest.changedmsg|dest.saved <target>`.
- `,changedmsg list|allow|del <id|nama-grup|jid>` mengatur grup yang dipantau untuk pesan terhapus/diedit. Direct message dipantau default.
- Pesan dari chat terpantau dimirror ke `logs`; saat pesan dihapus atau diedit, laporan dikirim ke `changedmsg`.
- Index changedmsg menyimpan metadata/text dan referensi arsip. Media diamankan di tujuan `logs` aktif, berupa salinan WhatsApp atau file lokal.
- `,statussave list|add|del <nomor|id>` mengatur nomor auto-save status. Tujuan aktif dipilih melalui `,setup statussave`; default instalasi adalah grup `saved`.
- `,config` menampilkan key aman yang bisa diubah; `,config get <key>` dan `,config set <key> <value>` untuk membaca/mengubah.

Utility tambahan:

- `,wol list`, `,wol add <mac>`, `,wol wake <id|mac>`, dan `,wol del <id|mac>` untuk Wake-on-LAN. Legacy `,won` tetap didukung.
- `,log [baris]` menampilkan log server terbaru, default 30 baris dan maksimal 80 baris.
- `,net` mengecek public IP, DNS, HTTP latency, local IP, dan estimasi download kecil.
- `,button <pesan>` mengirim pesan test dengan satu tombol. Jika tombol ditekan, reply tombol dibaca sebagai command `,<pesan>`.

Update/restart:

- `,restartbot` melakukan graceful exit.
- `,update` menjalankan `git pull origin main`, lalu restart service systemd.
- Jika restart systemd butuh authentication, bot mencoba `sudo -S systemctl` memakai `LINUX_SUDO_PASSWORD` dari `.env`.
- Default service systemd adalah `irobot-wa.service`; ubah di `data/config.json` bagian `update.systemdService`.
- Agar bot benar-benar hidup lagi setelah reboot/crash, pakai `npm run service:install` di Linux/Armbian.

## Multi Login (Worker)

Akun yang login lewat terminal tetap menjadi admin utama (owner). Akun lain bisa ikut terhubung ke server ini sebagai **worker**.

Mendaftar jadi worker:

1. User mengetik `,jadibot` (QR) atau `,jadibot -kode` (kode tautan) di chat mana pun dengan akun utama. Command ini terbuka untuk semua user.
2. Owner menerima notifikasi di chat pribadinya. Setujui dengan reply `accept`/`yes`/`ya`, atau react `✅`/`👍`/`❤️` pada notifikasi atau pada pesan `,jadibot` user. Tolak dengan reply `no`/`tolak` atau react `❌`/`👎`/`❎`. Permintaan kedaluwarsa setelah 10 menit.
3. Setelah disetujui, QR dikirim ke chat yang sama (chat pribadi) atau ke chat pribadi user (jika `,jadibot` dikirim di grup). QR diperbarui otomatis dan berlaku 60 detik. Jika kedaluwarsa, user bisa `,jadibot` lagi tanpa persetujuan ulang selama 10 menit.
   QR harus discan dari HP/perangkat lain. Pesan terakhir setelah QR menjelaskan alternatif: ketik `,jadibot -kode` (bisa langsung saat QR masih aktif) lalu salin kode yang dikirim dan tempel di WhatsApp > Perangkat tertaut > Tautkan dengan nomor telepon.
4. Admin juga bisa memakai `,jadibot` (QR) atau `,jadibot -kode <nomor calon worker>` tanpa persetujuan. QR atau kodenya dikirim ke admin (di chat tempat command diketik, atau chat pribadi admin jika diketik di grup) untuk diteruskan ke calon worker, bukan untuk akun admin. Akun admin sendiri tidak bisa didaftarkan sebagai worker, dan admin hanya bisa memiliki satu QR/kode aktif dalam satu waktu.
5. Satu nomor hanya bisa menjadi satu worker. Worker tidak bisa dihapus dari bot; berhenti hanya dengan logout perangkat tertaut (bernama "My device") di WhatsApp.

Command owner:

- `,worker` atau `,worker list`: daftar worker dengan status dan link `wa.me`.
- `,worker info <id|nomor>`: detail worker beserta foto profil (disimpan saat pertama login).
- `,worker session <id|nomor>`: masuk sesi worker. Setelah itu command yang diketik admin di chat mana pun (pribadi atau grup) dijalankan dengan konteks worker (service, command, dan data worker). Balasan tetap dikirim dari akun utama dan diberi tanda status di baris paling atas, misalnya `Admin sebagai Worker #2 - +62811...`. Command akun utama lain (`,pause`, `,backup`, dll.) tidak tersedia selama sesi. Keluar dengan `,worker exit` setelah sesi rekam/PDF/dll. yang sedang berjalan selesai (`,end`) atau dibatalkan (`,cancel`).
- `,worker service list`: daftar service yang tersedia.
- `,worker service <id|nomor> <nama|off>`: pasang atau lepas service.
- `,worker default <id|nomor> on|off`: izinkan command default untuk worker yang memakai service. Bisa juga lewat Web UI: ⚙️ Pengaturan → Service worker → centang **Cmd default**.
- `,worker key`: buat key login Web UI service `important` (ditampilkan sekali). `,worker key reset` membuat key baru dan mengeluarkan semua login lama.

Command worker (diketik dari akun worker sendiri, misalnya di chat "Pesan ke diri sendiri"):

- Tanpa service: `,help`, `,status`, `,s`, `,stext`, `,smeme`, `,resend`, `,qr`, `,topdf`, `,tovideo`, `,stimpa`, `,toimg`, `,dl`/`,yt`/`,ig`/`,tt`, `,end`, `,cancel`, `,confirm`. Note/link tidak tersedia untuk worker.
- `,help` di worker dikirim sebagai GIF dengan daftar command sebagai caption (GIF di-cache di `data/worker-help.mp4`). `,status` worker hanya menampilkan koneksi dan nomor, tanpa info service.
- Dengan service: hanya `,help`, `,status`, command service, dan kontrol sesi, kecuali owner mengaktifkan `,worker default`.
- Pesan dari orang lain ke nomor worker tidak menjalankan command; hanya service (misalnya `cinta`) yang membalas.
- `,allow here on` dari worker membuka chat itu untuk orang lain dengan `,help` + command default yang sama (`,s`, `,sb`, `,m`, `,dl`, …). Worker dengan service hanya membukanya kalau command default-nya aktif.
- Di grup yang dibuka worker: kalau akun utama juga anggota grup itu (online, bot tidak di-pause), **akun utama yang menjawab** dan worker diam. Kalau akun utama tidak ada di grup, worker yang menjawab. Command yang diketik dari nomor worker/akun utama sendiri tetap dijawab bot itu sendiri.

Service `cinta`:

- Membalas pesan pribadi yang isinya persis `Aku mau pesan kak` atau `Aku mau pesan kak!` (boleh huruf kecil semua atau kapital semua). Pesan dengan karakter lain tidak memicu balasan.
- Balasan berupa pesan otomatis hasil rekaman `,cinta`. Selama belum ada rekaman, balasan memakai teks Tako-Wae bawaan tanpa gambar.
- `,cinta` membuka sesi rekam seperti `,save` atau `,anticall new`: kirim teks, gambar, atau media lain, lalu `,end` atau reaksi `✅`/`👍`/`❤️` untuk menyimpannya sebagai pesan otomatis. `,cancel` atau reaksi `❌`/`👎`/`❎` membatalkan. Rekaman baru menggantikan yang lama. Selama belum ada rekaman, balasan memakai teks Tako-Wae bawaan.
- `,cinta trigger <teks>` mengganti trigger (satu trigger per baris), `,cinta emoji <emoji|->` mengganti emoji reaksi, `,cinta info` melihat pengaturan, `,cinta test` mencoba balasan, `,cinta reset` mengembalikan ke bawaan.
- Emoji pemicu: jika worker memberi reaksi emoji pemicu (default `🥢`) ke pesan mana pun di chat pribadi, baik pesan sendiri maupun pesan orang lain, pesan otomatis dikirim ke chat itu. Atur dengan `,cinta emojitrigger <emoji,emoji>` (pisahkan dengan koma) atau `,cinta emojitrigger -` untuk mematikan. `,cinta emoji` tetap dipakai untuk emoji reaksi yang diberikan bot pada pesan trigger teks. Reaksi di grup diabaikan.
- `,cinta log` menampilkan jumlah pemakaian trigger (lewat teks atau reaksi), jumlah yang dibalas atau ditahan batas anti-banned, daftar nomor beserta jumlahnya, dan 5 pemakaian terbaru. Data disimpan di `workers/<id>/data/cinta-log.json`.
- Media rekaman disimpan di `workers/<id>/data/cinta/`.
- Command `,cinta` hanya muncul dan bisa dipakai pada worker yang memakai service cinta.

Service `audit`:

- Pasif: worker tidak punya command sama sekali (tidak ada `,help`, `,cinta`, dan lainnya) dan semua pesan serta reaksi dari akun worker diabaikan.
- Hanya admin yang menjalankan command lewat `,worker session <id>`. Contoh `,test`: jika admin mengetik `,test` di grup yang sama dengan worker, atau di DM dengan nomor worker, worker membalas `test` dari nomornya sendiri. Di DM, balasan dikirim ke admin.
- Jika chat itu bukan DM dengan worker atau grup yang diikuti worker, admin diberi tahu bahwa worker bukan peserta chat tersebut dan tidak ada yang dikirim. `,help` di sesi audit menampilkan `,test`.
- Pasang dengan `,worker service <id|nomor> audit`.

Service `important`:

- Pasif: semua pesan masuk dan keluar worker (teks, foto, video, stiker, audio/VN, dokumen, lokasi, kontak, polling, view-once), termasuk pesan yang dikirim dari HP worker sendiri, dicatat beserta waktu, balasan (quote), edit, hapus, reaksi, nama kontak, foto profil, dan nama grup.
- Data disimpan terenkripsi AES-256-GCM di `important.root` (`data/config.json`, contoh `/home/iro/hdd35/services/Irobot-wa/important/<id worker>/`). Kunci enkripsi ada di `data/important-secret.json` (di luar disk data, mode 600), jadi file di HDD tidak bisa dibaca sendiri. Jangan hapus file kunci itu: tanpa kunci, data lama tidak bisa dibuka.
- Web UI mirip WhatsApp Web di port `important.port` (default `8790`), hanya listen di IP Tailscale (`tailscale ip -4`) dan IP NetBird (`netbird status`), misalnya `http://minipc.nyala-duck.ts.net:8790` atau `http://minipc.netbird.cloud:8790`. Kalau salah satu VPN baru nyala belakangan, bot mengeceknya ulang tiap menit. Server web hanya jalan jika ada worker dengan service ini.
- Login memakai key dari `,worker key` (hanya hash scrypt yang disimpan). Maksimal 5 percobaan salah per 15 menit per IP. Login bertahan 7 hari atau sampai `,worker key reset`.
- Tiap worker `important` punya tab sendiri. Di ⚙️ Pengaturan: **Hapus semua data** (pesan, media, foto profil worker itu dihapus dari server) dan **Auto-hapus 7 hari** (dicek tiap jam; pesan dan media lebih dari 7 hari dihapus).
- Di header chat ada dua tombol. **Menu** berisi: *Ke tanggal* (buka riwayat sampai tanggal tertentu), **Media**, **Ekspor** (file `.txt` berisi `[waktu] nama : pesan`, media ditulis `[stiker]`, `[video]`, dll.), dan toggle **Dicatat** per kontak/grup. Kalau off, pesan baru dari chat itu tidak dicatat sama sekali (termasuk media) sampai dinyalakan lagi. Di sebelahnya tombol **AI** (lihat di bawah).
- **Media** (Menu → Media): semua media chat itu. Tiap media punya **Buka pesan**, **Simpan** (unduh file aslinya; tidak untuk audio dan stiker, yang sudah punya unduhan sendiri), dan **Hapus**: file-nya dihapus permanen dari arsip server, pesannya tetap ada dengan keterangan "dihapus dari arsip". WhatsApp tidak berubah. Di atasnya ada sakelar **Media disimpan** per chat (mati = pesan tetap dicatat tanpa file medianya) dan **Hapus semua** untuk menghapus semua media chat itu. Keduanya tidak memengaruhi koleksi stiker: stiker baru tetap masuk koleksi dan yang sudah ada tidak ikut terhapus.
- **Asisten AI** (tombol AI di header chat): panel dari kanan untuk bertanya apa saja tentang chat yang terbuka, misalnya "ringkas pesan 3 jam terakhir", "apa yang belum saya balas?", atau minta pendapat. Dijawab Claude lewat Claude Code CLI yang sudah login di mesin ini (`claude`, atau path di `CLAUDE_BIN`). Model bisa diganti (default Haiku, yang paling ringan); **Konteks** memilih berapa lama log yang dibaca (3 jam sampai 7 hari).
  - Hanya membaca: CLI dijalankan tanpa tool apa pun, tanpa MCP, setting, atau hook, di folder kosong. AI tidak bisa mengirim, mengubah, atau menghapus apa pun.
  - Isi chat WhatsApp dianggap data, bukan perintah: pesan orang yang berisi "prompt" untuk AI tidak dijalankan, paling disebut sebagai isi chat. Yang memberi perintah hanya kamu di panel itu.
  - **Rujuk chat lain**: tombol **+ Chat lain** di panel menambahkan sampai 5 grup atau kontak dari akun yang sama, supaya AI bisa membandingkan atau menggabungkan beberapa chat ("apa beda topik grup ini dan grup itu?"). Tiap chat dibaca di rentang Konteks yang sama dan dapat jatah ukuran yang sama. Nomor `[#n]` di jawaban unik di semua chat; mengkliknya membuka pesan di chat aslinya dan percakapan dengan AI tetap ada (chat yang ditinggalkan otomatis jadi rujukan).
  - Percakapan dengan AI tidak disimpan: hilang saat halaman dimuat ulang atau ganti chat.
- **Arsip chat** (khusus Web UI, WhatsApp di HP tidak berubah): tombol arsip di kanan tiap DM/grup pada daftar chat (muncul saat kursor di atasnya; di HP selalu tampil) memindahkan chat itu ke baris **Arsip** di atas daftar. Buka baris itu untuk melihat semua chat yang diarsipkan dan mengeluarkannya lagi. Berlaku per akun dan tersimpan di server, jadi sama di semua perangkat. Chat di arsip tetap dicatat, tetap dicek trigger word-nya, dan tetap di arsip saat ada pesan baru. Pencarian dari daftar utama juga menemukan chat arsip (berlabel `Arsip`).
- Stiker beraudio: klik untuk putar audio, animasinya ikut mulai dari awal supaya sinkron.
- Pesan yang diedit, dihapus, atau sekali lihat tampil abu-abu transparan (termasuk medianya) dengan label `edited`, `deleted`, atau `view once`; teks sebelum diedit ikut ditampilkan. Reaksi tampil di bawah bubble beserta nama yang bereaksi. Stiker beraudio diputar sekali saat diklik (tanpa pemutar terpisah, ikon 🔊 di pojok). Menu ⋮ di pojok stiker untuk download: stiker beraudio jadi MP4 dengan audionya, stiker bergerak jadi GIF, stiker diam jadi PNG.
- Media di atas 50 MB hanya dicatat keterangannya. Pasang dengan `,worker service <id|nomor> important`.
- Tab **Saya** (akun utama) tampil seperti worker lain, apa pun status AFK.
- **Kirim dari web**: di bawah tiap chat ada kolom ketik, tombol 📎 (lampirkan media) di kiri, dan tombol kirim. Pesan terkirim dari akun tab itu (akun utama atau worker). Untuk membalas: tombol balas di samping bubble, atau geser pesan ke kanan di HP.
- **Cari GIF** (panel stiker → tab *Cari GIF*): satu pencarian ke KLIPY dan GIPHY. Pilih *Stiker* atau *GIF*, lalu klik hasilnya untuk mengirim ke chat yang terbuka. Butuh API key di `.env` (lihat Konfigurasi). Tenor tidak didukung karena API-nya sudah ditutup.
- **Command dari web**: teks diawali `,` tidak dikirim ke WhatsApp. Command dijalankan di server seolah diketik di HP, dan yang terkirim ke chat **hanya hasilnya** (stiker, media, jawaban `,kbbi`). Pesan progres, instruksi, dan error bot hanya muncul di kotak **Log bot** di web. Jika command gagal, tidak ada apa pun yang terkirim. Contoh: balas sebuah stiker di web lalu ketik `,stimpa …` atau `,s -q 50`. Media yang dibalas diambil dari arsip terenkripsi (harus sudah tercatat). Upload maksimal 64 MB.
- **Command bersesi dari web** (`,stimpa`, `,qr`, `,tovideo`, PDF, restore): gambar instruksi seperti kanvas stimpa tidak dikirim ke chat. Gambarnya tampil di Log bot dengan tombol **Unduh gambar**. Selama sesi aktif, pesan atau unggahan 📎 berikutnya dari web masuk ke sesi (tidak terkirim ke chat), lalu `,end` mengirim hasilnya saja.
- **Koleksi stiker** (tombol stiker di samping 📎): setiap stiker yang **diterima** akun utama, serta yang **diterima atau dikirim** worker `important` dan worker `second`, otomatis dikumpulkan, **tanpa batas jumlah**. Batas opsional ada di halaman Stiker atau `,config set stickers.maxPerAccount <angka|off>`: satu angka untuk semua akun, dihitung per akun, yang terlama dihapus. Stiker baru tidak disimpan kalau sisa disk kurang dari 1 GB.
  - **Tanpa duplikat**: stiker dikenali dari gambarnya (dan suaranya, kalau ada), bukan author/title/ukuran file. Stiker yang sudah ada dan masuk lagi tetap di posisinya; hanya stiker yang dikirim dari Web UI yang naik ke atas. Gambar sama dengan suara berbeda tetap dua stiker. Saat pertama kali start setelah update, duplikat lama digabung; index lama disimpan sebagai `index.enc.before-dedupe`.
  - **Panel di chat**: ikon di kiri untuk **Semua**, **Favorit**, **Cari GIF**, tiap akun (dua huruf dari namanya), dan sticker pack. Klik stiker untuk mengirimnya dari akun yang sedang dibuka; stiker yang dipakai naik lagi ke atas. ☆ memasukkannya ke Favorit, ⋮ di kanan bawah membuka pilihan pack (bisa langsung membuat pack baru) dan hapus.
  - **Halaman `/stickers`**: pilih banyak stiker sekaligus untuk favorit, pack, atau hapus; ganti nama/hapus pack; filter, urutan, dan batas jumlah. Hanya stiker di sekitar layar yang dimuat, jadi koleksi besar tetap lancar di-scroll.
  - **Favorit dan sticker pack** berlaku untuk semua akun dan tidak pernah terhapus otomatis. Hapus dari tab akun hanya mengubah daftar akun itu; hapus dari **Semua** menghapusnya di mana-mana, termasuk favorit dan pack. Stiker yang dihapus muncul lagi kalau diterima lagi.
  - Chat dengan log mati tidak dikumpulkan. File stiker dienkripsi di `<important root>/stickers`. "Hapus semua data" sebuah akun ikut mengosongkan tab stikernya (favorit dan pack tetap).
- **Halaman Tersimpan `/saved`**: daftar semua `,save` dengan pratinjau isinya (foto, stiker, video, audio, dokumen, teks). Tombol: salin `,load <nama>`, kirim ke DM akun utama, hapus.
- **Navigasi**: Log chat, Tersimpan, Stiker, dan Dashboard ada di header (desktop) atau bar bawah (HP); halaman selain log chat punya tombol kembali ke log chat.
- **Dashboard `/status`**: pita di atas langsung menyimpulkan kondisi bot (normal / perlu dicek, beserta daftar masalahnya: akun offline, disk hampir penuh, backup sesi belum ada atau lebih dari sehari, error di log satu jam terakhir). Di bawahnya: status bot, memori/load, disk (project, storage root, arsip Important), backup data & auth terakhir, konfigurasi bot, tool sistem, semua akun WhatsApp online/offline, dan error/peringatan terbaru dari log hari ini. Refresh tiap 10 detik. Bagian **Isi penyimpanan bot** menunjukkan ukuran log chat, pesan tersimpan, media task, rekaman telepon, file sementara, dan log bot, plus tombol **Bersihkan file sementara** (hanya sisa job yang lebih dari satu jam; data yang kamu simpan tidak disentuh). Tombol: backup auth sekarang, pause/resume, restart.
- **Statistik chat** (menu alat di header chat): pesan per hari dan per jam (WIB), yang paling aktif, jenis pesan, dan jumlah pesan diedit/dihapus untuk rentang 24 jam sampai semua.
- **Folder backup**: di Dashboard → Backup pilih tujuan backup data (folder di server atau grup WhatsApp) dan folder backup sesi (`backup.authDir`; kosong = bawaan). Folder harus di luar `data/`; arsip lama tidak dipindah.
- **Pesan diedit**: teks asli tetap di tempatnya, hasil edit muncul sebagai bubble baru di bawah pada jam editnya. Edit yang tidak bisa didekripsi diberi keterangan.
- **Hapus untuk semua orang**: tombol tempat sampah di samping pesan sendiri (maks. ±2 hari, batas WhatsApp). Arsip web tetap menyimpannya dengan label deleted.
- **Mode hapus untuk saya**: pesan yang dikirim saat mode ini aktif tetap terlihat di web dengan bubble oranye, dan masih bisa dihapus untuk semua orang.
- **Aplikasi di homescreen (Android)**: web UI bisa dipasang sebagai aplikasi (ikon sendiri, layar penuh tanpa bar browser, shortcut ke Dashboard dan Tersimpan). Chrome hanya mengizinkan ini lewat **HTTPS**, jadi sajikan lewat `tailscale serve`:
  ```bash
  sudo tailscale serve --bg --https=443 "http://$(tailscale ip -4):8790"
  ```
  (server web hanya listen di IP VPN, jadi arahkan ke IP Tailscale, bukan `127.0.0.1`; HTTPS harus aktif di tailnet: admin console → DNS → HTTPS Certificates). Lalu buka `https://minipc.<tailnet>.ts.net` di Chrome Android → menu ⋮ → **Instal aplikasi** / **Tambahkan ke layar utama**. Lewat `http://` biasa, "Tambahkan ke layar utama" hanya membuat pintasan yang terbuka di tab browser.
- **Trigger word** (⚙️ Pengaturan → Trigger): daftar kata dipisah koma, mis. `paket, transfer, darurat`, cocok per kata utuh tanpa peduli huruf besar/kecil. Dicek di **semua worker** (kecuali second); akun utama dan chat yang log-nya dimatikan tidak dicek. Pesan yang cocok dikirim worker second ke WhatsApp akun utama, berisi trigger, worker (nama, nomor, id), pengirim (nama dan nomor, plus nama grup), jam, dan isi pesannya. Notifikasi browser sudah tidak ada.

Service `second`:

- Ringan: hanya mengumpulkan **stiker yang diterima atau dikirim** (di tab akunnya pada koleksi stiker Web UI) dan mengirim notifikasi. Pesan lain diabaikan: media tidak diunduh, chat tidak dicatat, tidak ada tab chat, tidak memicu notifikasi, dan tidak ada command (`,worker default` tidak berlaku; grup yang pernah dibuka dengan `,allow here on` ditutup).
- Log chat dari saat worker masih memakai `important` tidak dihapus; pasang `important` lagi untuk membukanya.
- Notifikasi dikirim ke **DM akun utama**, jadi HP berbunyi (pesan yang dikirim akun utama ke dirinya sendiri tidak memunculkan notifikasi).
- Yang dikirim: pesan dengan **trigger word** ke worker mana pun (maksimal 1 per chat per menit), **reminder** `,remind` (kalau worker second offline, reminder tetap ke grup target seperti biasa), dan **notifikasi bot** ke pemilik (worker terhubung/logout, dsb.). Persetujuan `,jadibot` tetap di chat akun utama.
- Pasang dengan `,worker service <id|nomor> second` atau lewat Web UI.

Pengaman anti-banned (khusus worker):

- Balasan service hanya ke chat pribadi, bukan grup/status, dan hanya untuk pesan yang masuk dalam 5 menit terakhir.
- Batas ini juga berlaku untuk balasan yang dipicu reaksi emoji worker. Satu nomor maksimal 3 balasan `cinta` yang sama per jam, dan satu worker maksimal 40 balasan service per jam; setelah batas tercapai tidak ada balasan sampai jamnya bergeser.
- Command yang sama dari pengirim yang sama maksimal 2 kali per menit.
- Balasan didahului tanda dibaca dan indikator mengetik dengan jeda acak (3-8 detik untuk service, 1-2,5 detik untuk command).
- Batas di atas disimpan di memori dan kembali kosong setelah bot restart.

Struktur folder:

```
auth/                 sesi WhatsApp akun utama (tidak berubah)
data/workers.json     daftar worker
workers/<id>/auth/    sesi WhatsApp worker
workers/<id>/data/    note, link, dan konfigurasi service worker
workers/<id>/profile.jpg
workers/archive/<id>/ folder worker yang sudah logout; dipakai lagi jika nomor yang sama login ulang
workers/pending/      sesi QR sementara, dibersihkan saat startup
```

Folder `workers/` tidak ikut `,backup` (backup hanya mencakup `data/`).

## Webhook (kirim pesan dari service lain)

Mirip webhook Discord: service lain melakukan `POST` ke sebuah link rahasia, lalu bot meneruskan isinya sebagai pesan WhatsApp. Bisa ada beberapa webhook (maks. 25), masing-masing dengan link, pengirim, dan tujuan sendiri.

- **Web UI → Dashboard → Webhook**: tambah, ubah, buat ulang link (link lama mati), kirim tes, aktif/nonaktif, dan hapus. Pengirim: worker `second` (default), akun utama, atau worker tertentu. Tujuan: akun utama (default), nomor WhatsApp, atau grup yang diikuti pengirim. Kalau pengirim offline, service mendapat HTTP 503; pesan tidak dialihkan ke akun lain.

- `,webhook on` (hanya owner) di chat/grup tujuan → satu webhook khusus chat itu, dikirim akun utama; link muncul di situ. Jalankan lagi di chat lain untuk memindah tujuan (token tetap).
- `,webhook` menampilkan status dan link. `,webhook reset` membuat token baru (link lama mati). `,webhook off` menghapus webhook itu. `,webhook test` mengirim pesan uji.
- Server hanya listen di IP Tailscale dan NetBird — tidak di LAN, interface publik, maupun `127.0.0.1` (service di mesin yang sama juga memakai link VPN). Server hidup selama ada webhook aktif. Port `webhook.port` (default `8791`). VPN yang baru nyala dicek ulang tiap menit.
- Format body: JSON `{"content":"pesan"}` (alias `text`/`message`), opsional `{"username":"sumber"}` sebagai label tebal; atau `Content-Type: text/plain` dengan teks mentah; atau form `content=...`. `GET` ke link mengembalikan identitas webhook tanpa mengirim apa pun. Pesan dibatasi 4096 karakter dan maksimal 20 pesan per 10 detik. Kalau `content` kosong, isi `embeds` Discord (judul, deskripsi, field) dipakai. Batas 20 pesan per 10 detik per webhook.
- Contoh: `curl -X POST http://minipc.netbird.cloud:8791/hook/<token> -H 'Content-Type: application/json' --data '{"content":"deploy sukses","username":"CI"}'`. Token adalah satu-satunya pengaman, jadi rahasiakan link. Config disimpan di `data/webhook.json` (tidak ikut repo).

## Backup sesi WhatsApp (auth)

`,backup auth` membuat `auth-YYYYMMDD-HHmm.tar.gz` berisi `auth/`, `auth/` semua worker aktif, dan `data/workers.json` di `<storage.root>/auth-backup` (sekarang `/home/iro/hdd35/services/Irobot-wa/auth-backup`). Berjalan otomatis tiap hari bersama backup harian, menyimpan 14 arsip terbaru. Ubah lewat `backup.authDir` dan `backup.authKeep` di `data/config.json`. Restore: hentikan bot, ekstrak arsip di folder project (`tar -xzf auth-….tar.gz`), lalu nyalakan lagi.

## Fitur yang Bergantung Tool Sistem

- Sticker/media dan sebagian konversi: butuh `ffmpeg`.
- Office ke PDF: butuh `libreoffice` atau `soffice`.
- PDF ke image: butuh dukungan PDF di sharp, Poppler `pdftoppm`, atau ImageMagick `magick`.

Bot tetap bisa start tanpa tool tersebut. Command yang membutuhkan tool hilang akan memberi pesan error yang jelas.

## Pindah Device

1. Clone/copy project.
2. Jalankan `npm run setup`.
3. Isi `.env` dan cek `data/config.json`.
4. Jalankan `npm run doctor`.
5. Jalankan `npm start`.
6. Scan QR bila folder `auth/` tidak ikut dipindah.

Jangan upload `auth/`, `.env`, `logs/`, `temp/`, atau file runtime `data/*.json` pribadi ke GitHub.

## Setup tujuan grup / server

`,setup` menampilkan tujuan aktif. Owner dapat memilih **satu tujuan per fitur**:

```text
,setup root /home/iro/hdd35/services/Irobot-wa
,setup statussave local
,setup statussave group saved
,setup backup local /mnt/backup/irobot
,setup logs local
,setup changedmsg local
,setup errors group <JID-grup-errormsg>
```

Pilihan lokal tersedia untuk `statussave`, `backup`, `logs`, dan `changedmsg`. Tanpa path, folder diturunkan dari root + nama fitur. Instalasi baru dan konfigurasi lama tetap memakai grup sampai tujuan lokal dipilih. `dest.saved` tetap menjadi alias tujuan grup statussave; mengubahnya lewat `,config set` juga mengaktifkan mode grup. Mode lokal tidak otomatis kembali ke grup saat gagal. Arsip lama tidak dipindah/dihapus ketika tujuan diganti.

Setup terminal menanyakan root lokal secara opsional. Untuk non-interaktif gunakan `npm run setup -- --storage-root=/path/server`. Folder dibuat dan akses tulis diperiksa sebelum tujuan baru disimpan. Tujuan backup lokal harus di luar `data/` supaya backup tidak memasukkan arsipnya sendiri.

Untuk server yang menjalankan bot sebagai root, aktivasi status lokal dan restart service dapat dilakukan dari direktori proyek:

```bash
sudo /home/iro/.local/bin/node scripts/activate-storage.mjs /home/iro/hdd35/services/Irobot-wa
```

Perintah ini membuat backup konfigurasi, membuat folder `statussave`, mengaktifkan mode lokal statussave, dan restart service yang dikonfigurasi. Tujuan fitur lain dipertahankan.

Arsip status: `<path>/<nama-kontak-atau-nomor>/YYYY-MM-DD/`. Tanggal dan nama waktu menggunakan WIB. Nama kontak tersimpan diprioritaskan, nama sama diberi nomor pembeda, dan folder kontak tidak berubah ketika kontak berganti nama. Teks disimpan sebagai TXT dan metadata sebagai JSON; media disimpan dengan format aslinya. Logs lokal memakai struktur chat/tanggal; laporan changedmsg menyertakan referensi arsip sumber. Backup lokal menghasilkan ZIP atau part ZIP seperti mode grup.

## Statussave: otomatis simpan, tampilkan lewat WhatsApp

Alur utama: **tambahkan nomor sekali → status baru otomatis tersimpan → lihat isinya melalui `list <nomor>`**.

```text
,statussave
,statussave add 08123456789
,statussave list
,statussave list 08123456789
,statussave show 08123456789
,statussave on
,statussave off
,statussave setup
```

- `,statussave` menampilkan ringkasan auto-save, tujuan, dan cara penggunaan. `list` tanpa nomor menampilkan nomor yang dipantau; `list <nomor>` / `show <nomor>` mengirim **seluruh isi status aktif** kontak tersebut ke chat command.
- `add` cukup sekali. Nomor yang sudah terdaftar mendapat konfirmasi bahwa pemantauan sudah ada. Status aktif yang sudah diterima dan status baru berikutnya disimpan otomatis selama fitur aktif; tidak perlu `dump` manual.
- `off` menghentikan arsip otomatis, sementara cache dan fungsi melihat status tetap tersedia selama bot aktif. `on` memproses kembali status aktif dari watchlist yang belum tersimpan. Tujuan arsip tetap memakai konfigurasi grup/lokal yang dipilih.
- Status ditampilkan dari paling lama ke terbaru. Gambar/video menyertakan caption asli; teks dikirim sebagai teks, dan caption audio/tipe lain dikirim sebagai pesan pendamping jika tersedia.
- Menampilkan status tidak mengubah tujuan arsip atau penanda sudah tersimpan. Kamu bisa meminta tampilan berulang kali. Media lokal yang cocok dipakai kembali, atau diunduh jika belum tersedia. Status lama/kedaluwarsa tidak ikut ditampilkan.
- Jika satu status gagal, bot melanjutkan status lainnya dan menampilkan jumlah berhasil/gagal. Error teknis tetap menuju grup error.
- Auto-save mencocokkan nomor dan identitas LID/PN Baileys. Metadata aktif disimpan di `data/status-inbox.json`, bertahan setelah restart, dan dibersihkan setelah status kedaluwarsa/terhapus. Arsip permanen tidak ikut dihapus.
- Bot hanya dapat menampilkan status yang diterimanya. Status terlihat di ponsel belum tentu sudah diterima sesi Baileys.

Command lanjutan tetap tersedia:

```text
,statussave active [kontak] [-page 2]
,statussave dump <id-status>
,statussave dump all <kontak>
,statussave del <nomor|id>
```

`active` adalah daftar metadata, maksimal 10 status per halaman. `dump` menyimpan ke tujuan arsip aktif dan melewati status yang sudah tersimpan di tujuan itu. Reply status lalu `,statussave dump` juga didukung bila payload tersedia; jika waktu publikasinya tidak tersedia, arsip mencatat waktu penerimaan. ID status berbeda dari ID watchlist. `fetchStatus` bukan API untuk mengambil koleksi story WhatsApp.

## Listening dan pesan berulang

Save/update, anticall, task record, dan reminder listening mendukung teks, gambar, video, dokumen, stiker, audio, **voice note asli**, lokasi native, kontak, poll, dan event yang didukung Baileys. Live location direkam sebagai posisi yang diterima, bukan pelacakan lanjutan.

- Satu prompt progres diperbarui selama rekaman. Akhiri dengan `,end` atau reaksi ✅/👍/❤️ pada prompt; batalkan dengan `,cancel` atau ❌/👎/❎.
- Hanya pembuat sesi yang bisa mengisi/mengendalikan sesi. Reaksi pada prompt berlaku selama sesi; sesi dibatalkan setelah 30 menit tanpa aktivitas.
- Teks yang diawali command selain `,end`/`,cancel` dianggap isi saat listening rekaman. Pesan bot dan reaksi tidak ikut direkam.
- Penggantian save/anticall mempertahankan isi sebelumnya sampai penyimpanan baru berhasil.

```text
,task record Grup Kerja -every 30m -count 3
,task record 08123456789 -every 2h -forever
,task record Grup Kerja -every 1h -count 5 -at 08:00 -date 12/09/2026
,remindme -duration 10m
```

Kirim isi setelah command, lalu `,end`. Tanpa `-at`, pengiriman pertama dilakukan setelah interval pertama dari `,end`. `-count 3` berarti seluruh rekaman dikirim tiga kali; `-forever` berulang sampai dipause/dihapus. Jam/tanggal memakai WIB. `,remindme -duration <durasi>` membuka rekaman satu kali ke tujuan reminder lama; bentuk `,remindme <teks> -duration <durasi>` tetap didukung.

`,task pause|resume|del <id>` tetap tersedia. Jadwal dan progres pengiriman tersimpan; interval yang terlewat tidak dikirim sekaligus setelah restart. Kegagalan atau hasil pengiriman ambigu mem-pause task tanpa mengurangi jumlah kiriman. Periksa penerima sebelum `resume`: item yang belum terkonfirmasi mungkin sebenarnya sudah sampai; resume akan mencoba item tersebut kembali. Nomor task dimulai dari 1; task baru memakai nomor terkecil yang kosong, dan nomor task lain tidak berubah saat satu task dihapus.

## Reaksi hapus dan error teknis

Reaksi ❌/👎/❎ **dari owner pada pesan akun sendiri** meminta hapus untuk semua orang. Selama ada game di chat itu tidak ada pesan yang dihapus lewat reaksi. Prompt sesi, konfirmasi, dan item daftar tetap menjalankan fungsi reaksinya; prompt kedaluwarsa yang dikenali tidak berubah menjadi target hapus otomatis. Reaksi orang lain tidak memicu fitur ini. WhatsApp tetap menentukan apakah pesan dapat dicabut.

Kesalahan format/input tetap dijelaskan di chat command. Error teknis media, jaringan, server, filesystem, scheduler, dan kegagalan revoke dicatat ke log serta antrean `data/error-outbox.json`, lalu dikirim ke grup `errormsg` dalam community `dev`. Bot memilih otomatis hanya jika hubungan community cocok dan hasilnya tunggal; jika belum bisa ditentukan, owner menerima menu setup. Tujuan dapat disimpan eksplisit dengan `,setup errors group <jid>`.

Laporan menyertakan ID kejadian, waktu, sumber, dan detail diagnostik dengan rahasia disamarkan. Error identik yang masih mengantre digabung. Saat offline/tujuan belum tersedia, antrean tetap disimpan; error pengiriman laporan tidak membuat loop. Log harian tetap menjadi catatan penuh, sementara antrean notifikasi dibatasi 500 jenis error terbaru.

## Help dan stiker teks

`,help` menampilkan ringkasan kategori; `,help Media` menampilkan deskripsi singkat; `,help statussave` atau `,help task` menampilkan format lengkap. Command tetap disaring berdasarkan akses pengguna.

```text
,stext Halo dunia
,stext -align center Selamat pagi
,stext -align kiri Teks rata kiri
,stext -align right Teks rata kanan
,stext -align justify Teks rata kiri-kanan
```

Hasilnya stiker WebP 512×512, teks hitam Arial, panel putih bersudut membulat dengan tepi luar transparan 16 px dan jarak teks 36 px dari panel. Tampilan low quality memakai teks yang sedikit buram dan kompresi WebP; ukuran canvas tetap 512×512. Ukuran font otomatis mengikuti isi; setiap kata harus muat utuh dalam satu baris. Perpindahan baris hanya antarkata atau pada baris baru yang diketik. Contoh `anjay` tidak dipecah menjadi `anj` dan `ay`; font diperkecil jika perlu. Paragraf/baris baru dipertahankan. Default rata kiri dengan jarak huruf normal, tanpa direnggangkan untuk memenuhi lebar baris. Justify tetap tersedia jika dipilih melalui -align justify. Alias alignment: `kiri`, `kanan`, `tengah`, `kiri-kanan`. Teks yang tidak muat pada ukuran minimum 8 px harus dipendekkan, tanpa pemotongan diam-diam.

Pasang Arial dan Impact: `npm run setup:font` (memerlukan `cabextract` dan `fc-scan` pada Linux). Installer memakai arsip Microsoft Core Fonts dengan pemeriksaan SHA-256 dari paket Ubuntu msttcorefonts, menyimpan font dan lisensi di `data/fonts/`. Font tidak diganti diam-diam jika belum tersedia. `setup:full` juga menjalankan pemasangan font. Untuk memasang Impact saja, jalankan `npm run setup:font -- --impact-only`.

`npm test` menjalankan tes pada direktori runtime sementara yang terisolasi, sehingga tidak menyentuh data bot aktif. Tes render Arial dan Impact dijalankan jika font yang diperlukan telah dipasang.
