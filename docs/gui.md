# Omnix App (GUI) — kontrak internal

Satu binary `omnix`: tanpa argumen membuka jendela app; subcommand tetap jalan di terminal.
Shell GUI = satu WebView UI (aset embedded, protokol `omnix://`) + N WebView konten untuk browser
+ terminal asli lewat PTY.

## Folder sidebar dari CLI

`omnix folder` memakai registri yang sama dengan sidebar; GUI tidak perlu berjalan.
Secara lokal (`--environment local`, default), registri ada di
`$OMNIX_HOME/.omnix/projects.json`, atau `.omnix/projects.json` di direktori kerja
bila `OMNIX_HOME` tidak diset. Jalankan GUI dan CLI dengan `OMNIX_HOME` absolut
yang sama agar hasilnya konsisten saat direktori kerja berubah.

Contoh (direktori dan checkout Git sudah ada):

```sh
export OMNIX_HOME="$HOME/omnix-state"
omnix folder add "$HOME/Proyek/Tim"
omnix folder list --environment local --json
omnix folder show 'name:Tim'
# Salin selector folder:<id> dari keluaran add/list; ID tidak berubah saat rename.
FOLDER='folder:<id>'
omnix folder rename "$FOLDER" 'Tim Aplikasi'
omnix folder attach "$FOLDER" "$HOME/src/aplikasi"
omnix folder show "$FOLDER" --json
omnix folder detach "$FOLDER" "$HOME/src/aplikasi"
omnix folder remove "$FOLDER"
```

`add` mendaftarkan direktori sebagai **folder**, termasuk bila direktori itu
berisi repositori Git. Jika path sudah terdaftar sebagai proyek Git biasa,
`add` tidak mengubah jenisnya secara diam-diam. `list` hanya menampilkan folder.
Selector bisa berupa `folder:<id>`, `name:<nama>`, `path:<path-absolut>`, atau
path absolut. Nama yang ambigu ditolak; gunakan ID dari `list`. `--json` pada
`list` menghasilkan array; `show`, `add`, `rename`, `attach`, dan `detach`
menghasilkan satu objek folder dengan `selector`, `name`, `path`, dan `worktrees`.
Gunakan path checkout dari `show` untuk `detach`. Satu checkout hanya dapat
terpasang pada satu folder. `rename`, `detach`, dan `remove` mengubah metadata
sidebar, bukan nama atau isi direktori di disk.

**Host SSH:** `omnix folder list --environment ssh:build --json` menjalankan
perintah pada host `build` dari konfigurasi SSH. Siapkan akses SSH tanpa prompt
(termasuk host key yang sudah dipercaya) dan pastikan `omnix` yang mendukung
perintah ini tersedia di `PATH` untuk sesi SSH noninteraktif pada host tujuan.
Atur `OMNIX_HOME` yang konsisten **di host tujuan** untuk CLI dan GUI di sana;
nilai dari komputer lokal tidak diteruskan. Gunakan `--environment ssh:build`
pada **setiap** perintah untuk host tersebut. Selector, path folder, dan path
checkout semuanya milik host tujuan. Tidak ada attachment lintas host,
sinkronisasi sidebar, atau protokol pairing Orca; kegagalan SSH tidak beralih
ke registri lokal.

## Aturan keamanan (tidak boleh dilanggar)

1. WebView konten (halaman web apa pun) **tidak** diberi IPC handler. Hanya WebView UI yang punya.
2. Hanya `http:` dan `https:` boleh dimuat di WebView konten (`with_navigation_handler`).
3. Nama file yang dilayani protokol `omnix://` berasal dari daftar tetap, bukan path dari request.
4. Tidak ada `eval` teks halaman, tidak ada shell string: argumen selalu array.
5. Session id divalidasi `agent::resume_args` sebelum dipakai.

## Aset UI

Disajikan `omnix://localhost/<path>` dari `include_str!`. Daftar tetap:

| Path | Isi |
| --- | --- |
| `/` | `app/index.html` |
| `/style.css` | `app/style.css` |
| `/app.js` | `app/app.js` |
| `/vendor/xterm.js` | `@xterm/xterm` 5.5.0 UMD |
| `/vendor/xterm.css` | `@xterm/xterm` 5.5.0 CSS |
| `/vendor/addon-fit.js` | `@xterm/addon-fit` 0.10.0 UMD |
| `/tutorial.html` | `tutorial/index.html` |

Vendor diambil dari `https://cdn.jsdelivr.net/npm/@xterm/xterm@5.5.0/lib/xterm.js`,
`.../css/xterm.css`, `https://cdn.jsdelivr.net/npm/@xterm/addon-fit@0.10.0/lib/addon-fit.js`.
Global UMD: `Terminal` dan `FitAddon.FitAddon`.

## Transport

UI → Rust: `window.ipc.postMessage(JSON.stringify(req))`.

```json
{"id":1,"cmd":"historySearch","args":{"query":"blank restore"}}
```

Rust → UI, dua bentuk:

```js
window.__omnix.reply(1, true, "{\"hits\":[]}")     // ok / error
window.__omnix.emit("ptyData", "{\"paneKey\":\"p1\"}")
```

`reply` id cocok dengan request. `emit` untuk event tanpa id. Payload selalu string JSON
(UI melakukan `JSON.parse`).

Error: `{"code":"...","message":"..."}` dengan code salah satu
`bad_request`, `invalid_arg`, `not_found`, `blocked_scheme`, `engine_unavailable`, `internal`.

## Command

| cmd | args | result |
| --- | --- | --- |
| `appInfo` | `{}` | `{version,root,engine:{lightpanda:bool,version:string\|null}}` |
| `status` | `{}` | `{sessions,messages,dbBytes,workspaces:[{path,branch,sleeping,sessions:[session]}]}` |
| `historyIndex` | `{dir?,agent?}` | `{files,messages,skippedLines,db}` |
| `historyScan` | `{}` | `{files,messages,skipped,unchanged,agents:[{agent,sessions,messages}],roots:[{agent,path}],db}` |
| `historyProjects` | `{limit?}` | `{root,projects:[{path,name,sessions,messages,updatedAt,agents}]}` |
| `historySessions` | `{scope:"workspace"\|"project"\|"all",agent?,query?,limit?}` | `{scope,root,sessions:[sessionRow]}` |
| `historyDeleteSession` | `{rowId}` | `{removed}` |
| `handoffAgent` | `{agent,sourceAgent,sessionId,rowId?,context?,cwd?}` | `{agent,cwd,brief,messages,prompt}` |
| `historySearch` | `{query,agent?,conversation?,newest?,limit?}` | `{hits:[hit]}` |
| `ptySpawn` | `{paneKey,cwd?,shell?,agent?,sessionId?,command?,label?}` | `{paneKey,pid}` |
| `ptyWrite` | `{paneKey,data}` | `{ok}` |
| `ptyResize` | `{paneKey,cols,rows}` | `{ok}` |
| `ptyKill` | `{paneKey}` | `{ok}` |
| `memory` | `{}` | `{available,pid,app:{rss,processes},ai:{rss,processes},other:{rss,processes},budget:{limitBytes,over},panes:[{key,label,cwd,pid,rss,processes,top:[name]}]}` |
| `browserOpen` | `{url,rect:{x,y,width,height},visible?}` | `{url}` |
| `browserBounds` | `{rect,visible}` | `{ok}` |
| `browserClose` | `{}` | `{ok}` |
| `browserStop` | `{}` | `{ok}` |
| `browserFetch` | `{url,dump?}` | `{text}` |
| `windowMinimize` | `{}` | `{ok}` |
| `windowMaximize` | `{}` | `{maximized}` |
| `windowClose` | `{}` | `{ok}` |
| `windowDrag` | `{}` | `{ok}` |
| `windowResize` | `{dir:"n"\|"s"\|"e"\|"w"\|"ne"\|"nw"\|"se"\|"sw"}` | `{ok}` |
| `updateCheck` | `{}` | `{available,current,version?}` |
| `updateInstall` | `{}` | `{ok,quit,message}` |

`hit` = `{agent,sessionId,title,cwd,updatedAt,score,snippet,resumeCommand}`.
`sessionRow` = `{rowId,agent,sessionId,title,cwd,updatedAt,messageCount,resumeCommand,preview}`.
`historyScan` indexes the transcripts already on disk: `~/.codex/sessions/**/*.jsonl`
(`CODEX_HOME`), `~/.claude/projects/**/*.jsonl` without `subagents/`
(`CLAUDE_CONFIG_DIR`), OMP `~/.omp/agent/sessions/<project>/*.jsonl` (`PI_CODING_AGENT_DIR` and configured OMP profiles), and the read-only OpenCode database `~/.local/share/opencode/opencode.db` (`XDG_DATA_HOME`). OMP sessions use the project path from their session header; nested worker logs are excluded. Unchanged transcripts are skipped on rescan.
Rescan tidak menghapus impor manual yang berada di luar sumber yang dipindai.
`session` = `{paneKey,agent,sessionId,cwd,resumeCommand,savedAt}`.

`memory.app` adalah seluruh process tree Omnix; `memory.ai` menjumlahkan tree
setiap pane PTY (agent + child process), `memory.other` adalah sisa app shell
dan WebKit. Ketiganya memakai satu snapshot `/proc` (Linux), `ps` (macOS), atau
CIM (Windows) supaya tidak ada proses yang dihitung dua kali.
`budget.limitBytes` berasal dari `OMNIX_AI_RAM_MB`, atau seperempat RAM sistem
bila variabel itu kosong; `budget.over` true saat `ai.rss` melewati batas. UI
memakai flag itu untuk mewarnai chip dan memberi satu toast per pelanggaran,
bukan untuk menghentikan proses.
`browserStop` menghentikan daemon Lightpanda bersama dari `.omnix/browser.json`
dan menghapus state-nya. `browserClose` hanya menutup WebView konten.
`browserFetch` tidak menahan jendela saat jaringan lambat. Pengambilan teks
berhenti setelah 12 detik atau saat keluaran melampaui 2 MiB.
`windowMinimize`/`windowMaximize` bekerja pada jendela native; `windowClose`
menjalankan shutdown yang sama dengan tombol close OS (PTY dimatikan).
Linux/Windows memakai topbar Omnix sebagai title bar. Tarik area kosong untuk
memindahkan jendela, klik dua kali untuk memperbesar atau memulihkan, dan tarik
tepi jendela untuk mengubah ukurannya. Tab dan tombol tetap bisa diklik.
Jika tab tidak muat, gulir roda mouse di baris tab untuk menjangkau tab lain.
macOS tetap memakai traffic lights native dan menyembunyikan tombol custom.
`updateCheck` dan `updateInstall` berjalan di thread latar supaya jaringan
tidak membekukan event loop; balasan tetap lewat `Msg::Reply`. `quit: true`
berarti UI harus menutup jendela setelah balasan (Windows dan Linux).
`rect` dalam piksel logis relatif jendela, `x/y` sudut kiri atas.

## Event

| event | payload |
| --- | --- |
| `ptyData` | `{paneKey,dataBase64}` |
| `ptyExit` | `{paneKey,code}` |
| `browserNav` | `{url,title}` |
| `toast` | `{level,message}` |

`ptyData` base64 agar byte non-UTF8 selamat. UI: `atob` → `Uint8Array` → `term.write`.

## Tata letak

UI melaporkan rect area konten setiap `resize`/tab berubah:
`{"cmd":"browserBounds","args":{"visible":true,"rect":{...}}}`.
WebView konten hanya dibuat saat tab browser aktif; ditutup saat tab lain aktif.
