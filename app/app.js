/* Omnix app UI. Vanilla JS, no frameworks, no CDN. */
(function () {
  'use strict';

  var RPC_TIMEOUT_MS = 20000;
  var SCAN_TIMEOUT_MS = 180000;
  var HISTORY_LIMIT = 50;
  var SEARCH_DEBOUNCE_MS = 200;
  var SUPPORT_URL = 'https://tako.id/Zwart04/gift';
  var REPO_URL = 'https://github.com/Zwart04/omnix';

  /* Terminal palettes copied from each OS's shipped default profile so the
     workbench and the shell feel like the same terminal. */
  var PALETTES = {
    windows: {
      dark: {
        background: '#0c0c0c', foreground: '#cccccc', cursor: '#ffffff', cursorAccent: '#0c0c0c',
        selectionBackground: 'rgba(255,255,255,.25)',
        black: '#0c0c0c', red: '#c50f1f', green: '#13a10e', yellow: '#c19c00',
        blue: '#0037da', magenta: '#881798', cyan: '#3a96dd', white: '#cccccc',
        brightBlack: '#767676', brightRed: '#e74856', brightGreen: '#16c60c',
        brightYellow: '#f9f1a5', brightBlue: '#3b78ff', brightMagenta: '#b4009e',
        brightCyan: '#61d6d6', brightWhite: '#f2f2f2'
      },
      light: {
        background: '#ffffff', foreground: '#0c0c0c', cursor: '#0c0c0c', cursorAccent: '#ffffff',
        selectionBackground: 'rgba(0,55,218,.22)',
        black: '#0c0c0c', red: '#c50f1f', green: '#107c10', yellow: '#8a6d00',
        blue: '#0037da', magenta: '#881798', cyan: '#0f7b8a', white: '#767676',
        brightBlack: '#767676', brightRed: '#e74856', brightGreen: '#16c60c',
        brightYellow: '#c19c00', brightBlue: '#3b78ff', brightMagenta: '#b4009e',
        brightCyan: '#3a96dd', brightWhite: '#0c0c0c'
      }
    },
    macos: {
      dark: {
        background: '#000000', foreground: '#f2f2f2', cursor: '#52f2ff', cursorAccent: '#000000',
        selectionBackground: 'rgba(255,255,255,.28)',
        black: '#000000', red: '#c23621', green: '#25bc24', yellow: '#adad27',
        blue: '#492ee1', magenta: '#d338d3', cyan: '#33bbc8', white: '#cbcccd',
        brightBlack: '#818383', brightRed: '#fc391f', brightGreen: '#31e722',
        brightYellow: '#eaec23', brightBlue: '#5833ff', brightMagenta: '#f935f8',
        brightCyan: '#14f0f0', brightWhite: '#e9ebeb'
      },
      light: {
        background: '#ffffff', foreground: '#000000', cursor: '#000000', cursorAccent: '#ffffff',
        selectionBackground: 'rgba(0,0,0,.18)',
        black: '#000000', red: '#c23621', green: '#1c8f1b', yellow: '#8a8a1f',
        blue: '#3b25b3', magenta: '#a82aa8', cyan: '#1f8a94', white: '#818383',
        brightBlack: '#818383', brightRed: '#c23621', brightGreen: '#25bc24',
        brightYellow: '#adad27', brightBlue: '#492ee1', brightMagenta: '#d338d3',
        brightCyan: '#33bbc8', brightWhite: '#000000'
      }
    },
    linux: {
      dark: {
        background: '#0a0a0a', foreground: '#d6d6d6', cursor: '#e8e8e8', cursorAccent: '#0a0a0a',
        selectionBackground: 'rgba(255,255,255,.16)',
        black: '#1f1f1f', red: '#f47067', green: '#7ee787', yellow: '#e3b341',
        blue: '#6cb6ff', magenta: '#dcbdfb', cyan: '#56d4dd', white: '#c9d1d9',
        brightBlack: '#6e7681', brightRed: '#ff938a', brightGreen: '#aff5b4',
        brightYellow: '#f2cc60', brightBlue: '#96d0ff', brightMagenta: '#f0c6ff',
        brightCyan: '#9be9ef', brightWhite: '#f0f6fc'
      },
      light: {
        background: '#ffffff', foreground: '#24292f', cursor: '#24292f', cursorAccent: '#ffffff',
        selectionBackground: 'rgba(31,111,235,.22)',
        black: '#24292f', red: '#cf222e', green: '#1a7f37', yellow: '#9a6700',
        blue: '#0969da', magenta: '#8250df', cyan: '#1b7c83', white: '#6e7781',
        brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#2da44e',
        brightYellow: '#bf8700', brightBlue: '#218bff', brightMagenta: '#a475f9',
        brightCyan: '#3192aa', brightWhite: '#24292f'
      }
    }
  };

  /* Monospace stack per OS, then Orca's fallback chain: the terminal font each
     platform ships first, then fonts that cover Nerd Font glyphs. */
  var TERM_FONTS = {
    windows: '"Cascadia Mono", Consolas, "DejaVu Sans Mono", "Liberation Mono", "Symbols Nerd Font Mono", "MesloLGS Nerd Font", "JetBrainsMono Nerd Font", "Hack Nerd Font", monospace',
    macos: '"SF Mono", Menlo, Monaco, "Cascadia Mono", Consolas, "DejaVu Sans Mono", "Liberation Mono", "Symbols Nerd Font Mono", "MesloLGS Nerd Font", "JetBrainsMono Nerd Font", "Hack Nerd Font", monospace',
    linux: '"DejaVu Sans Mono", "Liberation Mono", "Noto Sans Mono", "Symbols Nerd Font Mono", "MesloLGS Nerd Font", "JetBrainsMono Nerd Font", "Hack Nerd Font", monospace'
  };

  var PLATFORM = 'linux';
  var TRACE_UI = false;

  function traceLine(obj) {
    if (!TRACE_UI) return;
    try {
      obj.ts = Date.now();
      call('uiTrace', { line: JSON.stringify(obj) }, { quiet: true });
    } catch (err) { /* tracing must never break input */ }
  }

  function termFont() {
    return TERM_FONTS[PLATFORM] || TERM_FONTS.linux;
  }

  function darkScheme() {
    if (!window.matchMedia) return true;
    return !window.matchMedia('(prefers-color-scheme: light)').matches;
  }

  function termTheme() {
    var set = PALETTES[PLATFORM] || PALETTES.linux;
    return darkScheme() ? set.dark : set.light;
  }

  function refreshTermThemes() {
    var theme = termTheme();
    var fontFamily = termFont();
    for (var i = 0; i < tabs.length; i++) {
      var term = tabs[i].term;
      if (!term || !term.options) continue;
      term.options.theme = theme;
      term.options.fontFamily = fontFamily;
    }
  }

  /* Adopt the host OS: platform fonts, terminal palette, chrome accent. */
  function applyPlatform(platform) {
    var name = String(platform || '').toLowerCase();
    if (name !== 'windows' && name !== 'macos' && name !== 'linux') name = 'linux';
    var root = document.documentElement;
    if (root && root.dataset) root.dataset.platform = name;
    if (name === PLATFORM) return;
    PLATFORM = name;
    syncNotifyOptions();
    refreshTermThemes();
  }

  /* ---------- helpers ---------- */

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function message(err) {
    return err && err.message ? String(err.message) : String(err);
  }

  function chromeDrag(target) {
    return !target.closest('button, .strip-tab, .qc, .win-controls, .menu');
  }

  function guard(fn) {
    return function (ev) {
      try {
        var out = fn(ev);
        if (out && typeof out.catch === 'function') {
          out.catch(function (err) { toast('error', message(err)); });
        }
      } catch (err) {
        toast('error', message(err));
      }
    };
  }

  function button(label, cls, onClick) {
    var node = el('button', cls || 'btn', label);
    node.type = 'button';
    node.addEventListener('click', guard(onClick));
    return node;
  }

  function safeParse(text) {
    if (text == null || text === '') return {};
    if (typeof text !== 'string') return text;
    try {
      return JSON.parse(text);
    } catch (err) {
      return { raw: text };
    }
  }

  function baseName(path) {
    if (!path) return 'workspace';
    var parts = String(path).replace(/[\\/]+$/, '').split(/[\\/]/);
    return parts[parts.length - 1] || String(path);
  }

  function parentName(path) {
    var text = String(path || '').replace(/[\\/]+$/, '');
    var cut = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'));
    return cut > 0 ? baseName(text.slice(0, cut)) : '';
  }

  /* Two saved folders can share a basename. Extend the parent trail until the
     label is unique, so clicking never depends on guessing which row is which. */
  function disambiguatedName(name, path, list) {
    var key = normPath(path);
    var others = [];
    for (var i = 0; i < (list || []).length; i++) {
      var other = list[i] || {};
      if (!other.path || normPath(other.path) === key) continue;
      if ((other.name || baseName(other.path)) === name) others.push(normPath(other.path));
    }
    if (!others.length) return name;

    var parts = key.split(/[\\/]/).filter(function (p) { return !!p; });
    if (parts.length < 2) return name;
    for (var take = 1; take < parts.length; take++) {
      var trail = parts.slice(parts.length - 1 - take, parts.length - 1).join('/');
      var collision = false;
      for (var o = 0; o < others.length; o++) {
        var op = others[o].split(/[\\/]/).filter(function (p) { return !!p; });
        if (op.slice(op.length - 1 - take, op.length - 1).join('/') === trail) {
          collision = true;
          break;
        }
      }
      if (trail && !collision) return name + ' · ' + trail;
    }
    return name + ' · ' + key;
  }

  /* localStorage is optional in the test stub and in locked-down webviews. */
  function storeGet(key) {
    try {
      return window.localStorage ? window.localStorage.getItem(key) : null;
    } catch (err) {
      return null;
    }
  }

  function storeSet(key, value) {
    try {
      if (window.localStorage) window.localStorage.setItem(key, value);
    } catch (err) { /* private mode: keep the in-memory title */ }
  }

  /* Packaged HTML labels are captured before dynamic content is mounted.
     Renderers translate their own labels, never terminal output or user data. */
  var UI_LANG = 'en';
  var I18N_ID = {
    "Choose your language and agent notifications.": "Pilih bahasa dan notifikasi agen.",
    "Notification tone": "Nada notifikasi",
    "Soft chime": "Lembut",
    "Clear ping": "Ping jernih",
    "Bell": "Lonceng",
    "Playing preview…": "Memutar contoh…",
    "Preview ended. If silent, check your system output and volume.": "Contoh selesai. Jika tidak terdengar, cek perangkat keluaran dan volume sistem.",
    "Could not play notification sound": "Nada notifikasi tidak bisa diputar",
    "Saved sessions": "Sesi tersimpan",
    "Attach Existing Git Checkout": "Tautkan checkout Git yang sudah ada",
    "Add as Folder Workspace": "Tambahkan sebagai workspace folder",
    "Detach checkout (keep files on disk)": "Lepaskan checkout (file tetap tersimpan)",
    "Detach Checkout": "Lepaskan checkout",
    "attached": "tertaut",
    "Checkout detached; files kept on disk": "Checkout dilepas; file tetap tersimpan",
    "Checkout attached": "Checkout ditautkan",
    "Resume saved session": "Lanjutkan sesi tersimpan",
    "Running in this window": "Berjalan di jendela ini",
    "Members": "Anggota",
    "Specialty": "Keahlian",
    "Lead": "Ketua",
    "Only one member, so they lead the team. Add another member to choose a different lead.":
      "Karena hanya ada satu anggota, dia memimpin tim. Tambah anggota untuk memilih ketua lain.",
    "Reload": "Muat ulang",
    "You can change which agents appear later in Settings.": "Daftar agent ini bisa diubah nanti di Pengaturan.",
    "No agent CLI was found yet. Omnix still works as a terminal and browser; install a CLI later.":
      "Belum ada CLI agen yang terdeteksi. Omnix tetap bisa digunakan sebagai terminal dan browser.",
    "Choose the member who assigns work and reads results.": "Pilih anggota yang membagi tugas dan membaca hasil.",
    "quota exhausted": "kehabisan kuota",
    "No projects yet. Add the folders you work in.": "Belum ada proyek. Tambahkan folder kerjamu.",
    "No sessions indexed yet. Press Rescan.": "Belum ada sesi terindeks. Pindai ulang untuk mencari sesi.",
    "Break the task into small steps, list the files and risks, and hand each step to a worker.":
      "Bagi tugas menjadi langkah kecil, catat file dan risiko, lalu tugaskan tiap langkah.",
    "Implement the assigned change, run the tests, and report the diff and results.":
      "Kerjakan perubahan yang ditugaskan, jalankan tes, lalu laporkan hasilnya.",
    "Review the diff for bugs, regressions, and missing tests. Do not rewrite unless asked.":
      "Periksa bug, regresi, dan tes yang kurang. Jangan ubah kode kecuali diminta.",
    "Write and run tests, reproduce failures, and report coverage gaps.":
      "Tulis dan jalankan tes, reproduksi kegagalan, lalu laporkan kekurangan cakupan.",
    "Investigate APIs and docs, then report findings with file references.":
      "Telusuri API dan dokumentasi, lalu laporkan temuan beserta rujukan file.",
    "Reproduce the failure, find the root cause, and propose the smallest fix.":
      "Reproduksi kegagalan, cari akar masalah, lalu usulkan perbaikan terkecil.",
    "Update the README and docs, and keep examples accurate.":
      "Perbarui README dan dokumentasi, serta jaga agar contohnya tetap akurat.",
    "Describe the role; the text is added to the member prompt.":
      "Jelaskan peran anggota. Teks ini akan dimasukkan ke instruksi agen.",
    "This text is added to the member\u2019s prompt.": "Teks ini dimasukkan ke instruksi anggota.",
    "Settings": "Pengaturan",
    "General": "Umum",
    "Language": "Bahasa",
    "Notifications": "Notifikasi",
    "Sound + desktop notification": "Suara + notifikasi desktop",
    "Sound only": "Suara saja",
    "Desktop notification only": "Notifikasi desktop saja",
    "Off": "Mati",
    "Test sound": "Uji suara",
    "The language of the Omnix window. Agent output and terminal commands keep their own language.":
      "Bahasa jendela Omnix. Output agent dan perintah terminal tidak diubah.",
    "Omnix tells you when an agent finishes a turn or waits for your approval. Sound plays only when that pane is not already in front of you.":
      "Omnix memberi tahu saat agent selesai satu putaran atau menunggu persetujuan. Suara hanya berbunyi kalau pane itu tidak sedang di depan.",
    "Welcome to Omnix": "Selamat datang di Omnix",
    "Preferences": "Preferensi",
    "Choose your language and alerts. You can change them later in Settings.":
      "Pilih bahasa dan notifikasi. Keduanya bisa diubah nanti di Pengaturan.",
    "One small workbench for the way agents actually work: a terminal, a worktree, a browser, and the sessions you already have.":
      "Satu workbench kecil untuk cara agent benar-benar bekerja: terminal, worktree, browser, dan sesi yang sudah ada.",
    "One window.": "Satu jendela.",
    "Terminals, projects, split panes, and agent history live together instead of in ten tabs.":
      "Terminal, proyek, pane terpisah, dan riwayat agent berada bersama, bukan di sepuluh tab.",
    "On demand.": "Saat dipanggil.",
    "Plugins and the agent browser start when you call them, then stop. No background daemon.":
      "Plugin dan browser agent hidup saat dipanggil, lalu berhenti. Tanpa daemon latar.",
    "Yours.": "Milikmu.",
    "Local-first, GPL-3.0, and no account required.": "Local-first, GPL-3.0, tanpa akun.",
    "Open a project": "Buka proyek",
    "Choose a folder to open when setup finishes, or leave it empty.":
      "Pilih folder yang akan dibuka setelah setup, atau biarkan kosong.",
    "Project folder": "Folder proyek",
    "Browse": "Pilih",
    "You can add more project folders from the sidebar.":
      "Kamu bisa menambah folder proyek dari sidebar.",
    "Choose your agents": "Pilih agent",
    "Select the installed agents you want in your launcher. You can use Omnix without an agent.":
      "Pilih agent terpasang yang ingin kamu tampilkan di menu. Omnix tetap bisa dipakai tanpa agent.",
    "You are set": "Semua siap",
    "Open a terminal with": "Buka terminal dengan",
    ", split the pane with": ", pisahkan pane dengan",
    ", or press": ", atau tekan",
    "for every command.": "untuk setiap perintah.",
    "Command palette": "Palet perintah",
    "Split terminal": "Pisahkan terminal",
    "Support Omnix": "Dukung Omnix",
    "Free and open source, built in the open. If it helps, you can buy the developer a coffee on Tako.":
      "Gratis dan open source, dikembangkan terbuka. Kalau membantu, kamu bisa mentraktir developer kopi di Tako.",
    "Support on Tako": "Dukung di Tako",
    "Omnix is licensed under GPL-3.0-or-later.": "Omnix berlisensi GPL-3.0-or-later.",
    "Skip setup": "Lewati setup",
    "Back": "Kembali",
    "Forward": "Maju",
    "Continue": "Lanjut",
    "Start Omnix": "Mulai Omnix",
    "Set up Omnix": "Siapkan Omnix",
    "Setup": "Setup",
    "First-run setup": "Setup pertama",
    "Omnix is ready": "Omnix siap",
    "Setup complete": "Setup selesai",
    "Setup skipped": "Setup dilewati",
    "Settings sections": "Bagian pengaturan",
    "Back to App": "Kembali ke Aplikasi",
    "Search settings": "Cari pengaturan",
    "Agents": "Agent",
    "Plugins": "Plugin",
    "About & Support": "Tentang & Dukungan",
    "About": "Tentang",
    "Kembangkan Omnix": "Kembangkan Omnix",
    "Choose which CLIs Omnix may launch and how they start.":
      "Pilih CLI yang boleh dijalankan Omnix dan cara mulainya.",
    "Install only what you need. A plugin process starts when you call it, then exits.":
      "Pasang hanya yang perlu. Proses plugin hidup saat dipanggil, lalu berhenti.",
    "Let an agent work in its own worktree. You decide when a build is installed.":
      "Biarkan agent bekerja di worktree sendiri. Kamu yang memutuskan kapan build dipasang.",
    "Version, license, and a way to keep Omnix moving.":
      "Versi, lisensi, dan cara menjaga Omnix tetap berkembang.",
    "Search installed plugins": "Cari plugin terpasang",
    "Search builds and tasks": "Cari build dan tugas",
    "Refresh": "Muat ulang",
    "Version": "Versi",
    "License": "Lisensi",
    "Browser": "Browser",
    "GNU GPL v3.0 or later": "GNU GPL v3.0 atau lebih baru",
    "Native WebView or Lightpanda": "WebView bawaan atau Lightpanda",
    "Run setup again": "Jalankan setup lagi",
    "Reopens the welcome wizard. Your projects and settings stay exactly as they are.":
      "Membuka lagi wizard selamat datang. Proyek dan pengaturanmu tidak berubah.",
    "Omnix is free and open source. If it saves you time, you can buy the developer a coffee on Tako.":
      "Omnix gratis dan open source. Kalau menghemat waktumu, kamu bisa mentraktir developer kopi di Tako.",
    "Omnix is licensed under GPL-3.0-or-later. Plugins start only when you call them, and they never receive agent tokens or cookies.":
      "Omnix berlisensi GPL-3.0-or-later. Plugin hanya jalan saat dipanggil, dan tidak pernah menerima token atau cookie agent.",
    "GitHub": "GitHub",
    "Not completed on this workspace yet.": "Belum selesai di workspace ini.",
    "New Agent Permissions": "Izin Agent Baru",
    "Applied when a new agent session starts without an explicit override.":
      "Dipakai saat sesi agent baru mulai tanpa pengaturan khusus.",
    "Ask each time": "Tanya setiap kali",
    "Full access": "Akses penuh",
    "Choose an agent": "Pilih agent",
    "Agent": "Agent",
    "Project": "Proyek",
    "Project Team": "Tim Proyek",
    "Team members": "Anggota tim",
    "Team mode": "Mode tim",
    "Manual handoff": "Handoff manual",
    "Auto start": "Mulai otomatis",
    "Only these agents may take handoffs in this project. You start them yourself.":
      "Hanya agent ini yang boleh menerima handoff di proyek ini. Kamu yang memulai.",
    "Start team opens the lead and one pane per member, each in its own worktree.":
      "Start team membuka lead dan satu pane per anggota, masing-masing di worktree sendiri.",
    "Add member": "Tambah anggota",
    "When a member runs out of quota": "Saat anggota kehabisan kuota",
    "Auto notify orchestrator & save WIP (Recommended)":
      "Beri tahu orchestrator & simpan WIP otomatis (Disarankan)",
    "Auto switch to fallback agent": "Ganti otomatis ke agent cadangan",
    "Wait for quota reset & resume": "Tunggu kuota pulih & lanjutkan",
    "Stop & report blocked": "Berhenti & lapor terhambat",
    "Fallback Agent": "Agent Cadangan",
    "Task": "Tugas",
    "What should the team build or fix?": "Apa yang harus dibangun atau diperbaiki tim?",
    "Cancel": "Batal",
    "Save": "Simpan",
    "Start team": "Mulai tim",
    "Start": "Mulai",
    "Orchestrator": "Orchestrator",
    "Planner": "Perencana",
    "Implementer": "Pelaksana",
    "Reviewer": "Reviewer",
    "Tester": "Penguji",
    "Researcher": "Peneliti",
    "Debugger": "Debugger",
    "Documenter": "Dokumentasi",
    "Custom role": "Role khusus",
    "Custom model\u2026": "Model khusus\u2026",
    "Model": "Model",
    "Role": "Role",
    "Remove member": "Hapus anggota",
    "Add Project": "Tambah Proyek",
    "Add Project Folder": "Tambah Folder Proyek",
    "Project files": "File proyek",
    "Files": "File",
    "Folder path": "Lokasi folder",
    "The folder shows up in the sidebar. Clicking it opens a terminal rooted there.":
      "Folder muncul di sidebar. Klik untuk membuka terminal di sana.",
    "Workspace": "Workspace",
    "Support": "Dukungan",
    "Command": "Command",
    "New Terminal": "Terminal Baru",
    "New terminal": "Terminal baru",
    "Open Browser": "Buka Browser",
    "New Tab": "Tab Baru",
    "Nothing Open": "Tidak ada yang terbuka",
    "Start a terminal in this workspace, or open a browser tab.":
      "Mulai terminal di workspace ini, atau buka tab browser.",
    "No session selected": "Belum ada sesi dipilih",
    "Open a session from Agents history": "Buka sesi dari riwayat Agent",
    "Open AI usage": "Buka pemakaian AI",
    "AI Usage": "Pemakaian AI",
    "AI usage": "Pemakaian AI",
    "AI -": "AI -",
    "AI \u2013": "AI \u2013",
    "Used": "Terpakai",
    "Usage detail": "Detail pemakaian",
    "Usage details & history": "Detail & riwayat pemakaian",
    "Refresh usage": "Muat ulang pemakaian",
    "Refresh AI usage": "Muat ulang pemakaian AI",
    "Memory": "Memori",
    "System memory -": "Memori sistem -",
    "Memory data unavailable": "Data memori tidak tersedia",
    "Agents only appear when they keep local usage data.":
      "Agent hanya muncul kalau menyimpan data pemakaian lokal.",
    "Every terminal Omnix owns is counted here, including all agent child processes.":
      "Setiap terminal milik Omnix dihitung di sini, termasuk proses anak agent.",
    "Workers": "Worker",
    "Refresh workers": "Muat ulang worker",
    "Open workers and the orchestrator": "Buka worker dan orchestrator",
    "Agent Fallback": "Agent Cadangan",
    "Fallback agent": "Agent cadangan",
    "Save Fallback": "Simpan Cadangan",
    "Switch automatically when quota hits 100%": "Ganti otomatis saat kuota mencapai 100%",
    "When the primary agent runs out of quota, Omnix can start a fresh session with another agent. The exhausted transcript stays readable.":
      "Saat agent utama kehabisan kuota, Omnix bisa memulai sesi baru dengan agent lain. Transkrip yang habis tetap bisa dibaca.",
    "Hand Off to Another Agent": "Handoff ke Agent Lain",
    "Focused handoff": "Handoff terfokus",
    "Handoff context": "Konteks handoff",
    "Start New Session": "Mulai Sesi Baru",
    "Start a fresh Agent session from this stopping point. The brief is typed into the new terminal automatically; the original session stays unchanged.":
      "Mulai sesi Agent baru dari titik ini. Brief diketik otomatis ke terminal baru; sesi asli tidak berubah.",
    "Send": "Kirim",
    "Send to": "Kirim ke",
    "Message": "Pesan",
    "Prompt": "Prompt",
    "Type a follow-up for this worker": "Tulis lanjutan untuk worker ini",
    "Close": "Tutup",
    "Close window": "Tutup jendela",
    "Minimize": "Perkecil",
    "Minimize window": "Perkecil jendela",
    "Maximize or restore": "Perbesar atau pulihkan",
    "Maximize or restore window": "Perbesar atau pulihkan jendela",
    "Open log": "Buka log",
    "Window": "Jendela",
    "Window controls": "Kontrol jendela",
    "Collapse sidebar": "Ciutkan sidebar",
    "Collapse workspace": "Ciutkan workspace",
    "Collapse all folders": "Ciutkan semua folder",
    "Collapse folders": "Ciutkan folder",
    "Collapse All Groups": "Ciutkan Semua Grup",
    "Collapse all session groups": "Ciutkan semua grup sesi",
    "Resize sidebar": "Ubah lebar sidebar",
    "Resize history panel": "Ubah lebar panel riwayat",
    "Right sidebar": "Sidebar kanan",
    "Search": "Cari",
    "Search sessions": "Cari sesi",
    "Search results": "Hasil pencarian",
    "Search by": "Cari berdasarkan",
    "Search query": "Kata kunci",
    "Results": "Hasil",
    "Names": "Nama",
    "Contents": "Isi",
    "Action": "Aksi",
    "Filter Agents": "Filter Agent",
    "Filter agents": "Filter agent",
    "All agents": "Semua agent",
    "All": "Semua",
    "Global": "Global",
    "Scope": "Cakupan",
    "Label": "Label",
    "Find files": "Cari file",
    "Working directory": "Direktori kerja",
    "URL": "URL",
    "Browser engine": "Mesin browser",
    "Native WebView renders over this area.": "WebView bawaan tampil di area ini.",
    "Rescan History": "Pindai Ulang Riwayat",
    "Rescan history": "Pindai ulang riwayat",
    "History Search": "Pencarian Riwayat",
    "History scope": "Cakupan riwayat",
    "History search": "Pencarian riwayat",
    "Indexed history": "Riwayat terindeks",
    "Indexed sessions": "Sesi terindeks",
    "History refreshed": "Riwayat diperbarui",
    "Full-text search over indexed agent transcripts.":
      "Pencarian teks penuh di transkrip agent yang terindeks.",
    "Full session transcript": "Transkrip sesi lengkap",
    "Conversation": "Percakapan",
    "Compact": "Ringkas",
    "Detailed": "Detail",
    "Sort by used": "Urutkan berdasarkan pemakaian",
    "Sort sessions by last updated": "Urutkan sesi berdasarkan pembaruan terakhir",
    "Last updated": "Terakhir diperbarui",
    "Toggle Agents History": "Buka/tutup Riwayat Agent",
    "Toggle agents history": "Buka/tutup riwayat agent",
    "Hide Agents Panel": "Sembunyikan Panel Agent",
    "Hide agents panel": "Sembunyikan panel agent",
    "Agent filter": "Filter agent",
    "Add Quick Command": "Tambah Quick Command",
    "Add quick command": "Tambah quick command",
    "More quick commands": "Quick command lain",
    "Save a quick command for this repo": "Simpan quick command untuk repo ini",
    "Saved items appear in the tab bar menu for one-click run.":
      "Item tersimpan muncul di menu tab bar dan bisa dijalankan sekali klik.",
    "Append Enter \u2014 run immediately": "Tambahkan Enter \u2014 langsung jalankan",
    "Submit immediately instead of only inserting text.":
      "Kirim langsung, bukan hanya menyisipkan teks.",
    "Multi-line prompts are fine \u2014 keep them focused.":
      "Prompt beberapa baris tidak masalah \u2014 tetap fokus.",
    "Start dev server": "Jalankan dev server",
    "Ask the agent to investigate this workspace": "Minta agent memeriksa workspace ini",
    "Custom CLI": "CLI Khusus",
    "Opens a terminal tab running your command. Whitespace splits arguments; no shell is involved.":
      "Membuka tab terminal yang menjalankan perintahmu. Spasi memisahkan argumen; tanpa shell.",
    "Check for updates": "Periksa pembaruan",
    "Update": "Perbarui",
    "Update now": "Perbarui sekarang",
    "Update now, or support Omnix on Tako so the updates keep coming.":
      "Perbarui sekarang, atau dukung Omnix di Tako agar pembaruan terus datang.",
    "A new Omnix is available": "Omnix baru tersedia",
    "Dismiss update notice": "Tutup pemberitahuan pembaruan",
    "Doctor": "Doctor",
    "Build release": "Build release",
    "Test": "Tes",
    "Jalankan build": "Jalankan build",
    "Kembalikan binary": "Kembalikan binary",
    "Buat tugas": "Buat tugas",
    "Brief untuk agent": "Brief untuk agent",
    "Tugas membuat worktree dan brief; binary yang sedang berjalan tidak diganti.":
      "Tugas membuat worktree dan brief; binary yang sedang berjalan tidak diganti.",
    "Bersihkan": "Bersihkan",
    "Bersihkan worktree dan brief lama": "Bersihkan worktree dan brief lama",
    "Pasang": "Pasang",
    "Cari": "Cari",
    "Jalankan": "Jalankan",
    "Tutup": "Tutup",
    "Plugins start only when called. Nothing runs after an install until you run it.":
      "Plugin hanya berjalan saat dipanggil. Setelah dipasang tidak ada yang berjalan sampai kamu memanggilnya.",
    "Plugin panel": "Panel plugin",
    "Plugin output": "Output plugin",
    "Tutorial": "Tutorial",
    "Omnix tutorial": "Tutorial Omnix",
    "Double-click to rename workspace": "Klik dua kali untuk mengganti nama workspace",
    "New agents permissions": "Izin agent baru",
    "Search the public catalog": "Cari di katalog publik",
    "catalog name, plugin folder, or .tar.gz": "nama katalog, folder plugin, atau .tar.gz",
    "query, e.g. blank restore": "kata kunci, mis. blank restore",
    "Search chats, terminals, workspaces, settings, and actions":
      "Cari chat, terminal, workspace, pengaturan, dan aksi",
    "Search chats, terminals, workspaces, settings, and actions...":
      "Cari chat, terminal, workspace, pengaturan, dan aksi...",
    "Jump to...": "Lompat ke...",
    "Confirm": "Konfirmasi",
    "Open": "Buka",
    "Move": "Pindah",
    "needs approval": "butuh persetujuan",
    "failed": "gagal",
    "stalled": "macet",
    "queued": "antre",
    "Queued · starts automatically": "Dalam antrean · mulai otomatis",
    "Worker slots": "Slot agent",
    "After": "Setelah",
    "Start time": "Waktu mulai",
    "Free RAM": "RAM tersedia",
    "File preview": "Pratinjau berkas",
    "Close preview": "Tutup pratinjau",
    "Open with Default App": "Buka dengan aplikasi bawaan",
    "Loading preview…": "Memuat pratinjau…",
    "First 128 KiB": "128 KiB pertama",
    "Empty file": "Berkas kosong",
    "Cannot display this image.": "Gambar tidak dapat ditampilkan.",
    "Preview unavailable. Open externally to view.": "Pratinjau tidak tersedia. Buka di aplikasi lain.",
    "quota": "kuota habis",
    "working": "bekerja",
    "running": "berjalan",
    "done": "selesai",
    "idle": "diam",
    "unread": "belum dibaca",
    "finished": "selesai",
    "needs input": "butuh masukan",
    "This session has no agent or ID.": "Sesi ini tidak punya agent atau ID.",
    "Enter a search query.": "Masukkan kata kunci.",
    "Search failed": "Pencarian gagal",
    "This project has no folder path.": "Proyek ini tidak punya lokasi folder."
  };

  function readLang() {
    var stored = storeGet('omnix.lang');
    if (stored === 'id' || stored === 'en') return stored;
    try {
      if (typeof navigator !== 'undefined' && /^id\b/i.test(navigator.language || '')) return 'id';
    } catch (err) { /* no navigator */ }
    return 'en';
  }

  function translation(text) {
    var key = text.trim().replace(/\s+/g, ' ');
    return Object.prototype.hasOwnProperty.call(I18N_ID, key) ? I18N_ID[key] : undefined;
  }

  function translateUi(text) {
    return UI_LANG === 'id' ? (translation(text) || text) : text;
  }

  var staticLabels = [];

  function collectStaticLabels(node) {
    if (node.nodeType === 3) {
      var text = node.nodeValue;
      var label = translation(text);
      if (label && label !== text.trim()) {
        staticLabels.push([node, 'nodeValue', text,
          text.replace(/\S[\s\S]*\S|\S/, label)]);
      }
      return;
    }
    if (node.nodeType !== 1 || node.matches('script,style,pre,code,iframe,svg,kbd')) return;
    ['placeholder', 'aria-label', 'title', 'data-tip'].forEach(function (attr) {
      var text = node.getAttribute(attr);
      if (!text) return;
      var label = translation(text);
      if (label && label !== text) staticLabels.push([node, attr, text, label]);
    });
    for (var child = node.firstChild; child; child = child.nextSibling) collectStaticLabels(child);
  }

  function paintStaticLabels() {
    if (document.documentElement) document.documentElement.lang = UI_LANG;
    for (var i = 0; i < staticLabels.length; i++) {
      var entry = staticLabels[i];
      var node = entry[0], attr = entry[1];
      var current = attr === 'nodeValue' ? node.nodeValue : node.getAttribute(attr);
      var next = entry[UI_LANG === 'id' ? 3 : 2];
      if (current === next || (current !== entry[2] && current !== entry[3])) continue;
      if (attr === 'nodeValue') node.nodeValue = next;
      else node.setAttribute(attr, next);
    }
  }

  function syncLangControls() {
    var ids = ['setup-lang', 'settings-lang'];
    for (var i = 0; i < ids.length; i++) {
      var node = $(ids[i]);
      if (node) node.value = UI_LANG;
    }
  }

  function setLang(next) {
    var lang = next === 'id' ? 'id' : 'en';
    if (lang === UI_LANG) { syncLangControls(); return; }
    UI_LANG = lang;
    storeSet('omnix.lang', lang);
    paintStaticLabels();
    syncLangControls();
    syncNotifyOptions();
    renderTabs();
    if (savedProjects.length) renderProjects(savedProjects);
    var setup = $('setup-modal');
    if (setup && !setup.hidden) setupRender();
    if (tabByKind('settings')) setSettingsSection(settingsSection, true);
  }

  /* ---------- notification sound and mode ---------- */
  var NOTIFY_KEY = 'omnix.notifyMode';
  var attentionMode = 'both';
  var attentionSound = 'soft';
  var soundPlaying = false;
  var soundFailed = false;
  var lastSoundAt = -Infinity;

  function notifyMode() {
    return attentionMode === 'desktop' && PLATFORM !== 'linux' ? 'off' : attentionMode;
  }

  var PREF_VIEWS = ['setup', 'settings'];

  function syncNotifyOptions() {
    var desktopAvailable = PLATFORM === 'linux';
    PREF_VIEWS.forEach(function (prefix) {
      $(prefix + '-notify-sound-option').textContent = translateUi(
        desktopAvailable ? 'Sound + desktop notification' : 'Sound only');
      var desktop = $(prefix + '-notify-desktop-option');
      desktop.hidden = desktop.disabled = !desktopAvailable;
    });
    syncNotifyControls();
  }

  function syncNotifyControls() {
    PREF_VIEWS.forEach(function (prefix) {
      var mode = $(prefix + '-notify');
      var sound = $(prefix + '-sound');
      var test = $(prefix + '-notify-test');
      if (mode) mode.value = notifyMode();
      if (sound) sound.value = attentionSound;
      if (test) test.disabled = soundPlaying;
    });
  }

  function setNotifyMode(mode) {
    if (mode !== 'both' && mode !== 'desktop' && mode !== 'off') mode = 'both';
    attentionMode = mode;
    storeSet(NOTIFY_KEY, mode);
    syncNotifyControls();
  }

  function soundPreset(value) {
    return value === 'clear' || value === 'bell' ? value : 'soft';
  }

  function playNotificationSound(preview) {
    if (soundPlaying || (!preview && (notifyMode() !== 'both' || Date.now() - lastSoundAt < 1200))) return;
    var status = preview && $(preview + '-sound-status');
    function report(text, err) {
      if (status) {
        status.textContent = translateUi(text) + (err ? ': ' + message(err) : '');
        status.hidden = false;
      } else if (err && !soundFailed) {
        toast('warn', translateUi(text) + ': ' + message(err));
      }
    }
    if (preview) report('Playing preview…');
    soundPlaying = true;
    if (!preview) lastSoundAt = Date.now();
    syncNotifyControls();
    return rpc('playNotificationSound', { sound: attentionSound }, 12000).then(function () {
      soundFailed = false;
      if (preview) report('Preview ended. If silent, check your system output and volume.');
    }, function (err) {
      report('Could not play notification sound', err);
      soundFailed = true;
    }).finally(function () {
      soundPlaying = false;
      syncNotifyControls();
    });
  }

  function wirePreferences() {
    attentionMode = storeGet(NOTIFY_KEY);
    if (attentionMode !== 'off' && attentionMode !== 'desktop') attentionMode = 'both';
    attentionSound = soundPreset(storeGet('omnix.notifySound'));
    PREF_VIEWS.forEach(function (prefix) {
      var lang = $(prefix + '-lang');
      var mode = $(prefix + '-notify');
      var sound = $(prefix + '-sound');
      var test = $(prefix + '-notify-test');
      if (lang) lang.addEventListener('change', guard(function () { setLang(lang.value); }));
      if (mode) mode.addEventListener('change', guard(function () { setNotifyMode(mode.value); }));
      if (sound) sound.addEventListener('change', guard(function () {
        attentionSound = soundPreset(sound.value);
        storeSet('omnix.notifySound', attentionSound);
        syncNotifyControls();
      }));
      if (test) test.addEventListener('click', guard(function () { return playNotificationSound(prefix); }));
    });
    syncLangControls();
    syncNotifyControls();
  }

  /* WebKitGTK draws native `title` tooltips in a separate X window. That
     window can sit over the control under the pointer and eat the next click,
     which made collapse and tab close flaky. Keep the hint text, but collect
     it in data-tip and render one pointer-events:none tooltip ourselves. */
  function installTooltipFixes() {
    if (typeof HTMLElement === 'undefined' || !HTMLElement.prototype) return;
    try {
      Object.defineProperty(HTMLElement.prototype, 'title', {
        configurable: true,
        get: function () { return this.getAttribute('data-tip') || ''; },
        set: function (value) {
          var text = value == null ? '' : String(value);
          if (!text) {
            this.removeAttribute('data-tip');
            return;
          }
          this.setAttribute('data-tip', text);
          if (!this.getAttribute('aria-label')) this.setAttribute('aria-label', text);
        }
      });
    } catch (err) { return; }

    /* Attributes parsed from index.html never pass through the setter. */
    var nodes = document.querySelectorAll ? document.querySelectorAll('[title]') : [];
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var tag = node.tagName ? String(node.tagName).toUpperCase() : '';
      if (tag === 'IFRAME' || tag === 'IMG' || tag === 'ABBR' || tag === 'AREA') continue;
      var text = node.getAttribute('title');
      node.removeAttribute('title');
      if (text) {
        node.setAttribute('data-tip', text);
        if (!node.getAttribute('aria-label')) node.setAttribute('aria-label', text);
      }
    }

    if (!document.body || !document.createElement || !document.addEventListener) return;
    var tip = null;
    var source = null;
    var tipTimer = 0;
    function hideTip() {
      clearTimeout(tipTimer);
      source = null;
      if (tip && !tip.hidden) tip.hidden = true;
    }
    function showTip(node) {
      var text = node.getAttribute('data-tip');
      if (!text) return hideTip();
      if (!tip) {
        tip = document.createElement('div');
        tip.className = 'app-tip';
        tip.hidden = true;
        document.body.appendChild(tip);
      }
      tip.textContent = text;
      tip.hidden = false;
      var box = node.getBoundingClientRect ? node.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      var width = tip.offsetWidth || 220;
      var height = tip.offsetHeight || 28;
      var vw = window.innerWidth || 1024;
      var vh = window.innerHeight || 768;
      var left = Math.max(8, Math.min(vw - width - 8, box.left + box.width / 2 - width / 2));
      var top = box.bottom + 6;
      if (top + height > vh - 8) top = box.top - height - 6;
      tip.style.left = Math.round(left) + 'px';
      tip.style.top = Math.round(Math.max(8, top)) + 'px';
    }
    document.addEventListener('mouseover', function (ev) {
      var node = ev && ev.target && ev.target.closest ? ev.target.closest('[data-tip]') : null;
      if (!node) return hideTip();
      if (node !== source) {
        hideTip();
        source = node;
        // Don't force layout while the pointer is crossing controls to click.
        tipTimer = setTimeout(function () { if (node.isConnected) showTip(node); }, 350);
      }
    });
    document.addEventListener('mouseout', function (ev) {
      if (!source) return;
      var to = ev && ev.relatedTarget;
      if (to && source.contains && source.contains(to)) return;
      hideTip();
    });
    document.addEventListener('focusin', function (ev) {
      var node = ev && ev.target && ev.target.closest ? ev.target.closest('[data-tip]') : null;
      hideTip();
      if (!node || !node.matches(':focus-visible')) return;
      source = node;
      showTip(node);
    });
    document.addEventListener('focusout', hideTip);
    document.addEventListener('pointerdown', hideTip, true);
    document.addEventListener('wheel', hideTip, true);
    window.addEventListener('scroll', hideTip, true);
  }
  installTooltipFixes();

  function shortId(id) {
    if (!id) return 'new';
    var s = String(id);
    return s.length > 12 ? s.slice(0, 12) : s;
  }

  function num(v) {
    return typeof v === 'number' ? String(v) : (v == null ? '?' : String(v));
  }

  function fmtNum(v) {
    var n = Number(v);
    if (v == null || !isFinite(n)) return v == null ? '?' : String(v);
    return n.toLocaleString('en-US');
  }

  /* local relative time, no dependency; accepts seconds or milliseconds */
  function relTime(ts) {
    var t = Number(ts);
    if (!isFinite(t) || t <= 0) return '';
    if (t > 1e12) t = t / 1000;
    var secs = Math.floor(Date.now() / 1000 - t);
    if (secs < 0) secs = 0;
    if (secs < 45) return 'just now';
    var mins = Math.floor(secs / 60);
    if (mins < 60) return mins + 'm ago';
    var hours = Math.floor(mins / 60);
    if (hours < 24) return hours + 'h ago';
    var days = Math.floor(hours / 24);
    if (days < 30) return days + 'd ago';
    var months = Math.floor(days / 30);
    if (months < 12) return months + 'mo ago';
    return Math.floor(months / 12) + 'y ago';
  }

  /* ---------- toasts ---------- */

  var lastToast = { text: '', at: 0 };

  function toast(level, text) {
    var body = text == null || text === '' ? 'unknown error' : String(text);
    var now = Date.now();
    if (body === lastToast.text && now - lastToast.at < 2000) return;
    lastToast = { text: body, at: now };
    var box = $('toasts');
    if (!box) return;
    var kind = level === 'error' || level === 'warn' || level === 'ok' ? level : 'info';
    var node = el('div', 'toast toast-' + kind, body);
    box.appendChild(node);
    setTimeout(function () {
      if (node.parentNode) node.parentNode.removeChild(node);
    }, 5000);
  }

  /* ---------- rpc ---------- */

  var nextId = 0;
  var pending = new Map();
  var EVENTS = Object.create(null);

  function rpc(cmd, args, timeoutMs) {
    return new Promise(function (resolve, reject) {
      if (!window.ipc || typeof window.ipc.postMessage !== 'function') {
        reject(new Error('IPC bridge not available (window.ipc.postMessage)'));
        return;
      }
      var id = ++nextId;
      // The native chooser replies on select or cancel, not on a machine deadline.
      var timer = cmd === 'pickFolder' ? null : setTimeout(function () {
        pending.delete(id);
        reject(new Error(cmd + ': no reply from host (timeout)'));
      }, timeoutMs || RPC_TIMEOUT_MS);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      try {
        window.ipc.postMessage(JSON.stringify({ id: id, cmd: cmd, args: args || {} }));
      } catch (err) {
        clearTimeout(timer);
        pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  function rpcError(payload) {
    var code = payload && payload.code ? String(payload.code) : 'internal';
    var text = payload && payload.message ? String(payload.message) : 'request failed';
    var err = new Error(code + ': ' + text);
    err.code = code;
    return err;
  }

  window.__omnix = {
    reply: function (id, ok, payloadJson) {
      var entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);
      clearTimeout(entry.timer);
      var payload = safeParse(payloadJson);
      if (ok) entry.resolve(payload);
      else entry.reject(rpcError(payload));
    },
    emit: function (event, payloadJson) {
      var fn = EVENTS[event];
      if (typeof fn !== 'function') return;
      var payload = safeParse(payloadJson);
      try {
        fn(payload && typeof payload === 'object' ? payload : {});
      } catch (err) {
        toast('error', event + ': ' + message(err));
      }
    }
  };

  /* Status bar copy stays human: RPC names belong in logs, not in the UI. */
  var STATUS_DONE = {
    appInfo: 'Ready',
    status: 'Workspace loaded',
    projects: 'Projects loaded',
    historyProjects: 'History stats loaded',
    historyScan: 'Scan complete',
    historySessions: 'History loaded',
    historySearch: 'Search complete',
    ptySpawn: 'Terminal started',
    ptyKill: 'Terminal closed',
    ptyResize: 'Terminal resized',
    ptyWrite: 'Input sent',
    browserOpen: 'Browser opened',
    browserClose: 'Browser closed',
    browserFetch: 'Page fetched',
    browserBounds: 'Layout updated',
    agentSettings: 'Agent settings loaded',
    projectAdd: 'Project added',
    projectRemove: 'Project removed',
    pickFolder: 'Folder selected',
    handoffAgent: 'Handoff started',
    handoffList: 'Handoffs loaded',
    handoffClose: 'Handoff closed',
    agentSend: 'Message sent',
    paneState: 'Pane state',
    gc: 'Cleanup',
    memory: 'Memory loaded',
    usage: 'Usage loaded'
  };

  var STATUS_FAIL = {
    appInfo: 'App info',
    status: 'Workspace',
    projects: 'Projects',
    historyProjects: 'History stats',
    historyScan: 'History scan',
    historySessions: 'History',
    historySearch: 'Search',
    ptySpawn: 'Terminal',
    ptyKill: 'Terminal',
    ptyResize: 'Terminal',
    ptyWrite: 'Input',
    browserOpen: 'Browser',
    browserClose: 'Browser',
    browserFetch: 'Page',
    browserBounds: 'Browser layout',
    agentSettings: 'Agent settings',
    projectAdd: 'Project',
    projectRemove: 'Project',
    pickFolder: 'Folder picker',
    handoffAgent: 'Handoff',
    handoffList: 'Handoffs',
    handoffClose: 'Handoff',
    agentSend: 'Message',
    paneState: 'Pane state',
    gc: 'Cleanup',
    memory: 'Memory',
    usage: 'Usage'
  };

  function call(cmd, args, opts) {
    var quiet = !!(opts && opts.quiet);
    return rpc(cmd, args, opts && opts.timeout).then(function (res) {
      if (!quiet && STATUS_DONE[cmd]) setLast(STATUS_DONE[cmd]);
      return res;
    }, function (err) {
      if (!quiet) {
        var name = STATUS_FAIL[cmd] || 'Request';
        toast('error', name + ' failed: ' + message(err));
        setLast(name + ' failed');
      }
      return null;
    });
  }

  function setLast(text) {
    var node = $('status-last');
    if (node) node.textContent = text == null ? '' : String(text);
  }

  /* ---------- tabs ---------- */

  var tabs = [];
  var tabSeq = 0;
  var lastLaunchCwd = '';
  var paneSeq = 0;
  var activeTab = null;
  var standby = null;
  var softwareRendering = false;
  /* Tabs belong to the project that opened them, like Orca workspaces. The
     strip only renders the active scope. */
  var activeScope = '';

  function normScope(path) {
    return normPath(path || appRoot || '');
  }

  function tabInScope(tab) {
    return !tab || !tab.scope || tab.scope === activeScope;
  }

  function scopedTabs() {
    var out = [];
    for (var i = 0; i < tabs.length; i++) {
      if (tabInScope(tabs[i])) out.push(tabs[i]);
    }
    return out;
  }

  /* Orca shows a split as one tab: the panes of a group share a single
     strip entry, named after the pane focused last. */
  function groupLead(group) {
    if (!group || !group.panes || !group.panes.length) return null;
    if (activeTab && activeTab.group === group) return activeTab;
    var last = group.lastActive;
    if (last && !last.closed && group.panes.indexOf(last) >= 0) return last;
    return group.panes[0];
  }

  function stripTabs() {
    var out = [];
    var seen = new Set();
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      if (!tabInScope(t)) continue;
      if (t.kind === 'terminal' && t.group) {
        if (seen.has(t.group)) continue;
        seen.add(t.group);
        out.push(groupLead(t.group) || t);
      } else {
        out.push(t);
      }
    }
    return out;
  }

  /* A tab together with its split siblings, in strip order. */
  function tabBlock(tab) {
    if (!tab || tab.kind !== 'terminal' || !tab.group) return [tab];
    return tabs.filter(function (t) { return t.group === tab.group; });
  }

  var PANEL_TITLE = { browser: 'Browser', search: 'Search', docs: 'Docs', settings: 'Settings' };

  // PTY output arrives per frame; lookup must not scan the tab strip.
  var panesByKey = new Map();
  function byPaneKey(key) {
    return panesByKey.get(key) || null;
  }

  function tabByKind(kind) {
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i].kind === kind && tabInScope(tabs[i])) return tabs[i];
    }
    return null;
  }

  var stripRows = new Map();

  function renderTabs() {
    var box = $('tabstrip-tabs');
    var list = stripTabs();
    var visible = new Set();
    for (var i = 0; i < list.length; i++) visible.add(list[i].group || list[i]);
    stripRows.forEach(function (row, key) {
      if (visible.has(key)) return;
      if (row.cancelRename) row.cancelRename();
      box.removeChild(row);
      stripRows.delete(key);
    });
    for (var j = 0; j < list.length; j++) {
      var tab = list[j];
      var key = tab.group || tab;
      var row = stripRows.get(key);
      if (!row) {
        row = makeStripRow(tab);
        stripRows.set(key, row);
      }
      if (row.tabRef !== tab && row.cancelRename) row.cancelRename();
      if (!row.tabRef || row.tabRef.agent !== tab.agent) {
        if (row.badge) row.main.removeChild(row.badge);
        row.badge = profileBadge(tab.agent, 'strip-profile');
        if (row.badge) row.main.insertBefore(row.badge, row.titleNode);
      }
      row.tabRef = tab;
      selectStripRow(row, tab === activeTab);
      if (row.count) {
        var count = tab.group.panes.length;
        row.count.textContent = String(count);
        row.count.title = count + ' split panes';
      }
      paintStripTitle(row);
      paintTabStatus(tab);
      if (box.children[j] !== row) box.insertBefore(row, box.children[j] || null);
    }
    $('pane-empty').hidden = list.length > 0;
  }

  function selectStripRow(row, current) {
    row.classList.toggle('active', current);
    if (current) row.main.setAttribute('aria-current', 'page');
    else row.main.removeAttribute('aria-current');
  }

  function makeStripRow(tab) {
    var row = el('div', 'strip-tab');
    row.main = button('', 'strip-main', function (ev) {
      if (row.suppressClick && ev && ev.detail > 0) return;
      if (row.tabRef === activeTab && row.tabRef.kind === 'terminal') focusTerm(row.tabRef);
      else activate(row.tabRef);
    });
    if (tab.kind === 'terminal') {
      row.mark = el('span');
      row.mark.setAttribute('role', 'status');
      row.main.appendChild(row.mark);
    }
    row.titleNode = el('span', 'strip-title');
    row.main.appendChild(row.titleNode);
    if (tab.group) {
      row.count = el('span', 'strip-panes');
      row.main.appendChild(row.count);
    }
    row.main.addEventListener('dblclick', guard(function () { startRename(row); }));
    row.close = button('\u00d7', 'strip-close', function () { return closeStripTabAsk(row.tabRef); });
    row.appendChild(row.main);
    row.appendChild(row.close);
    /* Middle click closes, as in every tabbed app and in Orca. */
    row.addEventListener('auxclick', guard(function (ev) {
      if (ev.button !== 1 || row.cancelRename) return;
      ev.preventDefault();
      return closeStripTabAsk(row.tabRef);
    }));
    row.addEventListener('mousedown', function (ev) { if (ev.button === 1) ev.preventDefault(); });
    wireTabDrag(row);
    return row;
  }

  function paintStripTitle(row) {
    var tab = row.tabRef;
    var label = tabLabel(tab);
    if (row.titleNode.textContent !== label) {
      row.titleNode.textContent = label;
      row.main.setAttribute('aria-label', label);
      row.close.setAttribute('aria-label', 'Close ' + label);
    }
    var tip = (tab.cwd ? label + ' · ' + tab.cwd : label) +
      (tab.group ? ' · ' + tab.group.panes.length + ' panes' : '');
    if (row.main.title !== tip) row.main.title = tip;
  }

  function paintPaneTitle(tab) {
    var row = stripRows.get(tab.group || tab);
    if (row && row.tabRef === tab) paintStripTitle(row);
    if (tab.sideTitle) {
      var label = tabLabel(tab);
      if (tab.sideTitle.textContent !== label) {
        tab.sideTitle.textContent = label;
        tab.sideClose.setAttribute('aria-label', 'Close pane: ' + label);
      }
    }
  }

  /* All panes in a split share one group wrapper; the wrapper is what the
     workbench shows or hides, so a group can grow without an artificial cap. */
  function updateSplitControls(group) {
    if (!group) return;
    for (var i = 0; i < group.panes.length; i++) {
      var pane = group.panes[i];
      if (!pane) continue;
      if (pane.splitCtl) pane.splitCtl.disabled = false;
      if (pane.headSplit) pane.headSplit.disabled = false;
    }
    if (group.el && group.el.dataset) group.el.dataset.panes = String(group.panes.length);
  }

  function unwrapGroup(group) {
    if (!group || !group.el || !group.el.parentNode) return;
    var wrap = group.el;
    var survivor = group.panes.length === 1 ? group.panes[0] : null;
    if (survivor && survivor.el) {
      survivor.el.hidden = wrap.hidden;
      wrap.parentNode.insertBefore(survivor.el, wrap);
    }
    wrap.parentNode.removeChild(wrap);
    if (survivor) {
      survivor.group = null;
      if (survivor.splitCtl) survivor.splitCtl.disabled = false;
      if (survivor.headSplit) survivor.headSplit.disabled = false;
    }
    group.panes = [];
  }

  function activate(tab, pointerPress) {
    if (!tab || !tab.el) return;
    var prev = activeTab;
    if (prev && prev !== tab && prev.kind === 'browser') syncBrowserBounds(null);
    var sameFolder = prev && prev.kind === 'terminal' && tab.kind === 'terminal' &&
      prev.scope === tab.scope && prev.cwd === tab.cwd;
    var scopeChanged = !!(tab.scope && tab.scope !== activeScope);
    if (scopeChanged) {
      activeScope = tab.scope;
    }
    activeTab = tab;
    if (scopeChanged || !sameFolder) {
      syncHistoryProject();
      if (scopeChanged || (filesVisible() && fxRoot() !== fx.root)) fxScopeSoon();
    }
    if (tab.kind === 'terminal') rememberActive(tab);
    if (tab.group) tab.group.lastActive = tab;
    if (prev !== tab) {
      if (standby) standby.el.inert = false;
      standby = !scopeChanged && prev && prev.kind === 'terminal' && !prev.group &&
        tab.kind === 'terminal' && !tab.group && prev.scope === tab.scope && 'inert' in prev.el ? prev : null;
      if (standby) standby.el.inert = true;
    }
    var row = stripRows.get(tab.group || tab);
    var oldRow = prev && stripRows.get(prev.group || prev);
    // Existing terminals in the same strip: only the two visible blocks change.
    // New tabs, changed split leads and scope changes still reconcile the strip.
    if (!scopeChanged && tab.kind === 'terminal' && prev && prev.kind === 'terminal' &&
        row && row.tabRef === tab && oldRow && oldRow.tabRef === prev) {
      if (prev !== tab) {
        (prev.group || prev).el.hidden = true;
        (tab.group || tab).el.hidden = false;
        selectStripRow(oldRow, false);
        selectStripRow(row, true);
      }
    } else {
      for (var i = 0; i < tabs.length; i++) {
        var t = tabs[i];
        if (!t.el) continue;
        if (t.group) {
          t.el.hidden = !tabInScope(t);
          t.group.el.hidden = t.group !== tab.group;
        } else {
          t.el.hidden = t !== tab;
        }
      }
      renderTabs();
      row = stripRows.get(tab.group || tab);
      markRail();
    }
    if (tab !== prev && !pointerPress && row && row.scrollIntoView) {
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    if (scopeChanged && savedProjects.length) renderProjects(savedProjects);
    readOnScreen();
    if (tab.kind === 'terminal') {
      // ResizeObserver already reports a hidden host becoming visible.
      if (!tab.ro || tab.needsFit) {
        var panes = tab.group ? tab.group.panes : [tab];
        for (var p = 0; p < panes.length; p++) scheduleFit(panes[p]);
      }
      focusTerm(tab);
    } else if (tab.kind === 'browser') {
      syncBrowser();
      if (!browser.url) $('browser-url').focus();
    } else if (tab.kind === 'docs') {
      ensureDocs();
    } else if (tab.kind === 'settings') {
      loadSettingsSection();
    }
  }

  /* Orca keeps the last active tab per workspace and a most-recent order for
     Ctrl+Tab. */
  var lastActiveByScope = Object.create(null);
  var recentTabs = [];
  var closedTabs = [];

  function rememberActive(tab) {
    if (!tab) return;
    lastActiveByScope[tab.scope || ''] = tab;
    var at = recentTabs.indexOf(tab);
    if (at >= 0) recentTabs.splice(at, 1);
    recentTabs.unshift(tab);
    if (recentTabs.length > 50) recentTabs.length = 50;
  }

  function forgetTab(tab) {
    var at = recentTabs.indexOf(tab);
    if (at >= 0) recentTabs.splice(at, 1);
    if (lastActiveByScope[tab.scope || ''] === tab) delete lastActiveByScope[tab.scope || ''];
  }

  function liveAgentTab(tab) {
    return !!(tab && tab.kind === 'terminal' && !tab.closed && tab.spawned && !tab.exited);
  }

  /* Orca asks before a user close stops a running agent or command; a pane
     whose process already ended closes without asking. */
  function closeTabAsk(tab) {
    if (!tab || tab.closed) return Promise.resolve(false);
    var running = liveAgentTab(tab) && !tab.readOnly;
    if (!running) {
      closeTab(tab);
      return Promise.resolve(true);
    }
    var agent = !!tab.agent;
    /* A plain shell asks only when a command runs in it. The probe gets 4 s,
       as in Orca; no answer counts as busy. */
    var probe = agent ? Promise.resolve(true) : new Promise(function (resolve) {
      var timer = setTimeout(function () { resolve(true); }, 4000);
      call('paneBusy', { paneKey: tab.paneKey }, { quiet: true }).then(function (res) {
        clearTimeout(timer);
        resolve(!res || !!res.busy);
      }, function () {
        clearTimeout(timer);
        resolve(true);
      });
    });
    return probe.then(function (busy) {
      if (tab.closed) return false;
      if (!busy) {
        closeTab(tab);
        return true;
      }
      var title = agent ? 'Stop this agent?' : 'Stop the running command?';
      var text = agent ? 'Its current work stops and won\u2019t resume.'
        : 'The command running in this terminal stops.';
      return askConfirm(title, text, agent ? 'Stop agent' : 'Stop and close').then(function (ok) {
        if (ok && !tab.closed) closeTab(tab);
        return ok;
      });
    });
  }

  /* Closing a split tab closes every pane in it, as in Orca. One question
     covers the whole group when something in it is still running. */
  function closeStripTabAsk(tab) {
    var block = tabBlock(tab).filter(function (t) { return t && !t.closed; });
    if (block.length < 2) return closeTabAsk(tab);
    var live = block.filter(function (t) { return liveAgentTab(t) && !t.readOnly; });
    var ask = live.length
      ? askConfirm('Close all ' + block.length + ' panes?',
        'Every terminal in this tab closes; running commands and agents stop.', 'Close all')
      : Promise.resolve(true);
    return ask.then(function (ok) {
      if (!ok) return false;
      for (var i = block.length - 1; i >= 0; i--) {
        if (!block[i].closed) closeTab(block[i]);
      }
      return true;
    });
  }

  function cycleTab(step, terminalsOnly) {
    var list = stripTabs().filter(function (t) {
      return !terminalsOnly || t.kind === 'terminal';
    });
    if (list.length < 2) return;
    var at = list.indexOf(activeTab && activeTab.group ? groupLead(activeTab.group) : activeTab);
    var next = list[((at < 0 ? 0 : at) + step + list.length) % list.length];
    activate(next);
  }

  function previousRecentTab() {
    for (var i = 0; i < recentTabs.length; i++) {
      var t = recentTabs[i];
      if (t !== activeTab && !t.closed && tabs.indexOf(t) >= 0 && tabInScope(t)) {
        activate(t);
        return;
      }
    }
  }

  /* Ctrl+Shift+T: a new shell in the same folder and slot, with the old
     title; the old process and scrollback are gone, as in Orca. */
  function reopenClosedTab() {
    var last = closedTabs.pop();
    if (!last) return;
    createTerminal({ title: last.title, cwd: last.cwd, scope: last.scope });
  }

  function startRename(row) {
    if (row.cancelRename) return;
    var tab = row.tabRef;
    var input = el('input', 'strip-rename');
    input.type = 'text';
    input.value = tabLabel(tab);
    input.setAttribute('aria-label', 'Tab title');
    row.insertBefore(input, row.main);
    row.cancelRename = function () { finish(false); };
    function finish(commit) {
      if (!row.cancelRename) return;
      row.cancelRename = null;
      row.removeChild(input);
      row.main.hidden = false;
      if (!commit) return;
      var value = input.value.trim();
      if (!tab.autoTitle) tab.autoTitle = tab.title;
      tab.title = value || tab.autoTitle;
      tab.customTitle = value || null;
      paintPaneTitle(tab);
      if (tab.kind === 'terminal') publishPane(tab);
    }
    input.addEventListener('keydown', function (ev) {
      if (ev.key !== 'Enter' && ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(ev.key === 'Enter');
      if (tab.kind === 'terminal' && tab === activeTab) focusTerm(tab);
      else row.main.focus();
    });
    input.addEventListener('blur', function () { finish(true); });
    row.main.hidden = true;
    input.focus();
    input.select();
  }

  /* Drag to reorder, starting after 12 px of travel like Orca's dnd-kit
     setup, so a click never turns into a drag. */
  function wireTabDrag(row) {
    row.main.addEventListener('pointerdown', function (ev) {
      if (ev.button !== 0 || !ev.isPrimary) return;
      row.suppressClick = false;
      var tab = row.tabRef;
      // Mouse tabs select on press. Touch still needs a click after horizontal scrolling.
      if (ev.pointerType === 'mouse' && tab.kind === 'terminal') {
        ev.preventDefault();
        row.suppressClick = true;
        var started = TRACE_UI && performance.now();
        if (tab !== activeTab) activate(tab, true);
        else focusTerm(tab);
        if (TRACE_UI) traceLine({ kind: 'tabPress', durationMs: performance.now() - started });
      }
      var startX = ev.clientX;
      var dragging = false;
      var target = null;
      var after = false;
      function move(e) {
        if (e.pointerId !== ev.pointerId) return;
        if (!dragging) {
          if (Math.abs(e.clientX - startX) < 12) return;
          dragging = true;
          row.classList.add('is-dragging');
        }
        if (target) target.classList.remove('drop-before', 'drop-after');
        target = null;
        if (!row.parentNode) return;
        var rows = row.parentNode.children;
        for (var i = 0; i < rows.length; i++) {
          if (rows[i] === row) continue;
          var r = rows[i].getBoundingClientRect();
          if (e.clientX >= r.left && e.clientX <= r.right &&
              e.clientY >= r.top && e.clientY <= r.bottom) {
            target = rows[i];
            after = e.clientX > r.left + r.width / 2;
            target.classList.add(after ? 'drop-after' : 'drop-before');
            break;
          }
        }
      }
      function stop(e) {
        if (e.pointerId !== ev.pointerId) return;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', stop);
        window.removeEventListener('pointercancel', stop);
        if (!dragging) return;
        row.classList.remove('is-dragging');
        row.suppressClick = true;
        if (target) target.classList.remove('drop-before', 'drop-after');
        if (e.type !== 'pointerup' || !target || !row.parentNode || !target.parentNode) return;
        var moving = tabBlock(tab);
        var dest = tabBlock(target.tabRef);
        var rest = tabs.filter(function (t) { return moving.indexOf(t) < 0; });
        var to = rest.indexOf(after ? dest[dest.length - 1] : dest[0]);
        if (to < 0) return;
        tabs.length = 0;
        Array.prototype.push.apply(tabs, rest);
        Array.prototype.splice.apply(tabs, [after ? to + 1 : to, 0].concat(moving));
        renderTabs();
      }
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', stop);
      window.addEventListener('pointercancel', stop);
    });
  }

  /* Agent state from the terminal title (OSC 0/2), Orca's second source
     after hooks. Agents draw it themselves: Claude Code a Braille spinner
     while working and ✳ when idle; Gemini-style CLIs ⏳/❓/🔐/✅; others
     "action required", ✋ (needs you), ✦ ⏲ (busy), ◇ (idle). */
  var TITLE_BUSY = /[\u2800-\u28ff\u25d0-\u25d3]/;
  var TITLE_NEEDS = /(^|[^\w./\\-])(action required|permission|waiting for (you|input|confirmation|approval))(?![\w-])/i;

  function classifyTitle(raw) {
    var t = String(raw || '').trim();
    if (!t) return null;
    if (/^\u26a0\ufe0f?\s*action required/i.test(t) || TITLE_NEEDS.test(t)) return 'approval';
    if (/\u2753|\ud83d\udd10/.test(t)) return 'approval';
    var lead = t.charAt(0);
    if (lead === '\u270b') return 'approval';
    if (TITLE_BUSY.test(t)) return 'working';
    if (lead === '\u2726' || lead === '\u23f2' || /\u23f3/.test(t)) return 'working';
    if (lead === '\u2733' || lead === '\u25c7' || /\u2705/.test(t)) return 'idle';
    return null;
  }

  /* Busy and "needs you" apply at once; busy -> idle must hold 1.5 s, as in
     Orca, so a spinner frame gap is not a finished turn. */
  function applyTitleStatus(tab, raw) {
    if (!tab || tab.closed || tab.exited) return;
    tab.rawTitle = String(raw || '');
    if (tab.hooked || tab.readOnly || tab.oscState) return;
    var state = classifyTitle(raw);
    if (!state) return;
    tab.titleDriven = true;
    if (tab.titleIdleTimer) {
      clearTimeout(tab.titleIdleTimer);
      tab.titleIdleTimer = 0;
    }
    if (tab.settleTimer) {
      clearTimeout(tab.settleTimer);
      tab.settleTimer = 0;
    }
    if (state === 'working') {
      tab.turnSeen = true;
      setTabStatus(tab, 'working');
      return;
    }
    if (state === 'approval') {
      setTabStatus(tab, 'approval');
      return;
    }
    if (tab.status !== 'working' && tab.status !== 'approval') {
      if (tab.status !== 'done') setTabStatus(tab, 'idle');
      return;
    }
    tab.titleIdleTimer = setTimeout(function () {
      tab.titleIdleTimer = 0;
      if (tab.closed || tab.exited || tab.hooked || tab.oscState ||
          classifyTitle(tab.rawTitle) !== 'idle') return;
      setTabStatus(tab, tab.turnSeen ? 'done' : 'idle');
      tab.turnSeen = false;
    }, 1500);
  }

  /* Leading status glyphs from agent titles: ✳ ✦ ⏲ ◇ ✋ ▲, Braille spinner
     frames, half circles, and "* " / ". " prefixes. */
  function stripTitleGlyphs(raw) {
    return String(raw || '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/^(?:[\u2733\u2726\u23f2\u25c7\u270b\u25b2\u2800-\u28ff\u25d0-\u25d3]\ufe0f?\s*|[*.]\s+)+/, '')
      .trim()
      .slice(0, 80);
  }

  function tabLabel(tab) {
    var label = tab.customTitle || (!tab.handoff && tab.liveTitle) || tab.title;
    if (!tab.customTitle && !tab.readOnly && tab.agent && tab.handoff) {
      var member = /^team-\d{13}-(\d+)-/.exec(tab.handoff);
      if (member) label = (tab.orchestrator ? translateUi('Lead') : '#' + member[1]) + ' · ' + agentLabel(tab.agent);
    }
    return tab.exited ? label + ' (exited)' : label;
  }

  function markRail() {
    var buttons = document.querySelectorAll('.panel-btn');
    for (var i = 0; i < buttons.length; i++) {
      var panel = buttons[i].dataset.panel;
      var on = !!(activeTab && panel && activeTab.kind === panel);
      buttons[i].setAttribute('aria-current', on ? 'true' : 'false');
    }
  }

  function openStatic(kind) {
    var tab = tabByKind(kind);
    if (!tab) {
      var pane = document.querySelector('.pane[data-kind="' + kind + '"]');
      if (!pane) {
        toast('error', 'pane not found: ' + kind);
        return null;
      }
      /* A panel is one DOM node, so it can belong to one project at a time.
         Take it from a tab left open in another project instead of letting
         two tabs fight over the same element's hidden flag. */
      for (var i = tabs.length - 1; i >= 0; i--) {
        if (tabs[i].kind === kind && tabs[i].el === pane) {
          if (activeTab === tabs[i]) activeTab = null;
          tabs.splice(i, 1);
        }
      }
      tab = {
        id: 'tab' + (++tabSeq),
        kind: kind,
        el: pane,
        title: PANEL_TITLE[kind] || kind,
        paneKey: null,
        scope: normScope(activeScope)
      };
      tabs.push(tab);
    }
    activate(tab);
    return tab;
  }

  function closeTab(tab, fromHost) {
    if (!tab || tab.closed) return;
    if (standby === tab) standby = null;
    var siblingHeir = null;
    if (tab.kind === 'browser') {
      closeBrowser();
    }
    if (tab.kind === 'terminal') {
      clearTimeout(tab.settleTimer);
      clearTimeout(tab.titleIdleTimer);
      clearTimeout(tab.titleTimer);
      clearTimeout(tab.openCodeTimer);
      clearTimeout(tab.handoffTimer);
      tab.handoffSend = null;
      tab.onHandoffSent = null;
      var group = tab.group;
      if (group) {
        var siblings = group.panes.filter(function (p) { return p !== tab && !p.closed; });
        if (siblings.length) {
          siblingHeir = group.lastActive && group.lastActive !== tab &&
            siblings.indexOf(group.lastActive) >= 0 ? group.lastActive : siblings[0];
        }
        if (group.lastActive === tab) group.lastActive = null;
      }
      if (group) {
        group.panes = group.panes.filter(function (p) { return p !== tab; });
        if (tab.el && tab.el.parentNode) tab.el.parentNode.removeChild(tab.el);
        tab.group = null;
        if (!group.panes.length) {
          if (group.el && group.el.parentNode) group.el.parentNode.removeChild(group.el);
        } else if (group.panes.length === 1) {
          unwrapGroup(group);
        } else {
          updateSplitControls(group);
        }
      }
      tab.closed = true;
      panesByKey.delete(tab.paneKey);
      if (tab.ro) {
        try { tab.ro.disconnect(); } catch (err) { /* ignore */ }
      }
      if (tab.term) {
        try { tab.term.dispose(); } catch (err) { /* ignore */ }
      }
      /* a pty that is still spawning is killed once its reply lands */
      if (!fromHost && (tab.spawned || tab.exited)) {
        tab.spawned = false;
        call('ptyKill', { paneKey: tab.paneKey }, { quiet: true }).then(function (res) {
          if (!res || !res.trackedSession) return;
          rememberTrackedSession(res.trackedSession);
          updateWorkingMarks();
        });
      }
      if (isWorkerTab(tab)) renderWorkers();
    }
    if (tab.kind === 'terminal' && tab.el && tab.el.parentNode) {
      tab.el.parentNode.removeChild(tab.el);
    } else if (tab.el) {
      tab.el.hidden = true;
    }
    if (tab.kind === 'terminal' && !tab.readOnly && !tab.handoff) {
      closedTabs.push({ title: tab.customTitle || String(tab.title || 'Terminal').replace(/\s*\(exited\)$/, ''),
        cwd: tab.cwd, scope: tab.scope });
      if (closedTabs.length > 20) closedTabs.shift();
    }
    forgetTab(tab);
    /* A split pane hands focus to its group; otherwise, as in Orca, the tab
       to the right takes over, else the one to the left. */
    var strip = scopedTabs();
    var at = strip.indexOf(tab);
    var heir = siblingHeir ||
      (at >= 0 ? (strip[at + 1] || strip[at - 1] || null) : null);
    var index = tabs.indexOf(tab);
    if (index >= 0) tabs.splice(index, 1);
    if (activeTab === tab) {
      activeTab = null;
      if (heir) activate(heir);
      else renderTabs();
    } else {
      renderTabs();
    }
    syncHistoryProject();
    updateWorkingMarks();
  }

  /* Split panes share one tab and stay visible together. */
  function splitActive() {
    var t = activeTab;
    if (!t || t.kind !== 'terminal') {
      toast('warn', 'Open a terminal before splitting.');
      return null;
    }
    var count = t.group ? t.group.panes.length + 1 : 2;
    return createTerminal({ split: true, cwd: t.cwd, title: 'Terminal ' + count });
  }

  /* tab strip "+" menu */

  function closeTabMenu() {
    var menu = $('tab-new-menu');
    if (menu) menu.hidden = true;
    var btn = $('tab-new');
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      btn.title = 'New Tab';
    }
  }

  function toggleTabMenu() {
    var menu = $('tab-new-menu');
    if (!menu) return;
    var open = menu.hidden;
    var btn = $('tab-new');
    if (open) {
      buildTabMenu();
      menu.hidden = false;
      /* Anchor the menu under the + button, not to the far right of the bar. */
      var bar = $('tabstrip');
      var width = menu.offsetWidth || 268;
      var left = btn && isFinite(btn.offsetLeft) ? btn.offsetLeft - 6 : 8;
      var max = ((bar && bar.clientWidth) || 0) - width - 8;
      if (!(max > 8)) max = 8;
      menu.style.left = Math.max(8, Math.min(left, max)) + 'px';
      menu.style.right = 'auto';
    }
    menu.hidden = !open;
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      /* Drop the native tooltip so it cannot float over the open menu. */
      btn.title = open ? '' : 'New Tab';
    }
  }

  function menuRow(label, hint, glyph, run) {
    var row = el('button', 'menu-item');
    row.type = 'button';
    row.setAttribute('role', 'menuitem');
    if (glyph) row.appendChild(iconNode(glyph));
    row.appendChild(el('span', 'menu-label', label));
    if (hint) row.appendChild(el('span', 'menu-hint', hint));
    row.addEventListener('click', guard(run));
    return row;
  }

  function buildTabMenu() {
    var box = $('tab-new-menu');
    if (!box) return;
    box.textContent = '';
    box.appendChild(menuRow('Terminal', '', 'terminal', function () {
      closeTabMenu();
      createTerminal({ title: 'Terminal', cwd: launchCwd() });
    }));
    box.appendChild(menuRow('Split Terminal', 'Ctrl+Shift+D', 'terminal', function () {
      closeTabMenu();
      splitActive();
    }));
    box.appendChild(menuRow('Browser', '', 'browser', function () {
      closeTabMenu();
      openStatic('browser');
    }));
    box.appendChild(menuRow('Custom CLI\u2026', '', 'command', function () {
      closeTabMenu();
      openCmdModal();
    }));
    box.appendChild(menuRow('Hand Off to Agent\u2026', '', 'handoff', function () {
      closeTabMenu();
      openHandoff(null);
    }));
    /* Orca lists only the CLIs it can actually launch: an item that would fail
       on click is noise, and most agents are simply not installed. */
    var detected = agentsInfo.filter(function (a) {
      return a.available !== false && a.enabled !== false;
    });
    box.appendChild(el('div', 'menu-sep'));
    if (detected.length) {
      box.appendChild(el('div', 'menu-label-group', 'Detected Agents'));
      for (var i = 0; i < detected.length; i++) {
        (function (agent) {
          box.appendChild(menuRow(
            agentDisplay(agent),
            '',
            agent.name,
            function () {
              closeTabMenu();
              createTerminal({
                paneKey: 'agent:' + agent.name + ':' + Date.now(),
                agent: agent.name,
                cwd: launchCwd(),
                title: agentDisplay(agent)
              });
            }
          ));
        })(detected[i]);
      }
    } else {
      box.appendChild(el('div', 'menu-empty', 'No agent CLIs detected on PATH.'));
    }
    box.appendChild(el('div', 'menu-sep'));
    box.appendChild(menuRow('Agent Settings\u2026', '', 'gear', openAgentSettings));
  }

  /* ---------- terminal ---------- */

  function spawnArgs(opts, paneKey, label) {
    var args = { paneKey: paneKey };
    if (label) args.title = args.label = label;
    if (opts.cwd) args.cwd = opts.cwd;
    if (opts.shell) args.shell = opts.shell;
    if (opts.agent) args.agent = opts.agent;
    if (opts.sessionId) args.sessionId = opts.sessionId;
    if (opts.command) args.command = opts.command;
    if (opts.handoff) args.handoff = opts.handoff;
    if (opts.parent) args.parent = opts.parent;
    if (opts.orchestrator) args.orchestrator = true;
    if (opts.readOnly) args.readOnly = true;
    if (opts.model) args.model = opts.model;
    if (opts.effort) args.effort = opts.effort;
    if (opts.mode) args.mode = opts.mode;
    if (opts.prompt) args.prompt = opts.prompt;
    if (opts.login) args.login = true;
    return args;
  }

  var SPLIT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/></svg>';
  var CLOSE_ICON = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m5 5 8 8M13 5l-8 8"/></svg>';
  var HANDOFF_ICON = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 9h8"/><path d="m7.5 5.5 3.5 3.5-3.5 3.5"/><path d="M13.5 3v12"/></svg>';
  var ROLE_ICON = '<svg viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="5" r="2.4"/><path d="M4 15c.6-3 2.3-4.4 5-4.4s4.4 1.4 5 4.4"/></svg>';

  /* A small floating split control that stays out of the terminal text and can
     be dragged anywhere inside its pane. It is translucent while idle and
     becomes a solid pill on hover or focus. */
  function makePaneFloat(tab) {
    var pane = tab.el;
    var box = el('div', 'pane-float');
    var grip = el('span', 'pane-grip');
    grip.title = 'Drag to move \u00b7 double-click to reset';
    grip.setAttribute('aria-hidden', 'true');
    var btn = el('button', 'pane-float-split');
    btn.type = 'button';
    btn.title = 'Split terminal (Ctrl+Shift+D)';
    btn.setAttribute('aria-label', 'Split ' + tab.title);
    btn.innerHTML = SPLIT_ICON;
    btn.addEventListener('click', guard(function (ev) {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      activate(tab);
      return splitActive();
    }));
    box.appendChild(grip);
    box.appendChild(btn);

    grip.addEventListener('pointerdown', function (ev) {
      if (ev && ev.button) return;
      if (ev && ev.preventDefault) ev.preventDefault();
      var paneRect = pane.getBoundingClientRect();
      var boxRect = box.getBoundingClientRect();
      var dx = ev.clientX - boxRect.left;
      var dy = ev.clientY - boxRect.top;
      box.classList.add('dragging');
      var startLeft = boxRect.left - paneRect.left;
      var startTop = boxRect.top - paneRect.top;
      function place(left, top) {
        var maxLeft = Math.max(4, pane.clientWidth - box.offsetWidth - 4);
        var maxTop = Math.max(4, pane.clientHeight - box.offsetHeight - 4);
        box.style.left = Math.max(4, Math.min(maxLeft, left)) + 'px';
        box.style.top = Math.max(4, Math.min(maxTop, top)) + 'px';
        box.style.right = 'auto';
      }
      function move(e) {
        place(e.clientX - paneRect.left - dx, e.clientY - paneRect.top - dy);
      }
      function stop() {
        box.classList.remove('dragging');
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', stop);
        window.removeEventListener('pointercancel', stop);
      }
      place(startLeft, startTop);
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', stop);
      window.addEventListener('pointercancel', stop);
    });

    box.addEventListener('dblclick', function () {
      box.style.left = '';
      box.style.top = '';
      box.style.right = '';
    });

    pane.appendChild(box);
    return btn;
  }

  function paneHeadBtn(cls, label, svg, run) {
    var btn = el('button', 'pane-head-btn ' + cls);
    btn.type = 'button';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = svg;
    btn.addEventListener('click', guard(function (ev) {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      return run();
    }));
    return btn;
  }

  var PANE_LAYOUTS = { auto: 1, cols: 1, rows: 1 };

  function setPaneLayout(group, layout) {
    if (!group || !group.el) return;
    if (!PANE_LAYOUTS[layout]) layout = 'auto';
    group.layout = layout;
    group.el.dataset.layout = layout;
    for (var i = 0; i < group.panes.length; i++) {
      var pane = group.panes[i];
      if (!pane) continue;
      if (pane.headLayout) pane.headLayout.value = layout;
      scheduleFit(pane);
    }
  }

  /* Split panes get a thin bar with layout, split, handoff, and close. A lone
     terminal keeps only the floating split pill, so it stays clean. */
  function makePaneHead(tab) {
    var head = el('div', 'pane-head');
    var title = el('span', 'pane-head-title', tab.title);
    title.title = tab.title;
    head.appendChild(title);
    var layout = el('select', 'pane-head-layout');
    layout.title = 'Pane layout';
    layout.setAttribute('aria-label', 'Pane layout');
    [['auto', 'Auto'], ['cols', 'Vertical'], ['rows', 'Stacked']]
      .forEach(function (opt) {
        var item = el('option', '', opt[1]);
        item.value = opt[0];
        layout.appendChild(item);
      });
    layout.value = (tab.group && tab.group.layout) || 'auto';
    layout.addEventListener('change', guard(function () {
      setPaneLayout(tab.group, layout.value);
    }));
    head.appendChild(layout);
    var actions = el('div', 'pane-head-actions');
    var role = paneHeadBtn('pane-head-role', 'Mark as orchestrator', ROLE_ICON, function () {
      tab.orchestrator = !tab.orchestrator;
      role.setAttribute('aria-pressed', tab.orchestrator ? 'true' : 'false');
      role.classList.toggle('is-on', !!tab.orchestrator);
      role.title = tab.orchestrator ? 'Orchestrator pane (click to unmark)' : 'Mark as orchestrator';
      paintPaneTitle(tab);
      publishPane(tab);
      renderWorkers();
    });
    role.setAttribute('aria-pressed', tab.orchestrator ? 'true' : 'false');
    role.classList.toggle('is-on', !!tab.orchestrator);
    var split = paneHeadBtn('pane-head-split', 'Split terminal', SPLIT_ICON, function () {
      activate(tab);
      return splitActive();
    });
    split.disabled = false;
    var handoff = paneHeadBtn('pane-head-handoff', 'Hand off to agent', HANDOFF_ICON, function () {
      activate(tab);
      openHandoff(tab.agent && tab.sessionId
        ? { agent: tab.agent, sessionId: tab.sessionId, cwd: tab.cwd, title: tab.title }
        : null);
    });
    var close = paneHeadBtn('pane-head-close', 'Close terminal', CLOSE_ICON, function () {
      closeTabAsk(tab);
    });
    actions.appendChild(role);
    actions.appendChild(split);
    actions.appendChild(handoff);
    actions.appendChild(close);
    head.appendChild(actions);
    tab.el.insertBefore(head, tab.host);
    tab.headSplit = split;
    tab.headRole = role;
    tab.headLayout = layout;
    if (tab.group) setPaneLayout(tab.group, tab.group.layout || 'auto');
  }

  /* New terminals inherit the folder the user is already working in: the
     active terminal first, then the project last opened from the sidebar. */
  function launchCwd() {
    if (activeTab && activeTab.kind === 'terminal' && activeTab.cwd) return activeTab.cwd;
    if (activeScope) return activeScope;
    if (lastLaunchCwd) return lastLaunchCwd;
    for (var i = tabs.length - 1; i >= 0; i--) {
      if (tabs[i].kind === 'terminal' && tabs[i].cwd) return tabs[i].cwd;
    }
    return null;
  }

  function createTerminal(opts) {
    opts = opts || {};
    closeTabMenu();
    var paneKey = opts.paneKey || ('tab:' + (++paneSeq));
    var existing = byPaneKey(paneKey);
    if (existing) {
      activate(existing);
      toast('warn', 'This pane is already open: ' + paneKey);
      return existing;
    }

    var pane = el('section', 'pane pane-term');
    pane.dataset.kind = 'terminal';
    var host = el('div', 'term-host');
    pane.appendChild(host);
    var panes = $('panes');
    if (!panes) {
      toast('error', 'Pane container is missing.');
      return null;
    }
    var anchor = opts.split ? activeTab : null;
    if (anchor && (anchor.kind !== 'terminal' || !anchor.el)) anchor = null;
    var splitWrap = null;
    if (anchor) {
      var group = anchor.group;
      if (!group) {
        splitWrap = el('div', 'pane-split');
        splitWrap.dataset.panes = '2';
        group = { el: splitWrap, panes: [anchor] };
        anchor.group = group;
        if (panes.insertBefore) panes.insertBefore(splitWrap, anchor.el);
        else panes.appendChild(splitWrap);
        splitWrap.appendChild(anchor.el);
      }
      splitWrap = group.el;
      splitWrap.appendChild(pane);
      group.panes.push(null); /* replaced by tab below */
    } else {
      panes.appendChild(pane);
    }

    var title = opts.title ||
      (opts.agent ? opts.agent + ' ' + shortId(opts.sessionId)
        : (splitWrap ? 'Terminal ' + splitWrap.children.length : 'Terminal'));

    var tab = {
      id: 'tab' + (++tabSeq),
      kind: 'terminal',
      el: pane,
      host: host,
      paneKey: paneKey,
      term: null,
      fit: null,
      ro: null,
      title: title,
      cwd: opts.cwd || (anchor && anchor.cwd) || null,
      /* A pane belongs to the project that owns its folder, so a worker in
         .omnix/worktrees/<name> shows up in its project's tab strip. */
      scope: opts.scope ? normScope(opts.scope)
        : anchor && anchor.scope ? anchor.scope
          : opts.cwd ? normScope(projectForPath(opts.cwd, opts.attach ? null : activeScope))
            : normScope(activeScope),
      status: opts.status || (opts.agent && (!isOpenCode(opts.agent) || opts.prompt) ? 'working' : 'idle'),
      oscState: '',
      readOnly: !!opts.readOnly,
      tailText: '',
      settleTimer: 0,
      agent: opts.agent || null,
      sessionId: opts.sessionId || null,
      lastCols: 0,
      lastRows: 0,
      spawned: false,
      closed: false,
      exited: false,
      handoffBrief: opts.handoffBrief || null,
      handoffPrompt: opts.handoffPrompt || null,
      onHandoffSent: opts.onHandoffSent || null,
      handoffPending: false,
      handoff: opts.handoff || null,
      parent: opts.parent || null,
      orchestrator: !!opts.orchestrator,
      group: anchor ? anchor.group : null,
      splitCtl: null
    };
    if (anchor) {
      var g = anchor.group;
      g.panes[g.panes.length - 1] = tab;
      updateSplitControls(g);
    }
    makePaneHead(tab);
    /* A split pane sits next to its group, so the group stays one tab. */
    var slot = -1;
    if (tab.group) {
      for (var ti = 0; ti < tabs.length; ti++) {
        if (tabs[ti].group === tab.group) slot = ti;
      }
    }
    if (slot >= 0) tabs.splice(slot + 1, 0, tab);
    else tabs.push(tab);
    panesByKey.set(paneKey, tab);
    /* Clicking into a split pane makes it the active one, so the tab title,
       quick commands and shortcuts follow the pane the user is typing in. */
    var claim = function () {
      if (!tab.closed && activeTab !== tab && tabs.indexOf(tab) >= 0) activate(tab);
    };
    pane.addEventListener('pointerdown', claim);
    pane.addEventListener('focusin', claim);
    if (tab.cwd) lastLaunchCwd = tab.cwd;
    activate(tab);
    tab.splitCtl = makePaneFloat(tab);
    if (tab.group) updateSplitControls(tab.group);

    if (typeof window.Terminal !== 'function') {
      host.appendChild(el('div', 'side-empty', 'xterm.js global Terminal is missing'));
      toast('error', 'Terminal engine failed to load.');
      return tab;
    }

    var term;
    try {
      term = new window.Terminal({
        fontFamily: termFont(),
        fontSize: 14,
        lineHeight: 1.2,
        letterSpacing: 0,
        fontWeight: '500',
        fontWeightBold: '700',
        cursorStyle: 'block',
        cursorBlink: true,
        minimumContrastRatio: 4.5,
        scrollback: 2000,
        scrollSensitivity: 3,
        /* Instant wheel scrolling: the animated variant kept re-scheduling
           frames and felt laggy on software-rendered WebKitGTK. */
        smoothScrollDuration: 0,
        macOptionIsMeta: true,
        /* xterm's default link handler opens window.open after a scary
           confirm(). A link an agent prints (a login page, docs) opens in
           the system's default browser, where the user's accounts live; the
           in-app browser is the fallback if that fails. */
        linkHandler: {
          activate: function (event, uri) {
            if (event && event.preventDefault) event.preventDefault();
            var url = normalizeUrl(uri);
            if (!url) return;
            /* call() resolves null on failure instead of rejecting. */
            call('openExternal', { url: url }, { quiet: true }).then(function (res) {
              if (res) setLast('Opened in your browser \u00b7 ' + url);
              else EVENTS.browserNav({ url: url, open: true });
            });
          }
        },
        theme: termTheme()
      });
    } catch (err) {
      toast('error', 'Terminal failed to start: ' + message(err));
      return tab;
    }
    tab.term = term;

    if (window.FitAddon && typeof window.FitAddon.FitAddon === 'function') {
      try {
        tab.fit = new window.FitAddon.FitAddon();
        term.loadAddon(tab.fit);
      } catch (err) {
        tab.fit = null;
        toast('warn', 'Terminal fit is unavailable: ' + message(err));
      }
    } else {
      toast('warn', 'Terminal auto-fit is unavailable.');
    }

    try {
      term.open(host);
    } catch (err) {
      toast('error', 'Terminal failed to mount: ' + message(err));
      return tab;
    }

    /* WebGL draws glyphs at the pixel grid instead of laying out DOM spans, so
       text stays crisp at fractional scale factors. Falls back to xterm's DOM
       renderer when the context is unavailable (software GL, Xvfb, old driver). */
    if (!softwareRendering && window.WebglAddon && typeof window.WebglAddon.WebglAddon === 'function') {
      try {
        var gl = new window.WebglAddon.WebglAddon();
        term.loadAddon(gl);
        gl.onContextLoss(function () {
          traceLine({ kind: 'webgl', state: 'context-lost' });
          try { gl.dispose(); } catch (err) { /* already gone */ }
        });
        tab.webgl = gl;
        traceLine({ kind: 'webgl', state: 'active' });
      } catch (err) {
        tab.webgl = null;
        traceLine({ kind: 'webgl', state: 'fallback-dom', error: message(err) });
      }
    }

    focusTerm(tab);

    /* Orca: the tab shows the terminal's own title (OSC 0/2), minus the
       status glyphs agents put in front, which the status icon already says.
       A name the user typed wins; a worker keeps its handoff name. The
       registry title is left alone, so `omnix agent send <title>` still
       finds the pane. */
    if (typeof term.onTitleChange === 'function') {
      term.onTitleChange(function (raw) {
        if (tab.closed || tab.exited) return;
        applyTitleStatus(tab, raw);
        var text = stripTitleGlyphs(raw);
        if (text === (tab.liveTitle || '')) return;
        tab.liveTitle = text;
        if (tab.customTitle || tab.handoff || tab.titleTimer) return;
        // Apply status immediately, but don't re-layout the strip for every
        // frame of a changing title. Always paint the latest title on trailing edge.
        var delay = (tab.titlePaintedAt || 0) + 100 - Date.now();
        if (delay <= 0) {
          tab.titlePaintedAt = Date.now();
          paintPaneTitle(tab);
        } else {
          tab.titleTimer = setTimeout(function () {
            tab.titleTimer = 0;
            tab.titlePaintedAt = Date.now();
            paintPaneTitle(tab);
          }, delay);
        }
      });
    }

    term.onData(function (data) {
      /* typing can beat the spawn reply; hold keystrokes until the pty exists */
      if (tab.exited || tab.readOnly || tab.status === 'queued') return;
      /* Typing in the composer is not a turn. Only Enter (or answering a
         permission prompt) starts one; a hooked agent reports it itself. */
      if (!tab.hooked && (/[\r\n]/.test(data) || tab.status === 'approval')) {
        noteInput(tab);
      } else {
        tab.lastKeyAt = Date.now();
      }
      if (!tab.spawned) {
        var queued = tab.pendingWrites || '';
        if (queued.length < 4096) tab.pendingWrites = (queued + data).slice(0, 4096);
        return;
      }
      call('ptyWrite', { paneKey: paneKey, data: data }, { quiet: true });
    });

    term.onResize(function () {
      pushResize(tab);
    });

    if (typeof ResizeObserver === 'function') {
      try {
        tab.ro = new ResizeObserver(function () {
          if (paneOnScreen(tab)) scheduleFit(tab);
          else tab.needsFit = true;
        });
        tab.ro.observe(host);
      } catch (err) {
        tab.ro = null;
      }
    }

    scheduleFit(tab);

    /* A control-spawned handoff already owns its pty; attach without a second
       spawn and let the host deliver the brief. */
    if (opts.attach) {
      tab.spawned = true;
      pushResize(tab);
      renderWorkers();
      noteCheckout(tab.cwd);
      return tab;
    }

    var spawning = call('ptySpawn', spawnArgs(opts, paneKey, title)).then(function (res) {
      if (tab.closed) {
        if (res) call('ptyKill', { paneKey: paneKey }, { quiet: true });
        return;
      }
      if (!res || (opts.teamLaunch && res.paneKey !== paneKey)) {
        closeTab(tab);
        return;
      }
      if (tab.exited) return;
      tab.spawned = true;
      /* The host names a fresh Claude session up front; keep its id so
         handoff, copy, and resume work before any lookup. */
      if (res.sessionId && !tab.sessionId) tab.sessionId = res.sessionId;
      rememberTrackedSession(res.trackedSession);
      if (res.fresh && tab.term) {
        tab.term.write('\x1b[38;5;244m--- previous session unavailable, started fresh ---\x1b[0m\r\n');
      }
      pushResize(tab);
      updateWorkingMarks();
      if (tab.pendingWrites) {
        var queued = tab.pendingWrites;
        tab.pendingWrites = '';
        call('ptyWrite', { paneKey: paneKey, data: queued }, { quiet: true });
      }
      if (tab.handoffBrief && tab.term) {
        tab.term.write('\x1b[38;5;244m[omnix] handoff brief: ' +
          tab.handoffBrief + '\x1b[0m\r\n');
      }
      if (tab.handoffPrompt) queueHandoffPrompt(tab);
      if (res.pid != null) setLast('Terminal started (PID ' + res.pid + ')');
      publishPane(tab);
      renderWorkers();
      noteCheckout(tab.cwd);
    });
    if (opts.teamLaunch) tab.spawning = spawning;

    return tab;
  }

  /* A pane can open in a worktree made after the sidebar last read `.git`
     (Resume in Worktree, a CLI handoff, Move to worktree). Re-read the
     project list once so the new checkout gets its own row instead of the
     agent landing under the primary folder. */
  var checkoutTimer = null;
  function noteCheckout(cwd) {
    if (!cwd) return;
    var owner = projectForPath(cwd);
    var p = null;
    for (var i = 0; i < savedProjects.length; i++) {
      if (savedProjects[i] && normPath(savedProjects[i].path) === owner) p = savedProjects[i];
    }
    var trees = p && Array.isArray(p.worktrees) ? p.worktrees : [];
    if (!trees.length || p.kind === 'folder') return;
    var tree = worktreeFor(trees, cwd);
    if (tree && (!tree.primary || normPath(cwd) === normPath(tree.path))) return;
    if (checkoutTimer) clearTimeout(checkoutTimer);
    checkoutTimer = setTimeout(guard(function () {
      checkoutTimer = null;
      return refreshProjects();
    }), 300);
  }

  /* The new agent TUI must be in raw mode before the brief can be typed in.
     Its first output is the signal; a short fallback covers silent starts.
     Bracketed paste keeps the transcript lines from submitting one by one. */
  function queueHandoffPrompt(tab) {
    if (!tab || !tab.handoffPrompt) return;
    tab.handoffTimer = setTimeout(send, 3500);

    function send() {
      if (tab.closed || tab.exited || !tab.handoffPrompt) return;
      clearTimeout(tab.handoffTimer);
      tab.handoffSend = null;
      var text = tab.handoffPrompt;
      var onSent = tab.onHandoffSent;
      tab.handoffPrompt = null;
      tab.onHandoffSent = null;
      var paste = '\x1b[200~' + text + '\x1b[201~';
      call('ptyWrite', { paneKey: tab.paneKey, data: paste }).then(function (res) {
        if (!res || tab.closed || tab.exited) return;
        /* A strict TUI needs a separate Enter after its bracketed paste. */
        tab.handoffTimer = setTimeout(function () {
          if (tab.closed || tab.exited) return;
          call('ptyWrite', { paneKey: tab.paneKey, data: '\r' }).then(function (submitted) {
            if (!submitted || tab.closed || tab.exited) return;
            noteInput(tab);
            toast('ok', 'Handoff prompt submitted to ' + tab.title);
            if (typeof onSent === 'function') onSent();
          });
        }, 1200);
      });
    }

    tab.handoffSend = send;
  }

  function focusTerm(tab) {
    if (!tab || tab.kind !== 'terminal' || !tab.term || tab.closed) return;
    if (tab !== activeTab) return;
    try { tab.term.focus(); } catch (err) { /* terminal not mounted yet */ }
  }

  function scheduleFit(tab) {
    if (!tab || tab.kind !== 'terminal' || tab.closed) return;
    if (tab.fitQueued) return;
    tab.fitQueued = true;
    var run = function () {
      tab.fitQueued = false;
      if (tab.closed || !tab.term) return;
      if (!paneOnScreen(tab)) {
        tab.needsFit = true;
        return;
      }
      tab.needsFit = false;
      if (tab.fit) {
        try { tab.fit.fit(); } catch (err) { /* container not measurable yet */ }
      }
      pushResize(tab);
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  function pushResize(tab) {
    if (!tab || !tab.term || tab.closed) return;
    if (!tab.spawned || tab.status === 'queued') return;
    var cols = tab.term.cols;
    var rows = tab.term.rows;
    if (!cols || !rows) return;
    if (tab.lastCols === cols && tab.lastRows === rows) return;
    tab.lastCols = cols;
    tab.lastRows = rows;
    call('ptyResize', { paneKey: tab.paneKey, cols: cols, rows: rows }, { quiet: true });
  }

  function b64ToBytes(value) {
    if (typeof value !== 'string' || value === '') return null;
    try {
      if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(value);
      var bin = window.atob(value);
      var out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (err) {
      toast('error', 'Terminal data is not valid base64.');
      return null;
    }
  }

  /* ---------- browser ---------- */

  var browser = {
    loadedUrl: '',
    pending: null,
    fetchSeq: 0,
    url: '',
    engine: 'native',
    lastRect: null
  };

  function browserSlot() {
    if (browser.engine !== 'native' || !activeTab || activeTab.kind !== 'browser') return null;
    var r = $('browser-native').getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return null;
    return {
      x: Math.round(r.x), y: Math.round(r.y),
      width: Math.round(r.width), height: Math.round(r.height)
    };
  }

  function normalizeUrl(raw) {
    var value = String(raw == null ? '' : raw).trim();
    if (!value) return null;
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value) || /^(localhost|[\w.-]+\.[\w.-]+):\d+(?:[/?#]|$)/i.test(value)) {
      value = 'https://' + value;
    }
    if (!/^https?:\/\/[^/]/i.test(value) || /[\s\\\x00-\x1f\x7f]/.test(value)) return null;
    try {
      return new URL(value).hostname ? value : null;
    } catch (_) {
      return null;
    }
  }

  function browserControls(state) {
    $('browser-back').disabled = !state || !state.back;
    $('browser-forward').disabled = !state || !state.forward;
    $('browser-reload').disabled = !browser.loadedUrl;
  }

  function openBrowserNative(rect) {
    var url = browser.url;
    if (browser.pending && browser.pending.url === url) return browser.pending.done;
    var request = { url: url };
    browser.pending = request;
    browser.loadedUrl = '';
    browserControls(null);
    browser.lastRect = null;
    /* Never show a native child until its open reply still matches the tab. */
    request.done = rpc('browserOpen', { url: url, rect: rect, visible: false }).then(function (res) {
      if (!res.url) throw new Error(res.message || 'Browser open failed');
      if (browser.pending !== request) return null;
      browser.pending = null;
      browser.loadedUrl = url;
      browserControls(null);
      var slot = browserSlot();
      syncBrowserBounds(slot);
      if (slot) setLast('Browser: ' + url);
      return res;
    }).catch(function (err) {
      if (browser.pending !== request) return null;
      closeBrowser();
      browser.url = ''; // Keep input for manual retry, not every resize.
      toast('error', 'Browser: ' + message(err));
      return null;
    });
    return request.done;
  }

  function closeBrowser() {
    if (browser.loadedUrl || browser.pending) call('browserClose', {}, { quiet: true });
    browser.pending = null;
    browser.loadedUrl = '';
    browserControls(null);
    browser.lastRect = null;
    browser.fetchSeq++;
  }

  function syncBrowserBounds(rect) {
    if (!browser.loadedUrl) return;
    var prev = browser.lastRect;
    if (prev === rect || (prev && rect && prev.x === rect.x && prev.y === rect.y &&
        prev.width === rect.width && prev.height === rect.height)) return;
    browser.lastRect = rect;
    call('browserBounds', { rect: rect || prev, visible: !!rect }, { quiet: true });
  }

  function syncBrowser() {
    var rect = browserSlot();
    if (rect && browser.url && browser.url !== browser.loadedUrl) return openBrowserNative(rect);
    syncBrowserBounds(rect);
  }

  function onBrowserOpen() {
    var url = normalizeUrl($('browser-url').value);
    if (!url) {
      toast('warn', 'Enter an http or https URL.');
      return Promise.resolve(null);
    }
    $('browser-url').value = url;
    browser.url = url;

    if (browser.engine === 'lightpanda') {
      var pre = $('browser-text');
      if (!pre) return Promise.resolve(null);
      pre.hidden = false;
      pre.textContent = 'Fetching ' + url + '…';
      setLast('Fetching ' + url);
      var seq = ++browser.fetchSeq;
      return rpc('browserFetch', { url: url, dump: 'markdown' }).then(function (res) {
        if (seq !== browser.fetchSeq) return null;
        if (typeof res.text !== 'string') throw new Error(res.message || 'Fetch returned no text');
        pre.textContent = res.text || '(empty document)';
        setLast('Fetched ' + url);
        return res;
      }).catch(function (err) {
        if (seq !== browser.fetchSeq) return null;
        pre.textContent = 'Fetch failed: ' + message(err);
        return null;
      });
    }

    var rect = browserSlot();
    if (rect) return openBrowserNative(rect);
  }

  function onEngineChange() {
    var engine = $('browser-engine').value === 'lightpanda' ? 'lightpanda' : 'native';
    if (engine === browser.engine) return;
    browser.engine = engine;
    closeBrowser();
    var pre = $('browser-text');
    if (pre) {
      pre.hidden = true;
      pre.textContent = '';
    }
    setLast('Engine: ' + engine);
    return syncBrowser();
  }

  /* ---------- first-run setup and support ---------- */

  var setupInfo = null;
  var SETUP_LAST_STEP = 4;
  var setupStep = 0;
  var setupAgents = [];
  var setupSaving = false;
  var setupSeen = false;

  function setupRenderAgents() {
    var box = $('setup-agents');
    if (!box) return;
    box.textContent = '';
    setupAgents = [];
    for (var i = 0; i < agentsInfo.length; i++) {
      var agent = agentsInfo[i];
      if (agent.profile || agent.plugin || agent.available === false) continue;
      var row = el('label', 'setup-agent');
      var input = el('input');
      input.type = 'checkbox';
      input.id = 'setup-agent-' + agent.name;
      input.checked = agent.enabled !== false;
      var text = el('span', 'setup-agent-text');
      text.appendChild(el('span', 'setup-agent-name', agentLabel(agent.name)));
      text.appendChild(el('span', 'setup-agent-bin mono', agent.bin || agent.name));
      row.appendChild(text);
      row.appendChild(input);
      box.appendChild(row);
      setupAgents.push({
        name: agent.name,
        enabled: agent.enabled !== false,
        box: input
      });
    }
    box.hidden = !setupAgents.length;
  }

  function setupRenderAgentNote() {
    $('setup-agents-note').textContent = translateUi(setupAgents.length
      ? 'You can change which agents appear later in Settings.'
      : 'No agent CLI was found yet. Omnix still works as a terminal and browser; install a CLI later.');
  }

  function setupRender() {
    setupRenderAgentNote();
    for (var i = 0; i <= SETUP_LAST_STEP; i++) {
      $('setup-step-' + i).hidden = i !== setupStep;
      var dot = $('setup-dot-' + i);
      dot.classList.toggle('is-active', i === setupStep);
      dot.classList.toggle('is-done', i < setupStep);
    }
    var back = $('setup-back');
    if (back) back.hidden = setupStep === 0;
    var skip = $('setup-skip');
    if (skip) skip.hidden = setupStep === SETUP_LAST_STEP;
    var next = $('setup-next');
    if (next) next.textContent = translateUi(setupStep === SETUP_LAST_STEP ? 'Start Omnix' : 'Continue');
    var index = setupStep + 1;
    var total = SETUP_LAST_STEP + 1;
    $('setup-step-note').textContent = UI_LANG === 'id'
      ? 'Langkah ' + index + ' dari ' + total
      : 'Step ' + index + ' of ' + total;
  }

  function setupShowStep(index) {
    setupStep = index;
    setupRender();
    var step = $('setup-step-' + index);
    var heading = step.querySelector('h3');
    if (heading) heading.focus();
  }

  function setupOpen(state, force) {
    if (!force && setupSeen) return;
    setupSeen = true;
    setupInfo = state || setupInfo;
    setupSaving = false;
    var project = $('setup-project');
    if (project) project.value = '';
    $('setup-project-error').textContent = '';
    $('setup-agents-error').hidden = true;
    setupRenderAgents();
    var modal = $('setup-modal');
    if (modal) modal.hidden = false;
    setLast('First-run setup');
    setupShowStep(0);
  }

  function setupBack() {
    if (setupSaving || setupStep === 0) return;
    setupShowStep(setupStep - 1);
  }

  function setupNext() {
    if (setupSaving) return;
    if (setupStep < SETUP_LAST_STEP) {
      setupShowStep(setupStep + 1);
      return;
    }
    return setupFinish();
  }

  function setupBrowse() {
    var input = $('setup-project');
    var start = input && input.value ? input.value.trim() : appRoot;
    return rpc('pickFolder', { path: start || '' }).then(function (res) {
      if (res && res.path && input) {
        input.value = res.path;
        if (input.focus) input.focus();
      }
      return res;
    }, function (failure) {
      toast('error', 'Folder picker: ' + message(failure));
    });
  }

  function setupProjectPending(path) {
    if (!path) return Promise.resolve(null);
    for (var i = 0; i < savedProjects.length; i++) {
      if (pathKey(savedProjects[i].path) === pathKey(path)) {
        return Promise.resolve(savedProjects[i]);
      }
    }
    return saveProject(path);
  }

  async function setupAgentsSave() {
    for (var i = 0; i < setupAgents.length; i++) {
      var entry = setupAgents[i];
      var enabled = entry.box.checked;
      if (enabled === entry.enabled) continue;
      await rpc('agentEnable', { agent: entry.name, enabled: enabled });
      entry.enabled = enabled;
      var live = findAgent(entry.name);
      if (live) live.enabled = enabled;
      fillAgentPicker('opencode2');
    }
  }

  async function setupFinish() {
    if (setupSaving) return;
    setupSaving = true;
    var projectError = $('setup-project-error');
    var agentError = $('setup-agents-error');
    var error = projectError;
    var step = 1;
    projectError.textContent = '';
    agentError.hidden = true;
    try {
      var picked = await setupProjectPending($('setup-project').value.trim());
      error = agentError;
      step = 2;
      await setupAgentsSave();
      error = null;
      var res = await rpc('setupComplete', {});
      setupInfo = res.setup;
      hideModal($('setup-modal'));
      setLast('Setup complete');
      toast('ok', translateUi('Omnix is ready'));
      if (picked) revealProject(picked);
    } catch (failure) {
      if (error) {
        error.textContent = message(failure);
        error.hidden = false;
        setupShowStep(step);
      }
      toast('error', 'Setup: ' + message(failure));
    } finally {
      setupSaving = false;
    }
  }

  function setupSkip() {
    if (setupSaving) return;
    setupSaving = true;
    rpc('setupComplete', {}).then(function (res) {
      setupSaving = false;
      setupInfo = (res && res.setup) || setupInfo;
      hideModal($('setup-modal'));
      setLast('Setup skipped');
    }, function (failure) {
      setupSaving = false;
      toast('error', 'Setup: ' + message(failure));
    });
  }

  function openSupport() {
    return call('supportOpen', {}).then(function (res) {
      if (res) setLast('Support page opened');
      return res;
    });
  }

  function openRepo() {
    EVENTS.browserNav({ url: REPO_URL, open: true });
  }

  function openSetupAgain() {
    return rpc('setupReset', {}).then(function (res) {
      setupInfo = res && res.setup ? res.setup : setupInfo;
      setupSeen = false;
      setupOpen(setupInfo, true);
      return res;
    }, function (failure) {
      toast('error', 'Setup: ' + message(failure));
    });
  }

  /* ---------- agent settings ---------- */

  var agentSettingsData = null;
  var settingsSection = 'agents';
  var pluginsData = null;
  var pluginCatalogData = null;
  var devData = null;

  function openAgentSettings() {
    return openSettings('agents');
  }

  function openPluginsSettings() {
    return openSettings('plugins');
  }

  function openDevSettings() {
    return openSettings('dev');
  }

  function openSettings(section) {
    closeTabMenu();
    var tab = openStatic('settings');
    setSettingsSection(section || 'agents');
    return tab;
  }

  function setSettingsSection(section, labelsOnly) {
    var meta = {
      general: {
        title: 'General',
        crumb: 'General',
        hint: 'Choose your language and agent notifications.',
        search: 'Search settings'
      },
      agents: {
        title: 'Agents',
        crumb: 'Agents',
        hint: 'Choose which CLIs Omnix may launch and how they start.',
        refresh: 'Refresh',
        search: 'Search settings'
      },
      plugins: {
        title: 'Plugins',
        crumb: 'Plugins',
        hint: 'Install only what you need. A plugin process starts when you call it, then exits.',
        refresh: 'Refresh',
        search: 'Search installed plugins'
      },
      dev: {
        title: 'Kembangkan Omnix',
        crumb: 'Kembangkan Omnix',
        hint: 'Let an agent work in its own worktree. You decide when a build is installed.',
        refresh: 'Refresh',
        search: 'Search builds and tasks'
      },
      about: {
        title: 'About & Support',
        crumb: 'About & Support',
        hint: 'Version, license, and a way to keep Omnix moving.',
        refresh: 'Refresh',
        search: 'Search settings'
      }
    };
    if (!meta[section]) section = 'agents';
    settingsSection = section;
    var navs = document.querySelectorAll('.settings-nav-item[data-settings]');
    for (var i = 0; i < navs.length; i++) {
      var on = navs[i].dataset && navs[i].dataset.settings === section;
      if (on) navs[i].classList.add('is-active');
      else navs[i].classList.remove('is-active');
      navs[i].setAttribute('aria-current', on ? 'page' : 'false');
    }
    var paneIds = {
      general: 'settings-general',
      agents: 'settings-agents',
      plugins: 'settings-plugins',
      dev: 'settings-dev',
      about: 'settings-about'
    };
    for (var key in paneIds) {
      if (!Object.prototype.hasOwnProperty.call(paneIds, key)) continue;
      var pane = $(paneIds[key]);
      if (pane) pane.hidden = key !== section;
    }
    var crumb = $('settings-crumb');
    if (crumb) crumb.textContent = translateUi('Settings') + ' / ' + translateUi(meta[section].crumb);
    var title = $('settings-title');
    if (title) title.textContent = translateUi(meta[section].title);
    var hint = $('agent-settings-meta');
    if (hint) hint.textContent = translateUi(meta[section].hint);
    var refresh = $('agent-settings-refresh');
    if (refresh) {
      refresh.hidden = section === 'general';
      refresh.textContent = translateUi('Refresh');
      refresh.title = translateUi('Reload') + ' ' + translateUi(meta[section].title);
    }
    var search = $('settings-search');
    if (search) {
      if (search.parentNode) search.parentNode.hidden = section === 'general';
      if (!labelsOnly) search.value = '';
      search.placeholder = translateUi(meta[section].search);
    }
    if (!labelsOnly) loadSettingsSection();
  }

  function loadSettingsSection() {
    if (settingsSection === 'general') return;
    if (settingsSection === 'plugins') return loadPlugins();
    if (settingsSection === 'dev') return loadDev();
    if (settingsSection === 'about') return renderAboutSettings();
    return loadAgentSettings();
  }

  function settingsSearchChanged() {
    if (settingsSection === 'plugins') renderPlugins(pluginsData);
    else if (settingsSection === 'dev') renderDev(devData);
    else if (settingsSection === 'about' || settingsSection === 'general') return;
    else renderAgentSettings(agentSettingsData);
  }

  function renderAboutSettings() {
    var version = $('app-version');
    var node = $('about-version');
    if (node) {
      node.textContent = version && version.textContent ? version.textContent : '?';
    }
    var state = $('about-setup-state');
    if (state) {
      state.textContent = setupInfo && setupInfo.completedAt
        ? 'Last completed ' + new Date(setupInfo.completedAt * 1000).toLocaleDateString()
        : 'Not completed on this workspace yet.';
    }
    return Promise.resolve(null);
  }

  function loadAgentSettings() {
    return call('agentSettings', {}).then(function (res) {
      if (!res) return null;
      agentSettingsData = res;
      var perms = $('agent-default-perms');
      if (perms) {
        perms.value = res.defaults && res.defaults.fullAccess ? 'full' : 'ask';
      }
      var path = $('agent-settings-path');
      if (path) {
        path.textContent = res.path || '';
        path.title = res.path || '';
      }
      renderAgentSettings(res);
      if (!$('usage-modal').hidden) renderUsage();
      return res;
    }).catch(function (err) {
      toast('error', 'Agent settings: ' + message(err));
    });
  }

  function agentCmdLine(agent, defaults) {
    var parts = [agent.bin || agent.name];
    if (agent.args) parts.push(String(agent.args).trim());
    if (defaults && defaults.fullAccess && agent.fullAccessFlag) parts.push(agent.fullAccessFlag);
    return '$ ' + parts.join(' ');
  }

  function agentMatches(agent, query) {
    if (!query) return true;
    var hay = (agentLabel(agent.name) + ' ' + agent.name + ' ' + (agent.bin || '')).toLowerCase();
    return hay.indexOf(query.toLowerCase()) >= 0;
  }

  function settingsGroup(title, hint) {
    var head = el('div', 'set-group');
    head.appendChild(el('span', 'set-group-title', title));
    if (hint) head.appendChild(el('span', 'set-group-hint', hint));
    return head;
  }

  function renderAgentSettings(res) {
    var box = $('agent-settings');
    if (!box) return;
    box.textContent = '';
    var data = res || agentSettingsData || {};
    var list = Array.isArray(data.agents) ? data.agents : [];
    var defaults = data.defaults || {};
    var search = $('settings-search');
    var query = search ? String(search.value || '').trim() : '';

    var installed = list.filter(function (a) {
      return a && a.available !== false && agentMatches(a, query);
    });
    var missing = list.filter(function (a) {
      return a && a.available === false && agentMatches(a, query);
    });
    var installedAll = list.filter(function (a) { return a && a.available !== false; });
    var missingAll = list.filter(function (a) { return a && a.available === false; });

    var meta = $('agent-settings-meta');
    if (meta) {
      meta.textContent = installedAll.length + ' installed \u00b7 ' +
        missingAll.length + ' available to install' +
        (query ? ' \u00b7 filtered by "' + query + '"' : '') +
        '. Changes save automatically.';
    }

    box.appendChild(settingsGroup('Installed',
      installedAll.length + ' CLI' + (installedAll.length === 1 ? '' : 's') + ' on this machine'));
    if (!installed.length) {
      box.appendChild(el('p', 'side-empty',
        query ? 'No installed agent matches "' + query + '".'
          : 'No agent CLIs detected. Install one, then press Refresh.'));
    }
    for (var i = 0; i < installed.length; i++) {
      box.appendChild(agentSettingsRow(installed[i], defaults, true));
      var profiles = Array.isArray(data.profiles) ? data.profiles : [];
      for (var k = 0; k < profiles.length; k++) {
        if (profiles[k].base === installed[i].name && agentMatches(profiles[k], query)) {
          box.appendChild(agentProfileRow(profiles[k], defaults, installed[i]));
        }
      }
    }

    box.appendChild(settingsGroup('Available to install',
      'Install the CLI, then press Refresh'));
    if (!missing.length) {
      box.appendChild(el('p', 'side-empty',
        missingAll.length ? 'No available agent matches "' + query + '".'
          : 'Every known agent CLI is already installed.'));
    }
    for (var j = 0; j < missing.length; j++) {
      box.appendChild(agentSettingsRow(missing[j], defaults, false));
    }
  }

  function agentSettingsRow(agent, defaults, installed) {
    var row = el('div', 'agent-row' +
      (agent.enabled === false ? ' is-disabled' : '') +
      (installed ? '' : ' is-missing'));
    row.dataset.name = agent.name;

    var main = el('div', 'agent-main');
    var title = el('div', 'agent-title');
    title.appendChild(iconNode(agent.name, 'agent-mark'));
    title.appendChild(el('span', 'agent-name', agentLabel(agent.name)));
    title.appendChild(el('span', 'tag agent-kind', 'CLI'));
    if (!installed) title.appendChild(el('span', 'agent-missing-tag', 'Not Detected'));
    main.appendChild(title);
    var cmd = el('code', 'agent-cmd mono', agentCmdLine(agent, defaults));
    main.appendChild(cmd);
    row.appendChild(main);

    if (!installed) {
      row.appendChild(el('span', 'agent-install-hint', 'Install to enable'));
      return row;
    }

    var more = el('button', 'icon-btn agent-more');
    more.type = 'button';
    more.title = 'Launch options';
    more.setAttribute('aria-label', 'Launch options for ' + agentLabel(agent.name));
    more.setAttribute('aria-expanded', 'false');
    more.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
      '<circle cx="12" cy="5" r="1.7"/><circle cx="12" cy="12" r="1.7"/>' +
      '<circle cx="12" cy="19" r="1.7"/></svg>';
    row.appendChild(more);

    var sw = el('label', 'switch');
    sw.title = agent.enabled === false ? 'Enable ' + agentLabel(agent.name)
      : 'Disable ' + agentLabel(agent.name);
    var cb = el('input');
    cb.type = 'checkbox';
    cb.checked = agent.enabled !== false;
    cb.setAttribute('aria-label', sw.title);
    sw.appendChild(cb);
    sw.appendChild(el('span', 'switch-track'));
    cb.addEventListener('change', guard(function () {
      return setAgentEnabled(agent, !!cb.checked, row, cb);
    }));
    row.appendChild(sw);

    var details = el('div', 'agent-details');
    details.hidden = true;
    more.addEventListener('click', guard(function () {
      details.hidden = !details.hidden;
      more.setAttribute('aria-expanded', details.hidden ? 'false' : 'true');
    }));

    var state = el('span', 'set-state is-saved', agent.enabled === false ? 'Disabled' : 'Enabled');
    var argsInput = settingsField(details, 'Arguments', agent.args,
      '--dangerously-skip-permissions',
      function () { saveLaunch(agent, argsInput, envInput, state, cmd); },
      'Whitespace separates arguments. Stored per workspace.');
    var envInput = settingsField(details, 'Environment', agent.env,
      'KEY=value KEY=value',
      function () { saveLaunch(agent, argsInput, envInput, state, cmd); },
      'Merged into the agent process environment.');
    var foot = el('div', 'agent-detail-foot');
    foot.appendChild(el('span', 'set-path mono', 'Command overrides apply on the next launch.'));
    foot.appendChild(state);
    details.appendChild(foot);
    details.appendChild(agentProfileAdder(agent.name));
    row.appendChild(details);
    return row;
  }

  function agentProfileAdder(base) {
    var wrap = el('div', 'agent-profile-add');
    wrap.appendChild(el('span', 'set-field-label', 'Add account profile'));
    var input = el('input', 'input');
    input.type = 'text';
    input.placeholder = 'profile id, e.g. akun2';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', 'New profile id for ' + agentLabel(base));
    var add = button('Add profile', 'btn sm', function () {
      var id = String(input.value || '').trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) {
        toast('warn', 'Profile id: 1-48 chars, lowercase letters, digits, hyphen.');
        return;
      }
      add.disabled = true;
      rpc('agentSettingsSave', {
        agent: base + ':' + id,
        createOnly: true,
        label: id,
        args: '',
        env: '',
        configDir: '',
        shareProjects: false
      }).then(function (res) {
        add.disabled = false;
        if (!res) return;
        input.value = '';
        toast('ok', 'Profile added: ' + base + ':' + id);
        return loadAgentSettings();
      }, function (err) {
        add.disabled = false;
        toast('error', 'Add profile: ' + message(err));
      });
    });
    add.type = 'button';
    wrap.appendChild(input);
    wrap.appendChild(add);
    wrap.appendChild(el('span', 'set-field-help',
      'Claude, Codex, OpenCode, OMP, and Antigravity profiles get their own login folder.'));
    return wrap;
  }

  function agentProfileRow(profile, defaults, base) {
    var row = el('div', 'agent-row agent-profile-row' +
      (profile.enabled === false ? ' is-disabled' : '') +
      (profile.available === false ? ' is-missing' : ''));
    row.dataset.name = profile.name;

    var main = el('div', 'agent-main');
    var title = el('div', 'agent-title');
    var badge = profileBadge(profile.name, 'agent-profile-badge');
    if (badge) title.appendChild(badge);
    var nameNode = el('span', 'agent-name', profile.label || profile.profile);
    title.appendChild(nameNode);
    title.appendChild(el('span', 'tag agent-kind', 'PROFILE'));
    if (profile.available === false) {
      title.appendChild(el('span', 'agent-missing-tag', 'Not Detected'));
    }
    main.appendChild(title);
    var cmd = el('code', 'agent-cmd mono', profileCommand(profile, base, defaults));
    main.appendChild(cmd);

    var login = button('Login profile', 'btn sm agent-login', function () {
      openProfileLogin(profile.name, profile.isolatesLogin === false);
    });
    login.type = 'button';
    login.title = 'Open a terminal signed in as ' + profile.name;
    main.appendChild(login);
    row.appendChild(main);

    var more = el('button', 'icon-btn agent-more');
    more.type = 'button';
    more.title = 'Profile options';
    more.setAttribute('aria-label', 'Profile options for ' + profile.name);
    more.setAttribute('aria-expanded', 'false');
    more.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
      '<circle cx="12" cy="5" r="1.7"/><circle cx="12" cy="12" r="1.7"/>' +
      '<circle cx="12" cy="19" r="1.7"/></svg>';
    row.appendChild(more);

    var sw = el('label', 'switch');
    sw.title = profile.enabled === false ? 'Enable ' + profile.name : 'Disable ' + profile.name;
    var cb = el('input');
    cb.type = 'checkbox';
    cb.checked = profile.enabled !== false;
    cb.setAttribute('aria-label', sw.title);
    sw.appendChild(cb);
    sw.appendChild(el('span', 'switch-track'));
    cb.addEventListener('change', guard(function () {
      return setAgentEnabled(profile, !!cb.checked, row, cb);
    }));
    row.appendChild(sw);

    var details = el('div', 'agent-details');
    details.hidden = true;
    more.addEventListener('click', guard(function () {
      details.hidden = !details.hidden;
      more.setAttribute('aria-expanded', details.hidden ? 'false' : 'true');
    }));

    var state = el('span', 'set-state is-saved', 'Saved');
    var argsInput;
    var envInput;
    var labelInput;
    var dirInput;
    var shareCb;
    function save() {
      state.textContent = 'Saving';
      state.className = 'set-state is-saving';
      rpc('agentSettingsSave', {
        agent: profile.name,
        label: labelInput ? labelInput.value : profile.label,
        configDir: dirInput ? dirInput.value : profile.configDir,
        shareProjects: shareCb ? !!shareCb.checked : !!profile.shareProjects,
        args: argsInput ? argsInput.value : profile.args,
        env: envInput ? envInput.value : profile.env
      }).then(function (res) {
        if (!res) return null;
        profile.label = labelInput ? labelInput.value.trim() : profile.label;
        profile.configDir = dirInput ? dirInput.value.trim() : profile.configDir;
        profile.shareProjects = shareCb ? !!shareCb.checked : profile.shareProjects;
        profile.args = argsInput ? argsInput.value : profile.args;
        profile.env = envInput ? envInput.value : profile.env;
        nameNode.textContent = profile.label || profile.profile;
        cmd.textContent = profileCommand(profile, base, defaults);
        state.textContent = 'Saved';
        state.className = 'set-state is-saved';
        return res;
      }, function (err) {
        state.textContent = 'Not saved';
        state.className = 'set-state is-error';
        toast('error', 'Save failed: ' + message(err));
        return null;
      });
    }

    labelInput = settingsField(details, 'Display name', profile.label || '',
      profile.profile, save, 'Shown in the tab and the Agents panel.');
    if (profile.supportsConfig !== false) {
      dirInput = settingsField(details, 'Login folder', profile.configDir || '',
        profile.configDir || '', save,
        'Empty uses ~/.omnix/profiles/' + profile.base + '/' + profile.profile + '.');
    } else if (profile.nativeProfile) {
      details.appendChild(el('p', 'set-field-help',
        'Uses ' + profile.base + ' --profile ' + profile.profile +
        '; auth, sessions, settings, and caches live in ' +
        (profile.configDir || '~/.omp/profiles/' + profile.profile) + '.'));
    } else if (profile.loginEnv) {
      details.appendChild(el('p', 'set-field-help',
        'Uses ' + profile.loginEnv + '=' + profile.profile +
        '. Connect that account in the agent Plugins Manager, then click Login profile.'));
    } else {
      details.appendChild(el('p', 'set-field-help',
        'This agent has no official login-folder flag; its profile shares the main login.'));
    }
    argsInput = settingsField(details, 'Arguments', profile.args || '',
      '--dangerously-skip-permissions', save,
      'Profile arguments run after the base arguments.');
    envInput = settingsField(details, 'Environment', profile.env || '',
      'KEY=value KEY=value', save,
      'Merged into the agent process environment.');
    if (profile.base === 'claude') {
      var share = el('label', 'set-field agent-share');
      share.appendChild(el('span', 'set-field-label', 'Share project memory'));
      var shareRow = el('span', 'agent-share-row');
      shareCb = el('input');
      shareCb.type = 'checkbox';
      shareCb.checked = !!profile.shareProjects;
      shareCb.addEventListener('change', guard(save));
      shareRow.appendChild(shareCb);
      shareRow.appendChild(el('span', 'hint', 'Symlink the base account\u2019s projects/ into this profile.'));
      share.appendChild(shareRow);
      details.appendChild(share);
    }
    var foot = el('div', 'agent-detail-foot');
    var remove = button('Delete profile', 'btn sm', function () {
      rpc('agentProfileDelete', { agent: profile.name }).then(function (res) {
        if (!res) return null;
        toast('ok', 'Profile removed: ' + profile.name);
        return loadAgentSettings();
      }, function (err) {
        toast('error', 'Delete failed: ' + message(err));
      });
    });
    remove.type = 'button';
    remove.title = 'Remove this profile from Settings; its login folder is left on disk';
    foot.appendChild(remove);
    foot.appendChild(el('span', 'set-path mono', 'Login folder is never deleted.'));
    foot.appendChild(state);
    details.appendChild(foot);
    row.appendChild(details);
    return row;
  }

  function profileCommand(profile, base, defaults) {
    var parts = [(base && base.bin) || profile.base];
    if (profile.args) parts.push(String(profile.args).trim());
    if (defaults && defaults.fullAccess && base && base.fullAccessFlag) {
      parts.push(base.fullAccessFlag);
    }
    return '$ ' + parts.join(' ');
  }

  function openProfileLogin(name, shared) {
    closeTabMenu();
    var profile = (agentSettingsData && Array.isArray(agentSettingsData.profiles))
      ? agentSettingsData.profiles.filter(function (p) { return p.name === name; })[0]
      : null;
    createTerminal({
      paneKey: 'login:' + name,
      agent: name,
      cwd: launchCwd(),
      title: 'Login ' + (profile ? (profile.label || profile.profile) : name),
      login: true
    });
    if (shared) {
      toast('warn', 'This profile shares the main login; its args and env still apply.');
    }
    setLast('Login: ' + name);
  }

  function saveLaunch(agent, argsInput, envInput, state, cmd) {
    state.textContent = 'Saving';
    state.className = 'set-state is-saving';
    rpc('agentSettingsSave', {
      agent: agent.name,
      args: argsInput ? argsInput.value : '',
      env: envInput ? envInput.value : ''
    }).then(function (res) {
      if (!res) return;
      agent.args = argsInput ? argsInput.value : '';
      agent.env = envInput ? envInput.value : '';
      if (cmd) cmd.textContent = agentCmdLine(agent,
        (agentSettingsData && agentSettingsData.defaults) || {});
      state.textContent = 'Saved';
      state.className = 'set-state is-saved';
    }, function (err) {
      state.textContent = 'Not saved';
      state.className = 'set-state is-error';
      toast('error', 'Save failed: ' + message(err));
    });
  }

  function setAgentEnabled(agent, enabled, row, cb) {
    return rpc('agentEnable', { agent: agent.name, enabled: enabled }).then(function (res) {
      if (!res) {
        if (cb) cb.checked = !enabled;
        return null;
      }
      agent.enabled = enabled;
      if (row && row.classList) {
        if (enabled) row.classList.remove('is-disabled');
        else row.classList.add('is-disabled');
      }
      for (var i = 0; i < agentsInfo.length; i++) {
        if (agentsInfo[i].name === agent.name) agentsInfo[i].enabled = enabled;
      }
      fillAgentPicker('opencode2');
      toast('ok', agentLabel(agent.name) + (enabled ? ' enabled' : ' disabled'));
      renderAgentSettings(agentSettingsData);
      return res;
    }, function (err) {
      if (cb) cb.checked = !enabled;
      toast('error', 'Enable failed: ' + message(err));
      return null;
    });
  }

  function settingsField(card, label, value, placeholder, save, help) {
    var wrap = el('label', 'set-field');
    wrap.appendChild(el('span', 'set-field-label', label));
    var input = el('input', 'input mono set-input');
    input.type = 'text';
    input.value = value || '';
    input.placeholder = placeholder;
    input.spellcheck = false;
    input.autocomplete = 'off';
    var timer = null;
    input.addEventListener('input', function () {
      if (timer) clearTimeout(timer);
      timer = setTimeout(save, 500);
    });
    wrap.appendChild(input);
    if (help) wrap.appendChild(el('span', 'set-field-help', help));
    card.appendChild(wrap);
    return input;
  }

  /* ---------- plugins ---------- */

  function settingsSwitch(checked, title, onChange) {
    var wrap = el('label', 'switch');
    wrap.title = title;
    var cb = el('input');
    cb.type = 'checkbox';
    cb.checked = !!checked;
    cb.setAttribute('aria-label', title);
    cb.addEventListener('change', guard(function () {
      return onChange(!!cb.checked, cb);
    }));
    wrap.appendChild(cb);
    wrap.appendChild(el('span', 'switch-track'));
    return wrap;
  }

  function pluginRequested(plugin) {
    return Array.isArray(plugin.requested) ? plugin.requested : [];
  }

  function pluginGranted(plugin) {
    return Array.isArray(plugin.granted) ? plugin.granted : [];
  }

  function pluginMatches(plugin, query) {
    if (!query) return true;
    var hay = [
      plugin.name,
      plugin.description,
      plugin.author,
      (plugin.kinds || []).join(' ')
    ].join(' ').toLowerCase();
    return hay.indexOf(query) >= 0;
  }

  function loadPlugins() {
    return call('plugins', {}).then(function (res) {
      if (!res) return null;
      pluginsData = res;
      renderPlugins(res);
      return res;
    });
  }

  function renderPlugins(res) {
    var box = $('plugin-list');
    if (!box) return;
    box.textContent = '';
    var data = res || pluginsData || {};
    var list = Array.isArray(data.plugins) ? data.plugins : [];
    var search = $('settings-search');
    var query = search ? String(search.value || '').trim().toLowerCase() : '';
    var shown = list.filter(function (plugin) { return pluginMatches(plugin, query); });

    if (data.catalogNote) {
      var note = $('plugin-catalog-note');
      if (note) note.textContent = data.catalogNote;
    }
    var note = $('plugin-catalog-note');
    if (note) {
      note.textContent = 'Katalog: ' + (data.catalog || 'public GitHub index') +
        ' \u00b7 data: ' + (data.path || '-') +
        ' \u00b7 plugin hanya berjalan saat dipanggil.';
    }
    var hint = $('agent-settings-meta');
    if (hint) {
      hint.textContent = list.length + ' plugin terpasang' +
        (query ? ' \u00b7 filter "' + query + '"' : '') +
        '. Proses plugin tidak hidup di latar belakang.';
    }

    box.appendChild(settingsGroup('Terpasang',
      list.length ? list.length + ' folder plugin' : 'belum ada plugin'));
    if (!shown.length) {
      box.appendChild(el('p', 'side-empty',
        list.length ? 'Tidak ada plugin yang cocok dengan "' + query + '".'
          : 'Belum ada plugin. Pasang dari folder, arsip .tar.gz, atau katalog.'));
      return;
    }
    for (var i = 0; i < shown.length; i++) {
      box.appendChild(pluginRow(shown[i]));
    }
  }

  function pluginRow(plugin) {
    var row = el('div', 'plugin-row' +
      (plugin.enabled === false ? ' is-disabled' : '') +
      (plugin.error ? ' is-error' : ''));
    var head = el('div', 'plugin-head');
    var title = el('div', 'plugin-title');
    title.appendChild(el('span', 'plugin-name', plugin.name));
    if (plugin.version) title.appendChild(el('span', 'tag plugin-kind', 'v' + plugin.version));
    var kinds = Array.isArray(plugin.kinds) ? plugin.kinds : [];
    for (var k = 0; k < kinds.length; k++) {
      title.appendChild(el('span', 'tag plugin-kind', kinds[k]));
    }
    if (!plugin.installed) title.appendChild(el('span', 'agent-missing-tag', 'Tidak dikenal'));
    if (plugin.error) title.appendChild(el('span', 'agent-missing-tag', 'Manifest rusak'));
    head.appendChild(title);

    var controls = el('div', 'plugin-controls');
    if (plugin.installed) {
      controls.appendChild(settingsSwitch(plugin.enabled !== false,
        plugin.enabled === false ? 'Aktifkan ' + plugin.name : 'Nonaktifkan ' + plugin.name,
        function (on, cb) {
          return pluginAction(on ? 'enable' : 'disable', plugin.name, []).then(function (res) {
            if (!res && cb) cb.checked = !on;
            return res;
          });
        }));
    }
    head.appendChild(controls);
    row.appendChild(head);

    if (plugin.description) row.appendChild(el('p', 'plugin-desc', plugin.description));
    var meta = [];
    if (plugin.author) meta.push(plugin.author);
    if (plugin.license) meta.push(plugin.license);
    if (plugin.api) meta.push('API ' + plugin.api);
    if (plugin.source) meta.push(plugin.source);
    if (plugin.sha256) meta.push('sha256 ' + String(plugin.sha256).slice(0, 12));
    if (meta.length) row.appendChild(el('div', 'plugin-meta mono', meta.join(' \u00b7 ')));

    var requested = pluginRequested(plugin);
    var perms = el('div', 'plugin-perms');
    perms.appendChild(el('span', 'set-field-label', 'Izin'));
    if (!requested.length) {
      perms.appendChild(el('span', 'plugin-none', 'Tidak meminta izin'));
    } else {
      for (var p = 0; p < requested.length; p++) {
        perms.appendChild(pluginPermChip(plugin, requested[p]));
      }
    }
    row.appendChild(perms);
    if (plugin.permissions && requested.length) {
      row.appendChild(el('div', 'plugin-note', plugin.permissions));
    }

    var actions = el('div', 'plugin-actions');
    var panels = pluginPanels.filter(function (panel) {
      return panel && panel.plugin === plugin.name;
    });
    for (var pi = 0; pi < panels.length; pi++) {
      actions.appendChild(pluginActionButton('Buka panel: ' + (panels[pi].title || panels[pi].name),
        function (panel) {
          return function () { return openPluginPanel(panel.plugin, panel.name); };
        }(panels[pi])));
    }
    var commands = pluginCommands.filter(function (command) {
      return String(command[0] || '').split(':')[0] === plugin.name;
    });
    for (var ci = 0; ci < commands.length; ci++) {
      actions.appendChild(pluginActionButton(commands[ci][1] || commands[ci][0],
        function (command) {
          return function () { return runPluginCommand(command[0], command[1]); };
        }(commands[ci])));
    }
    if (plugin.installed) {
      actions.appendChild(pluginRemoveButton(plugin));
    }
    if (actions.children.length) row.appendChild(actions);
    return row;
  }

  function pluginActionButton(label, run) {
    var btn = button(label, 'btn sm', run);
    btn.type = 'button';
    return btn;
  }

  function pluginPermChip(plugin, key) {
    var granted = pluginGranted(plugin).indexOf(key) >= 0;
    var label = key + (granted ? ' \u2713' : ' \u2717');
    var chip = button(label, 'perm-chip' + (granted ? ' is-granted' : ''), function () {
      return pluginAction(granted ? 'revoke' : 'grant', plugin.name, [key]);
    });
    chip.title = granted ? 'Cabut izin ' + key : 'Beri izin ' + key;
    return chip;
  }

  function pluginRemoveButton(plugin) {
    var armed = false;
    var timer = 0;
    var btn = el('button', 'btn sm danger', 'Hapus');
    btn.type = 'button';
    btn.addEventListener('click', guard(function () {
      if (!armed) {
        armed = true;
        btn.textContent = 'Yakin hapus?';
        timer = setTimeout(function () {
          armed = false;
          btn.textContent = 'Hapus';
        }, 4000);
        return;
      }
      clearTimeout(timer);
      return pluginAction('remove', plugin.name, []);
    }));
    return btn;
  }

  function pluginAction(action, name, names, timeout) {
    var label = action === 'remove' ? 'Plugin dihapus' :
      action === 'grant' ? 'Izin diberikan' :
        action === 'revoke' ? 'Izin dicabut' :
          action === 'enable' ? 'Plugin diaktifkan' :
            action === 'disable' ? 'Plugin dinonaktifkan' : 'Plugin diperbarui';
    return rpc('pluginAction', {
      action: action,
      name: name || '',
      names: names || []
    }, timeout || 60000).then(function (res) {
      if (action === 'search' || action === 'doctor') return res;
      toast('ok', label + ': ' + (name || ''));
      return refreshAppInfo().then(loadPlugins);
    }, function (err) {
      toast('error', 'Plugin: ' + message(err));
      return null;
    });
  }

  function installPlugin(source) {
    var value = String(source || '').trim();
    if (!value) {
      toast('warn', 'Isi nama katalog, folder plugin, atau file .tar.gz.');
      return Promise.resolve(null);
    }
    var btn = $('plugin-install-btn');
    if (btn) btn.disabled = true;
    return pluginAction('install', value, [], 180000).then(function (res) {
      if (btn) btn.disabled = false;
      if (res) toast('ok', 'Terpasang: ' + value + '. Jalankan hanya saat dibutuhkan.');
      return res;
    });
  }

  function searchPluginCatalog(query) {
    var input = $('plugin-search');
    var value = String(query == null ? (input ? input.value : '') : query).trim();
    var box = $('plugin-catalog');
    if (box) {
      box.textContent = '';
      box.appendChild(el('p', 'side-empty', 'Mencari katalog...'));
    }
    return pluginAction('search', value, [], 30000).then(function (res) {
      if (!res) return null;
      pluginCatalogData = res;
      renderPluginCatalog(res);
      return res;
    });
  }

  function renderPluginCatalog(res) {
    var box = $('plugin-catalog');
    if (!box) return;
    box.textContent = '';
    var rows = Array.isArray(res && res.plugins) ? res.plugins : [];
    box.appendChild(settingsGroup('Katalog',
      res && res.catalog ? res.catalog : (rows.length + ' hasil')));
    if (!rows.length) {
      box.appendChild(el('p', 'side-empty', 'Katalog tidak mengembalikan plugin.'));
      return;
    }
    for (var i = 0; i < rows.length; i++) {
      box.appendChild(catalogRow(rows[i]));
    }
  }

  function catalogRow(entry) {
    var row = el('div', 'plugin-row catalog-row');
    var head = el('div', 'plugin-head');
    var title = el('div', 'plugin-title');
    title.appendChild(el('span', 'plugin-name', entry.name));
    if (entry.version) title.appendChild(el('span', 'tag plugin-kind', 'v' + entry.version));
    var kinds = Array.isArray(entry.kinds) ? entry.kinds : [];
    for (var k = 0; k < kinds.length; k++) {
      title.appendChild(el('span', 'tag plugin-kind', kinds[k]));
    }
    head.appendChild(title);
    var controls = el('div', 'plugin-controls');
    var installed = entry.installed || null;
    var label = installed
      ? (installed === entry.version ? 'Terpasang' : 'Perbarui')
      : 'Pasang';
    var btn = pluginActionButton(label, function () {
      return pluginAction(installed ? 'update' : 'install', entry.name, [], 180000);
    });
    if (installed === entry.version) btn.disabled = true;
    controls.appendChild(btn);
    head.appendChild(controls);
    row.appendChild(head);
    if (entry.description) row.appendChild(el('p', 'plugin-desc', entry.description));
    var meta = [];
    if (entry.author) meta.push(entry.author);
    if (entry.license) meta.push(entry.license);
    if (entry.permissions) meta.push(entry.permissions);
    if (entry.sha256) meta.push('sha256 ' + String(entry.sha256).slice(0, 12));
    if (meta.length) row.appendChild(el('div', 'plugin-meta mono', meta.join(' \u00b7 ')));
    return row;
  }

  var panelState = null;

  function openPluginPanel(plugin, panel) {
    return rpc('pluginPanel', { name: plugin, panel: panel || '' }, 15000).then(function (info) {
      if (!info) return null;
      var frame = $('plugin-panel-frame');
      var title = $('plugin-panel-title');
      var source = $('plugin-panel-source');
      if (title) title.textContent = info.title || info.name || 'Plugin panel';
      if (source) source.textContent = info.url || '';
      if (frame) frame.setAttribute('src', info.url || 'about:blank');
      panelState = { plugin: info.plugin, name: info.name, frame: frame };
      showModal($('plugin-panel-modal'));
      return info;
    }, function (err) {
      toast('error', 'Panel: ' + message(err));
      return null;
    });
  }

  function closePluginPanel() {
    var frame = $('plugin-panel-frame');
    if (frame) frame.setAttribute('src', 'about:blank');
    panelState = null;
    hideModal($('plugin-panel-modal'));
  }

  function showPluginOutput(title, result, note) {
    var head = $('plugin-output-title');
    if (head) head.textContent = title || 'Plugin output';
    var pre = $('plugin-output-pre');
    if (pre) {
      var text = '';
      if (typeof result === 'string') text = result;
      else if (result == null) text = 'Selesai tanpa output.';
      else {
        try { text = JSON.stringify(result, null, 2); }
        catch (err) { text = String(result); }
      }
      pre.textContent = text;
    }
    var foot = $('plugin-output-note');
    if (foot) foot.textContent = note || '';
    showModal($('plugin-output-modal'));
  }

  function showPluginError(title, err) {
    showPluginOutput(title, { error: message(err) }, 'Plugin tidak menghasilkan jawaban.');
  }

  function runPluginCommand(fullName, title) {
    var text = String(fullName || '');
    var at = text.indexOf(':');
    if (at <= 0) {
      toast('warn', 'Nama perintah plugin tidak lengkap.');
      return Promise.resolve(null);
    }
    var plugin = text.slice(0, at);
    var command = text.slice(at + 1);
    setLast('Plugin: ' + text);
    return rpc('pluginRun', {
      name: plugin,
      command: command,
      args: []
    }, 180000).then(function (res) {
      showPluginOutput(title || text, res, text);
      return res;
    }, function (err) {
      showPluginError(title || text, err);
      return null;
    });
  }

  /* The sandboxed panel may only answer through this narrow bridge. Nothing
     from the frame is trusted beyond a method name and JSON params. */
  window.addEventListener('message', function (ev) {
    var data = ev && ev.data;
    if (!data || data.omnixPanel !== true) return;
    if (!panelState || !panelState.frame) return;
    if (ev.source !== panelState.frame.contentWindow) return;
    if (data.ready || !data.method) return;
    var frame = panelState.frame;
    var plugin = panelState.plugin;
    var id = data.id;
    var reply = function (ok, payload) {
      try {
        frame.contentWindow.postMessage({
          omnixPanelReply: true,
          id: id,
          ok: ok,
          result: ok ? payload : null,
          error: ok ? null : payload
        }, '*');
      } catch (err) { /* frame went away */ }
    };
    rpc('pluginPanelCall', {
      name: plugin,
      method: String(data.method),
      params: data.params || {}
    }, 60000).then(function (res) {
      reply(true, res);
    }, function (err) {
      reply(false, { message: message(err) });
    });
  });

  /* ---------- self-development ---------- */

  function fillDevAgents() {
    var select = $('dev-agent');
    if (!select) return;
    var current = select.value;
    select.textContent = '';
    var order = ['codex', 'claude', 'antigravity'];
    var rows = agentsInfo.slice();
    for (var o = 0; o < order.length; o++) {
      var found = false;
      for (var r = 0; r < rows.length; r++) {
        if (rows[r].name === order[o]) found = true;
      }
      if (!found) rows.push({ name: order[o], bin: order[o], available: false, enabled: true });
    }
    rows.sort(function (a, b) {
      var ai = order.indexOf(a.name);
      var bi = order.indexOf(b.name);
      if (ai < 0) ai = 99;
      if (bi < 0) bi = 99;
      return ai - bi || String(a.name).localeCompare(String(b.name));
    });
    var first = '';
    for (var i = 0; i < rows.length; i++) {
      var agent = rows[i];
      var usable = agent.available !== false && agent.enabled !== false;
      var opt = el('option', null,
        (agentDisplay(agent) || agent.name) +
        (usable ? '' : ' \u00b7 tidak siap'));
      opt.value = agent.name;
      if (!usable) opt.disabled = true;
      else if (!first) first = agent.name;
      select.appendChild(opt);
    }
    var pick = current || first || 'codex';
    select.value = pick;
  }

  function loadDev() {
    return call('devStatus', {}).then(function (res) {
      if (!res) return null;
      devData = res;
      fillDevAgents();
      renderDev(res);
      return res;
    });
  }

  function renderDev(res) {
    var data = res || devData || {};
    var builds = Array.isArray(data.builds) ? data.builds : [];
    var tasks = Array.isArray(data.tasks) ? data.tasks : [];
    var search = $('settings-search');
    var query = search ? String(search.value || '').trim().toLowerCase() : '';
    var hint = $('agent-settings-meta');
    if (hint) {
      var installed = data.installed && data.installed.build ? data.installed.build : null;
      hint.textContent = builds.length + ' build \u00b7 ' + tasks.length + ' tugas' +
        (installed ? ' \u00b7 terpasang ' + installed : '') +
        (query ? ' \u00b7 filter "' + query + '"' : '');
    }
    var restore = $('dev-restore-btn');
    if (restore) restore.disabled = !data.previous;

    var tasksBox = $('dev-tasks');
    if (tasksBox) {
      tasksBox.textContent = '';
      var shownTasks = tasks.filter(function (task) {
        if (!query) return true;
        return [task.name, task.agent, task.branch, task.worktree, task.status, task.outcome]
          .join(' ').toLowerCase().indexOf(query) >= 0;
      });
      tasksBox.appendChild(settingsGroup('Tugas',
        data.devHome ? 'home terpisah: ' + data.devHome : 'worktree agent'));
      if (!shownTasks.length) {
        tasksBox.appendChild(el('p', 'side-empty', 'Belum ada tugas. Tulis brief lalu buat tugas.'));
      }
      for (var t = 0; t < shownTasks.length; t++) {
        tasksBox.appendChild(devTaskRow(shownTasks[t]));
      }
    }

    var buildsBox = $('dev-builds');
    if (buildsBox) {
      buildsBox.textContent = '';
      var shownBuilds = builds.filter(function (build) {
        if (!query) return true;
        return [build.id, build.branch, build.commit, build.worktree]
          .join(' ').toLowerCase().indexOf(query) >= 0;
      });
      buildsBox.appendChild(settingsGroup('Build',
        data.installed && data.installed.build
          ? 'terpasang: ' + data.installed.build
          : 'belum ada build yang dipasang'));
      if (!shownBuilds.length) {
        buildsBox.appendChild(el('p', 'side-empty', 'Belum ada build. Tekan Build release.'));
      }
      for (var b = 0; b < shownBuilds.length; b++) {
        buildsBox.appendChild(devBuildRow(shownBuilds[b], data));
      }
    }
  }

  function devTaskRow(task) {
    var row = el('div', 'plugin-row dev-row');
    var head = el('div', 'plugin-head');
    var title = el('div', 'plugin-title');
    title.appendChild(el('span', 'plugin-name', task.name || 'dev task'));
    title.appendChild(el('span', 'tag plugin-kind', task.agent || 'agent'));
    var state = task.closed ? 'closed' : (task.status || task.outcome || 'journaled');
    title.appendChild(el('span', 'tag plugin-kind', state));
    head.appendChild(title);
    var controls = el('div', 'plugin-controls');
    controls.appendChild(pluginActionButton('Buka terminal', function () {
      return openDevTask(task);
    }));
    controls.appendChild(pluginActionButton('Build', function () {
      return devJob('Build ' + task.name, 'devBuild', { workspace: task.worktree });
    }));
    head.appendChild(controls);
    row.appendChild(head);
    var meta = [task.branch, task.worktree].filter(Boolean).join(' \u00b7 ');
    if (meta) row.appendChild(el('div', 'plugin-meta mono', meta));
    return row;
  }

  function devBuildRow(build, data) {
    var row = el('div', 'plugin-row dev-row');
    var head = el('div', 'plugin-head');
    var title = el('div', 'plugin-title');
    title.appendChild(el('span', 'plugin-name', build.id));
    title.appendChild(el('span', 'tag plugin-kind', build.profile || 'release'));
    if (data && data.installed && data.installed.build === build.id) {
      title.appendChild(el('span', 'tag plugin-kind', 'terpasang'));
    }
    head.appendChild(title);
    var controls = el('div', 'plugin-controls');
    controls.appendChild(pluginActionButton('Jalankan', function () {
      return devJob('Jalankan ' + build.id, 'devRun', { build: build.id });
    }));
    controls.appendChild(pluginActionButton('Pasang build ini', function () {
      return rpc('devInstall', { build: build.id }, 60000).then(function (res) {
        if (!res) return null;
        toast('ok', res.message || 'Build terpasang. Restart Omnix untuk memakainya.');
        return loadDev();
      }, function (err) {
        toast('error', 'Pasang build: ' + message(err));
        return null;
      });
    }));
    head.appendChild(controls);
    row.appendChild(head);
    var meta = [
      build.branch,
      build.commit,
      build.size ? (build.size / 1048576).toFixed(1) + ' MiB' : '',
      build.built_at ? relTime(build.built_at) : '',
      build.sha256 ? 'sha256 ' + String(build.sha256).slice(0, 12) : ''
    ].filter(Boolean).join(' \u00b7 ');
    if (meta) row.appendChild(el('div', 'plugin-meta mono', meta));
    var path = el('div', 'plugin-note mono', build.binary || '');
    path.title = build.binary || '';
    row.appendChild(path);
    return row;
  }

  function openDevTask(task) {
    if (!task || !task.name) return Promise.resolve(null);
    return rpc('devTaskInfo', { name: task.name }, 15000).then(function (res) {
      if (!res || !res.record) return null;
      return openDevTaskRecord(res.record, res.brief);
    }, function (err) {
      toast('error', 'Buka tugas: ' + message(err));
      return null;
    });
  }

  function openDevTaskRecord(record, brief) {
    if (!record) return null;
    var deliver = function (queued) {
      return rpc('devTaskDelivered', {
        name: record.name,
        paneKey: 'dev:' + record.name,
        queued: !!queued
      }, 15000).then(function () { return loadDev(); }, function () { return null; });
    };
    var tab = createTerminal({
      paneKey: 'dev:' + record.name,
      agent: record.agent,
      cwd: record.worktree,
      title: record.name,
      handoff: record.name,
      handoffBrief: record.name,
      handoffPrompt: brief || '',
      onHandoffSent: brief ? function () { return deliver(false); } : null
    });
    if (tab && tab.paneKey) {
      deliver(!!brief);
    }
    return tab;
  }

  function createDevTask() {
    var brief = $('dev-brief');
    var agent = $('dev-agent');
    var value = brief ? String(brief.value || '').trim() : '';
    if (!value) {
      toast('warn', 'Tulis brief terlebih dahulu.');
      return Promise.resolve(null);
    }
    var btn = $('dev-task-btn');
    if (btn) btn.disabled = true;
    var meta = $('dev-task-meta');
    if (meta) meta.textContent = 'Membuat worktree dan brief...';
    return rpc('devTask', {
      brief: value,
      agent: agent ? agent.value : 'codex'
    }, 120000).then(function (res) {
      if (btn) btn.disabled = false;
      if (!res || !res.record) {
        if (meta) meta.textContent = 'Tugas tidak dibuat.';
        return null;
      }
      if (brief) brief.value = '';
      if (meta) meta.textContent = 'Tugas dibuat di ' + res.record.worktree + '.';
      toast('ok', 'Tugas dibuat: ' + res.record.name);
      openDevTaskRecord(res.record, res.brief);
      return loadDev();
    }, function (err) {
      if (btn) btn.disabled = false;
      if (meta) meta.textContent = 'Gagal: ' + message(err);
      toast('error', 'Tugas: ' + message(err));
      return null;
    });
  }

  function devJob(label, cmd, args) {
    var output = $('dev-output');
    if (output) {
      output.hidden = false;
      output.textContent = label + '...';
    }
    setLast(label);
    return rpc(cmd, args || {}, 1800000).then(function (res) {
      if (output) {
        output.hidden = false;
        try { output.textContent = JSON.stringify(res, null, 2); }
        catch (err) { output.textContent = String(res); }
      }
      toast('ok', label + ' selesai');
      return loadDev();
    }, function (err) {
      if (output) {
        output.hidden = false;
        output.textContent = label + ' gagal:\n' + message(err);
      }
      toast('error', label + ': ' + message(err));
      return null;
    });
  }

  /* ---------- search ---------- */

  var resumeSeq = 0;

  function resumeSession(s) {
    if (!s || !s.agent || !s.sessionId) {
      toast('warn', 'This session has no agent or ID.');
      return null;
    }
    var key = sessionIdentity(s);
    var existing = tabs.find(function (tab) {
      return tab.kind === 'terminal' && !tab.closed && !tab.exited &&
        !tab.readOnly && sessionIdentity(tab) === key;
    });
    if (existing) {
      activate(existing);
      return existing;
    }
    // A new PTY needs its own key: the old process can still deliver its exit event.
    return createTerminal({
      paneKey: 'resume:' + (++resumeSeq),
      agent: s.agent,
      sessionId: s.sessionId,
      cwd: s.cwd || null,
      title: s.title || agentLabel(s.agent) + ' ' + shortId(s.sessionId)
    });
  }

  function renderHit(hit) {
    var item = el('li', 'hit');

    var top = el('div', 'hit-top');
    top.appendChild(el('span', 'hit-agent', hit.agent || '?'));
    top.appendChild(el('span', 'hit-title', hit.title || '(untitled)'));
    var resume = button('Resume', 'btn sm', function () {
      resumeSession(hit);
    });
    top.appendChild(resume);
    item.appendChild(top);

    if (hit.sessionId || hit.cwd) {
      var meta = el('div', 'hit-meta mono');
      var bits = [];
      if (hit.sessionId) bits.push(hit.sessionId);
      if (hit.cwd) bits.push(hit.cwd);
      meta.textContent = bits.join('  ');
      meta.title = meta.textContent;
      item.appendChild(meta);
    }

    if (hit.snippet) item.appendChild(el('div', 'hit-snippet', hit.snippet));
    if (hit.resumeCommand) item.appendChild(el('div', 'hit-cmd mono', hit.resumeCommand));

    return item;
  }

  var searchSeq = 0;
  function runSearch(ev) {
    if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
    var query = $('search-query').value.trim();
    if (!query) {
      toast('warn', 'Enter a search query.');
      return Promise.resolve(null);
    }
    var args = { query: query, limit: 20 };
    var agent = $('search-agent').value;
    if (agent) args.agent = agent;
    if ($('search-conversation').checked) args.conversation = true;

    var seq = ++searchSeq;
    $('search-results').textContent = '';
    $('search-meta').textContent = 'Searching\u2026';
    setLast('Search: ' + query);
    return rpc('historySearch', args).then(function (res) {
      if (seq !== searchSeq) return null;
      setLast('Search complete');
      var list = $('search-results');
      var meta = $('search-meta');
      var hits = Array.isArray(res.hits) ? res.hits : [];
      meta.textContent = hits.length + ' hit' + (hits.length === 1 ? '' : 's') + ' for "' + query + '"';
      if (!hits.length) {
        list.appendChild(el('li', 'side-empty', 'no matches'));
        return res;
      }
      for (var i = 0; i < hits.length; i++) list.appendChild(renderHit(hits[i]));
      return res;
    }, function (err) {
      if (seq !== searchSeq) return null;
      $('search-meta').textContent = 'Search failed';
      toast('error', 'Search failed: ' + message(err));
      setLast('Search failed');
      return null;
    });
  }

  /* ---------- handoff to another agent ---------- */

  /* Agent marks are inlined Lobe (@lobehub/icons-static-svg) and Simple Icons
     SVGs. Inlining keeps the shell working offline and lets every mark
     inherit currentColor, so themes and the disabled state both apply. */
  var ICONS = {
    'antigravity': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z"></path></svg>`,
    'browser': `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><circle cx="8" cy="8" r="5.4"/><path d="M2.6 8h10.8"/><path d="M8 2.6c1.65 1.55 2.5 3.4 2.5 5.4S9.65 12.45 8 13.4C6.35 12.45 5.5 10.6 5.5 8S6.35 4.15 8 2.6Z"/></svg>`,
    'claude': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"></path></svg>`,
    'codex': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path clip-rule="evenodd" d="M8.086.457a6.105 6.105 0 013.046-.415c1.333.153 2.521.72 3.564 1.7a.117.117 0 00.107.029c1.408-.346 2.762-.224 4.061.366l.063.03.154.076c1.357.703 2.33 1.77 2.918 3.198.278.679.418 1.388.421 2.126a5.655 5.655 0 01-.18 1.631.167.167 0 00.04.155 5.982 5.982 0 011.578 2.891c.385 1.901-.01 3.615-1.183 5.14l-.182.22a6.063 6.063 0 01-2.934 1.851.162.162 0 00-.108.102c-.255.736-.511 1.364-.987 1.992-1.199 1.582-2.962 2.462-4.948 2.451-1.583-.008-2.986-.587-4.21-1.736a.145.145 0 00-.14-.032c-.518.167-1.04.191-1.604.185a5.924 5.924 0 01-2.595-.622 6.058 6.058 0 01-2.146-1.781c-.203-.269-.404-.522-.551-.821a7.74 7.74 0 01-.495-1.283 6.11 6.11 0 01-.017-3.064.166.166 0 00.008-.074.115.115 0 00-.037-.064 5.958 5.958 0 01-1.38-2.202 5.196 5.196 0 01-.333-1.589 6.915 6.915 0 01.188-2.132c.45-1.484 1.309-2.648 2.577-3.493.282-.188.55-.334.802-.438.286-.12.573-.22.861-.304a.129.129 0 00.087-.087A6.016 6.016 0 015.635 2.31C6.315 1.464 7.132.846 8.086.457zm-.804 7.85a.848.848 0 00-1.473.842l1.694 2.965-1.688 2.848a.849.849 0 001.46.864l1.94-3.272a.849.849 0 00.007-.854l-1.94-3.393zm5.446 6.24a.849.849 0 000 1.695h4.848a.849.849 0 000-1.696h-4.848z"></path></svg>`,
    'command': `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 3.6 8.6 8 4 12.4"/><path d="M9.4 12.4H12.4"/></svg>`,
    chevron: `<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 4.5 3 3 3-3"/></svg>`,
    'handoff': `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 8h8"/><path d="m7.5 4.5 3.5 3.5-3.5 3.5"/><path d="M13 3v10"/></svg>`,
    branch: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>`,
    team: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><circle cx="17.5" cy="10" r="2.5"/><path d="M15 20a5 5 0 0 1 6.5-4.8"/></svg>`,
    chat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H7l-4 3v-6a8 8 0 0 1 8-8h2a8 8 0 0 1 8 3z"/><path d="M8 10h8"/><path d="M8 14h5"/></svg>`,
    more: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg>`,
    copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
    trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/></svg>`,
    folder: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.4.6L12.5 6H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/></svg>`,
    file: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/></svg>`,
    'copilot': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M16.295 5.29l-0.242 0.986h-2.32c-1.721 0-3.22 1.197-3.638 2.902l-2.101 8.593H3.798c-2.44 0-4.229-2.342-3.637-4.761l2.106-8.612c0.557-2.274 2.556-3.87 4.85-3.87h5.54c2.44 0 4.23 2.343 3.638 4.761"></path><path d="M16.295 5.29l-0.242 0.986h-2.32c-1.721 0-3.22 1.197-3.638 2.902l-2.101 8.593H3.798c-2.44 0-4.229-2.342-3.637-4.761l2.106-8.612c0.557-2.274 2.556-3.87 4.85-3.87h5.54c2.44 0 4.23 2.343 3.638 4.761M7.752 18.758l0.242-0.986h2.321c1.72 0 3.22-1.197 3.637-2.903l2.102-8.593h4.196c2.439 0 4.228 2.343 3.637 4.762l-2.107 8.611c-0.556 2.274-2.555 3.87-4.85 3.87h-5.54c-2.44 0-4.229-2.342-3.638-4.761"></path><path d="M7.752 18.758l0.242-0.986h2.321c1.72 0 3.22-1.197 3.637-2.903l2.102-8.593h4.196c2.439 0 4.228 2.343 3.637 4.762l-2.107 8.611c-0.556 2.274-2.555 3.87-4.85 3.87h-5.54c-2.44 0-4.229-2.342-3.638-4.761"></path></svg>`,
    'cursor': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z"></path></svg>`,
    'gemini': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z"></path></svg>`,
    'grok': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M9.27 15.29l7.978-5.897c.391-.29.95-.177 1.137.272.98 2.369.542 5.215-1.41 7.169-1.951 1.954-4.667 2.382-7.149 1.406l-2.711 1.257c3.889 2.661 8.611 2.003 11.562-.953 2.341-2.344 3.066-5.539 2.388-8.42l.006.007c-.983-4.232.242-5.924 2.75-9.383.06-.082.12-.164.179-.248l-3.301 3.305v-.01L9.267 15.292M7.623 16.723c-2.792-2.67-2.31-6.801.071-9.184 1.761-1.763 4.647-2.483 7.166-1.425l2.705-1.25a7.808 7.808 0 00-1.829-1A8.975 8.975 0 005.984 5.83c-2.533 2.536-3.33 6.436-1.962 9.764 1.022 2.487-.653 4.246-2.34 6.022-.599.63-1.199 1.259-1.682 1.925l7.62-6.815"></path></svg>`,
    'kimi': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z"></path><path d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z"></path></svg>`,
    'kiro': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M4.594 6.677C6.67-2.226 18.746-2.211 21.16 6.632c.353 1.297 1.725 7.582-1.673 13.747-1.545 2.797-5.841 5.49-6.99 1.883C8.6 25.477 3.315 24.1 5.789 18.609l-.318.143c-3.57 1.305-3.863-1.208-3.173-2.513.45-.84.727-1.335.937-1.897.353-.975.458-1.568.593-2.498.27-1.837.277-3.607.765-5.167zm8.37.01a.92.92 0 00-.81.428c-.217.323-.33.825-.33 1.462 0 .705.15 1.89 1.14 1.89h.008c.757 0 1.214-.705 1.214-1.89 0-.622-.127-1.125-.367-1.455a1.014 1.014 0 00-.855-.435zm4.08 0a.92.92 0 00-.81.428c-.217.323-.33.825-.33 1.462 0 .705.15 1.89 1.14 1.89h.008c.757 0 1.215-.705 1.215-1.89 0-.622-.128-1.125-.368-1.455a1.014 1.014 0 00-.855-.435z"></path></svg>`,
    'opencode': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M16 6H8v12h8V6zm4 16H4V2h16v20z"></path></svg>`,
    'pi': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path clip-rule="evenodd" d="M1 1h16.5v11H12v5.5H6.5V23H1V1zm5.5 5.5V12H12V6.5H6.5z"></path><path d="M17.5 12H23v11h-5.5V12z"></path></svg>`,
    'qwen': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z"></path></svg>`,
    'rovo': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path d="M7.12 11.084a.683.683 0 00-1.16.126L.075 22.974a.703.703 0 00.63 1.018h8.19a.678.678 0 00.63-.39c1.767-3.65.696-9.203-2.406-12.52zM11.434.386a15.515 15.515 0 00-.906 15.317l3.95 7.9a.703.703 0 00.628.388h8.19a.703.703 0 00.63-1.017L12.63.38a.664.664 0 00-1.196.006z"/></svg>`,
    'terminal': `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4.5 6.1 8 3 11.5"/><path d="M8.6 11.5H13"/></svg>`,
    'command-code': `<svg viewBox="0 0 24 24" fill="currentColor" fill-rule="evenodd" aria-hidden="true"><path clip-rule="evenodd" d="M19.334 0a4.67 4.67 0 0 0-4.666 4.668v2H9.334v-2A4.67 4.67 0 0 0 4.668 0 4.67 4.67 0 0 0 0 4.668a4.67 4.67 0 0 0 4.668 4.665h2v5.334h-2A4.67 4.67 0 0 0 0 19.334 4.67 4.67 0 0 0 4.668 24a4.67 4.67 0 0 0 4.666-4.666v-2h5.334v2A4.67 4.67 0 0 0 19.334 24 4.67 4.67 0 0 0 24 19.334a4.67 4.67 0 0 0-4.666-4.667h-2V9.333h2A4.67 4.67 0 0 0 24 4.668 4.673 4.673 0 0 0 19.334 0m-2 6.666v-2c0-1.107.893-2 2-2s2 .893 2 2-.893 2-2 2zm-12.668 0c-1.107 0-2-.893-2-2s.893-2 2-2 2 .893 2 2v2zm4.666 8V9.334h5.334v5.334zm10.002 6.667c-1.107 0-2-.893-2-2v-2h2c1.107 0 2 .892 2 2 0 1.107-.893 2-2 2m-14.668 0c-1.107 0-2-.893-2-2 0-1.108.893-2 2-2h2v2c0 1.107-.893 2-2 2"></path></svg>`,
    'amp': `<img src="/agents/amp.svg" alt="">`,
    'aider': `<img src="/agents/aider.svg" alt="">`,
    'continue': `<img src="/agents/continue.svg" alt="" class="is-adaptive">`,
    'droid': `<img src="/agents/droid.svg" alt="">`,
    'forge': `<img src="/agents/forge.svg" alt="" class="is-adaptive">`,
    'goose': `<img src="/agents/goose.svg" alt="" class="is-adaptive">`,
    'junie': `<img src="/agents/junie.svg" alt="">`,
    'openhands': `<img src="/agents/openhands.svg" alt="" class="is-adaptive">`,
    'vibe': `<img src="/agents/vibe.svg" alt="">`,
    gear: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  };

  function iconKey(name) {
    var k = String(name == null ? '' : name).trim().toLowerCase().replace(/[\s_]+/g, '-');
    /* A profile (`codex:akun2`) wears its agent's mark; the profile badge
       next to the label tells the logins apart. */
    var colon = k.indexOf(':');
    if (colon > 0) k = k.slice(0, colon);
    if (k === 'opencode2') return 'opencode';
    if (k === 'qwen-code') return 'qwen';
    if (k === 'claude-code') return 'claude';
    return k;
  }

  /* One icon node for menus, project chips, and session rows: a brand SVG when
     the agent is known, otherwise the agent's initial in the same 16px box. */
  var AGENT_MARK = { omp: '\u03c0', openhands: 'OH', codebuff: '{}' };

  function iconNode(name, extra) {
    var key = iconKey(name);
    var mark = ICONS[key];
    var box = el('span', (mark ? 'icon' : 'icon is-mono') + (extra ? ' ' + extra : ''));
    if (mark) {
      box.innerHTML = mark;
      box.setAttribute('aria-hidden', 'true');
    } else {
      box.textContent = AGENT_MARK[key] ||
        String(name == null ? '?' : name).slice(0, 1).toUpperCase();
    }
    return box;
  }

  var AGENT_LABEL = {
    claude: 'Claude Code',
    codex: 'Codex',
    opencode: 'OpenCode',
    opencode2: 'OpenCode 2',
    omp: 'Oh My Pi',
    cursor: 'Cursor Agent',
    gemini: 'Gemini CLI',
    grok: 'Grok',
    copilot: 'GitHub Copilot',
    'qwen-code': 'Qwen Code',
    pi: 'Pi',
    kimi: 'Kimi',
    kiro: 'Kiro',
    antigravity: 'Antigravity',
    rovo: 'Rovo',
    'command-code': 'Command Code',
    amp: 'Amp',
    droid: 'Droid',
    crush: 'Crush',
    aider: 'Aider',
    goose: 'Goose',
    openhands: 'OpenHands',
    codebuff: 'Codebuff',
    plandex: 'Plandex',
    junie: 'Junie',
    'amazon-q': 'Amazon Q',
    continue: 'Continue',
    forge: 'Forge',
    vibe: 'Mistral Vibe'
  };

  function agentLabel(name) {
    var parts = agentParts(name);
    if (parts) return (AGENT_LABEL[parts.base] || parts.base) + ' \u00b7 ' + parts.profile;
    return AGENT_LABEL[name] || name;
  }

  function agentParts(name) {
    var text = String(name || '');
    var at = text.indexOf(':');
    if (at <= 0 || at === text.length - 1) return null;
    return { base: text.slice(0, at), profile: text.slice(at + 1) };
  }

  function agentDisplay(agent) {
    if (!agent) return '';
    var name = typeof agent === 'string' ? agent : agent.name;
    var parts = agentParts(name);
    if (parts) {
      var label = (agent && agent.label) || parts.profile;
      return (AGENT_LABEL[parts.base] || parts.base) + ' \u00b7 ' + label;
    }
    return AGENT_LABEL[name] || name;
  }

  function profileHue(text) {
    var hue = 0;
    for (var i = 0; i < text.length; i++) hue = (hue * 31 + text.charCodeAt(i)) % 360;
    return hue;
  }

  function profileBadge(name, cls) {
    var parts = agentParts(name);
    if (!parts) return null;
    var badge = el('span', cls || 'profile-badge', parts.profile.charAt(0).toUpperCase());
    badge.style.backgroundColor = 'hsl(' + profileHue(parts.profile) + ' 68% 42%)';
    badge.title = 'Profile ' + parts.profile;
    return badge;
  }

  var agentsInfo = [];
  var pluginCommands = [];
  var pluginPanels = [];
  var appRoot = '';
  var handoffSource = null;
  var handoffContext = 'focused';

  function agentBin(name) {
    for (var i = 0; i < agentsInfo.length; i++) {
      if (agentsInfo[i].name === name) return agentsInfo[i].bin || name;
    }
    return name;
  }

  /* opencode accepts its first turn as an argv value, so the TUI can start
     working without a bracketed-paste race. Other CLIs still get the paste. */
  function launchPrompt(agent, prompt) {
    var text = String(prompt || '');
    if (text && text.indexOf('OMNIX_HARNESS_GUIDE') < 0) {
      text = 'Read and follow the file named by OMNIX_HARNESS_GUIDE before working.\n\n' + text;
    }
    var base = String(agent || '').split(':')[0];
    var takesArgv = base === 'opencode' || base === 'opencode2';
    if (takesArgv && text && text.length <= 20000) {
      return { prompt: text, handoffPrompt: '' };
    }
    return { prompt: null, handoffPrompt: text };
  }

  function setAgents(list) {
    if (!Array.isArray(list) || !list.length) return;
    agentsInfo = list
      .filter(function (a) { return a && a.name; })
      .map(function (a) {
        return {
          name: String(a.name),
          bin: String(a.bin || a.name),
          available: a.available !== false,
          enabled: a.enabled !== false,
          label: String(a.label || ''),
          base: String(a.base || ''),
          profile: String(a.profile || ''),
          plugin: String(a.plugin || ''),
          supportsConfig: a.supportsConfig !== false
        };
      });
    fillAgentPicker('opencode2');
    fillAgents($('search-agent'), 'any agent', '');
    fillDevAgents();
  }

  /* The handoff target is a DOM listbox, not a native <select>. GTK gives a
     native select its own popup window, and that window survived minimizing
     the app. A DOM menu is clipped to this window and closes with it. */
  var handoffTarget = '';

  function findAgent(name) {
    for (var i = 0; i < agentsInfo.length; i++) {
      if (agentsInfo[i].name === name) return agentsInfo[i];
    }
    return null;
  }

  function fillAgentPicker(preferred) {
    var fallback = '';
    var pick = '';
    for (var i = 0; i < agentsInfo.length; i++) {
      var agent = agentsInfo[i];
      if (!agent.available || !agent.enabled) continue;
      if (!fallback) fallback = agent.name;
      if (!pick && (agent.name === handoffTarget || agent.name === preferred)) pick = agent.name;
    }
    setHandoffTarget(pick || fallback);
    buildHandoffOptions();
  }

  function buildHandoffOptions() {
    var menu = $('handoff-target-menu');
    if (!menu) return;
    menu.textContent = '';
    for (var i = 0; i < agentsInfo.length; i++) {
      var agent = agentsInfo[i];
      var option = el('button', 'picker-option');
      option.type = 'button';
      option.setAttribute('role', 'option');
      option.dataset.agent = agent.name;
      option.setAttribute('aria-selected', agent.name === handoffTarget ? 'true' : 'false');
      option.appendChild(iconNode(agent.name));
      option.appendChild(el('span', 'picker-option-label', agentDisplay(agent) + ' (CLI)'));
      if (!agent.available) option.appendChild(el('span', 'picker-option-note', 'not found'));
      else if (!agent.enabled) option.appendChild(el('span', 'picker-option-note', 'disabled'));
      if (!agent.available || !agent.enabled) option.disabled = true;
      option.addEventListener('click', guard((function (name) {
        return function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          chooseHandoffTarget(name);
        };
      })(agent.name)));
      menu.appendChild(option);
    }
  }

  function setHandoffTarget(name) {
    handoffTarget = String(name || '');
    var agent = findAgent(handoffTarget);
    var value = $('handoff-target-value');
    if (value) {
      value.textContent = agent ? agentDisplay(agent) : (handoffTarget || 'Choose an agent');
    }
    var button = $('handoff-target');
    if (button) button.removeAttribute('title');
    var options = document.querySelectorAll('#handoff-target-menu .picker-option');
    for (var i = 0; i < options.length; i++) {
      options[i].setAttribute('aria-selected',
        options[i].dataset.agent === handoffTarget ? 'true' : 'false');
    }
  }

  function closeHandoffPicker() {
    var menu = $('handoff-target-menu');
    var button = $('handoff-target');
    if (menu) menu.hidden = true;
    if (button) button.setAttribute('aria-expanded', 'false');
  }

  function openHandoffPicker() {
    var menu = $('handoff-target-menu');
    var button = $('handoff-target');
    if (!menu || !button || menu.hidden === false) return;
    buildHandoffOptions();
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    var selected = menu.querySelector('[aria-selected="true"]:not(:disabled)') ||
      menu.querySelector('.picker-option:not(:disabled)');
    if (selected && selected.focus) selected.focus();
  }

  function toggleHandoffPicker() {
    var menu = $('handoff-target-menu');
    if (menu && menu.hidden) openHandoffPicker();
    else closeHandoffPicker();
  }

  function chooseHandoffTarget(name) {
    setHandoffTarget(name);
    closeHandoffPicker();
    var button = $('handoff-target');
    if (button && button.focus) button.focus();
  }

  function handoffPickerKeydown(ev) {
    var menu = $('handoff-target-menu');
    if (!menu || menu.hidden) return;
    var options = Array.prototype.slice.call(
      menu.querySelectorAll('.picker-option:not(:disabled)'));
    if (!options.length) return;
    var at = options.indexOf(document.activeElement);
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      options[Math.min(options.length - 1, at + 1)].focus();
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      options[Math.max(0, at - 1)].focus();
    } else if (ev.key === 'Home') {
      ev.preventDefault();
      options[0].focus();
    } else if (ev.key === 'End') {
      ev.preventDefault();
      options[options.length - 1].focus();
    }
  }

  function showModal(node) {
    if (!node) return;
    node.hidden = false;
    var box = node.querySelector('.modal-box');
    var focus = node.querySelector('[data-autofocus], select, input');
    if (focus && focus.focus) focus.focus();
    /* An old scroll offset or a focus jump must never clip the title copy. */
    if (box) box.scrollTop = 0;
  }

  function hideModal(node) {
    if (!node) return;
    if (node.id === 'handoff-modal') closeHandoffPicker();
    if (node.id === 'team-modal') closeTeamMenu();
    node.hidden = true;
  }

  function setHandoffContext(value) {
    handoffContext = value === 'full' ? 'full' : 'focused';
    var rows = document.querySelectorAll('#handoff-modal .radio-row');
    for (var i = 0; i < rows.length; i++) {
      rows[i].setAttribute('aria-checked',
        rows[i].dataset.context === handoffContext ? 'true' : 'false');
    }
  }

  function openHandoff(session) {
    var pick = session;
    if (!pick) {
      pick = hist.sessions[0] || hist.lastSession ||
        (activeTab && activeTab.kind === 'terminal' && activeTab.agent
          ? { agent: activeTab.agent, sessionId: activeTab.sessionId, cwd: activeTab.cwd, title: activeTab.title }
          : null);
    }
    handoffSource = pick && pick.agent && pick.sessionId ? pick : null;

    var title = $('handoff-source-title');
    var sub = $('handoff-source-sub');
    var cwd = $('handoff-cwd');
    if (handoffSource) {
      if (title) title.textContent = handoffSource.title || handoffSource.agent + ' session';
      if (sub) {
        sub.textContent = handoffSource.agent + ' \u00b7 ' +
          shortId(handoffSource.sessionId) + ' \u00b7 ' + (handoffSource.cwd || 'unknown cwd');
      }
    } else {
      if (title) title.textContent = 'No session selected';
      if (sub) sub.textContent = 'Open a session from Agents history, then hand off';
    }
    if (cwd) {
      cwd.textContent = (handoffSource && handoffSource.cwd) || appRoot || '-';
    }
    closeHandoffPicker();
    fillAgentPicker('opencode2');
    var start = $('handoff-start');
    if (start) start.disabled = !handoffSource;
    setHandoffContext('focused');
    showModal($('handoff-modal'));
  }

  var fallbackPrimary = '';

  function openFallbackModal(agent) {
    fallbackPrimary = String(agent || '');
    var err = $('fallback-error');
    if (err) err.textContent = '';
    var sub = $('fallback-sub');
    if (sub) {
      sub.textContent = fallbackPrimary
        ? 'When ' + agentDisplay(fallbackPrimary) +
          ' runs out of quota, Omnix can start a fresh session with another agent. ' +
          'The exhausted transcript stays readable.'
        : 'Pick another agent to take over when the current one runs out of quota.';
    }
    var target = $('fallback-agent');
    var command = $('fallback-command');
    var auto = $('fallback-auto');
    if (target) target.value = '';
    if (command) command.value = '';
    if (auto) auto.checked = false;
    showModal($('fallback-modal'));
    if (!fallbackPrimary) return Promise.resolve(null);
    return call('fallbackShow', { agent: fallbackPrimary }).then(function (res) {
      var configured = res && res.configured;
      if (!configured) return res;
      if (target) target.value = configured.agent || '';
      if (command) command.value = configured.command || '';
      if (auto) auto.checked = !!configured.auto;
      return res;
    }, function () { return null; });
  }

  function saveFallback() {
    var target = $('fallback-agent');
    var command = $('fallback-command');
    var auto = $('fallback-auto');
    var err = $('fallback-error');
    var agent = target ? target.value.trim() : '';
    var cmd = command ? command.value.trim() : '';
    if (!agent && !cmd) {
      if (err) err.textContent = 'Pick a fallback agent or type a command.';
      return Promise.resolve(null);
    }
    if (err) err.textContent = '';
    return rpc('fallbackSet', {
      agent: fallbackPrimary,
      target: agent,
      command: cmd || null,
      auto: !!(auto && auto.checked)
    }).then(function (res) {
      hideModal($('fallback-modal'));
      toast('ok', 'Fallback saved');
      return res;
    }, function (e) {
      if (err) err.textContent = message(e);
      return null;
    });
  }

  function startHandoff() {
    if (!handoffSource) {
      toast('warn', 'Choose a session from Agents history first.');
      return Promise.resolve(null);
    }
    var agent = handoffTarget;
    if (!agent) {
      toast('warn', 'Pick a target agent.');
      return Promise.resolve(null);
    }
    var start = $('handoff-start');
    if (start) start.disabled = true;
    setLast('Handoff to ' + agent);
    return call('handoffAgent', {
      agent: agent,
      sourceAgent: handoffSource.agent,
      sessionId: handoffSource.sessionId,
      rowId: handoffSource.rowId,
      context: handoffContext,
      cwd: handoffSource.cwd || appRoot
    }).then(function (res) {
      if (start) start.disabled = false;
      if (!res) return null;
      hideModal($('handoff-modal'));
      var launch = launchPrompt(agent, res.prompt || '');
      createTerminal({
        paneKey: 'hf:' + agent + ':' + Date.now(),
        agent: agent,
        cwd: res.cwd,
        title: agent + ' handoff',
        handoffBrief: res.brief,
        handoffPrompt: launch.handoffPrompt,
        prompt: launch.prompt,
        model: res.model || null
      });
      toast('ok', 'Handoff to ' + agent + ' \u00b7 ' + res.messages + ' messages');
      setLast('Handoff brief ready');
      return res;
    }, function (err) {
      if (start) start.disabled = false;
      throw err;
    });
  }

  /* ---------- custom CLI ---------- */

  function openCmdModal() {
    var line = $('cmd-line');
    var cwd = $('cmd-cwd');
    var err = $('cmd-error');
    if (err) err.textContent = '';
    if (line) line.value = '';
    if (cwd) cwd.value = launchCwd() || appRoot || '';
    showModal($('cmd-modal'));
    if (line && line.focus) line.focus();
  }

  function startCmd() {
    var line = $('cmd-line');
    var cwd = $('cmd-cwd');
    var err = $('cmd-error');
    var command = line ? line.value.trim() : '';
    if (!command) {
      if (err) err.textContent = 'Command is required.';
      return;
    }
    if (err) err.textContent = '';
    hideModal($('cmd-modal'));
    createTerminal({
      paneKey: 'cli:' + Date.now(),
      command: command,
      cwd: cwd ? cwd.value.trim() : '',
      title: command.split(/\s+/)[0]
    });
  }

  /* ---------- status and project tree ---------- */  /* ---------- status and project tree ---------- */

  function refreshAppInfo() {
    return call('appInfo', {}).then(function (info) {
      if (!info) return null;
      var version = info.version || '?';
      $('app-version').textContent = 'v' + version;
      applyPlatform(info.platform);
      softwareRendering = !!info.softwareRendering;
      appRoot = info.root || '';
      if (!activeScope) {
        activeScope = normScope(appRoot);
        /* A tab opened before appInfo landed must not stay global. */
        for (var i = 0; i < tabs.length; i++) {
          if (!tabs[i].scope) tabs[i].scope = activeScope;
        }
      }
      applyWorkspaceTitle();
      syncHistoryProject();
      fxScopeSoon();
      TRACE_UI = !!info.traceUi;
      pluginCommands = Array.isArray(info.pluginCommands) ? info.pluginCommands : [];
      pluginPanels = Array.isArray(info.pluginPanels) ? info.pluginPanels : [];
      setAgents(info.agents);
      setupInfo = info.setup || setupInfo;
      if (setupInfo && setupInfo.needed) {
        setTimeout(function () { setupOpen(setupInfo); }, 160);
      }
      /* The sidebar footer already carries the version. The bar names the
         workspace and keeps the long path in the tooltip. */
      var left = $('status-left');
      if (left) {
        left.textContent = appRoot ? baseName(appRoot) : 'Omnix';
        left.title = appRoot;
      }
      return info;
    });
  }

  /* ---------- updates ---------- */

  var updateInfo = null;

  function updateNoticeDismissed(version) {
    var key = 'omnix.updateDismissed';
    try {
      return window.localStorage.getItem(key) === String(version || '');
    } catch (err) {
      return false;
    }
  }

  function dismissUpdateNotice(version) {
    try {
      window.localStorage.setItem('omnix.updateDismissed', String(version || ''));
    } catch (err) { /* storage unavailable: the notice returns next launch */ }
  }

  /* The update notice doubles as a support card: the Tako art and the support
     action stay visible so people know how to keep the project moving. */
  function showUpdateNotice(info, force) {
    var box = $('update-notice');
    if (!box || !info || !info.version) return;
    if (!force && updateNoticeDismissed(info.version)) {
      box.hidden = true;
      return;
    }
    var title = $('update-title');
    var text = $('update-text');
    var install = $('update-install');
    if (title) title.textContent = 'Omnix ' + info.version + ' is available';
    if (text) {
      text.textContent = 'What’s new · ' + (info.current || '') + ' → ' + info.version;
    }
    var notes = $('update-notes'), preview = $('update-preview');
    if (notes) notes.textContent = String(info.notes || '').trim() || 'No release notes were published for this version.';
    if (preview) {
      preview.hidden = true;
      preview.removeAttribute('src');
      if (/^\d+\.\d+\.\d+$/.test(info.version) && info.preview === 'https://github.com/Zwart04/omnix/releases/download/v' + info.version + '/release-preview.png') {
        preview.onload = function () { preview.hidden = false; };
        preview.onerror = function () { preview.hidden = true; };
        preview.src = info.preview;
      }
    }
    if (install) {
      install.disabled = false;
      install.textContent = 'Update now';
    }
    box.hidden = false;
  }

  function hideUpdateNotice() {
    var box = $('update-notice');
    if (box) box.hidden = true;
  }

  function checkUpdates(manual) {
    return rpc('updateCheck', {}, 25000).then(function (res) {
      updateInfo = res && res.available ? res : null;
      var chip = $('update-chip');
      if (chip) {
        chip.hidden = !updateInfo;
        chip.disabled = false;
        if (updateInfo) {
          chip.textContent = 'Update ' + updateInfo.version;
          chip.title = 'Download Omnix ' + updateInfo.version;
        }
      }
      if (updateInfo) showUpdateNotice(updateInfo, !!manual);
      else hideUpdateNotice();
      if (manual) {
        setLast('Update check complete');
        toast('info', updateInfo
          ? 'Omnix ' + updateInfo.version + ' is available'
          : 'Omnix ' + ((res && res.current) || '') + ' is up to date');
      }
      return res;
    }, function (err) {
      if (manual) {
        setLast('Update check failed');
        toast('error', 'Update check failed: ' + message(err));
      }
      return null;
    });
  }

  function installUpdate() {
    if (!updateInfo) return null;
    var version = updateInfo.version;
    var chip = $('update-chip');
    var install = $('update-install');
    if (chip) {
      chip.disabled = true;
      chip.textContent = 'Updating...';
    }
    if (install) {
      install.disabled = true;
      install.textContent = 'Updating...';
    }
    setLast('Downloading Omnix ' + version + '...');
    return call('updateInstall', {}, { quiet: true, timeout: 180000 }).then(function (res) {
      if (!res || res.ok === false) {
        if (chip) {
          chip.disabled = false;
          chip.textContent = 'Update ' + version;
        }
        if (install) {
          install.disabled = false;
          install.textContent = 'Update now';
        }
        setLast('Update failed');
        toast('error', (res && res.message) || 'Update failed. Download it from GitHub instead.');
        return null;
      }
      toast('info', res.message || 'Update started');
      if (res.quit) {
        setLast('Restarting Omnix...');
        setTimeout(function () { call('windowClose', {}, { quiet: true }); }, 1200);
      } else {
        if (chip) chip.hidden = true;
        hideUpdateNotice();
      }
      return res;
    });
  }

  var lastStatus = null;

  var savedProjects = [];
  var projectStats = {};
  var projFilter = '';

  function refreshStatus() {
    return call('status', {}).then(function (res) {
      if (!res) return null;
      lastStatus = res;
      applyWorkspaceTitle();
      renderProjects(savedProjects);
      renderConflicts(res.conflicts);
      return res;
    });
  }

  /* ---------- shared work warnings ---------- */

  var conflictDismissed = '';
  var conflictShown = '';

  function conflictSignature(list) {
    return list.map(function (row) {
      var panes = Array.isArray(row.panes) ? row.panes : [];
      var keys = panes.map(function (pane) {
        return String((pane && pane.paneKey) || '');
      }).join(',');
      return String(row.kind || '') + '|' + String(row.value || '') + '|' + keys;
    }).join('\n');
  }

  function renderConflicts(list) {
    var banner = $('conflict-banner');
    if (!banner) return;
    list = Array.isArray(list) ? list : [];
    var signature = conflictSignature(list);
    if (!list.length) {
      conflictShown = '';
      banner.hidden = true;
      banner.textContent = '';
      return;
    }
    if (signature === conflictDismissed) {
      banner.hidden = true;
      return;
    }
    /* The scan repeats every couple of seconds. Rebuilding identical markup
       makes the terminal underneath resize and shimmer, so paint only when
       the set of conflicts actually changes. */
    if (signature === conflictShown) return;
    conflictShown = signature;
    banner.textContent = '';
    banner.hidden = false;

    var mark = el('span', 'conflict-icon');
    mark.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.2 14 13H2L8 2.2Z"/><path d="M8 6v3.2M8 11.4v.2"/></svg>';
    mark.setAttribute('aria-hidden', 'true');
    banner.appendChild(mark);

    var folder = null;
    var profile = null;
    var workers = 2;
    list.forEach(function (row) {
      if (row.kind === 'folder' && !folder) folder = row;
      if (row.kind === 'profile' && !profile) profile = row;
      var panes = Array.isArray(row.panes) ? row.panes : [];
      workers = Math.max(workers, panes.length);
    });

    /* One quiet line: who is sharing what, one action, one close. The full
       folder paths and account names stay in the pane titles, not here. */
    var text = el('span', 'conflict-text');
    text.appendChild(el('strong', null, workers + ' agents'));
    if (folder) {
      var where = baseName(folder.value) || 'this folder';
      text.appendChild(document.createTextNode(' share ' + where));
    } else {
      var account = profile && profile.value ? String(profile.value) : '';
      text.appendChild(document.createTextNode(
        account ? ' share the ' + account + ' account' : ' share one account'));
    }
    if (folder && profile) {
      text.appendChild(el('span', 'conflict-extra', ' \u00b7 same account'));
    }
    banner.appendChild(text);

    if (folder) {
      var panes = Array.isArray(folder.panes) ? folder.panes : [];
      var target = panes.length ? panes[panes.length - 1] : null;
      if (target && target.paneKey) {
        var move = button('Move to worktree', 'conflict-action', function () {
          return movePaneToWorktree(target.paneKey);
        });
        move.setAttribute('aria-label', 'Move one agent into its own worktree');
        banner.appendChild(move);
      }
    }

    var close = button('\u00d7', 'icon-btn conflict-close', function () {
      conflictDismissed = signature;
      banner.hidden = true;
    });
    close.setAttribute('aria-label', 'Dismiss shared workspace warning');
    banner.appendChild(close);
  }

  function movePaneToWorktree(paneKey) {
    var old = byPaneKey(paneKey);
    return call('paneMoveWorktree', { paneKey: paneKey }, 60000).then(function (res) {
      if (!res || !res.worktree) return null;
      var tab = createTerminal({
        agent: res.agent || null,
        sessionId: res.sessionId || null,
        cwd: res.worktree,
        title: res.title || res.name,
        label: res.label,
        handoff: res.handoff || null,
        parent: res.parent || null,
        orchestrator: !!res.orchestrator
      });
      if (tab && old) closeTab(old);
      toast('ok', 'Pane dipindahkan ke worktree ' + res.name);
      refreshMemory();
      return tab;
    });
  }

  /* ---------- usage and memory ---------- */

  var usageData = { ram: null, agents: [] };
  var usageSeq = 0;

  function refreshUsage(opts) {
    var seq = ++usageSeq;
    var args = opts && opts.local ? { local: true } : {};
    return call('usage', args, { quiet: true }).then(function (res) {
      if (!res || seq !== usageSeq) return null;
      usageData = res;
      usageReadAt = Date.now();
      renderUsage();
      return res;
    });
  }

  var memData = null;
  var memoryTimer = null;
  var memoryPending = null;
  var ramOverWarned = false;

  function refreshMemory() {
    if (memoryPending) return memoryPending;
    memoryPending = call('memory', { details: !$('memory-modal').hidden }, { quiet: true }).then(function (res) {
      if (!res) return null;
      memData = res;
      setHeadlessRuns(res.headless);
      renderMemory();
      renderConflicts(res.conflicts);
      return res;
    }).finally(function () {
      memoryPending = null;
    });
    return memoryPending;
  }

  /* Orca's spinner: one turn a second in 12 steps of 30 degrees, every ring
     in phase. One JS interval turns the 12px marks; a CSS animation repainted
     the whole window on this WebKitGTK build and made typing lag. */
  function startWorkingSpin() {
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    setInterval(function () {
      if (document.hidden || (reduce && reduce.matches)) return;
      var nodes = document.querySelectorAll('.tab-status.is-working, .work-dot.is-working');
      if (!nodes.length) return;
      var angle = Math.floor(Date.now() / 83.333) % 12 * 30;
      for (var i = 0; i < nodes.length; i++) {
        nodes[i].style.transform = 'rotate(' + angle + 'deg)';
      }
    }, 83);
  }

  function startMemoryPoll() {
    if (memoryTimer) return;
    setTimeout(refreshMemory, 1200);
    var interval = PLATFORM === 'linux' ? 3500 : 8000;
    memoryTimer = setInterval(function () {
      if (!document.hidden) {
        refreshMemory();
        refreshBusyDots();
      }
    }, interval);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        refreshMemory();
        refreshBusyDots();
      }
    });
  }

  function memoryRow(label, sub, rss, processes, total, tone, names) {
    var row = el('div', 'mem-row' + (tone ? ' ' + tone : ''));
    var head = el('div', 'mem-row-head');
    head.appendChild(el('span', 'mem-name', label));
    head.appendChild(el('span', 'mem-value mono', fmtBytes(rss)));
    row.appendChild(head);
    var detail = [];
    if (sub) detail.push(sub);
    if (Array.isArray(names) && names.length) detail.push(names.join(', '));
    var meta = el('div', 'mem-meta mono',
      processes + (processes === 1 ? ' process' : ' processes') +
      (detail.length ? ' \u00b7 ' + detail.join(' \u00b7 ') : ''));
    row.appendChild(meta);
    var bar = el('div', 'mem-bar');
    var fill = el('span');
    fill.style.width = (total > 0 ? Math.max(2, Math.min(100, rss / total * 100)) : 0) + '%';
    bar.appendChild(fill);
    row.appendChild(bar);
    return row;
  }

  function renderMemory() {
    var res = memData || {};
    var app = res.app || {};
    var ai = res.ai || {};
    var other = res.other || {};
    var ram = res.ram || usageData.ram || {};
    var appRss = Number(app.rss) || 0;
    var aiRss = Number(ai.rss) || 0;
    var ramTotal = Number(ram.totalBytes) || 0;
    var ramUsed = Number(ram.usedBytes) || 0;
    var ramPct = ramTotal > 0 ? Math.round(ramUsed / ramTotal * 100) : null;

    var chip = $('memory-chip');
    if (chip) {
      var budget = res.budget || {};
      var over = budget.over === true;
      if (over && !ramOverWarned) {
        ramOverWarned = true;
        toast('warn', 'AI terminals use ' + fmtBytes(aiRss) + ', over the ' +
          fmtBytes(Number(budget.limitBytes) || 0) + ' budget. Close idle terminals.');
      } else if (!over) {
        ramOverWarned = false;
      }
      if (over) chip.classList.add('over');
      else chip.classList.remove('over');
      var stripNode = $('memory-strip');
      if (stripNode) stripNode.textContent = appRss > 0 ? fmtBytes(appRss) : '-';
      chip.title = 'Memory' +
        (appRss > 0 ? ' \u00b7 ' + fmtBytes(appRss) + ' in ' + (app.processes || 0) + ' processes' : '') +
        (ramPct == null ? '' : ' \u00b7 system ' + ramPct + '%') +
        (over ? ' \u2014 AI terminals over the ' + fmtBytes(Number(budget.limitBytes) || 0) + ' budget' : '');
    }

    if ($('memory-modal').hidden || !Array.isArray(res.panes)) return;

    var totalNode = $('memory-total');
    if (totalNode) {
      totalNode.textContent = appRss > 0
        ? fmtBytes(appRss) + ' in ' + (app.processes || 0) + ' processes'
        : 'Memory data unavailable';
    }
    var aiNode = $('memory-ai');
    if (aiNode) {
      aiNode.textContent = 'AI ' + fmtBytes(aiRss) + ' \u00b7 ' + (ai.processes || 0) +
        (ai.processes === 1 ? ' process' : ' processes');
    }
    var ramNode = $('memory-ram');
    if (ramNode) {
      ramNode.textContent = ramTotal > 0
        ? 'System memory ' + fmtBytes(ramUsed) + ' of ' + fmtBytes(ramTotal) + ' (' + ramPct + '%)'
        : 'System memory unavailable';
    }

    var list = $('memory-list');
    if (!list) return;
    list.textContent = '';
    if (!(appRss > 0)) {
      list.appendChild(el('div', 'usage-empty', 'Process memory is unavailable on this platform.'));
      return;
    }
    list.appendChild(memoryRow('App shell + WebKit',
      'Omnix process tree minus terminals', Number(other.rss) || 0,
      Number(other.processes) || 0, appRss, 'is-app'));

    var panes = res.panes;
    for (var i = 0; i < panes.length; i++) {
      var pane = panes[i] || {};
      list.appendChild(memoryRow(
        String(pane.label || 'Terminal'),
        'PID ' + pane.pid + (pane.cwd ? ' \u00b7 ' + baseName(pane.cwd) : ''),
        Number(pane.rss) || 0,
        Number(pane.processes) || 0,
        appRss,
        'is-ai',
        pane.top));
    }
    if (!panes.length) {
      list.appendChild(el('div', 'usage-empty', 'No terminal process is running right now.'));
    }
  }

  function fmtBytes(bytes) {
    var n = Number(bytes) || 0;
    if (n <= 0) return '-';
    if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
    return Math.round(n / 1048576) + ' MB';
  }

  function fmtReset(seconds) {
    var sec = Number(seconds) || 0;
    if (sec <= 0) return 'now';
    var min = Math.round(sec / 60);
    if (min < 60) return min + 'm';
    var hours = Math.floor(min / 60);
    var rest = min % 60;
    if (hours < 24) return hours + 'h' + (rest ? ' ' + rest + 'm' : '');
    return Math.floor(hours / 24) + 'd ' + (hours % 24) + 'h';
  }

  function windowLabel(win) {
    if (win.label && win.label !== win.kind) return String(win.label);
    var minutes = Number(win.windowMinutes) || 0;
    if (minutes >= 1440) return Math.round(minutes / 1440) + 'd window';
    if (minutes >= 60) return Math.round(minutes / 60) + 'h window';
    if (minutes > 0) return minutes + 'm window';
    var label = String(win.label || '');
    var kind = String(win.kind || '').toLowerCase();
    if (kind === 'five_hour' || kind === 'session') return '5h window';
    if (kind === 'seven_day') return 'Weekly window';
    if (kind === 'seven_day_opus') return 'Weekly window (Opus)';
    if (kind === 'seven_day_sonnet') return 'Weekly window (Sonnet)';
    if (kind === 'primary') return 'Session window';
    if (kind === 'secondary') return 'Weekly window';
    return label || 'Usage window';
  }

  /* One line per agent, like Orca: show the window that is closest to its
     limit; on a tie the longer window explains the reset better. */
  function peakWindow(rows) {
    var best = null;
    for (var i = 0; i < rows.length; i++) {
      var win = rows[i] || {};
      var used = win.usedPercent;
      if (!Number.isFinite(used) || used < 0 || used > 100) continue;
      var minutes = Number(win.windowMinutes) || 0;
      if (!best || used > best.used || (used === best.used && minutes > best.minutes)) {
        best = { win: win, used: used, minutes: minutes };
      }
    }
    return best;
  }

  function planLabel(agent) {
    var plan = String((agent && agent.plan) || '').trim();
    if (!plan) return '';
    return plan.charAt(0).toUpperCase() + plan.slice(1);
  }

  /* Bottom bar: one compact chip per provider. The bar shows only the peak
     percentage; window and reset details stay in the tooltip and the menu. */
  function renderUsageStrip(agents) {
    var strip = $('usage-strip');
    if (!strip) return;
    strip.textContent = '';
    var shown = 0;
    for (var i = 0; i < agents.length; i++) {
      var agent = agents[i] || {};
      var best = peakWindow(Array.isArray(agent.windows) ? agent.windows : []);
      if (!best) continue;
      var name = String(agent.agent || 'agent');
      var key = iconKey(name);
      var item = el('span', 'usage-item is-' + key);
      item.appendChild(iconNode(name, 'usage-mark'));
      item.appendChild(el('span', 'usage-pct', Math.round(best.used) + '%'));
      item.title = agentLabel(name) +
        (best.win.label ? ' \u00b7 ' + String(best.win.label) : '') +
        ' · ' + Math.round(best.used) + '% used' +
        (usageReset(best.win) ? ' · resets in ' + usageReset(best.win) : '');
      strip.appendChild(item);
      shown++;
    }
    var chip = $('usage-chip');
    if (chip) chip.hidden = false;
    if (!shown) {
      var empty = el('span', 'usage-item usage-item-empty');
      empty.appendChild(el('span', 'usage-pct', 'AI \u2013'));
      empty.title = 'AI usage \u00b7 open to read quotas';
      strip.appendChild(empty);
    }
  }

  var usageMode = 'compact';
  var usageSortDesc = true;
  var usageSelected = '', usageReadAt = 0;

  function usageReset(win) {
    if (!(win.resetsInSeconds > 0)) return '';
    return fmtReset(win.resetsInSeconds - (Date.now() - usageReadAt) / 1000);
  }

  function usageBar(used) {
    var bar = el('span', 'usage-bar');
    bar.setAttribute('aria-hidden', 'true');
    var fill = el('span', used >= 90 ? 'high' : '');
    fill.style.width = used + '%';
    bar.appendChild(fill);
    return bar;
  }

  function usageRows(agents) {
    var rows = [], known = new Set();
    function add(agent) {
      if (!agent || !agent.agent || known.has(agent.agent)) return;
      known.add(agent.agent);
      var windows = Array.isArray(agent.windows) ? agent.windows : [];
      var best = peakWindow(windows);
      if (usageMode === 'compact' || !best) {
        rows.push({ agent: agent, win: best && best.win, used: best && best.used });
      } else {
        windows.forEach(function (win) {
          if (!win) return;
          var used = win.usedPercent;
          rows.push({ agent: agent, win: win, used: Number.isFinite(used) && used >= 0 && used <= 100 ? used : null });
        });
      }
    }
    agents.forEach(add);
    (usageData.unknown || []).forEach(function (name) { add({ agent: name }); });
    // Configured account profiles may exist before their first quota read.
    var profiles = agentSettingsData && Array.isArray(agentSettingsData.profiles) ? agentSettingsData.profiles : agentsInfo;
    profiles.forEach(function (account) {
      if (account.enabled !== false && account.available !== false && agentParts(account.name)) add({ agent: account.name });
    });
    rows.sort(function (a, b) {
      if (Number.isFinite(a.used) !== Number.isFinite(b.used)) return Number.isFinite(a.used) ? -1 : 1;
      return usageSortDesc ? b.used - a.used : a.used - b.used;
    });
    return rows;
  }

  function usageRow(row) {
    var agent = row.agent, name = agent.agent;
    var node = el('button', 'usage-row is-' + iconKey(name));
    node.type = 'button';
    node.dataset.agent = name;
    node.setAttribute('aria-controls', 'usage-inspector');
    var provider = el('span', 'usage-provider');
    provider.appendChild(iconNode(name, 'usage-mark'));
    var text = el('span', 'usage-provider-text');
    var line = el('span', 'usage-name-row');
    line.appendChild(el('span', 'usage-name', agentLabel(name)));
    if (agent.plan) line.appendChild(el('span', 'usage-plan', planLabel(agent)));
    text.appendChild(line);
    if (row.win && usageMode === 'detailed') text.appendChild(el('span', 'usage-window', windowLabel(row.win)));
    provider.appendChild(text);
    node.appendChild(provider);
    var meter = el('span', 'usage-meter');
    if (Number.isFinite(row.used)) {
      var reset = usageReset(row.win);
      if (reset) meter.appendChild(el('span', 'usage-row-reset', reset));
      meter.appendChild(usageBar(row.used));
      meter.appendChild(el('span', 'usage-window-pct', Math.round(row.used) + '%'));
      node.title = windowLabel(row.win) + ' · ' + Math.round(row.used) + '% used' + (reset ? ' · resets in ' + reset : '');
    } else {
      meter.appendChild(el('span', 'usage-window', agent.exhausted ? 'Exhausted' : 'Not shown'));
    }
    node.appendChild(meter);
    var chev = el('span', 'usage-chev', Number.isFinite(row.used) ? '›' : 'ⓘ');
    chev.setAttribute('aria-hidden', 'true');
    node.appendChild(chev);
    function select() {
      if (usageSelected === name) return;
      usageSelected = name;
      var siblings = node.parentNode.children;
      for (var i = 0; i < siblings.length; i++) siblings[i].setAttribute('aria-expanded', String(siblings[i].dataset.agent === name));
      renderUsageInspect(agent);
    }
    node.addEventListener('mouseenter', guard(select));
    node.addEventListener('focus', guard(select));
    node.addEventListener('click', guard(function (ev) {
      select();
      // Enter/Space takes keyboard users straight to this account's controls.
      if (ev && ev.detail === 0) $('usage-inspector').focus();
    }));
    return node;
  }

  function usageCredits(card, credits) {
    card.appendChild(el('strong', 'usage-credit-title', 'Usage credits'));
    var c = credits || {}, caption = [];
    if (c.enabled === false) caption.push('Not enabled');
    else if (c.unlimited) caption.push('Unlimited');
    else {
      if (Number.isFinite(c.usedUsd)) caption.push('US$' + c.usedUsd.toFixed(2) + ' used');
      if (Number.isFinite(c.limitUsd)) caption.push('US$' + c.limitUsd.toFixed(2) + ' limit');
      if (Number.isFinite(c.balance)) caption.push(c.balance.toLocaleString() + ' credits remaining');
      if (Number.isFinite(c.usedPercent)) {
        card.appendChild(usageBar(Math.max(0, Math.min(100, c.usedPercent))));
        caption.push(Math.round(c.usedPercent) + '% used');
      }
      if (!caption.length && typeof c.available === 'boolean') caption.push(c.available ? 'Available' : 'No credits available');
    }
    card.appendChild(el('div', 'usage-caption', caption.join(' · ') || 'Not reported'));
  }

  function renderUsageInspect(agent) {
    var host = $('usage-inspect'), add = $('usage-add'), form = $('usage-profile-form');
    host.textContent = '';
    $('usage-inspector').hidden = !agent;
    if (!agent) {
      add.open = false;
      form.textContent = '';
      delete form.dataset.base;
      return;
    }
    var name = agent.agent, parts = agentParts(name), base = parts ? parts.base : name;
    var head = el('div', 'usage-inspect-head is-' + iconKey(base));
    head.appendChild(iconNode(base, 'usage-mark'));
    head.appendChild(el('strong', '', agentLabel(base)));
    if (usageReadAt) head.appendChild(el('span', 'usage-caption', 'Checked ' + new Date(usageReadAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })));
    host.appendChild(head);
    var card = el('div', 'usage-account-card');
    var title = el('div', 'usage-card-title');
    title.appendChild(el('strong', '', parts ? parts.profile : 'System default'));
    title.appendChild(el('span', 'usage-caption', 'Used'));
    card.appendChild(title);
    var windows = Array.isArray(agent.windows) ? agent.windows : [];
    var best = peakWindow(windows);
    if (!windows.length) card.appendChild(el('p', 'usage-caption', agent.exhausted ? 'Quota exhausted. No window reported.' : 'Quota windows not reported.'));
    windows.forEach(function (win) {
      if (!win) return;
      var line = el('div', 'usage-window-line');
      line.appendChild(el('strong', '', windowLabel(win)));
      var reset = usageReset(win);
      if (reset) line.appendChild(el('span', 'usage-caption', '· resets in ' + reset));
      var used = win.usedPercent;
      var measured = Number.isFinite(used) && used >= 0 && used <= 100;
      line.appendChild(el('b', '', measured ? Math.round(used) + '%' : 'Not reported'));
      card.appendChild(line);
      if (measured) card.appendChild(usageBar(used));
    });
    usageCredits(card, agent.credits);
    if (agent.exhausted || (best && best.used >= 99.5)) {
      card.appendChild(button('Set fallback…', 'usage-fallback', function () {
        hideModal($('usage-modal'));
        return openFallbackModal(name);
      }));
    }
    host.appendChild(card);
    if (form.dataset.base !== base) {
      add.open = false;
      form.textContent = '';
      form.appendChild(agentProfileAdder(base));
      form.dataset.base = base;
    }
  }

  function syncUsageTabs() {
    var tabs = document.querySelectorAll('[data-usage-mode]');
    for (var i = 0; i < tabs.length; i++) {
      var active = tabs[i].getAttribute('data-usage-mode') === usageMode;
      tabs[i].classList.toggle('is-active', active);
      tabs[i].setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    var sort = $('usage-sort');
    if (sort) sort.setAttribute('aria-label', 'Sort by usage, ' + (usageSortDesc ? 'highest first' : 'lowest first'));
    var arrow = $('usage-sort-arrow');
    if (arrow) arrow.style.transform = usageSortDesc ? '' : 'rotate(180deg)';
  }

  function renderUsage() {
    var agents = Array.isArray(usageData.agents) ? usageData.agents : [];

    renderUsageStrip(agents);
    if ($('usage-modal').hidden) return;
    syncUsageTabs();

    var list = $('usage-list');
    if (!list) return;
    var focus = list.contains(document.activeElement) ? document.activeElement.dataset.agent : '';
    list.textContent = '';
    var rows = usageRows(agents);
    var current = usageSelected && rows.find(function (r) { return r.agent.agent === usageSelected; });
    usageSelected = current ? current.agent.agent : '';
    renderUsageInspect(current && current.agent);
    if (!rows.length) {
      list.appendChild(el('div', 'usage-empty', 'No provider keeps local quota data yet.'));
      return;
    }
    for (var i = 0; i < rows.length; i++) {
      var node = usageRow(rows[i]);
      node.setAttribute('aria-expanded', String(node.dataset.agent === usageSelected));
      list.appendChild(node);
      if (focus === node.dataset.agent) { node.focus(); focus = ''; }
    }
  }

  var usageRetryTimer = 0;
  var usageRetries = 0;

  function usageHasAntigravity() {
    return (Array.isArray(usageData.agents) ? usageData.agents : []).some(function (agent) {
      return agent && agent.agent === 'antigravity';
    });
  }

  /* `agy` answers in the background. Keep a few spaced reads while the modal is
     open so Antigravity appears without a second manual refresh; stop as soon
     as its row exists. */
  function scheduleUsageRetry() {
    if (usageRetryTimer) {
      clearTimeout(usageRetryTimer);
      usageRetryTimer = 0;
    }
    var modal = $('usage-modal');
    if (!modal || modal.hidden || usageHasAntigravity() || usageRetries >= 4) return;
    var delay = [1200, 2500, 4500, 7000][usageRetries++];
    usageRetryTimer = setTimeout(function () {
      usageRetryTimer = 0;
      if (!$('usage-modal').hidden) refreshUsage().then(scheduleUsageRetry);
    }, delay);
  }

  function closeUsage() {
    hideModal($('usage-modal'));
    $('usage-open').focus();
  }

  function openUsage() {
    usageMode = 'compact';
    usageSelected = '';
    $('usage-add').open = false;
    usageRetries = 0;
    showModal($('usage-modal'));
    renderUsage();
    scheduleUsageRetry();
    return refreshUsage().then(function (res) {
      scheduleUsageRetry();
      return res;
    });
  }

  /* Process memory has its own menu, so the AI quota list stays focused. */
  async function openMemory() {
    var modal = $('memory-modal');
    showModal(modal);
    if (memoryPending) {
      var res = await memoryPending;
      if (modal.hidden || (res && Array.isArray(res.panes))) return res;
    }
    return refreshMemory();
  }

  /* History is a separate, on-demand read. Never infer a USD amount from a
     token count: a partial sum and an unpriced session are different states. */
  var analytics = { days: 7, view: 'cost', provider: '', page: 0, seq: 0, data: null, back: null };
  var tokenKinds = [['input', 'Input'], ['cacheRead', 'Cache read'], ['cacheWrite', 'Cache write'], ['output', 'Output']];
  var pageSize = 25;

  function blankUsage() {
    return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0, sessions: 0, pricedSessions: 0 };
  }

  function addUsage(sum, row) {
    tokenKinds.forEach(function (kind) { sum[kind[0]] += row[kind[0]]; });
    sum.sessions += row.sessions;
    sum.pricedSessions += row.pricedSessions;
    sum.cost += row.cost || 0;
  }

  function tokens(row) { return row.input + row.cacheRead + row.cacheWrite + row.output; }

  function dollars(value) {
    if (value > 0 && value < .0001) return '$' + value.toLocaleString('en-US', { maximumSignificantDigits: 2, notation: value < .000001 ? 'scientific' : 'standard' });
    return '$' + value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: value < 1 ? 4 : 2 });
  }

  function estimate(row) {
    return row.pricedSessions ? dollars(row.cost) + (row.pricedSessions < row.sessions ? ' (partial)' : '') : 'Unpriced';
  }

  // Match the recorded model, never the CLI which happened to launch it.
  var modelFamilies = [
    [/\bdeepseek(?:\d|\b)/i, 'DeepSeek', 'deepseek', '#65bcea'],
    [/\b(?:claude|sonnet|opus|haiku)\b/i, 'Anthropic', 'claude', '#f5a883'],
    [/\b(?:gpt|chatgpt|o[134]|codex)\b/i, 'OpenAI', 'codex', '#7ad6b5'],
    [/\b(?:gemini|gemma)\b/i, 'Google', 'gemini', '#80abff'],
    [/\bqwen(?:\d|\b)/i, 'Alibaba', 'qwen', '#b898ff'],
    [/\bgrok\b/i, 'xAI', 'grok', '#e5dca4'],
    [/\bkimi\b/i, 'Moonshot', 'kimi', '#e78cba']
  ];
  var unknownFamily = [null, 'Unknown provider', '?', '#a2abb9'];
  function modelFamily(model) {
    var name = model.slice(model.lastIndexOf('/') + 1);
    return modelFamilies.find(function (family) { return family[0].test(name); }) || unknownFamily;
  }

  function familyBadge(family) {
    var badge = el('span', 'analytics-badge');
    var mark = iconNode(family[2]);
    mark.style.color = family[3];
    mark.setAttribute('aria-hidden', 'true');
    badge.appendChild(mark);
    badge.appendChild(el('span', '', family[1]));
    return badge;
  }

  function metricText(row) {
    return analytics.view === 'cost' ? estimate(row) : tokens(row).toLocaleString();
  }

  function renderTrend(series) {
    var host = $('analytics-chart'), cost = analytics.view === 'cost';
    host.textContent = '';
    var title = cost ? 'Daily estimated cost (USD)' : 'Daily processed tokens';
    $('analytics-chart-title').textContent = title;
    var last = Math.floor(analytics.data.asOf / 86400), dates = [];
    for (var d = last - analytics.days; d <= last; d++) dates.push(new Date(d * 86400000).toISOString().slice(0, 10));
    var peak = 0, measured = false;
    var daily = dates.map(function (date) {
      var total = blankUsage();
      series.forEach(function (s) { var row = s.days.get(date); if (row) addUsage(total, row); });
      if (cost ? total.pricedSessions : total.sessions) {
        measured = true;
        peak = Math.max(peak, cost ? total.cost : tokens(total));
      }
      return total;
    });
    if (!measured) host.appendChild(el('p', 'analytics-note', 'No cost estimates recorded. Choose Tokens to see measured usage.'));

    var frame = el('div', 'analytics-frame'), ticks = el('div', 'analytics-ticks');
    var top = peak || 1;
    [top, top / 2, 0].forEach(function (n) {
      var text = cost ? dollars(n) : n.toLocaleString('en-US', { notation: 'compact', maximumSignificantDigits: 3 });
      ticks.appendChild(el('span', '', !measured || (!peak && n) ? '—' : text));
    });
    frame.appendChild(ticks);
    var inspect = el('div', 'analytics-inspector');
    inspect.tabIndex = 0;
    inspect.setAttribute('role', 'slider');
    inspect.setAttribute('aria-label', title + ' by UTC day. Use left or right arrow to inspect.');
    inspect.setAttribute('aria-valuemin', '0');
    inspect.setAttribute('aria-valuemax', dates.length - 1);
    frame.appendChild(inspect);
    host.appendChild(frame);
    function svg(tag, attrs) {
      var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
      Object.keys(attrs).forEach(function (key) { node.setAttribute(key, attrs[key]); });
      return node;
    }
    var plot = svg('svg', { 'class': 'analytics-plot', viewBox: '0 0 720 150', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    inspect.appendChild(plot);
    [3, 75, 147].forEach(function (y) { plot.appendChild(svg('line', { 'class': 'analytics-gridline', x1: 0, y1: y, x2: 720, y2: y })); });
    var slot = 720 / dates.length;
    function x(i) { return (i + .5) * slot; }
    daily.forEach(function (row, i) {
      if (!(cost ? row.pricedSessions : row.sessions)) return;
      var n = cost ? row.cost : tokens(row), height = n / top * 144;
      var width = Math.min(slot * .8, 28);
      // Positive bars keep their linear height; the outline keeps sub-pixel values visible.
      plot.appendChild(svg('rect', { 'class': n ? 'analytics-bar' : 'analytics-zero',
        x: x(i) - width / 2, y: n ? 147 - height : 146, width: width, height: n ? height : 2 }));
    });
    var axis = el('div', 'analytics-axis');
    var intervals = analytics.days >= 30 ? 4 : 1;
    for (var t = 0; t <= intervals; t++) {
      var day = dates[Math.round(t / intervals * (dates.length - 1))];
      axis.appendChild(el('span', '', day.slice(5)));
    }
    frame.appendChild(axis);
    var cursor = el('div', 'analytics-cursor'), tip = el('div', 'analytics-tooltip');
    tip.setAttribute('role', 'tooltip');
    inspect.appendChild(cursor);
    inspect.appendChild(tip);
    var heading = el('strong');
    tip.appendChild(heading);
    var fields = series.map(function (s) {
      var line = el('div', 'analytics-tip-row');
      var label = el('span', '', s.family[1]);
      label.style.color = s.family[3];
      line.appendChild(label);
      tip.appendChild(line);
      return line.appendChild(el('b'));
    });
    var index = -1;
    function select(i) {
      if (tip.hidden) tip.hidden = cursor.hidden = false;
      if (index === i) return;
      index = i;
      var date = dates[i], spoken = [date + ' UTC'];
      heading.textContent = spoken[0];
      tip.dataset.day = date;
      var total = daily[i];
      var totalText = total.sessions ? metricText(total) : 'No sessions';
      heading.textContent += ' · ' + totalText;
      spoken.push('Total: ' + totalText);
      series.forEach(function (s, k) {
        var row = s.days.get(date), text = row ? metricText(row) : 'No sessions';
        fields[k].textContent = text;
        spoken.push(s.family[1] + ': ' + text);
      });
      inspect.setAttribute('aria-valuenow', i);
      inspect.setAttribute('aria-valuetext', spoken.join('; '));
      cursor.style.left = x(i) / 7.2 + '%';
      tip.dataset.side = i < dates.length / 2 ? 'right' : 'left';
    }
    function hide() { tip.hidden = cursor.hidden = true; }
    function point(ev) {
      var rect = inspect.getBoundingClientRect();
      var i = Math.floor((ev.clientX - rect.left) / rect.width * dates.length);
      select(Math.max(0, Math.min(dates.length - 1, i)));
    }
    inspect.addEventListener('pointermove', point);
    inspect.addEventListener('pointerdown', function (ev) { inspect.focus(); point(ev); });
    inspect.addEventListener('pointerleave', function () { if (document.activeElement !== inspect) hide(); });
    inspect.addEventListener('focus', function () { select(index); });
    inspect.addEventListener('blur', hide);
    inspect.addEventListener('keydown', function (ev) {
      var i = index;
      if (ev.key === 'Home') i = 0;
      else if (ev.key === 'End') i = dates.length - 1;
      else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowDown') i--;
      else if (ev.key === 'ArrowRight' || ev.key === 'ArrowUp') i++;
      else if (ev.key === 'Escape' && !tip.hidden) { ev.stopPropagation(); hide(); return; }
      else return;
      ev.preventDefault();
      select(Math.max(0, Math.min(dates.length - 1, i)));
    });
    select(dates.length - 1);
    hide();
  }

  function renderTotals(sum) {
    var list = $('analytics-totals');
    list.textContent = '';
    var count = tokens(sum);
    var metrics = [['Estimated cost', estimate(sum)], ['Processed tokens', count.toLocaleString()]];
    if (analytics.view === 'tokens') metrics.reverse();
    metrics.push(['Sessions', sum.sessions.toLocaleString()], ['Cost coverage', sum.pricedSessions + ' / ' + sum.sessions + ' sessions']);
    metrics.forEach(function (pair) {
      list.appendChild(el('dt', '', pair[0]));
      list.appendChild(el('dd', '', pair[1]));
    });
    var mix = $('analytics-mix');
    mix.textContent = '';
    var bar = el('div', 'analytics-mix-bar');
    bar.setAttribute('aria-hidden', 'true');
    var legend = el('div', 'analytics-legend');
    tokenKinds.forEach(function (pair) {
      var amount = sum[pair[0]], cls = 'analytics-' + pair[0];
      var part = el('span', cls);
      part.style.width = (count ? amount / count * 100 : 0) + '%';
      bar.appendChild(part);
      var item = el('div', 'analytics-mix-item');
      item.appendChild(el('i', 'analytics-dot ' + cls));
      item.appendChild(el('span', '', pair[1]));
      var track = el('span', 'analytics-mix-track');
      track.setAttribute('aria-hidden', 'true');
      track.appendChild(el('i', cls)).style.width = part.style.width;
      item.appendChild(track);
      item.appendChild(el('strong', '', amount.toLocaleString()));
      legend.appendChild(item);
    });
    mix.appendChild(bar);
    mix.appendChild(legend);
  }

  function renderBreakdown(rows) {
    var body = $('analytics-breakdown');
    body.textContent = '';
    var start = analytics.page * pageSize, end = Math.min(start + pageSize, rows.length);
    for (var i = start; i < end; i++) {
      var r = rows[i], tr = el('tr');
      tr.appendChild(el('td', '', r.day));
      tr.appendChild(el('td')).appendChild(familyBadge(r.family));
      [r.model || 'Unknown model', r.sessions.toLocaleString(), tokens(r).toLocaleString(), estimate(r)].forEach(function (value) {
        tr.appendChild(el('td', '', value));
      });
      body.appendChild(tr);
    }
    $('analytics-pager').hidden = rows.length <= pageSize;
    $('analytics-page-label').textContent = (start + 1) + '–' + end + ' of ' + rows.length;
    $('analytics-prev').disabled = start === 0;
    $('analytics-next').disabled = end >= rows.length;
  }

  function renderAnalytics() {
    var data = analytics.data, filters = $('analytics-providers');
    $('analytics-cost').setAttribute('aria-pressed', String(analytics.view === 'cost'));
    $('analytics-tokens').setAttribute('aria-pressed', String(analytics.view === 'tokens'));
    var list = $('analytics-provider-list');
    list.textContent = '';
    filters.textContent = '';
    var all = el('option', '', 'Local · All providers');
    all.value = '';
    filters.appendChild(all);
    var hasRows = data && data.rows.length > 0;
    filters.disabled = !hasRows;
    $('analytics-overview').hidden = !hasRows;
    if (!hasRows) return;
    var providers = new Map(), selected = blankUsage();
    data.rows.forEach(function (row) {
      var family = row.family, s = providers.get(family);
      if (!s) { s = { family: family, sum: blankUsage(), days: new Map() }; providers.set(family, s); }
      addUsage(s.sum, row);
      if (!s.days.has(row.day)) s.days.set(row.day, blankUsage());
      addUsage(s.days.get(row.day), row);
    });
    var series = Array.from(providers.values()).sort(function (a, b) { return a.family[1].localeCompare(b.family[1]); });
    series.forEach(function (s) {
      var opt = el('option', '', 'Local · ' + s.family[1]);
      opt.value = s.family[1];
      filters.appendChild(opt);
    });
    if (!series.some(function (s) { return s.family[1] === analytics.provider; })) analytics.provider = '';
    filters.value = analytics.provider;
    var rows = data.rows;
    if (analytics.provider) {
      series = series.filter(function (s) { return s.family[1] === analytics.provider; });
      rows = rows.filter(function (r) { return r.family[1] === analytics.provider; });
    }
    function rank(sum) { return analytics.view === 'tokens' ? tokens(sum) : sum.pricedSessions ? sum.cost : -1; }
    // Stable sort retains alphabetical provider order on exact metric ties.
    series.sort(function (a, b) { return rank(b.sum) - rank(a.sum); });
    series.forEach(function (s) {
      addUsage(selected, s.sum);
      var item = el('div', 'analytics-provider-row');
      item.appendChild(familyBadge(s.family));
      item.appendChild(el('strong', '', metricText(s.sum)));
      list.appendChild(item);
    });
    $('analytics-summary-label').textContent = analytics.view === 'cost' ? 'Estimated cost' : 'Processed tokens';
    $('analytics-total').textContent = metricText(selected);
    $('analytics-status').textContent = 'As of ' + new Date(data.asOf * 1000).toLocaleString();
    renderTrend(series);
    renderTotals(selected);
    analytics.filtered = rows;
    renderBreakdown(rows);
  }

  function validAnalyticsRow(row) {
    return row && typeof row.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.day) &&
      typeof row.agent === 'string' && row.agent.length && typeof row.model === 'string' &&
      Number.isSafeInteger(row.sessions) && row.sessions > 0 &&
      Number.isSafeInteger(row.pricedSessions) && row.pricedSessions >= 0 && row.pricedSessions <= row.sessions &&
      (row.pricedSessions ? Number.isFinite(row.cost) && row.cost >= 0 : row.cost === null) &&
      tokenKinds.every(function (kind) { var n = row[kind[0]]; return Number.isSafeInteger(n) && n >= 0; });
  }

  function loadAnalytics() {
    var seq = ++analytics.seq;
    analytics.data = analytics.filtered = null;
    analytics.page = 0;
    renderAnalytics();
    $('analytics-status').textContent = 'Reading local history…';
    return call('usageAnalytics', { days: analytics.days }, { quiet: true }).then(function (data) {
      if (seq !== analytics.seq) return;
      if (!data || !Array.isArray(data.rows) || !Number.isFinite(data.asOf) || !Number.isFinite(new Date(data.asOf * 1000).getTime()) || !data.rows.every(validAnalyticsRow)) {
        $('analytics-status').textContent = 'Could not read local usage history. Select Refresh to retry.';
        return;
      }
      // DB rows are split by launcher. Combine the same day/model across launchers once.
      var models = new Map();
      data.rows.forEach(function (row) {
        var key = row.day + ':' + row.model, group = models.get(key);
        if (!group) {
          group = Object.assign(blankUsage(), { day: row.day, model: row.model, family: modelFamily(row.model) });
          models.set(key, group);
        }
        addUsage(group, row);
      });
      data.rows = Array.from(models.values()).sort(function (a, b) { return b.day.localeCompare(a.day) || a.family[1].localeCompare(b.family[1]) || a.model.localeCompare(b.model); });
      analytics.data = data;
      if (!data.rows.length) $('analytics-status').textContent = 'No indexed sessions in this period. Try a longer range or rescan history.';
      renderAnalytics();
    });
  }

  function openAnalytics() {
    var limits = $('usage-modal');
    analytics.back = limits.hidden ? document.activeElement : $('usage-open');
    hideModal(limits);
    analytics.provider = '';
    showModal($('analytics-modal'));
    $('analytics-close').focus();
    return loadAnalytics();
  }

  function closeAnalytics() {
    ++analytics.seq;
    analytics.data = analytics.filtered = null;
    hideModal($('analytics-modal'));
    if (analytics.back && analytics.back.focus) analytics.back.focus();
    analytics.back = null;
  }

  function bindAnalytics() {
    var modal = $('analytics-modal');
    $('analytics-close').addEventListener('click', closeAnalytics);
    modal.addEventListener('click', function (ev) { if (ev.target === modal) closeAnalytics(); });
    $('analytics-refresh').addEventListener('click', guard(loadAnalytics));
    var periods = $('analytics-days');
    periods.addEventListener('click', guard(function (ev) {
      var days = Number(ev.target.dataset.days);
      if (!days || days === analytics.days) return;
      analytics.days = days;
      Array.from(periods.children).forEach(function (b) { b.setAttribute('aria-pressed', String(b === ev.target)); });
      return loadAnalytics();
    }));
    $('analytics-providers').addEventListener('change', guard(function () {
      analytics.provider = $('analytics-providers').value;
      analytics.page = 0;
      renderAnalytics();
    }));
    ['cost', 'tokens'].forEach(function (view) {
      $('analytics-' + view).addEventListener('click', guard(function () { analytics.view = view; renderAnalytics(); }));
    });
    $('analytics-limits').addEventListener('click', guard(function () {
      closeAnalytics();
      var read = openUsage();
      $('usage-details').focus();
      return read;
    }));
    ['prev', 'next'].forEach(function (dir) {
      $('analytics-' + dir).addEventListener('click', guard(function () {
        analytics.page += dir === 'prev' ? -1 : 1;
        renderBreakdown(analytics.filtered);
        if ($('analytics-' + dir).disabled) $('analytics-' + (dir === 'prev' ? 'next' : 'prev')).focus();
      }));
    });
  }

  /* A live read (which may start `agy`) happens only when the owner opens
     the modal or presses refresh, because a logged-out `agy` can raise a
     login window. The status bar still fills itself from local files at
     startup and every few minutes, instead of sitting on "AI –". */
  var usageLocalTimer = null;
  /* `agy` answers in the background a few seconds after the first read, so
     read again a few times until its row shows (like Orca's status bar). */
  function refreshUsageLocal(tries) {
    return refreshUsage({ local: true }).then(function (res) {
      if (tries > 0 && res && res.agyPending && !usageHasAntigravity()) {
        setTimeout(function () { refreshUsageLocal(tries - 1); }, 4000);
      }
      return res;
    });
  }
  function startUsageLocal() {
    if (usageLocalTimer) return;
    /* A cold `agy` can take 20-30 s on the first read after boot. */
    refreshUsageLocal(12);
    usageLocalTimer = setInterval(function () {
      if (document.hidden) return;
      refreshUsageLocal(6);
    }, 5 * 60 * 1000);
  }

  /* The sidebar lists the projects the user added, like Orca. Indexed history
     only fills in the session count and agent marks for those paths. */
  var projectsSeq = 0;
  function refreshProjects() {
    var seq = ++projectsSeq;
    return Promise.all([
      call('projects', {}),
      call('historyProjects', { limit: 200 }).catch(function () { return null; })
    ]).then(function (both) {
      var res = both[0];
      var hist = both[1];
      if (seq !== projectsSeq || !res || !Array.isArray(res.projects)) return null;
      if (hist && Array.isArray(hist.projects)) {
        projectStats = Object.create(null);
        hist.projects.forEach(function (row) { if (row.path) projectStats[pathKey(row.path)] = row; });
      }
      applyProjects(res.projects);
      return hist;
    }).catch(function (err) {
      toast('error', 'Projects: ' + message(err));
      return null;
    });
  }

  /* ---------- add / remove project ---------- */

  function openProjectModal() {
    var input = $('project-path');
    var err = $('project-error');
    if (err) err.textContent = '';
    if (input) input.value = appRoot || '';
    showModal($('project-modal'));
    if (input && input.focus) input.focus();
  }

  function applyProjects(rows) {
    savedProjects = rows;
    // A detached or newly pinned checkout can change owner. Keep splits
    // together and retain the originating scope when two rows share a path.
    tabs.forEach(function (tab) {
      if (tab.kind !== 'terminal' || !tab.cwd || (tab.group && tab.group.panes[0] !== tab)) return;
      var owner = projectForPath(tab.cwd, tab.scope);
      if (owner === tab.scope) return;
      (tab.group ? tab.group.panes : [tab]).forEach(function (pane) {
        if (lastActiveByScope[pane.scope] === pane) delete lastActiveByScope[pane.scope];
        pane.scope = owner;
      });
    });
    if (activeTab && activeTab.scope && activeTab.scope !== activeScope) {
      activate(activeTab);
      if (!rows.length) renderProjects(rows);
    } else {
      renderTabs();
      syncHistoryProject();
      if (filesVisible() && fxRoot() !== fx.root) fxScopeSoon();
      renderProjects(rows);
    }
  }

  function saveProject(path, kind) {
    return rpc('projectAdd', { path: path, kind: kind }).then(function (res) {
      projectsSeq++;
      applyProjects(res.projects);
      var canonical = res.path || path;
      return savedProjects.find(function (p) { return pathKey(p.path) === pathKey(canonical); }) ||
        { path: canonical, name: baseName(canonical) };
    });
  }

  function revealProject(project) {
    if (wsCollapsed) toggleWorkspace();
    if ($('app').classList.contains('side-collapsed')) setSideCollapsed(false);
    if (projFilter) {
      $('side-search').value = '';
      onSideSearch();
    }
    openProject(project);
    var row = $('workspace-list').querySelector('.proj.is-active .proj-row');
    if (row && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
  }

  function addProjectPath(path, kind) {
    return saveProject(path, kind).then(function (project) {
      toast('ok', 'Project added');
      revealProject(project);
    }, function (err) {
      toast('error', 'Add project: ' + message(err));
      throw err;
    });
  }

  function submitProject() {
    var input = $('project-path');
    var err = $('project-error');
    var path = input ? input.value.trim() : '';
    if (!path) {
      if (err) err.textContent = 'Folder path is required.';
      return;
    }
    if (err) err.textContent = '';
    addProjectPath(path).then(function () {
      hideModal($('project-modal'));
    }).catch(function (e) {
      if (err) err.textContent = message(e);
    });
  }

  /* ---------- project teams ---------- */

  var teamProjectPath = '';
  var teamDraft = { mode: 'manual', orchestrator: null, members: [] };
  var teamStarting = false;

  function teamMemberKey(member) {
    var agent = String((member && member.agent) || '').trim();
    var model = String((member && member.model) || '').trim();
    return model ? agent + '|' + model : agent;
  }

  /* These four ship no usable brand mark; showing a letter next to a wall of
     logos looked broken, so the picker omits them. Existing teams and
     sessions keep working because the backend still supports them. */
  var TEAM_HIDDEN = { crush: 1, codebuff: 1, plandex: 1, 'amazon-q': 1 };

  function teamAgentChoices() {
    var out = [];
    for (var i = 0; i < agentsInfo.length; i++) {
      var a = agentsInfo[i];
      if (!a || !a.name || a.enabled === false) continue;
      if (TEAM_HIDDEN[a.name]) continue;
      out.push(a);
    }
    if (!out.length) out.push({ name: 'opencode', available: true });
    /* Installed CLIs first; the rest stay reachable at the bottom. */
    var installed = [];
    var missing = [];
    for (var j = 0; j < out.length; j++) {
      (out[j].available === false ? missing : installed).push(out[j]);
    }
    return installed.concat(missing);
  }

  /* Role presets keep the prompt short and predictable. The same ids are
     mapped to prompt text by src/team.rs, so a saved team behaves the same
     after a restart. */
  var TEAM_ROLES = [
    { id: 'planner', label: 'Planner',
      brief: 'Break the task into small steps, list the files and risks, and hand each step to a worker.' },
    { id: 'implementer', label: 'Implementer',
      brief: 'Implement the assigned change, run the tests, and report the diff and results.' },
    { id: 'reviewer', label: 'Reviewer',
      brief: 'Review the diff for bugs, regressions, and missing tests. Do not rewrite unless asked.' },
    { id: 'tester', label: 'Tester',
      brief: 'Write and run tests, reproduce failures, and report coverage gaps.' },
    { id: 'researcher', label: 'Researcher',
      brief: 'Investigate APIs and docs, then report findings with file references.' },
    { id: 'debugger', label: 'Debugger',
      brief: 'Reproduce the failure, find the root cause, and propose the smallest fix.' },
    { id: 'documenter', label: 'Documenter',
      brief: 'Update the README and docs, and keep examples accurate.' }
  ];

  function teamRolePreset(id) {
    for (var i = 0; i < TEAM_ROLES.length; i++) {
      if (TEAM_ROLES[i].id === id) return TEAM_ROLES[i];
    }
    return null;
  }

  function teamRoleIsPreset(role) {
    var text = String(role || '').trim().toLowerCase();
    if (text === 'orchestrator' || text === 'coordinator') return true;
    return !!teamRolePreset(text);
  }

  function teamRoleId(member) {
    if (member && member.roleCustom) return 'custom';
    var text = String((member && member.role) || '').trim().toLowerCase();
    if (text === 'orchestrator' || text === 'coordinator') {
      return teamDraft.orchestrator === member ? 'planner' : 'implementer';
    }
    if (teamRolePreset(text)) return text;
    if (text) return 'custom';
    return teamDraft.orchestrator === member ? 'planner' : 'implementer';
  }

  /* Model ids are agent-specific: Claude Code takes aliases, Codex takes its
     own ids, OpenCode uses provider/model. The picker shows the defaults plus
     the models this agent already used, so it never offers another CLI's id. */
  var TEAM_MODEL_HINTS = {
    claude: ['sonnet', 'opus', 'haiku'],
    codex: ['gpt-5-codex', 'gpt-5'],
    antigravity: [],
    opencode: []
  };

  function teamAgentFamily(agent) {
    var base = String(agent || '').split(':')[0];
    /* OpenCode 2 runs the same CLI and config as OpenCode. */
    return base === 'opencode2' ? 'opencode' : base;
  }

  function teamModelsFor(member) {
    var agent = String((member && member.agent) || '').trim();
    var family = teamAgentFamily(agent);
    if (!TEAM_MODEL_HINTS[family]) return [''];
    var out = [];
    var seen = Object.create(null);
    function add(value) {
      var text = String(value == null ? '' : value).trim();
      if (seen[text]) return;
      seen[text] = true;
      out.push(text);
    }
    add('');
    TEAM_MODEL_HINTS[family].forEach(add);
    var sessions = hist && Array.isArray(hist.sessions) ? hist.sessions : [];
    for (var i = 0; i < sessions.length; i++) {
      var s = sessions[i] || {};
      if (teamAgentFamily(s.agent) === family) add(s.model);
    }
    add(member && member.model);
    return out;
  }

  function teamModelLabel(model) {
    return String(model || '').trim() || 'Agent default';
  }

  /* One fixed-position menu serves the agent, model and role pickers. A menu
     inside the scrollable member list would be clipped, and a native select
     would open its own X window that can outlive a minimize. */
  var teamMenuNode = null;
  var teamMenuAnchor = null;

  function closeTeamMenu() {
    if (teamMenuNode && teamMenuNode.parentNode) {
      teamMenuNode.parentNode.removeChild(teamMenuNode);
    }
    if (teamMenuAnchor) teamMenuAnchor.setAttribute('aria-expanded', 'false');
    teamMenuNode = null;
    teamMenuAnchor = null;
  }

  function placeTeamMenu(anchor, menu) {
    var pad = 8;
    var rect = anchor.getBoundingClientRect();
    menu.style.minWidth = Math.max(220, rect.width) + 'px';
    menu.style.maxWidth = Math.min(480, window.innerWidth - pad * 2) + 'px';
    menu.style.left = '0px';
    menu.style.top = '0px';
    var width = menu.offsetWidth;
    var height = menu.offsetHeight;
    var left = Math.min(Math.max(pad, rect.left), window.innerWidth - width - pad);
    var top = rect.bottom + 4;
    if (top + height > window.innerHeight - pad) {
      top = Math.max(pad, rect.top - height - 4);
    }
    menu.style.left = Math.round(left) + 'px';
    menu.style.top = Math.round(top) + 'px';
  }

  function openTeamMenu(anchor, items, onPick, head) {
    closeTeamMenu();
    var menu = el('div', 'team-menu' + (head && head.className ? ' ' + head.className : ''));
    menu.setAttribute('role', 'listbox');
    menu.style.visibility = 'hidden';
    if (head && head.title) {
      menu.setAttribute('aria-label', head.title);
      var top = el('div', 'team-menu-head');
      top.appendChild(el('span', 'team-menu-title', head.title));
      if (head.note) top.appendChild(el('span', 'team-menu-note', head.note));
      menu.appendChild(top);
    }
    items.forEach(function (item) {
      var option = el('button', 'team-menu-option' + (item.selected ? ' is-on' : ''));
      option.type = 'button';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', item.selected ? 'true' : 'false');
      var row = el('span', 'team-menu-row');
      if (item.icon) row.appendChild(iconNode(item.icon));
      row.appendChild(el('span', 'team-menu-label', item.label));
      if (item.note) row.appendChild(el('span', 'team-menu-note', item.note));
      option.appendChild(row);
      if (item.brief) option.appendChild(el('span', 'team-menu-brief', item.brief));
      if (item.disabled) option.disabled = true;
      option.addEventListener('click', guard(function () {
        closeTeamMenu();
        onPick(item.value);
      }));
      menu.appendChild(option);
    });
    menu.addEventListener('keydown', function (ev) {
      var opts = Array.prototype.slice.call(
        menu.querySelectorAll('.team-menu-option:not(:disabled)'));
      if (!opts.length) return;
      var at = opts.indexOf(document.activeElement);
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        opts[Math.min(opts.length - 1, at + 1)].focus();
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        opts[Math.max(0, at - 1)].focus();
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        opts[0].focus();
      } else if (ev.key === 'End') {
        ev.preventDefault();
        opts[opts.length - 1].focus();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        closeTeamMenu();
        if (anchor.focus) anchor.focus();
      } else if (ev.key === 'Tab') {
        closeTeamMenu();
      }
    });
    document.body.appendChild(menu);
    teamMenuNode = menu;
    teamMenuAnchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    placeTeamMenu(anchor, menu);
    menu.style.visibility = 'visible';
    var selected = menu.querySelector('.team-menu-option.is-on:not(:disabled)') ||
      menu.querySelector('.team-menu-option:not(:disabled)');
    if (selected) selected.focus();
  }

  /* ---------- keep computer awake (Orca's status-bar cup) ---------- */
  var awake = { mode: 'off', active: false };
  var AWAKE_MODES = [
    { value: 'on', label: 'On', brief: 'Keep this computer awake continuously' },
    { value: 'agent', label: 'Agent', brief: 'Stay awake while an agent is working' },
    { value: 'off', label: 'Off', brief: 'Allow normal system sleep behavior' }
  ];

  function awakeLabel(mode) {
    for (var i = 0; i < AWAKE_MODES.length; i++) {
      if (AWAKE_MODES[i].value === mode) return AWAKE_MODES[i].label;
    }
    return 'Off';
  }

  function paintAwake() {
    var btn = $('awake-chip');
    if (!btn) return;
    var state = awake.mode === 'agent' ? (awake.active ? 'Active' : 'Idle') : awakeLabel(awake.mode);
    btn.title = 'Keep computer awake: ' + state;
    btn.setAttribute('aria-label', 'Keep computer awake, ' + awakeLabel(awake.mode) + ' \u00b7 ' +
      (awake.active ? 'Active' : 'Inactive'));
    btn.classList.toggle('is-on', awake.mode !== 'off');
    btn.classList.toggle('is-active', !!awake.active);
  }

  function setAwake(mode, quiet) {
    try { localStorage.setItem('omnix.keepAwake', mode); } catch (err) { /* private mode */ }
    return call('keepAwake', { mode: mode }, { quiet: true }).then(function (res) {
      if (res) {
        awake.mode = res.mode || mode;
        awake.active = !!res.active;
        if (res.error && !quiet) toast('warn', 'Keep awake: ' + res.error);
      }
      paintAwake();
      return res;
    });
  }

  function refreshAwake() {
    return call('keepAwake', {}, { quiet: true }).then(function (res) {
      if (res) {
        awake.mode = res.mode || awake.mode;
        awake.active = !!res.active;
        paintAwake();
      }
      return res;
    });
  }

  function openAwakeMenu() {
    var btn = $('awake-chip');
    if (!btn) return;
    if (teamMenuNode && teamMenuAnchor === btn) {
      closeTeamMenu();
      return;
    }
    refreshAwake().then(function () {
      var note = awakeLabel(awake.mode) + ' \u00b7 ' + (awake.active ? 'Active' : 'Inactive');
      openTeamMenu(btn, AWAKE_MODES.map(function (m) {
        return { value: m.value, label: m.label, brief: m.brief, selected: awake.mode === m.value };
      }), function (mode) { setAwake(mode); },
      { title: 'Keep computer awake', note: note, className: 'awake-menu' });
    });
  }

  function teamPickerField(label, kind, onOpen) {
    var field = el('div', 'team-pick team-pick-' + kind);
    field.appendChild(el('span', 'team-pick-label', translateUi(label)));
    var btn = el('button', 'team-picker');
    btn.type = 'button';
    btn.setAttribute('aria-haspopup', 'listbox');
    btn.setAttribute('aria-expanded', 'false');
    var value = el('span', 'team-picker-value');
    btn.appendChild(value);
    var chevron = el('span', 'team-picker-chevron');
    chevron.innerHTML = ICONS.chevron;
    chevron.setAttribute('aria-hidden', 'true');
    btn.appendChild(chevron);
    btn.addEventListener('click', guard(function () {
      if (teamMenuNode && teamMenuAnchor === btn) {
        closeTeamMenu();
        return;
      }
      onOpen();
    }));
    field.appendChild(btn);
    return { field: field, btn: btn, value: value };
  }

  function teamDefaultAgent() {
    var list = teamAgentChoices();
    var prefer = ['opencode', 'codex', 'claude'];
    for (var p = 0; p < prefer.length; p++) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].name === prefer[p] && list[i].available !== false) return list[i].name;
      }
    }
    for (var j = 0; j < list.length; j++) {
      if (list[j].available !== false) return list[j].name;
    }
    return list[0].name;
  }

  function normalizeTeam(raw) {
    var team = raw && typeof raw === 'object' ? raw : {};
    var members = [];
    if (Array.isArray(team.members)) {
      for (var i = 0; i < team.members.length; i++) {
        var m = team.members[i] || {};
        var agent = String(m.agent || '').trim();
        if (!agent) continue;
        members.push({
          agent: agent,
          model: String(m.model || '').trim(),
          role: String(m.role || '').trim(),
          roleCustom: !!String(m.role || '').trim() && !teamRoleIsPreset(m.role)
        });
      }
    }
    if (!members.length) {
      members.push({ agent: teamDefaultAgent(), model: '', role: '', roleCustom: false });
    }
    var key = String(team.orchestrator || '').trim();
    return {
      mode: team.mode === 'auto' ? 'auto' : 'manual',
      orchestrator: members.find(function (member) { return teamMemberKey(member) === key; }) || members[0],
      on_quota: String(team.on_quota || 'orchestrator').trim() || 'orchestrator',
      members: members
    };
  }

  function teamError(text) {
    var node = $('team-error');
    if (node) node.textContent = text || '';
  }

  function teamValidate() {
    if (!teamDraft.members.length) return 'Add at least one member.';
    if (teamDraft.members.length > 8) return 'A team can have at most 8 members.';
    var seen = {};
    for (var i = 0; i < teamDraft.members.length; i++) {
      var m = teamDraft.members[i];
      if (!m.agent) return 'Pick an agent for member ' + (i + 1) + '.';
      if (m.roleCustom && !String(m.role || '').trim()) {
        return 'Describe the custom role for member ' + (i + 1) + ', or pick a template.';
      }
      if (String(m.role || '').trim().length > 120) {
        return 'Member ' + (i + 1) + ' role is too long (120 characters max).';
      }
      var key = teamMemberKey(m);
      if (seen[key]) return 'Each member needs a different agent or model.';
      seen[key] = true;
    }
    if (teamDraft.mode === 'auto' && teamDraft.members.length < 2) {
      return 'Auto start needs an orchestrator and at least one worker.';
    }
    return '';
  }

  function teamPayload() {
    return {
      mode: teamDraft.mode,
      orchestrator: teamMemberKey(teamDraft.orchestrator),
      on_quota: teamDraft.on_quota || 'orchestrator',
      members: teamDraft.members.map(function (m) {
        var role = m.roleCustom ? String(m.role || '').trim() : teamRoleId(m);
        return {
          agent: String(m.agent || '').trim(),
          model: String(m.model || '').trim(),
          role: role
        };
      })
    };
  }

  function renderTeamOrchestrator() {
    var mount = $('team-orchestrator-picker');
    var hint = $('team-orchestrator-hint');
    var solo = teamDraft.members.length === 1;
    var brief = translateUi(solo
      ? 'Only one member, so they lead the team. Add another member to choose a different lead.'
      : 'Choose the member who assigns work and reads results.');
    hint.textContent = brief;
    mount.textContent = '';
    function memberLabel(member, index) {
      return (index + 1) + '. ' + agentDisplay(member.agent) +
        (member.model ? ' · ' + member.model.trim() : '');
    }
    var lead = teamDraft.orchestrator;
    var label = memberLabel(lead, teamDraft.members.indexOf(lead));
    if (solo) {
      mount.appendChild(el('span', 'team-current-lead', label));
      return;
    }
    var picker = teamPickerField('Orchestrator', 'orchestrator', function () {
      var items = teamDraft.members.map(function (member, index) {
        return { value: member, label: memberLabel(member, index), selected: member === lead };
      });
      openTeamMenu(picker.btn, items, function (member) {
        teamDraft.orchestrator = member;
        renderTeamMembers();
        var next = mount.querySelector('.team-picker');
        if (next) next.focus();
      });
    });
    picker.btn.setAttribute('aria-label', translateUi('Orchestrator') + ': ' + label);
    picker.btn.setAttribute('aria-describedby', 'team-orchestrator-hint');
    picker.value.appendChild(el('span', 'team-picker-text', label));
    mount.appendChild(picker.field);
  }

  function renderTeamMembers() {
    var wrap = $('team-members');
    if (!wrap) return;
    wrap.innerHTML = '';
    closeTeamMenu();
    renderTeamOrchestrator();
    var choices = teamAgentChoices();
    /* Orca-style roster: one compact row per member, column titles once. */
    var cols = el('div', 'team-members-head');
    cols.setAttribute('aria-hidden', 'true');
    ['', 'Agent', 'Model', 'Specialty', ''].forEach(function (text) {
      cols.appendChild(el('span', null, translateUi(text)));
    });
    wrap.appendChild(cols);
    teamDraft.members.forEach(function (member, index) {
      var isLead = member === teamDraft.orchestrator;
      var card = el('div', 'team-member' + (isLead ? ' is-lead' : ''));
      card.setAttribute('role', 'listitem');
      var fields = el('div', 'team-member-fields');
      fields.appendChild(el('span', 'team-member-index', String(index + 1)));

      var remove = el('button', 'icon-btn team-remove', '\u00d7');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remove member ' + (index + 1));
      remove.disabled = teamDraft.members.length <= 1;
      remove.addEventListener('click', guard(function () {
        if (teamDraft.members.length <= 1) return;
        teamDraft.members.splice(index, 1);
        if (isLead) teamDraft.orchestrator = teamDraft.members[0];
        renderTeamMembers();
      }));

      var agentField = teamPickerField('Agent', 'agent', function () {
        openTeamMenu(agentField.btn, choices.map(function (choice) {
          return {
            value: choice.name,
            label: agentDisplay(choice.name),
            icon: choice.name,
            note: choice.available === false ? 'not found' : '',
            selected: member.agent === choice.name,
            disabled: choice.available === false
          };
        }), function (name) {
          if (name !== member.agent) {
            var allowed = teamModelsFor({ agent: name, model: '' });
            member.agent = name;
            /* Do not carry a model the new CLI does not know. */
            if (member.model && allowed.indexOf(member.model) < 0) member.model = '';
            member.customModel = false;
            renderTeamMembers();
          }
          var again = wrap.querySelectorAll('.team-pick-agent .team-picker')[index];
          if (again) again.focus();
        });
      });
      agentField.value.appendChild(iconNode(member.agent));
      agentField.value.appendChild(el('span', 'team-picker-text', agentDisplay(member.agent)));
      fields.appendChild(agentField.field);

      var modelField = teamPickerField('Model', 'model', function () {
        var items = teamModelsFor(member).map(function (model) {
          return {
            value: model,
            label: teamModelLabel(model),
            selected: (member.model || '') === model
          };
        });
        items.push({
          value: '__custom__',
          label: 'Custom model\u2026',
          note: 'type any id',
          selected: !!member.customModel
        });
        openTeamMenu(modelField.btn, items, function (value) {
          if (value === '__custom__') {
            member.customModel = true;
            renderTeamMembers();
            var row = wrap.querySelectorAll('.team-member')[index];
            var input = row && row.querySelector('.team-model-custom');
            if (input) input.focus();
            return;
          }
          member.customModel = false;
          member.model = value;
          renderTeamMembers();
          var again = wrap.querySelectorAll('.team-pick-model .team-picker')[index];
          if (again) again.focus();
        });
      });
      modelField.value.textContent = teamModelLabel(member.model);
      modelField.btn.disabled = !TEAM_MODEL_HINTS[teamAgentFamily(member.agent)];
      fields.appendChild(modelField.field);
      card.appendChild(fields);
      var extra = el('div', 'team-member-extra');

      /* The picker already shows a saved model; the text box opens only when
         the user picks "Custom model…" to type one. */
      if (member.customModel) {
        var modelInput = el('input', 'input mono team-model-custom');
        modelInput.type = 'text';
        modelInput.placeholder = 'provider/model';
        modelInput.value = member.model || '';
        modelInput.setAttribute('aria-label', 'Custom model for member ' + (index + 1));
        modelInput.addEventListener('input', guard(function () {
          member.model = modelInput.value;
          member.customModel = true;
          modelField.value.textContent = teamModelLabel(member.model);
          if (isLead) renderTeamOrchestrator();
        }));
        extra.appendChild(modelInput);
      }

      var roleId = teamRoleId(member);
      var roleField = teamPickerField('Specialty', 'role', function () {
        var items = TEAM_ROLES.map(function (preset) {
          return {
            value: preset.id,
            label: translateUi(preset.label),
            brief: translateUi(preset.brief),
            selected: roleId === preset.id
          };
        });
        items.push({
          value: '__custom__',
          label: translateUi('Custom role'),
          brief: translateUi('Describe the role; the text is added to the member prompt.'),
          selected: roleId === 'custom'
        });
        openTeamMenu(roleField.btn, items, function (value) {
          if (value === '__custom__') {
            if (roleId !== 'custom') member.role = '';
            member.roleCustom = true;
            renderTeamMembers();
            var row = wrap.querySelectorAll('.team-member')[index];
            var input = row && row.querySelector('.team-role-custom');
            if (input) input.focus();
            return;
          }
          member.roleCustom = false;
          member.role = value;
          renderTeamMembers();
          var again = wrap.querySelectorAll('.team-pick-role .team-picker')[index];
          if (again) again.focus();
        });
      });
      var rolePreset = roleId === 'custom' ? null : (teamRolePreset(roleId) || TEAM_ROLES[0]);
      function paintRole() {
        roleField.value.textContent = rolePreset
          ? translateUi(rolePreset.label)
          : (member.role || translateUi('Custom role'));
      }
      paintRole();
      fields.appendChild(roleField.field);

      fields.appendChild(remove);

      if (roleId === 'custom') {
        var customInput = el('input', 'input team-role-custom');
        customInput.type = 'text';
        customInput.placeholder = 'Describe this role in a few words';
        customInput.maxLength = 120;
        customInput.value = member.role || '';
        customInput.setAttribute('aria-label', 'Custom role for member ' + (index + 1));
        customInput.addEventListener('input', guard(function () {
          member.role = customInput.value;
          member.roleCustom = true;
          paintRole();
        }));
        extra.appendChild(customInput);
      }
      if (extra.firstChild || (extra.children && extra.children.length)) card.appendChild(extra);
      var briefText = translateUi(rolePreset ? rolePreset.brief : 'This text is added to the member\u2019s prompt.');
      var brief = el('p', 'team-role-brief');
      if (isLead) brief.appendChild(el('strong', 'team-lead-label', translateUi('Lead')));
      brief.appendChild(el('span', null, briefText));
      card.appendChild(brief);

      wrap.appendChild(card);
    });
  }

  function updateTeamStart() {
    var start = $('team-start');
    if (!start) return;
    var auto = teamDraft.mode === 'auto';
    start.disabled = teamStarting || !auto;
    start.hidden = !auto;
    var task = $('team-task-field');
    if (task) task.hidden = !auto;
    var save = $('team-save');
    if (save) save.classList.toggle('primary', !auto);
    /* No native title: WebKitGTK shows it in its own X window, which can cover
       the button and swallow the click. The note lives in the modal instead. */
    start.setAttribute('aria-label', auto
      ? 'Start one orchestrator and one pane per worker'
      : 'Switch the team to Auto start first');
  }

  function renderTeamMode() {
    var radios = document.querySelectorAll('#team-modal input[name="team-mode"]');
    for (var i = 0; i < radios.length; i++) {
      radios[i].checked = radios[i].value === teamDraft.mode;
      var label = radios[i].parentNode;
      if (label && label.classList) label.classList.toggle('is-on', radios[i].checked);
    }
    var hint = $('team-mode-hint');
    if (hint) {
      hint.textContent = translateUi(teamDraft.mode === 'auto'
        ? 'Start team opens the lead and one pane per member, each in its own worktree.'
        : 'Only these agents may take handoffs in this project. You start them yourself.');
    }
  }

  function renderTeam() {
    var project = $('team-project');
    if (project) project.textContent = teamProjectPath || '';
    renderTeamMode();
    var add = $('team-add-member');
    if (add) add.disabled = teamDraft.members.length >= 8;
    var onQuota = $('team-on-quota');
    if (onQuota) onQuota.value = teamDraft.on_quota || 'orchestrator';
    renderTeamMembers();
    updateTeamStart();
  }

  function openTeam(project) {
    if (teamStarting) {
      toast('warn', 'Starting the team...');
      return Promise.resolve(null);
    }
    var path = String(project || '').trim();
    if (!path) {
      toast('warn', 'This project has no folder path.');
      return Promise.resolve(null);
    }
    teamProjectPath = path;
    teamError('');
    var task = $('team-task');
    if (task) task.value = '';
    return rpc('teamGet', { project: path }, 30000).then(function (res) {
      teamProjectPath = (res && res.project) || path;
      teamDraft = normalizeTeam(res && res.team);
      renderTeam();
      showModal($('team-modal'));
      return res;
    }, function (err) {
      toast('error', 'Team: ' + message(err));
      return null;
    });
  }

  function saveTeam() {
    var problem = teamValidate();
    if (problem) {
      teamError(problem);
      return Promise.reject(new Error(problem));
    }
    teamError('');
    return rpc('teamSave', {
      project: teamProjectPath,
      team: teamPayload()
    }, 30000).then(function (res) {
      teamDraft = normalizeTeam(res && res.team);
      renderTeam();
      return res;
    });
  }

  async function startTeam() {
    if (teamStarting) return;
    var taskNode = $('team-task');
    var task = taskNode ? String(taskNode.value || '').trim() : '';
    if (!task) {
      teamError('Describe the team task first.');
      return;
    }
    var project = teamProjectPath;
    var save = $('team-save');
    var members = [];
    var opened = [];
    teamStarting = true;
    if (save) save.disabled = true;
    updateTeamStart();
    try {
      var saved = await saveTeam();
      teamError('Starting the team...');
      var res = await rpc('teamStart', { project: project, task: task, team: saved.team }, 180000);
      members = res && Array.isArray(res.members) ? res.members : [];
      var lead = members[members.length - 1];
      if (!lead || !lead.orchestrator || members.length !== saved.team.members.length ||
          members.some(function (member) {
            return !member.name || !member.prompt || !member.cwd || !member.agent ||
              (member !== lead && (member.orchestrator || member.parent !== lead.name));
          })) throw new Error('Incomplete team launch from the host.');
      // Only OpenCode instances share a first-run database migration. Never
      // hold back unrelated agents or launch the lead after a failed worker.
      var nextOpenCode = 0;
      for (var member of members) {
        if (isOpenCode(member.agent)) {
          var wait = nextOpenCode - Date.now();
          if (wait > 0) await new Promise(function (resolve) { setTimeout(resolve, wait); });
          nextOpenCode = Date.now() + 2500;
        }
        if (opened.some(function (pane) { return pane.closed || pane.exited; })) {
          throw new Error('A worker exited before the team was ready.');
        }
        var tab = createTerminal({
          teamLaunch: true,
          paneKey: 'team:' + member.name,
          agent: member.agent,
          cwd: member.cwd,
          title: member.name,
          handoff: member.name,
          handoffBrief: member.brief,
          prompt: member.prompt,
          model: member.model,
          parent: member.parent,
          orchestrator: !!member.orchestrator
        });
        if (tab && tab.spawning) await tab.spawning;
        if (!tab || !tab.spawning || !tab.spawned || tab.closed || tab.exited) {
          if (tab && !tab.spawned && !tab.exited) closeTab(tab);
          throw new Error('Could not open team pane: ' + member.name);
        }
        delete tab.spawning;
        opened.push(tab);
      }
      if (opened.some(function (pane) { return pane.closed || pane.exited; })) {
        throw new Error('A team pane exited during startup.');
      }
      hideModal($('team-modal'));
      toast('ok', 'Team panes opened: ' + opened.length);
    } catch (err) {
      teamError(message(err));
      toast('error', 'Team: ' + message(err));
      // Leave live panes and their worktrees intact. Only close unstarted
      // handoffs, without force, so a dirty checkout is never discarded.
      for (var pending of members.slice(opened.length)) {
        if (pending && pending.name && !byPaneKey('team:' + pending.name)) {
          await call('handoffClose', { name: pending.name });
        }
      }
    } finally {
      teamStarting = false;
      if (save) save.disabled = false;
      updateTeamStart();
    }
  }

  /* + Project asks the host for the platform's own folder chooser. */
  function pickProject(kind) {
    return call('pickFolder', { path: appRoot || '' }).then(function (res) {
      var path = res && typeof res.path === 'string' ? res.path : '';
      if (!path) return null;
      return addProjectPath(path, kind === 'folder' ? kind : undefined);
    }).catch(function (err) {
      toast('error', 'Add project: ' + message(err));
      return null;
    });
  }

  function removeProject(p) {
    if (!p || !p.path) return;
    rpc('projectRemove', { path: p.kind === 'folder' && p.selector || p.path }).then(function (res) {
      projectsSeq++;
      applyProjects(res.projects);
      toast('ok', 'Removed ' + (p.name || baseName(p.path)) + ' from the sidebar');
    }).catch(function (err) {
      toast('error', 'Remove project: ' + message(err));
    });
  }

  function changeAttachment(project, tree) {
    var pick = tree ? Promise.resolve({ path: tree.path }) : call('pickFolder', { path: project.path });
    return pick.then(function (choice) {
      if (!choice || !choice.path) return;
      return call(tree ? 'projectDetach' : 'projectAttach', {
        path: project.selector || project.path, checkout: choice.path
      }).then(function (res) {
        if (!res) return;
        projectsSeq++;
        if (!tree) {
          projExpanded[normPath(project.path)] = true;
          saveProjExpanded();
        }
        applyProjects(res.projects);
        toast('ok', translateUi(tree ? 'Checkout detached; files kept on disk' : 'Checkout attached'));
      });
    });
  }

  /* A project row works like an Orca workspace row: switch to that
     project's own tabs and bring back the tab used last there. Sessions put
     to sleep are resumed. A new terminal opens only when the project has no
     tab at all; an ordinary past session is never resumed on its own (that
     is the History panel's "resume"). */
  function openProject(p) {
    if (!p || !p.path) return;
    var name = disambiguatedName(p.name || baseName(p.path), p.path, savedProjects);
    var scope = normScope(p.path);
    var scopeChanged = scope !== activeScope;
    activeScope = scope;
    if (scopeChanged) fxScopeSoon();
    var target = lastActiveByScope[scope];
    if (!target || target.closed || tabs.indexOf(target) < 0 || !tabInScope(target)) target = null;
    if (!target) {
      var own = scopedTabs().filter(function (t) { return t.scope === scope; });
      if (own.length) target = own[0];
    }
    if (target) {
      activate(target);
    } else {
      var ws = trackedByPath()[pathKey(scope)] || null;
      if (ws && ws.sleeping && ws.sessions.length) {
        wakeProject(p.path, ws.sessions);
      } else {
        lastLaunchCwd = p.path;
        createTerminal({ title: name, cwd: p.path, scope: scope });
      }
    }
    if (scopeChanged && savedProjects.length) renderProjects(savedProjects);
    return scopeHistoryToProject();
  }

  /* Orca's "Sleeping — click to resume": each saved agent session comes back
     in its own tab, then the project is marked awake. */
  function wakeProject(path, sessions) {
    for (var i = 0; i < sessions.length; i++) {
      var s = sessions[i];
      if (!s || !s.sessionId) continue;
      resumeSession({
        agent: s.agent,
        sessionId: s.sessionId,
        cwd: s.cwd || path,
        title: agentLabel(s.agent)
      });
    }
    return call('workspaceWake', { path: path }).then(function (res) {
      return res ? refreshStatus() : null;
    });
  }

  function normPath(path) {
    var text = String(path || '');
    if (PLATFORM === 'windows') {
      text = text.replace(/\//g, '\\');
      if (/^(?:\\\\\?\\)?[a-z]:\\+$/i.test(text)) return text.replace(/\\+$/, '\\');
      return text.replace(/\\+$/, '');
    }
    return text.replace(/\/+$/, '') || (text ? '/' : '');
  }

  // Comparison only: keep the host spelling (including verbatim Windows
  // paths) for RPCs. A backslash is an ordinary filename byte on Unix.
  function pathKey(path) {
    var text = normPath(path);
    return PLATFORM === 'windows' ? text.toLowerCase().replace(/^\\\\\?\\unc\\/, '\\\\')
      .replace(/^\\\\\?\\/, '').replace(/\\/g, '/') : text;
  }

  function pathMatches(cwd, path) {
    var a = pathKey(cwd);
    var b = pathKey(path);
    if (!a || !b) return false;
    return a === b || a.indexOf(b.endsWith('/') ? b : b + '/') === 0;
  }

  /* A live terminal belongs to the most specific project that contains its
     cwd. Without this, a terminal in a nested project also shows up under
     the parent folder. */
  function projectForPath(path, preferred) {
    var cwd = normPath(path);
    var best = null;
    var bestLen = -1;
    var bestRank = -1;
    for (var i = 0; i < savedProjects.length; i++) {
      var p = savedProjects[i];
      if (!p || !p.path) continue;
      /* A linked worktree usually sits beside the main folder, so match its
         own path too and credit the project that owns it. */
      var trees = Array.isArray(p.worktrees) ? p.worktrees : [];
      for (var r = -1; r < trees.length; r++) {
        var tree = r < 0 ? null : trees[r];
        var root = tree ? tree.path : p.path;
        if (!pathMatches(cwd, root)) continue;
        var len = pathKey(root).length;
        var owner = normPath(p.path);
        var rank = owner === preferred ? 3 : !tree ? 2 : tree.attached ? 1 : 0;
        if (len > bestLen || (len === bestLen && rank > bestRank)) {
          bestLen = len;
          bestRank = rank;
          best = owner;
        }
      }
    }
    return best || cwd;
  }

  /* Two-letter mark per project, tinted by a hue derived from its name, like
     the avatars in Orca's workspace list. */
  function projectInitials(name) {
    var words = String(name || '?').split(/[^A-Za-z0-9]+/).filter(Boolean);
    if (!words.length) return '?';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
  }

  function projectHue(name) {
    var text = String(name || '');
    var hash = 0;
    for (var i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
    return Math.abs(hash) % 360;
  }

  /* The checkout (main folder or linked worktree) that holds a path. */
  function worktreeFor(trees, path) {
    var best = null;
    for (var i = 0; i < trees.length; i++) {
      if (!trees[i] || !pathMatches(path, trees[i].path)) continue;
      if (!best || pathKey(trees[i].path).length > pathKey(best.path).length) best = trees[i];
    }
    return best;
  }

  function openWorktree(p, tree, name) {
    if (!tree || !tree.path) return null;
    var scope = normScope(p.path);
    var scopeChanged = scope !== activeScope;
    activeScope = scope;
    if (scopeChanged) fxScopeSoon();
    for (var i = 0; i < tabs.length; i++) {
      var tab = tabs[i];
      if (tab.kind !== 'terminal' || tab.closed || tab.exited || tab.readOnly || tab.scope !== scope ||
          pathKey(tab.cwd || appRoot) !== pathKey(tree.path)) continue;
      activate(tab);
      if (scopeChanged) renderProjects(savedProjects);
      return scopeHistoryToProject();
    }
    lastLaunchCwd = tree.path;
    createTerminal({ title: name + ' \u00b7 ' + (tree.branch || baseName(tree.path)), cwd: tree.path, scope: scope });
    if (scopeChanged) renderProjects(savedProjects);
    return scopeHistoryToProject();
  }

  function liveTabsAt(path) {
    var owner = normPath(path);
    var out = [];
    for (var i = 0; i < tabs.length; i++) {
      var t = tabs[i];
      if (t.kind !== 'terminal' || !t.spawned || t.exited || t.closed) continue;
      if (t.scope !== owner) continue;
      out.push(t);
    }
    return out;
  }

  /* A pane is working while output flows, needs approval when the CLI asks a
     yes/no question, failed on a non-zero exit, and done once a turn goes
     quiet. A project row shows the most urgent state of its panes. */
  var STATUS_RANK = { idle: 0, queued: 1, done: 2, working: 3, stalled: 4, failed: 5, quota: 5, approval: 6 };

  function statusRank(status) {
    return STATUS_RANK[status] || 0;
  }

  function statusLabel(status, count) {
    if (status === 'working' || status === 'idle') {
      var label = translateUi(status === 'working' ? 'working' : 'running');
      return count > 1 ? count + ' ' + label : label;
    }
    return translateUi(status === 'approval' ? 'needs approval' : status);
  }

  function aggregateStatus(list) {
    var best = 'idle';
    for (var i = 0; i < (list ? list.length : 0); i++) {
      if (statusRank(list[i].status) > statusRank(best)) best = list[i].status;
    }
    return best;
  }

  function paintStatus(node, status, label, unread) {
    if (!node) return;
    node.className = 'work-dot is-' + (status || 'idle') +
      (node.dataset && node.dataset.kind === 'project' ? ' is-proj' : '') +
      (unread ? ' has-unread' : '');
    if (unread) label = (label || '') + ' \u00b7 unread';
    /* The spinner uses an inline rotation. Clear it as soon as the pane is no
       longer working, or a finished checkmark keeps that stale angle. */
    if (status !== 'working') node.style.transform = '';
    node.setAttribute('role', 'status');
    node.setAttribute('aria-label', label || 'status');
    node.title = label || '';
  }

  function workingGlyph(label, status) {
    var node = el('span', null);
    paintStatus(node, status || 'idle', label);
    return node;
  }

  function aggregateLabel(list) {
    return statusLabel(aggregateStatus(list), (list || []).length);
  }

  /* A pane still counts for the project mark after it exits, so a crash stays
     visible until the tab is closed. */
  function statusTabsAt(path) {
    var owner = normPath(path);
    var out = [];
    for (var i = 0; i < tabs.length; i++) {
      var tab = tabs[i];
      if (tab.kind !== 'terminal' || tab.closed) continue;
      if (!tab.spawned && !(tab.exited && tab.status === 'failed')) continue;
      if (tab.scope !== owner) continue;
      out.push(tab);
    }
    return out;
  }

  var STATUS_APPROVAL = /(waiting for approval|requires approval|approval needed|do you want to (proceed|run|allow|continue|trust)|would you like to (proceed|run|allow)|run (this|the) command|allow (this|the) (command|tool|action|edit)|permission to (run|use|edit|write)|press enter to confirm|\(y\/n\)|\[y\/n\]|\[y\/n\/a\]|(?:❯|›|>)\s*1\.\s*yes)/i;

  function looksLikeApproval(text) {
    if (STATUS_APPROVAL.test(text)) return true;
    return /\b1[.)]\s*(yes|allow|approve|proceed)/i.test(text) &&
      /\b2[.)]\s*(no|deny|cancel)/i.test(text);
  }

  function stripAnsi(text) {
    return String(text || '')
      .replace(/\x1b\][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)/g, '')
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, ' ')
      .replace(/\r/g, '\n');
  }

  /* ---------- attention: unread marks and desktop notifications ----------
     Orca's rules. A turn that ends (done, needs you, failed) on a pane the
     user is not looking at gets an unread mark; looking at it (its tab shown
     in a focused window) clears it. A desktop notification goes out 250 ms
     later if the state still holds, unless the window is focused on that
     project, and at most once per 5 s per project. Plain shells never ping. */
  var NOTIFY_GRACE_MS = 250;
  var NOTIFY_COOLDOWN_MS = 5000;
  var lastNotifyAt = Object.create(null);

  function windowFocused() {
    if (document.hidden) return false;
    return typeof document.hasFocus !== 'function' || document.hasFocus();
  }

  function paneOnScreen(tab) {
    if (!tab || !activeTab) return false;
    return tab === activeTab || !!(tab.group && activeTab.group === tab.group);
  }

  function noteAttention(tab, old) {
    var now = tab.status;
    if ((!tab.agent && !tab.titleDriven) || tab.readOnly) return;
    var ended = (now === 'done' && old === 'working') ||
      (now === 'approval' && old !== 'approval') ||
      ((now === 'failed' || now === 'quota') && old === 'working');
    if (!ended) return;
    if (paneOnScreen(tab) && windowFocused()) return;
    tab.unread = true;
    scheduleAttentionNotify(tab, now);
  }

  function scheduleAttentionNotify(tab, state) {
    setTimeout(function () {
      if (tab.closed || !tab.unread || tab.status !== state || notifyMode() === 'off') return;
      var focused = windowFocused();
      if (!(focused && paneOnScreen(tab))) playNotificationSound();
      if (focused && (tab.scope || '') === (activeScope || '')) return;
      var scopeKey = tab.scope || '';
      var at = Date.now();
      if (lastNotifyAt[scopeKey] && at - lastNotifyAt[scopeKey] < NOTIFY_COOLDOWN_MS) return;
      lastNotifyAt[scopeKey] = at;
      var verb = translateUi(state === 'approval' ? 'needs input'
        : state === 'done' ? 'finished' : state === 'quota' ? 'quota exhausted' : 'failed');
      var who = tab.agent ? agentLabel(tab.agent)
        : /claude/i.test(tab.rawTitle || '') ? 'Claude Code' : 'Agent';
      var place = baseName(tab.scope || tab.cwd || appRoot) || 'Omnix';
      if (tab.cwd && tab.scope && normPath(tab.cwd) !== normPath(tab.scope)) {
        place += ' / ' + baseName(tab.cwd);
      }
      var label = String(tab.handoff || tab.title || '').replace(/\s*\(exited\)$/, '');
      call('notifyDesktop', {
        title: place + ' - ' + who + ' ' + verb,
        body: label && label !== who ? label : who + ' ' + verb + '.',
        paneKey: tab.paneKey || ''
      }, { quiet: true });
    }, NOTIFY_GRACE_MS);
  }

  /* What is on screen in a focused window counts as read. */
  function readOnScreen() {
    if (!activeTab || !windowFocused()) return;
    var panes = activeTab.group ? activeTab.group.panes : [activeTab];
    var changed = false;
    for (var i = 0; i < panes.length; i++) {
      if (panes[i] && panes[i].unread) {
        panes[i].unread = false;
        paintTabStatus(panes[i]);
        changed = true;
      }
    }
    if (changed) refreshBusyDots();
  }

  function setTabStatus(tab, status, fromHost) {
    if (!tab || tab.kind !== 'terminal' || tab.closed) return;
    if (!status) status = 'idle';
    if (tab.status === status) return;
    var old = tab.status || '';
    tab.status = status;
    noteAttention(tab, old);
    paintTabStatus(tab);
    refreshBusyDots();
    if (!fromHost) publishPane(tab);
    if (isWorkerTab(tab)) renderWorkers();
  }

  /* The CLI's source of truth is the host registry, not the DOM. One call per
     transition; no timers and no polling. */
  function publishPane(tab) {
    if (!tab || !tab.spawned || tab.closed || tab.readOnly || tab.status === 'queued') return;
    call('paneState', {
      paneKey: tab.paneKey,
      status: tab.status || 'idle',
      title: tab.title || '',
      orchestrator: !!tab.orchestrator
    }, { quiet: true });
  }

  function paintTabStatus(tab) {
    var row = stripRows.get(tab.group || tab);
    if (!row || !row.mark) return;
    /* A split has one mark: the loudest state of any pane wins. */
    var block = tab.group && tab.group.panes;
    var status = block ? aggregateStatus(block) : (tab.status || 'idle');
    var unread = block ? anyUnread(block) : !!tab.unread;
    var label = statusLabel(status, 1);
    var bell = unread && status !== 'working' && status !== 'approval';
    row.classList.toggle('is-unread', unread);
    row.mark.className = 'tab-status is-' + (bell ? 'unread' : status);
    if (status !== 'working') row.mark.style.transform = '';
    if (bell) label += ' \u00b7 unread';
    if (row.mark.title !== label) {
      row.mark.setAttribute('aria-label', label);
      row.mark.title = label;
    }
  }

  function trackBusy(node, tabsAt, kind) {
    if (kind && node.dataset) node.dataset.kind = kind;
    busyMarks.push({ node: node, tabsAt: tabsAt });
    var list = tabsAt() || [];
    paintStatus(node, aggregateStatus(list), aggregateLabel(list), anyUnread(list));
    return node;
  }

  function anyUnread(list) {
    for (var i = 0; i < (list ? list.length : 0); i++) {
      if (list[i] && list[i].unread) return true;
    }
    return false;
  }

  var busyMarks = [];

  function refreshBusyDots() {
    for (var i = 0; i < busyMarks.length; i++) {
      var mark = busyMarks[i];
      var list = mark.tabsAt() || [];
      paintStatus(mark.node, aggregateStatus(list), aggregateLabel(list), anyUnread(list));
    }
  }

  function isOpenCode(agent) {
    return /^opencode2?(?::|$)/.test(agent || '');
  }

  /* Read the parsed composer footer. An idle OpenCode repaint can carry
     scrollback, color changes, or just a fragment of the status line. */
  function sampleOpenCodeStatus(tab) {
    if (tab.openCodeTimer || tab.hooked || tab.readOnly) return;
    tab.openCodeTimer = setTimeout(function () {
      tab.openCodeTimer = 0;
      if (tab.closed || tab.exited || tab.hooked ||
          (tab.oscState && tab.oscState !== 'working')) return;
      var buf = tab.term.buffer && tab.term.buffer.active;
      if (!buf) return;
      var end = buf.baseY + tab.term.rows - 1;
      for (var i = end; i >= Math.max(buf.baseY, end - 2); i--) {
        var line = buf.getLine(i);
        if (!line) continue;
        var footer = line.translateToString(true);
        if (/\ballow once\b.*\breject\b/i.test(footer)) {
          setTabStatus(tab, 'approval');
          return;
        }
        if (!/\bctrl\+p\s+commands\b/i.test(footer)) continue;
        var busy = /\besc\s+interrupt\b/i.test(footer);
        var wasBusy = tab.openCodeState === 'working';
        tab.openCodeState = busy ? 'working' : 'idle';
        if (tab.status === 'quota') return;
        clearTimeout(tab.settleTimer);
        tab.settleTimer = 0;
        if (busy) setTabStatus(tab, 'working');
        else if (tab.status !== 'done') {
          setTabStatus(tab, wasBusy ? 'done' : 'idle');
        }
        return;
      }
    }, 150);
  }

  function noteInput(tab) {
    if (!tab || tab.kind !== 'terminal' || tab.hooked) return;
    tab.tailText = '';
    if ((tab.titleDriven || tab.openCodeState) && !tab.oscState && tab.status !== 'quota') return;
    if (!tab.agent) return;
    tab.turnSeen = true;
    tab.oscState = '';
    if (tab.settleTimer) {
      clearTimeout(tab.settleTimer);
      tab.settleTimer = 0;
    }
    setTabStatus(tab, 'working');
  }

  function noteOutput(tab, bytes) {
    /* Each PTY has its own UTF-8 stream. Hooked panes don't need heuristics. */
    if (tab.readOnly || tab.hooked || tab.openCodeState || (!tab.agent && !tab.titleDriven) ||
        (tab.oscState && tab.oscState !== 'working')) return;
    var text = '';
    if (typeof window.TextDecoder === 'function') {
      if (!tab.ptyDecoder) tab.ptyDecoder = new window.TextDecoder();
      text = stripAnsi(tab.ptyDecoder.decode(bytes, { stream: true }));
      if (!text) return;
      tab.tailText = (tab.tailText + text).slice(-4000);
    }
    if (tab.titleDriven) {
      if (text && tab.status !== 'approval' && looksLikeApproval(tab.tailText)) {
        setTabStatus(tab, 'approval');
      }
      return;
    }
    /* The echo of a keystroke is not the agent working. */
    if (tab.lastKeyAt && Date.now() - tab.lastKeyAt < 400 && tab.status !== 'working') return;
    if (text) {
      if (looksLikeApproval(tab.tailText)) {
        if (tab.settleTimer) {
          clearTimeout(tab.settleTimer);
          tab.settleTimer = 0;
        }
        setTabStatus(tab, 'approval');
        return;
      }
      if (!isOpenCode(tab.agent) && tab.status !== 'approval') setTabStatus(tab, 'working');
    }
    if (tab.status !== 'working') return;
    clearTimeout(tab.settleTimer);
    tab.settleTimer = setTimeout(function () {
      tab.settleTimer = 0;
      if (tab.closed || tab.exited || tab.hooked || tab.openCodeState) return;
      if (tab.status === 'working') setTabStatus(tab, 'done');
    }, 5000);
  }

  var projExpanded = storedMap('omnix.projExpanded');
  var savedSessionsExpanded = new Set();

  function saveProjExpanded() {
    storeSet('omnix.projExpanded', JSON.stringify(projExpanded));
  }
  var wsCollapsed = storeGet('omnix.workspaceCollapsed') === '1';

  /* Accept both the host's snake_case records and the normalized sidebar rows. */
  function trackedSession(s) {
    if (!s) return null;
    return {
      agent: s.agent || '',
      sessionId: s.sessionId || s.session_id || '',
      cwd: s.cwd || '',
      saved_at: s.saved_at || s.savedAt || 0,
      title: s.title || ''
    };
  }

  function sessionIdentity(s) {
    if (!s || !s.agent || !s.sessionId) return '';
    var agent = s.agent.replace(/^opencode2(?=:|$)/, 'opencode');
    return agent + '\0' + s.sessionId + '\0' + pathKey(s.cwd || appRoot);
  }

  function rememberTrackedSession(raw) {
    var session = trackedSession(raw);
    if (!session || !sessionIdentity(session)) return;
    if (!lastStatus) lastStatus = {};
    if (!lastStatus.workspaces) lastStatus.workspaces = [];
    var workspaces = lastStatus.workspaces;
    var ws = workspaces.find(function (w) { return pathKey(w.path) === pathKey(session.cwd); });
    if (!ws) {
      ws = { path: session.cwd, sessions: [] };
      workspaces.push(ws);
    }
    var identity = sessionIdentity(session);
    ws.sessions = (ws.sessions || []).filter(function (s) {
      return sessionIdentity(trackedSession(s)) !== identity;
    });
    ws.sessions.push(session);
  }

  function savedByProject(tracked) {
    var projects = new Map();
    Object.values(tracked).forEach(function (ws) {
      ws.sessions.forEach(function (session) {
        var owner = projectForPath(session.cwd || ws.path);
        if (!owner) return;
        if (!projects.has(owner)) projects.set(owner, new Map());
        var sessions = projects.get(owner);
        var key = sessionIdentity(session);
        var previous = sessions.get(key);
        if (!previous || session.saved_at > previous.saved_at) sessions.set(key, session);
      });
    });
    return projects;
  }

  function renderSavedSessions(project, sessions) {
    var group = el('div', 'saved-sessions');
    var toggle = el('button', 'saved-sessions-toggle');
    toggle.type = 'button';
    var chevron = el('span', 'proj-chev', '\u25b8');
    chevron.setAttribute('aria-hidden', 'true');
    toggle.appendChild(chevron);
    toggle.appendChild(el('span', null, translateUi('Saved sessions')));
    toggle.appendChild(el('span', 'proj-time', String(sessions.length)));
    var list = el('div', 'saved-sessions-list');
    function paint() {
      var expanded = savedSessionsExpanded.has(project);
      toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      list.hidden = !expanded;
      if (expanded && !list.firstChild && !list.children.length) {
        sessions.sort(function (a, b) { return b.saved_at - a.saved_at; });
        sessions.forEach(function (s) { list.appendChild(agentLine(null, s)); });
      }
    }
    toggle.addEventListener('click', function () {
      if (!savedSessionsExpanded.delete(project)) savedSessionsExpanded.add(project);
      paint();
    });
    paint();
    group.appendChild(toggle);
    group.appendChild(list);
    return group;
  }

  function trackedByPath() {
    var map = Object.create(null);
    var list = lastStatus && Array.isArray(lastStatus.workspaces) ? lastStatus.workspaces : [];
    for (var i = 0; i < list.length; i++) {
      var ws = list[i];
      if (!ws || !ws.path) continue;
      map[pathKey(ws.path)] = {
        path: ws.path,
        branch: ws.branch || null,
        sleeping: !!ws.sleeping,
        sessions: (Array.isArray(ws.sessions) ? ws.sessions : []).map(trackedSession)
          .filter(function (x) { return x && x.agent && x.sessionId; }).map(function (x) {
            if (!x.cwd) x.cwd = ws.path;
            return x;
          })
      };
    }
    return map;
  }

  function applyWorkspaceTitle() {
    var title = $('side-workspace');
    var root = (lastStatus && lastStatus.root) || appRoot || '';
    var saved = root ? storeGet('omnix.workspaceTitle:' + normPath(root)) : '';
    if (title && !title.isEditing) title.textContent = saved || baseName(root) || 'Workspace';
    if (title && root) title.title = root;

    var body = $('workspace-group-body');
    if (body) body.hidden = !!wsCollapsed;
    var btn = $('workspace-collapse');
    if (btn) {
      btn.setAttribute('aria-expanded', wsCollapsed ? 'false' : 'true');
      btn.title = wsCollapsed ? 'Expand workspace' : 'Collapse workspace';
      btn.setAttribute('aria-label', btn.title);
    }
  }

  function toggleWorkspace() {
    wsCollapsed = !wsCollapsed;
    storeSet('omnix.workspaceCollapsed', wsCollapsed ? '1' : '0');
    applyWorkspaceTitle();
  }

  function saveWorkspaceTitle() {
    var title = $('side-workspace');
    var root = (lastStatus && lastStatus.root) || appRoot || '';
    if (!title || !root) return;
    title.isEditing = false;
    var name = String(title.textContent || '').replace(/\s+/g, ' ').trim();
    if (!name) name = baseName(root) || 'Workspace';
    title.textContent = name;
    storeSet('omnix.workspaceTitle:' + normPath(root), name);
  }

  function renderProjects(list) {
    savedProjects = Array.isArray(list) ? list : [];
    var box = $('workspace-list');
    if (!box) return;
    var rows = savedProjects.slice();
    busyMarks = [];
    for (var t = 0; t < tabs.length; t++) {
      tabs[t].sideTitle = tabs[t].sideClose = null;
    }
    if (!rows.length) {
      box.textContent = '';
      box.appendChild(el('div', 'side-empty', translateUi('No projects yet. Add the folders you work in.')));
      return;
    }
    box.textContent = '';
    var liveSessions = new Set(tabs.filter(function (t) {
      return t.kind === 'terminal' && !t.closed && !t.exited && !t.readOnly;
    }).map(sessionIdentity));
    var tracked = trackedByPath();
    var archives = savedByProject(tracked);
    var runs = headlessByProject();

    /* Most recently used first, using the indexed timestamp when the path has
       history and the stored value otherwise. */
    rows.sort(function (a, b) {
      var sa = projectStats[pathKey((a || {}).path)] || {};
      var sb = projectStats[pathKey((b || {}).path)] || {};
      return Number(sb.updatedAt || (b || {}).updatedAt || 0) -
        Number(sa.updatedAt || (a || {}).updatedAt || 0);
    });

    if (projFilter) {
      rows = rows.filter(function (p) {
        var name = String((p && p.name) || '').toLowerCase();
        var path = String((p && p.path) || '').toLowerCase();
        return name.indexOf(projFilter) >= 0 || path.indexOf(projFilter) >= 0;
      });
    }

    var shownRows = 0;
    for (var i = 0; i < rows.length; i++) {
      let p = rows[i] || {};
      if (!p.path) continue;
      shownRows++;
      var stat = projectStats[pathKey(p.path)] || {};
      var ws = tracked[pathKey(p.path)] || null;
      var name = disambiguatedName(p.name || stat.name || baseName(p.path), p.path, savedProjects);
      let key = normPath(p.path);
      let trees = Array.isArray(p.worktrees) ? p.worktrees : [];
      var live = liveTabsAt(p.path);
      var marks = statusTabsAt(p.path);
      var headless = runs.get(key) || [];
      var archive = archives.get(key);
      var saved = archive ? Array.from(archive.values()).filter(function (s) {
        return !liveSessions.has(sessionIdentity(s));
      }) : [];
      let hasKids = live.length > 0 || saved.length > 0 || headless.length > 0 || trees.length > 0;
      /* Open by default while an agent runs there; the user's choice wins. */
      let expanded = Object.prototype.hasOwnProperty.call(projExpanded, key)
        ? !!projExpanded[key]
        : (live.length > 0 || headless.length > 0);
      var busyHeadless = headless.some(function (row) {
        return /^(working|stalled|approval|queued)$/.test(headlessStatus(row));
      });
      var wrap = el('div', 'proj' + ((live.length || busyHeadless) ? ' is-working' : '') +
        (key === activeScope ? ' is-active' : ''));
      var row = el('div', 'proj-row');
      row.tabIndex = 0;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      /* No native title here: WebKitGTK shows it in a separate X window that
         covers the row and swallows clicks meant for the team/remove buttons. */
      row.setAttribute('aria-label', name + ' — ' + p.path);

      var chev = el('span', 'proj-chev', '\u25b8');
      chev.setAttribute('aria-hidden', 'true');
      chev.classList.add('is-empty');
      if (hasKids) {
        chev.classList.remove('is-empty');
        chev.setAttribute('role', 'button');
        chev.title = expanded ? 'Hide sessions' : 'Show sessions';
        chev.addEventListener('click', guard(function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          projExpanded[key] = !expanded;
          saveProjExpanded();
          renderProjects(savedProjects);
        }));
      }
      row.appendChild(chev);
      var avatar = el('span', 'proj-avatar', projectInitials(name));
      avatar.setAttribute('aria-hidden', 'true');
      avatar.style.setProperty('--hue', String(projectHue(name)));
      row.appendChild(avatar);

      var body = el('div', 'proj-body');
      var top = el('div', 'proj-top');
      top.appendChild(el('span', 'ws-name', name));
      if (marks.length) {
        top.appendChild(trackBusy(
          workingGlyph(aggregateLabel(marks), aggregateStatus(marks)),
          function () { return statusTabsAt(p.path); },
          'project'
        ));
      }
      if (ws && ws.sleeping) top.appendChild(el('span', 'ws-state sleeping', 'Sleeping'));
      body.appendChild(top);
      row.appendChild(body);

      var teamBtn = el('button', 'icon-btn proj-team');
      teamBtn.type = 'button';
      teamBtn.setAttribute('aria-label', 'Team settings for ' + name);
      teamBtn.innerHTML = ICONS.team;
      row.appendChild(teamBtn);

      var remove = el('button', 'icon-btn proj-remove');
      remove.type = 'button';
      remove.title = 'Remove from Sidebar';
      remove.setAttribute('aria-label', 'Remove ' + name + ' from the sidebar');
      remove.textContent = '\u00d7';
      row.appendChild(remove);

      remove.addEventListener('click', guard(function (ev) {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        removeProject(p);
      }));
      teamBtn.addEventListener('click', guard(function (ev) {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        openTeam(p.path);
      }));
      row.addEventListener('click', guard(function () { openProject(p); }));
      row.addEventListener('keydown', guard(function (ev) {
        if (ev.target && ev.target !== ev.currentTarget) return;
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          openProject(p);
        } else if (ev.key === 'ArrowRight' && hasKids && !expanded) {
          ev.preventDefault();
          projExpanded[key] = true;
          saveProjExpanded();
          renderProjects(savedProjects);
        } else if (ev.key === 'ArrowLeft' && expanded) {
          ev.preventDefault();
          projExpanded[key] = false;
          saveProjExpanded();
          renderProjects(savedProjects);
        }
      }));
      wrap.appendChild(row);

      if (hasKids) {
        var kids = el('div', 'proj-kids');
        kids.hidden = !expanded;
        /* Orca layout: each checkout is a row (branch, primary mark), and the
           agents running in it hang underneath. A plain folder has no
           checkouts, so its agents list directly. */
        var buckets = trees.map(function (tree) { return { tree: tree, rows: [], live: 0 }; });
        var loose = [];
        /* `alive` lights the checkout's dot; a session saved for resume is
           listed under it but does not count as a running agent. */
        var place = function (cwd, node, alive) {
          var tree = worktreeFor(trees, cwd);
          for (var b = 0; b < buckets.length; b++) {
            if (buckets[b].tree === tree) {
              buckets[b].rows.push(node);
              if (alive) buckets[b].live++;
              return;
            }
          }
          loose.push(node);
        };
        for (var s = 0; s < live.length; s++) {
          place(live[s].cwd || p.path, agentLine(live[s], null), true);
        }
        for (var h = 0; h < headless.length; h++) {
          var hs = headlessStatus(headless[h]);
          place(headless[h].cwd || p.path, headlessRow(headless[h]),
            hs === 'working' || hs === 'stalled' || hs === 'approval' || hs === 'queued');
        }
        for (var t = 0; t < buckets.length; t++) {
          kids.appendChild(worktreeRow(p, name, buckets[t].tree, buckets[t].live));
          if (buckets[t].rows.length) {
            var agents = el('div', 'wt-agents');
            for (var a = 0; a < buckets[t].rows.length; a++) agents.appendChild(buckets[t].rows[a]);
            kids.appendChild(agents);
          }
        }
        if (!trees.length && ws && ws.branch) kids.appendChild(el('div', 'proj-branch', ws.branch));
        for (var n = 0; n < loose.length; n++) kids.appendChild(loose[n]);
        if (saved.length) kids.appendChild(renderSavedSessions(key, saved));
        wrap.appendChild(kids);
      }

      box.appendChild(wrap);
    }
    if (projFilter && !shownRows) {
      box.appendChild(el('p', 'side-empty', 'No projects match.'));
    }
  }

  function agentLine(tab, session) {
    var line = el('button', 'sess-row');
    line.type = 'button';
    if (tab) {
      line.title = translateUi('Running in this window');
      line.appendChild(trackBusy(
        workingGlyph(statusLabel(tab.status, 1), tab.status),
        function () { return [tab]; }
      ));
      line.appendChild(iconNode(tab.agent || 'terminal'));
      tab.sideTitle = el('span', 'inv-title', tabLabel(tab));
      line.appendChild(tab.sideTitle);
      line.addEventListener('click', guard(function () { activate(tab); }));
    } else {
      line.title = translateUi('Resume saved session') + ': ' + session.sessionId;
      line.classList.add('is-saved');
      line.appendChild(iconNode(session.agent));
      line.appendChild(el('span', 'inv-title',
        session.title || agentLabel(session.agent) + ' ' + shortId(session.sessionId)));
      line.appendChild(el('span', 'proj-time', relTime(session.saved_at)));
      line.addEventListener('click', guard(function () { resumeSession(session); }));
    }
    var wrap = el('div', 'sidebar-session');
    wrap.appendChild(line);
    var label = tab ? 'Close pane' : 'Remove saved session';
    var action = el('button', 'icon-btn sidebar-session-action', '\u00d7');
    action.type = 'button';
    action.title = label;
    action.setAttribute('aria-label', label + ': ' + (tab ? tabLabel(tab) : session.sessionId));
    action.addEventListener('click', guard(function () {
      if (tab) return closeTabAsk(tab);
      return askConfirm(label + '?', 'Remove this saved session from the sidebar? Its transcript and indexed history stay on disk.', 'Remove').then(function (ok) {
        if (ok) return call('forgetSavedSession', {agent: session.agent, sessionId: session.sessionId, cwd: session.cwd}).then(function (res) { if (res) return refreshStatus(); });
      });
    }));
    wrap.appendChild(action);
    if (tab) tab.sideClose = action;
    return wrap;
  }

  function worktreeRow(p, name, tree, agentCount) {
    var row = el('button', 'wt-row' + (agentCount ? ' has-agents' : ''));
    row.type = 'button';
    row.setAttribute('aria-label', 'Open a terminal in ' + (tree.branch || baseName(tree.path)) +
      (tree.primary ? ' (primary checkout)' : '') + ' — ' + tree.path);
    row.appendChild(el('span', 'wt-dot'));
    var branch = tree.branch || baseName(tree.path);
    var compact = branch.replace(/(^|\/)team-\d{13}-(\d+)-/, '$1#$2 · ');
    row.appendChild(el('span', 'wt-branch', compact));
    if (compact !== branch) row.title = branch;
    if (tree.primary) {
      row.appendChild(el('span', 'wt-tag', 'primary'));
    } else if (compact === branch && baseName(tree.path) !== tree.branch) {
      row.appendChild(el('span', 'wt-folder', baseName(tree.path)));
    }
    row.addEventListener('click', guard(function () { return openWorktree(p, tree, name); }));
    if (tree.attached) {
      row.appendChild(el('span', 'wt-tag', translateUi('attached')));
      var line = el('div', 'wt-attached');
      line.appendChild(row);
      var detach = el('button', 'icon-btn wt-detach', '\u00d7');
      detach.type = 'button';
      detach.title = translateUi('Detach checkout (keep files on disk)');
      detach.setAttribute('aria-label', detach.title + ': ' + tree.path);
      detach.addEventListener('click', guard(function () { return changeAttachment(p, tree); }));
      line.appendChild(detach);
      return line;
    }
    return row;
  }

  /* Live pty state drives the animated marks; a rebuild is cheap and preserves
     the expanded-project map. */
  function updateWorkingMarks() {
    if (savedProjects.length) renderProjects(savedProjects);
  }

  /* ---------- indexed history panel ---------- */

  /* Default to the whole index so the header count matches the status bar.
     The old key stored `workspace` by default, which hid ~46 sessions. */
  function storedScope() {
    var scope = storeGet('omnix.histScope2');
    return scope === 'workspace' || scope === 'project' ? scope : 'all';
  }

  function storedMap(key) {
    var raw = storeGet(key);
    if (!raw) return {};
    try {
      var value = JSON.parse(raw);
      return value && typeof value === 'object' ? value : {};
    } catch (err) {
      return {};
    }
  }

  var hist = {
    scope: storedScope(),
    project: '',
    agent: '',
    query: '',
    sort: storeGet('omnix.histSort') === 'asc' ? 'asc' : 'desc',
    collapsed: storedMap('omnix.histGroups'),
    groupKeys: [],
    scan: null,
    scannedAt: 0,
    sessions: [],
    total: null,
    offset: 0,
    lastSession: null,
    scanError: null,
    listError: null
  };

  var historyTimer = null;
  var historyScanPending = null;
  var historyListPending = null;
  var historyListKey = '';
  var historyFilterKey = '';
  var historyListSeq = 0;

  function historyCount() {
    if (hist.total !== null && hist.total !== undefined) return Number(hist.total) || 0;
    return hist.sessions.length;
  }

  function renderHistory() {
    var count = $('history-count');
    if (count) {
      var n = historyCount();
      count.textContent = hist.total === null && historyListPending ? '\u2014' :
        fmtNum(n) + ' session' + (n === 1 ? '' : 's');
    }

    renderScopeChips();
    renderAgentChips();
    renderHistoryMeta();
    renderSortButton();
    renderHistoryList();
  }

  function renderSortButton() {
    var btn = $('history-sort');
    if (!btn) return;
    btn.dataset.order = hist.sort;
    btn.title = hist.sort === 'asc'
      ? 'Sorted oldest first. Click for newest first.'
      : 'Sorted newest first. Click for oldest first.';
  }

  function renderScopeChips() {
    var box = $('history-scope');
    if (!box) return;
    var chips = box.children || [];
    for (var i = 0; i < chips.length; i++) {
      var scope = chips[i].dataset ? chips[i].dataset.scope : null;
      if (!scope) continue;
      chips[i].setAttribute('aria-pressed', scope === hist.scope ? 'true' : 'false');
    }
  }

  var agentListSig = '';

  function agentSignature() {
    var agents = hist.scan && Array.isArray(hist.scan.agents) ? hist.scan.agents : [];
    var parts = [];
    for (var i = 0; i < agents.length; i++) {
      parts.push(String(agents[i].agent || '') + ':' + Number(agents[i].sessions || 0));
    }
    return parts.join(',');
  }

  function renderAgentChips() {
    var box = $('history-agents');
    if (!box) return;

    var sig = agentSignature();
    if (sig !== agentListSig) {
      agentListSig = sig;
      box.textContent = '';

      var all = el('button', 'chip', 'All Agents');
      all.type = 'button';
      all.dataset.agent = '';
      all.addEventListener('click', guard(function () {
        if (hist.agent === '') return;
        hist.agent = '';
        return loadSessions();
      }));
      box.appendChild(all);

      var agents = hist.scan && Array.isArray(hist.scan.agents) ? hist.scan.agents : [];
      for (var i = 0; i < agents.length; i++) {
        (function (entry) {
          var name = entry && entry.agent ? String(entry.agent) : '';
          if (!name) return;
          var chip = el('button', 'chip', name + ' ' + fmtNum(entry.sessions || 0));
          chip.type = 'button';
          chip.dataset.agent = name;
          chip.addEventListener('click', guard(function () {
            hist.agent = hist.agent === name ? '' : name;
            return loadSessions();
          }));
          box.appendChild(chip);
        })(agents[i]);
      }
    }

    /* pressed state updates in place so the focused chip is not rebuilt */
    var chips = box.children || [];
    for (var c = 0; c < chips.length; c++) {
      var value = chips[c].dataset ? String(chips[c].dataset.agent || '') : '';
      chips[c].setAttribute('aria-pressed', value === hist.agent ? 'true' : 'false');
    }
  }

  function renderHistoryMeta() {
    var node = $('history-meta');
    var time = $('history-time');
    if (!node) return;
    if (hist.scanError || hist.listError || historyScanPending || historyListPending || !hist.scan) {
      node.textContent = hist.listError ? 'History listing failed' : hist.scanError ? 'History scan failed' :
        historyScanPending ? 'Scanning history\u2026' : historyListPending ? 'Loading sessions\u2026' : 'History not scanned';
      node.title = hist.listError || hist.scanError || 'The index is saved locally. A rescan only reads transcripts that are new or changed.';
      if (time) time.textContent = '';
      return;
    }
    var updated = Number(hist.scan.files) || 0;
    var unchanged = Number(hist.scan.unchanged) || 0;
    var messages = fmtNum(hist.scan.messages || 0) + (unchanged ? ' new messages' : ' messages');
    node.textContent = 'History refreshed';
    node.title = 'Updated ' + fmtNum(updated) + ' files \u00b7 ' + messages +
      '. The index is saved locally; a rescan only reads transcripts that are new or changed.';
    if (time) time.textContent = relTime(hist.scannedAt) || 'just now';
  }

  function groupSessions(sessions) {
    var groups = [];
    var index = {};
    for (var i = 0; i < sessions.length; i++) {
      var s = sessions[i];
      var key = s && s.cwd ? normPath(s.cwd) : '';
      if (!Object.prototype.hasOwnProperty.call(index, key)) {
        index[key] = { key: key, name: key ? baseName(key) : 'No project', sessions: [] };
        groups.push(index[key]);
      }
      index[key].sessions.push(s);
    }

    var seen = {};
    for (var g = 0; g < groups.length; g++) {
      seen[groups[g].name] = (seen[groups[g].name] || 0) + 1;
    }
    if (groups.length > 1) {
      var items = groups.map(function (group) {
        return { path: group.key, name: group.name };
      });
      for (var h = 0; h < groups.length; h++) {
        if (seen[groups[h].name] < 2 || !groups[h].key) continue;
        groups[h].name = disambiguatedName(groups[h].name, groups[h].key, items);
      }
    }
    return groups;
  }

  function saveHistGroups() {
    storeSet('omnix.histGroups', JSON.stringify(hist.collapsed));
  }

  function toggleHistoryGroup(key) {
    if (key == null) return;
    if (hist.collapsed[key]) delete hist.collapsed[key];
    else hist.collapsed[key] = true;
    saveHistGroups();
    renderHistoryList();
  }

  function toggleAllHistoryGroups() {
    var keys = hist.groupKeys || [];
    if (!keys.length) return;
    var allClosed = true;
    for (var i = 0; i < keys.length; i++) {
      if (!hist.collapsed[keys[i]]) { allClosed = false; break; }
    }
    hist.collapsed = {};
    if (!allClosed) {
      for (var c = 0; c < keys.length; c++) hist.collapsed[keys[c]] = true;
    }
    saveHistGroups();
    renderHistoryList();
  }

  function syncHistoryCollapseAll(allClosed, hasGroups) {
    var btn = $('history-collapse-all');
    if (!btn) return;
    if (hasGroups && allClosed) btn.classList.add('all-closed');
    else btn.classList.remove('all-closed');
    btn.title = hasGroups && allClosed ? 'Expand All Groups' : 'Collapse All Groups';
    btn.setAttribute('aria-label', btn.title);
    btn.disabled = !hasGroups;
  }

  function renderHistoryList() {
    var list = $('history-list');
    if (!list) return;
    list.textContent = '';
    hist.groupKeys = [];

    if ((historyScanPending || historyListPending) && !hist.sessions.length && !hist.listError && !hist.scanError) {
      var loading = el('div', 'loading', historyScanPending ? 'Checking for new or changed sessions\u2026' : 'Loading sessions\u2026');
      loading.setAttribute('role', 'status');
      list.appendChild(loading);
      syncHistoryCollapseAll(false, false);
      return;
    }

    var failure = hist.listError || (!hist.sessions.length && hist.scanError);
    if (failure) {
      var err = el('div', 'error', failure);
      err.setAttribute('role', 'alert');
      list.appendChild(err);
      list.appendChild(el('div', 'empty', 'Press Rescan to try again.'));
      syncHistoryCollapseAll(false, false);
      return;
    }

    if (!hist.sessions.length) {
      if (hist.query) {
        /* The panel filter reads titles, ids, and folders only. Say so, and
           offer the transcript index instead of claiming nothing is indexed. */
        list.appendChild(el('div', 'empty',
          'No session title, ID or folder matches \u201c' + hist.query + '\u201d.'));
        // Full-text Search is a separate pane, not scoped by these chips.
        var deep = el('button', 'btn hist-deep-search', hist.scope !== 'all' || hist.agent
          ? 'Open global message search' : 'Search inside messages');
        deep.type = 'button';
        deep.addEventListener('click', guard(function () { return searchMessages(hist.query); }));
        list.appendChild(deep);
      } else {
        list.appendChild(el('div', 'empty', translateUi('No sessions indexed yet. Press Rescan.')));
      }
      syncHistoryCollapseAll(false, false);
      return;
    }

    var groups = groupSessions(hist.sessions);
    for (var g = 0; g < groups.length; g++) {
      (function (group) {
        hist.groupKeys.push(group.key);
        var closed = !!hist.collapsed[group.key];
        var section = el('section', 'hist-group');
        section.setAttribute('role', 'group');

        var head = el('button', 'hist-group-head');
        head.type = 'button';
        head.title = group.key || 'Sessions without a project folder';
        head.setAttribute('aria-expanded', closed ? 'false' : 'true');
        head.setAttribute('aria-label',
          (closed ? 'Expand ' : 'Collapse ') + group.name + ' sessions');
        var chev = el('span', 'hist-group-chev');
        chev.setAttribute('aria-hidden', 'true');
        chev.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>';
        head.appendChild(chev);
        head.appendChild(el('span', 'hist-group-name', group.name));
        head.appendChild(el('span', 'hist-group-count', fmtNum(group.sessions.length)));
        head.addEventListener('click', guard(function () { toggleHistoryGroup(group.key); }));
        section.appendChild(head);

        var rows = el('div', 'hist-sessions');
        rows.setAttribute('role', 'list');
        rows.hidden = closed;
        for (var i = 0; i < group.sessions.length; i++) {
          rows.appendChild(sessionCard(group.sessions[i]));
        }
        section.appendChild(rows);
        list.appendChild(section);
      })(groups[g]);
    }

    var total = historyCount();
    if (hist.offset || total > hist.sessions.length) {
      var pager = el('div', 'hist-more');
      function pageButton(label, offset, disabled) {
        var btn = el('button', 'btn', label);
        btn.type = 'button';
        btn.disabled = disabled;
        btn.addEventListener('click', guard(function () {
          return loadSessions(false, false, offset);
        }));
        pager.appendChild(btn);
      }
      pageButton('Previous', Math.max(0, hist.offset - HISTORY_LIMIT), !hist.offset);
      pager.appendChild(el('span', 'mono', ' ' + fmtNum(hist.offset + 1) + '\u2013' +
        fmtNum(hist.offset + hist.sessions.length) + ' of ' + fmtNum(total) + ' '));
      pageButton('Next', hist.offset + HISTORY_LIMIT, hist.offset + hist.sessions.length >= total);
      list.appendChild(pager);
    }

    var allClosed = true;
    for (var k = 0; k < hist.groupKeys.length; k++) {
      if (!hist.collapsed[hist.groupKeys[k]]) { allClosed = false; break; }
    }
    syncHistoryCollapseAll(allClosed, hist.groupKeys.length > 0);
  }

  /* history titles often start with <system-reminder> scaffolding, quotes, or
     markdown heading markers; the panel wants the sentence, not the markup */
  function cleanText(text) {
    return String(text == null ? '' : text)
      .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, ' ')
      .replace(/<[^>]{1,80}>/g, ' ')
      .replace(/^\s*["'\u201c\u201d`]+/, '')
      .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* Model ids are often provider/vendor/name; the card shows the readable
     name and keeps the full id in the tooltip. */
  function shortModel(model) {
    var text = String(model || '');
    var cut = text.lastIndexOf('/');
    return cut >= 0 && cut < text.length - 1 ? text.slice(cut + 1) : text;
  }

  var sessionMenuNode = null;
  var sessionMenuTrigger = null;

  function closeSessionMenu() {
    if (sessionMenuNode && sessionMenuNode.parentNode) {
      sessionMenuNode.parentNode.removeChild(sessionMenuNode);
    }
    if (sessionMenuTrigger && sessionMenuTrigger.setAttribute) {
      sessionMenuTrigger.setAttribute('aria-expanded', 'false');
    }
    sessionMenuNode = null;
    sessionMenuTrigger = null;
  }

  function copyText(text, label) {
    var value = String(text == null ? '' : text);
    if (!value) {
      toast('warn', 'Nothing to copy for ' + label + '.');
      return;
    }
    function fallback() {
      var area = document.createElement('textarea');
      area.value = value;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      document.body.removeChild(area);
      toast(ok ? 'ok' : 'error',
        ok ? label + ' copied' : 'Could not copy ' + label.toLowerCase());
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(value).then(function () {
        toast('ok', label + ' copied');
      }, fallback);
    } else {
      fallback();
    }
  }

  var confirmResolve = null;

  var confirmReturnFocus = null;

  function settleConfirm(value) {
    var modal = $('confirm-modal');
    if (modal) modal.hidden = true;
    var resolve = confirmResolve;
    confirmResolve = null;
    /* Give focus back to what had it (usually the terminal). */
    var back = confirmReturnFocus;
    confirmReturnFocus = null;
    if (back && typeof back.focus === 'function') {
      try { back.focus(); } catch (err) { /* gone */ }
    }
    if (resolve) resolve(value);
  }

  function askConfirm(title, text, okLabel) {
    var modal = $('confirm-modal');
    if (!modal) return Promise.resolve(false);
    if (confirmResolve) settleConfirm(false);
    confirmReturnFocus = document.activeElement || null;
    var titleNode = $('confirm-title');
    var textNode = $('confirm-text');
    var ok = $('confirm-ok');
    if (titleNode) titleNode.textContent = title || 'Confirm';
    if (textNode) textNode.textContent = text || '';
    if (ok) {
      ok.textContent = okLabel || 'Confirm';
      ok.classList.add('is-danger');
    }
    modal.hidden = false;
    if (ok && ok.focus) ok.focus();
    return new Promise(function (resolve) { confirmResolve = resolve; });
  }

  function resumeInWorktree(s) {
    if (!s || !s.agent || !s.sessionId) {
      toast('warn', 'This session has no agent ID to resume.');
      return Promise.resolve(null);
    }
    if (!s.cwd) {
      toast('warn', 'This session has no working folder to branch from.');
      return Promise.resolve(null);
    }
    setLast('Creating worktree\u2026');
    return call('resumeWorktree', {
      agent: s.agent,
      sessionId: s.sessionId,
      cwd: s.cwd,
      title: s.title || ''
    }, { timeout: 120000 }).then(function (res) {
      if (!res || !res.worktree) return null;
      createTerminal({
        paneKey: 'hw:' + s.agent + ':' + s.sessionId + ':' + Date.now(),
        agent: s.agent,
        sessionId: s.sessionId,
        cwd: res.worktree,
        title: agentDisplay(s.agent) + ' \u00b7 ' + res.branch
      });
      toast('ok', 'Worktree ' + res.branch + ' ready');
      setLast('Worktree ready');
      return res;
    });
  }

  function revealSessionLog(s) {
    if (!s || !s.logPath) {
      toast('warn', 'No log path is indexed for this session.');
      return Promise.resolve(null);
    }
    var database = /\.(db|sqlite|sqlite3)$/i.test(s.logPath);
    return call('openPath', { path: s.logPath, folder: database }, { quiet: true })
      .then(function (res) {
        if (res) return res;
        if (s.cwd) return call('openPath', { path: s.cwd });
        toast('warn', 'The log is no longer on disk.');
        return null;
      });
  }

  function openWorkingDirectory(s) {
    if (!s || !s.cwd) {
      toast('warn', 'This session has no working folder.');
      return Promise.resolve(null);
    }
    return call('openPath', { path: s.cwd });
  }

  function deleteHistorySession(s) {
    var title = cleanText(s.title) || 'this session';
    return askConfirm('Remove session?',
      'Remove "' + title + '" from Omnix history? The agent transcript stays on ' +
      'disk, so a later rescan can index it again.', 'Remove').then(function (ok) {
      if (!ok) return null;
      return call('historyDeleteSession', {
        rowId: s.rowId
      }, { quiet: true }).then(function (res) {
        if (!res) {
          toast('error', 'Could not remove the session.');
          return null;
        }
        if (!res.removed) toast('warn', 'This session is no longer in history.');
        else toast('ok', 'Session removed from history');
        return loadSessions(true);
      });
    });
  }

  function sessionMenuRow(label, hint, glyph, run, danger) {
    var row = menuRow(label, hint, glyph, function () {
      closeSessionMenu();
      return run();
    });
    if (danger) row.classList.add('is-danger');
    return row;
  }

  function openSessionMenu(trigger, s) {
    closeSessionMenu();
    var menu = el('div', 'menu sess-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Session actions');

    menu.appendChild(sessionMenuRow('Resume in Worktree', '', 'branch', function () {
      return resumeInWorktree(s);
    }));
    menu.appendChild(sessionMenuRow('Resume in New Chat', '', 'chat', function () {
      return resumeSession(s);
    }));
    menu.appendChild(sessionMenuRow('Copy Resume Command', '', 'copy', function () {
      copyText(s.resumeCommand, 'Resume command');
    }));
    menu.appendChild(sessionMenuRow('Hand off to agent', '', 'handoff', function () {
      return openHandoff(s);
    }));
    menu.appendChild(el('div', 'menu-sep'));
    menu.appendChild(sessionMenuRow('Reveal Log', '', 'file', function () {
      return revealSessionLog(s);
    }));
    menu.appendChild(sessionMenuRow('Open Working Directory', '', 'folder', function () {
      return openWorkingDirectory(s);
    }));
    menu.appendChild(sessionMenuRow('Copy Session ID', '', 'copy', function () {
      copyText(s.sessionId, 'Session ID');
    }));
    menu.appendChild(sessionMenuRow('Copy Log Path', '', 'copy', function () {
      copyText(s.logPath, 'Log path');
    }));
    menu.appendChild(el('div', 'menu-sep'));
    menu.appendChild(sessionMenuRow('Delete', '', 'trash', function () {
      return deleteHistorySession(s);
    }, true));

    document.body.appendChild(menu);
    var rect = trigger.getBoundingClientRect();
    var width = menu.offsetWidth || 232;
    var height = menu.offsetHeight || 300;
    var left = Math.min(rect.right - width, window.innerWidth - width - 8);
    left = Math.max(8, left);
    var top = rect.bottom + 4;
    if (top + height > window.innerHeight - 8) {
      top = Math.max(8, rect.top - height - 4);
    }
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
    sessionMenuNode = menu;
    sessionMenuTrigger = trigger;
    trigger.setAttribute('aria-expanded', 'true');
    var first = menu.querySelector('.menu-item');
    if (first && first.focus) first.focus();
    menu.addEventListener('keydown', function (ev) {
      var items = Array.prototype.slice.call(
        menu.querySelectorAll('.menu-item:not(:disabled)'));
      var at = items.indexOf(document.activeElement);
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if (items.length) items[Math.min(items.length - 1, at + 1)].focus();
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (items.length) items[Math.max(0, at - 1)].focus();
      } else if (ev.key === 'Home') {
        ev.preventDefault();
        if (items.length) items[0].focus();
      } else if (ev.key === 'End') {
        ev.preventDefault();
        if (items.length) items[items.length - 1].focus();
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        closeSessionMenu();
        if (trigger.focus) trigger.focus();
      } else if (ev.key === 'Tab') {
        closeSessionMenu();
      }
    });
  }

  function sessionAction(kind, label, run) {
    var action = el('button', 'sess-act sess-act-' + kind);
    action.type = 'button';
    /* No native title: WebKitGTK renders it in a separate X window, and that
       window can sit over the very button it describes and eat the click. */
    action.setAttribute('aria-label', label);
    action.innerHTML = ICONS[kind] || '';
    action.addEventListener('click', guard(function (ev) {
      if (ev && ev.stopPropagation) ev.stopPropagation();
      return run(ev);
    }));
    return action;
  }

  function sessionCard(s) {
    var card = el('div', 'sess');
    card.setAttribute('role', 'listitem');
    card.tabIndex = 0;
    var titleText = cleanText(s.title) || '(untitled)';
    card.setAttribute('aria-label', 'Resume ' + titleText + ' from ' + (s.agent || 'agent'));

    var head = el('div', 'sess-head');
    var title = el('span', 'sess-title', titleText);
    title.title = titleText;
    head.appendChild(title);

    /* Orca card: the title keeps the width, and every resume/handoff path
       lives in the one overflow menu. */
    var actions = el('div', 'sess-actions');
    var more = sessionAction('more', 'More actions', function () {
      openSessionMenu(more, s);
    });
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    actions.appendChild(more);
    head.appendChild(actions);
    card.appendChild(head);

    var preview = cleanText(s.preview);
    if (preview && titleText && preview.indexOf(titleText.slice(0, 40)) !== 0) {
      card.appendChild(el('div', 'sess-preview', preview));
    }

    /* One meta row like Orca's: the agent mark, size, age, then model and a
       non-default branch, which give way first when the panel is narrow. The
       full details stay in the card tooltip. */
    var agentName = agentDisplay(s.agent) || s.agent || '?';
    var meta = el('div', 'sess-meta');
    var mark = iconNode(s.agent, 'sess-provider');
    mark.removeAttribute('aria-hidden');
    mark.setAttribute('role', 'img');
    mark.setAttribute('aria-label', agentName);
    meta.appendChild(mark);
    var msgs = Number(s.messageCount) || 0;
    meta.appendChild(el('span', null, fmtNum(msgs) + (msgs === 1 ? ' msg' : ' msgs')));
    meta.appendChild(el('span', 'sess-age', relTime(s.updatedAt) || 'unknown'));
    if (s.model) {
      var model = el('span', 'sess-model', shortModel(s.model));
      model.title = s.model;
      meta.appendChild(model);
    }
    if (s.branch && s.branch !== 'main' && s.branch !== 'master') {
      var branch = el('span', 'sess-branch');
      branch.innerHTML = ICONS.branch;
      branch.appendChild(el('span', null, s.branch));
      branch.title = s.branch;
      meta.appendChild(branch);
    }
    card.appendChild(meta);
    /* Details go to assistive tech, not a native tooltip: WebKitGTK draws
       those in a separate X window that can swallow the next click. */
    card.setAttribute('aria-label', 'Resume ' + titleText + ' \u2014 ' +
      [agentName, s.model, s.branch, s.cwd].filter(Boolean).join(', '));

    card.addEventListener('click', guard(function (ev) {
      if (ev.target && ev.target.closest && ev.target.closest('.sess-actions')) return;
      return resumeSession(s);
    }));
    card.addEventListener('keydown', guard(function (ev) {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      if (ev.target && ev.target.closest && ev.target.closest('.sess-actions')) return;
      ev.preventDefault();
      return resumeSession(s);
    }));
    return card;
  }

  // Only the choice of scope is a preference. The folder comes from the
  // live project/checkout, including tab switches that bypass a project row.
  function syncHistoryProject() {
    if (hist.scope === 'project' && historyListKey && pathKey(hist.project) !== pathKey(fxRoot())) {
      var panel = $('agents-panel');
      loadSessions(false, panel.classList.contains('collapsed') || rsPane() !== 'agents');
    }
  }

  function scopeHistoryToProject() {
    hist.scope = 'project';
    storeSet('omnix.histScope2', 'project');
    return loadSessions();
  }

  function loadSessions(force, defer, offset) {
    var args = { scope: hist.scope, limit: HISTORY_LIMIT, sort: hist.sort };
    if (hist.scope === 'project') {
      hist.project = fxRoot();
      args.cwd = hist.project;
    }
    if (hist.agent) args.agent = hist.agent;
    if (hist.query) args.query = hist.query;

    var filters = JSON.stringify(args);
    if (filters !== historyFilterKey) hist.offset = 0;
    else if (offset !== undefined) hist.offset = offset;
    historyFilterKey = filters;
    args.offset = hist.offset;
    var key = JSON.stringify(args);
    var changed = key !== historyListKey;
    if (!changed && !force && !hist.listError) return historyListPending || Promise.resolve(null);
    var seq = ++historyListSeq;
    historyListKey = key;
    hist.listError = null;
    if (changed) {
      // No actionable cards or fallback handoff from the old filter while waiting.
      closeSessionMenu();
      hist.sessions = [];
      hist.total = null;
      hist.lastSession = null;
    }
    if (defer) {
      // Invalidate old replies and handoff candidates now; read on next open.
      historyListKey = '';
      historyListPending = null;
      return Promise.resolve(null);
    }
    historyListPending = rpc('historySessions', args).then(function (res) {
      if (seq !== historyListSeq) return null;
      historyListPending = null;
      hist.sessions = res && Array.isArray(res.sessions) ? res.sessions : [];
      hist.total = res && Number.isFinite(Number(res.total)) ? Number(res.total) : hist.sessions.length;
      hist.lastSession = hist.sessions[0] || null;
      if (res && Number.isSafeInteger(res.offset)) hist.offset = res.offset;
      args.offset = hist.offset;
      historyListKey = JSON.stringify(args);
      if (!hist.scanError) setLast('History loaded');
      renderHistory();
      return res;
    }, function (err) {
      if (seq !== historyListSeq) return null;
      historyListPending = null;
      hist.sessions = [];
      hist.total = null;
      hist.lastSession = null;
      hist.listError = 'History listing failed: ' + message(err);
      toast('error', 'History sessions: ' + message(err));
      setLast('History could not load');
      renderHistory();
      return null;
    });
    if (changed || !hist.sessions.length) renderHistory();
    else renderHistoryMeta();
    return historyListPending;
  }

  function loadHistory(opening) {
    if (historyScanPending) return historyScanPending;
    hist.scanError = null;
    hist.listError = null;

    var rescan = $('history-rescan');
    if (rescan) rescan.setAttribute('aria-busy', 'true');

    // Full index can walk hundreds of transcripts on first run.
    historyScanPending = rpc('historyScan', {}, SCAN_TIMEOUT_MS).then(function (scan) {
      hist.scan = scan || null;
      hist.scannedAt = Date.now();
      setLast('History scan complete');
      renderAgentChips();
      return scan;
    }, function (err) {
      hist.scanError = 'History scan failed: ' + message(err);
      toast('error', 'History scan: ' + message(err));
      setLast('History scan failed');
    }).finally(function () {
      historyScanPending = null;
      if (rescan) rescan.removeAttribute('aria-busy');
    });
    renderHistoryMeta();
    if (!hist.sessions.length) renderHistoryList();
    return historyScanPending.then(function (scan) {
      // A warm, unchanged first scan can keep the snapshot we just requested.
      // A write (or explicit rescan) needs a new read even if an older read is pending.
      var changed = scan && (scan.files || scan.pruned);
      var list = loadSessions(opening !== true || !scan || !!changed);
      var tracked = lastStatus && Array.isArray(lastStatus.workspaces) ? lastStatus.workspaces : [];
      if (changed && !tracked.length) refreshProjects();
      renderHistoryMeta();
      if (!hist.sessions.length && !historyListPending) renderHistoryList();
      return list;
    });
  }

  function onHistorySearch() {
    var input = $('history-search');
    var value = input ? String(input.value || '') : '';
    if (historyTimer) clearTimeout(historyTimer);
    historyTimer = setTimeout(guard(function () {
      historyTimer = null;
      var trimmed = value.trim();
      if (trimmed === hist.query) return;
      hist.query = trimmed;
      return loadSessions();
    }), SEARCH_DEBOUNCE_MS);
  }

  /* Sidebar search narrows the project list; Enter hands the query to the
     transcript index so one field covers both jobs. */
  function onSideSearch() {
    var input = $('side-search');
    projFilter = input ? String(input.value || '').trim().toLowerCase() : '';
    renderProjects(savedProjects);
  }

  function onSideSearchKey(ev) {
    var input = $('side-search');
    if (ev.key === 'Escape') {
      if (input) input.value = '';
      projFilter = '';
      renderProjects(savedProjects);
      return;
    }
    if (ev.key !== 'Enter') return;
    ev.preventDefault();
    return searchMessages(input ? String(input.value || '').trim() : '');
  }

  /* Full-text search over every indexed message, in the Search panel. */
  function searchMessages(query) {
    openStatic('search');
    var field = $('search-query');
    if (field) field.value = query;
    return query ? runSearch(null) : null;
  }

  /* ---------- right sidebar: Files (Orca's explorer) ---------- */

  /* One folder is read at a time and kept until Refresh, so a big repo costs
     only what the user opens. Git status is one `git status` per refresh,
     polled slowly and only while the Files tab is on screen. */
  var fx = {
    root: '',
    mode: 'names',
    open: Object.create(null),
    dirs: Object.create(null),
    loading: Object.create(null),
    status: Object.create(null),
    dirty: Object.create(null),
    ignored: new Set(),
    query: '',
    seq: 0,
    statusPending: null,
    selected: '',
    timer: null,
    poll: null
  };

  function fxRoot() {
    var project = savedProjects.find(function (p) { return normPath(p.path) === activeScope; });
    var tab = activeTab && activeTab.kind === 'terminal' ? activeTab : lastActiveByScope[activeScope];
    var tree = project && tab && tab.scope === activeScope && worktreeFor(project.worktrees || [], tab.cwd);
    return normPath((tree && tree.path) || activeScope || appRoot);
  }

  function rsPane() {
    return storeGet('omnix.rsPane') === 'files' ? 'files' : 'agents';
  }

  function setRsPane(name, quiet) {
    var files = name === 'files';
    if (!files) closeFilePreview();
    storeSet('omnix.rsPane', files ? 'files' : 'agents');
    var pairs = [['rs-tab-files', 'files-pane', files], ['rs-tab-agents', 'agents-pane', !files]];
    for (var i = 0; i < pairs.length; i++) {
      var tab = $(pairs[i][0]);
      var pane = $(pairs[i][1]);
      if (tab) {
        tab.setAttribute('aria-selected', pairs[i][2] ? 'true' : 'false');
        tab.classList.toggle('is-on', pairs[i][2]);
        tab.tabIndex = pairs[i][2] ? 0 : -1;
      }
      if (pane) pane.hidden = !pairs[i][2];
    }
    if (quiet) return;
    if (files) ensureFiles(false);
    else ensureHistory();
    fxPollUpdate();
  }

  function filesVisible() {
    var pane = $('files-pane');
    var panel = $('agents-panel');
    return !!pane && !pane.hidden && !!panel && !panel.classList.contains('collapsed');
  }

  function fxPollUpdate() {
    var want = filesVisible() && !document.hidden;
    if (want && !fx.poll) {
      fx.poll = setInterval(function () {
        if (filesVisible() && !document.hidden) fxLoadStatus();
      }, 10000);
    } else if (!want && fx.poll) {
      clearInterval(fx.poll);
      fx.poll = null;
    }
  }

  /* Called when the tab opens, the project changes, or Refresh is pressed. */
  function ensureFiles(force) {
    var root = fxRoot();
    if (root !== fx.root || force) closeFilePreview();
    var label = $('files-root');
    if (label) {
      var parts = root.split(/[\\/]/);
      label.textContent = parts[parts.length - 1] || 'Files';
      label.title = root;
    }
    if (!root) {
      fxNote('Open a project to browse its files.');
      return null;
    }
    if (force || root !== fx.root) {
      if (root !== fx.root) {
        fx.open = Object.create(null);
        fx.status = Object.create(null);
        fx.dirty = Object.create(null);
        fx.ignored = new Set();
        fx.selected = '';
      }
      fx.root = root;
      fx.dirs = Object.create(null);
      fx.loading = Object.create(null);
    }
    var jobs = [fxLoadStatus()];
    var want = [''].concat(Object.keys(fx.open).filter(function (p) { return fx.open[p]; }));
    for (var i = 0; i < want.length; i++) {
      if (!fx.dirs[want[i]]) jobs.push(fxLoadDir(want[i]));
    }
    if (fx.query) jobs.push(fxSearch());
    renderFiles();
    return Promise.all(jobs);
  }

  function fxScopeSoon() {
    if (previewRequest && previewRequest.root !== fxRoot()) closeFilePreview();
    setTimeout(function () {
      paintQuickCommands();
      if (filesVisible() && fxRoot() !== fx.root) ensureFiles(false);
    }, 0);
  }

  function fxNote(text) {
    var note = $('files-note');
    if (!note) return;
    note.textContent = text || '';
    note.hidden = !text;
  }

  function fxLoadDir(path) {
    var root = fx.root;
    if (fx.loading[path]) return fx.loading[path];
    var job = call('fsList', { root: root, path: path }, { quiet: true }).then(function (res) {
      if (fx.loading[path] !== job) return;
      delete fx.loading[path];
      fx.dirs[path] = res && Array.isArray(res.entries) ? res.entries : null;
      if (fx.dirs[path] && res.truncated) fx.dirs[path].truncated = true;
      renderFiles();
    });
    fx.loading[path] = job;
    return job;
  }

  function fxLoadStatus() {
    var root = fx.root;
    if (!root) return null;
    if (fx.statusPending && fx.statusPending.root === root) return fx.statusPending.done;
    var request = { root: root };
    fx.statusPending = request;
    request.done = call('fsStatus', { root: root }, { quiet: true }).then(function (res) {
      if (fx.statusPending !== request) return;
      fx.statusPending = null;
      if (!res || root !== fx.root) return;
      var paths = Object.keys(res.status);
      var ignored = res.ignored || [];
      if (paths.length === Object.keys(fx.status).length &&
          paths.every(function (path) { return res.status[path] === fx.status[path]; }) &&
          ignored.length === fx.ignored.size && ignored.every(function (path) { return fx.ignored.has(path); })) return;
      fx.status = Object.assign(Object.create(null), res.status);
      fx.ignored = new Set(ignored);
      var dirty = Object.create(null);
      for (var i = 0; i < paths.length; i++) {
        var path = paths[i];
        for (var at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) {
          var dir = path.slice(0, at);
          if (!dirty[dir] || dirty[dir] === 'U') dirty[dir] = fx.status[path];
        }
      }
      fx.dirty = dirty;
      var rows = $('files-tree').querySelectorAll('.fx-row');
      for (var j = 0; j < rows.length; j++) paintFileStatus(rows[j]);
    });
    return request.done;
  }

  function fxIgnored(path) {
    if (!fx.ignored.size) return false;
    while (path) {
      if (fx.ignored.has(path)) return true;
      var at = path.lastIndexOf('/');
      if (at < 0) break;
      path = path.slice(0, at);
    }
    return false;
  }

  var FX_LETTER_NAME = { M: 'Modified', U: 'Untracked', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Conflict' };

  function fxRow(entry, depth) {
    var row = el('div', 'fx-row');
    row.setAttribute('role', 'treeitem');
    row.tabIndex = entry.path === fx.selected ? 0 : -1;
    row.dataset.path = entry.path;
    row.dataset.dir = entry.dir ? '1' : '';
    row.style.paddingLeft = (6 + depth * 12) + 'px';
    if (entry.dir) row.setAttribute('aria-expanded', fx.open[entry.path] ? 'true' : 'false');
    if (entry.path === fx.selected) row.classList.add('is-selected');
    var chevron = el('span', 'fx-chevron');
    if (entry.dir) {
      chevron.innerHTML = ICONS.chevron;
      if (fx.open[entry.path]) chevron.classList.add('is-open');
    }
    row.appendChild(chevron);
    var icon = el('span', 'fx-icon');
    icon.innerHTML = entry.dir ? ICONS.folder : ICONS.file;
    row.appendChild(icon);
    var name = el('span', 'fx-name', entry.name);
    row.appendChild(name);
    row.title = entry.path;
    paintFileStatus(row);
    return row;
  }

  function paintFileStatus(row) {
    var path = row.dataset.path;
    var dir = !!row.dataset.dir;
    var letter = fx.status[path] || (dir && fx.dirty[path]);
    var mark = fxIgnored(path) ? 'ignored' : letter || '';
    if (row.gitMark === mark) return;
    if (row.gitMark) {
      row.classList.remove(row.gitMark === 'ignored' ? 'is-ignored' : 'git-' + row.gitMark);
      row.removeChild(row.gitBadge);
    }
    row.gitMark = mark;
    if (mark === 'ignored') {
      row.classList.add('is-ignored');
      row.gitBadge = el('span', 'fx-ignored', '⊘');
      row.gitBadge.title = 'Ignored by git';
    } else if (mark) {
      row.classList.add('git-' + mark);
      row.gitBadge = el('span', 'fx-git' + (dir ? ' is-dot' : ''), dir ? '' : mark);
      row.gitBadge.title = dir && letter !== fx.status[path] ? 'Contains changes' : FX_LETTER_NAME[mark] || mark;
    } else {
      row.gitBadge = null;
    }
    if (row.gitBadge) row.appendChild(row.gitBadge);
  }

  function renderFiles() {
    var tree = $('files-tree');
    var results = $('files-results');
    if (!tree) return;
    var searching = !!fx.query;
    tree.hidden = searching;
    if (results) results.hidden = !searching;
    if (searching) return;
    tree.innerHTML = '';
    if (!fx.root) return;
    var top = fx.dirs[''];
    if (!top) {
      tree.appendChild(el('div', 'fx-empty', top === null ? 'Could not read this folder.' : 'Loading files…'));
      return;
    }
    fxNote('');
    if (!top.length) tree.appendChild(el('div', 'fx-empty', 'This folder is empty.'));
    (function walk(entries, depth) {
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        tree.appendChild(fxRow(entry, depth));
        if (entry.dir && fx.open[entry.path]) {
          var kids = fx.dirs[entry.path];
          if (kids) walk(kids, depth + 1);
          else {
            var wait = el('div', 'fx-empty', kids === null ? 'Could not read this folder.' : 'Loading…');
            wait.style.paddingLeft = (30 + depth * 12) + 'px';
            tree.appendChild(wait);
          }
        }
      }
      if (entries.truncated) tree.appendChild(el('div', 'fx-empty', 'Showing the first 3000 entries.'));
    })(top, 0);
    if (!tree.querySelector || !tree.querySelector('.fx-row[tabindex="0"]')) {
      var first = tree.firstChild;
      if (first && first.classList && first.classList.contains('fx-row')) first.tabIndex = 0;
    }
  }

  function fxToggle(path) {
    fx.open[path] = !fx.open[path];
    if (fx.open[path] && !fx.dirs[path]) fxLoadDir(path);
    renderFiles();
    fxFocus(path);
  }

  function fxFocus(path) {
    var tree = $('files-tree');
    if (!tree || !tree.querySelectorAll) return;
    fx.selected = path;
    var rows = tree.querySelectorAll('.fx-row');
    for (var i = 0; i < rows.length; i++) {
      var on = rows[i].dataset.path === path;
      rows[i].tabIndex = on ? 0 : -1;
      rows[i].classList.toggle('is-selected', on);
      if (on && rows[i].focus) rows[i].focus();
    }
  }

  function fxAbs(path, root) {
    root = root || fx.root;
    var sep = PLATFORM === 'windows' ? '\\' : '/';
    return root + (root.endsWith(sep) ? '' : sep) + path.split('/').join(sep);
  }

  var previewRequest = null;

  function closeFilePreview() {
    if (!previewRequest) return;
    previewRequest = null;
    $('files-preview').hidden = true;
    $('preview-body').textContent = '';
    $('preview-status').textContent = '';
  }

  function previewFile(path) {
    if (!path || fx.root !== fxRoot() || !filesVisible()) return;
    if (previewRequest && previewRequest.path === path && previewRequest.root === fx.root && previewRequest.loading) return;
    var request = { root: fx.root, path: path };
    previewRequest = request;
    var body = $('preview-body');
    var status = $('preview-status');
    var name = $('preview-name');
    name.textContent = path.split('/').pop();
    name.title = path;
    body.textContent = '';
    body.scrollTop = 0;
    status.textContent = translateUi('Loading preview…');
    $('files-preview').hidden = false;
    request.loading = true;
    return call('fsPreview', { root: request.root, path: path }, { quiet: true }).then(function (res) {
      if (previewRequest !== request || fxRoot() !== request.root) return;
      request.loading = false;
      if (!res) {
        status.textContent = translateUi('Preview unavailable. Open externally to view.');
      } else if (res.mime) {
        var image = el('img');
        image.alt = path;
        image.decoding = 'async';
        image.addEventListener('error', function () {
          if (previewRequest !== request) return;
          body.textContent = '';
          status.textContent = translateUi('Cannot display this image.');
        });
        status.textContent = res.width + ' × ' + res.height;
        image.src = 'data:' + res.mime + ';base64,' + res.data;
        body.appendChild(image);
      } else {
        status.textContent = res.truncated ? translateUi('First 128 KiB') : res.text ? '' : translateUi('Empty file');
        body.appendChild(el('pre', '', res.text));
      }
    });
  }

  function fxOpenFile(path) {
    if (fx.root !== fxRoot()) return null;
    return call('fsOpen', { root: fx.root, path: path }).then(function (res) {
      if (res) toast('ok', 'Opened ' + path.split('/').pop());
    });
  }

  function fxShellQuote(text) {
    return /^[\w@%+=:,./-]+$/.test(text) ? text : "'" + text.replace(/'/g, "'\\''") + "'";
  }

  function fxInsertPath(path, root) {
    if (root !== fxRoot()) return null;
    var tab = activeTab;
    if (!tab || tab.kind !== 'terminal' || !tab.spawned || tab.readOnly || tab.exited || tab.status === 'queued') {
      toast('warn', 'Focus a running terminal first.');
      return null;
    }
    return call('ptyWrite', { paneKey: tab.paneKey, data: fxShellQuote(fxAbs(path, root)) + ' ' }, { quiet: true })
      .then(function () { if (activeTab === tab && tab.term && tab.term.focus) tab.term.focus(); });
  }

  function fxMenu(anchor, path, isDir) {
    var root = fx.root;
    var items = [];
    if (isDir) items.push({ value: 'toggle', label: fx.open[path] ? 'Collapse' : 'Expand' });
    else items.push({ value: 'open', label: 'Open with Default App' });
    items.push({ value: 'insert', label: 'Insert Path in Terminal' });
    items.push({ value: 'terminal', label: isDir ? 'New Terminal Here' : 'New Terminal in Folder' });
    items.push({ value: 'copy', label: 'Copy Path' });
    items.push({ value: 'copyRel', label: 'Copy Relative Path' });
    items.push({ value: 'reveal', label: 'Reveal in File Manager' });
    openTeamMenu(anchor, items, function (what) {
      if (root !== fxRoot()) return;
      var dir = isDir ? path : path.split('/').slice(0, -1).join('/');
      if (what === 'toggle') fxToggle(path);
      else if (what === 'open') fxOpenFile(path);
      else if (what === 'insert') fxInsertPath(path, root);
      else if (what === 'terminal') createTerminal({ title: 'Terminal', cwd: dir ? fxAbs(dir) : fx.root });
      else if (what === 'copy') copyText(fxAbs(path), 'Path');
      else if (what === 'copyRel') copyText(path, 'Relative path');
      else if (what === 'reveal') call('fsOpen', { root: fx.root, path: dir });
    }, { className: 'fx-menu' });
  }

  function onFilesClick(ev) {
    var row = ev.target && ev.target.closest ? ev.target.closest('.fx-row') : null;
    if (!row) return;
    var path = row.dataset.path;
    if (row.dataset.dir) fxToggle(path);
    else {
      fxFocus(path);
      if (ev.detail !== 2) return previewFile(path);
    }
  }

  function onFilesDblClick(ev) {
    var row = ev.target && ev.target.closest ? ev.target.closest('.fx-row') : null;
    if (row && !row.dataset.dir) fxOpenFile(row.dataset.path);
  }

  function onFilesContext(ev) {
    var row = ev.target && ev.target.closest ? ev.target.closest('.fx-row') : null;
    if (!row) return;
    ev.preventDefault();
    fxFocus(row.dataset.path);
    fxMenu(row, row.dataset.path, !!row.dataset.dir);
  }

  function onFilesKey(ev) {
    var tree = $('files-tree');
    var row = ev.target && ev.target.closest ? ev.target.closest('.fx-row') : null;
    if (!tree || !row) return;
    var rows = Array.prototype.slice.call(tree.querySelectorAll('.fx-row'));
    var at = rows.indexOf(row);
    var path = row.dataset.path;
    var isDir = !!row.dataset.dir;
    var move = function (i) {
      var next = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (next) fxFocus(next.dataset.path);
    };
    if (ev.key === 'ArrowDown') move(at + 1);
    else if (ev.key === 'ArrowUp') move(at - 1);
    else if (ev.key === 'Home') move(0);
    else if (ev.key === 'End') move(rows.length - 1);
    else if (ev.key === 'ArrowRight') {
      if (isDir && !fx.open[path]) fxToggle(path);
      else if (isDir) move(at + 1);
    } else if (ev.key === 'ArrowLeft') {
      if (isDir && fx.open[path]) fxToggle(path);
      else if (path.indexOf('/') > 0) fxFocus(path.split('/').slice(0, -1).join('/'));
    } else if (ev.key === ' ' && !isDir) {
      previewFile(path);
    } else if (ev.key === 'Enter') {
      if (isDir) fxToggle(path);
      else fxOpenFile(path);
    } else if (ev.key === 'ContextMenu' || (ev.shiftKey && ev.key === 'F10')) {
      fxMenu(row, path, isDir);
    } else return;
    ev.preventDefault();
  }

  function setFilesMode(mode) {
    fx.mode = mode === 'contents' ? 'contents' : 'names';
    var names = $('files-mode-names');
    var contents = $('files-mode-contents');
    if (names) names.setAttribute('aria-pressed', fx.mode === 'names' ? 'true' : 'false');
    if (contents) contents.setAttribute('aria-pressed', fx.mode === 'contents' ? 'true' : 'false');
    var input = $('files-query');
    if (input) {
      input.placeholder = fx.mode === 'contents' ? 'Search in files' : 'Find files';
      input.setAttribute('aria-label', input.placeholder);
    }
    if (fx.query) fxSearch();
  }

  function onFilesQuery() {
    var input = $('files-query');
    fx.query = input ? String(input.value || '').trim() : '';
    clearTimeout(fx.timer);
    fx.seq++;
    renderFiles();
    var results = $('files-results');
    results.textContent = '';
    if (!fx.query) return;
    results.appendChild(el('div', 'fx-empty', 'Searching…'));
    fx.timer = setTimeout(fxSearch, fx.mode === 'contents' ? 300 : 150);
  }

  function fxSearch() {
    clearTimeout(fx.timer);
    var results = $('files-results');
    var query = fx.query;
    var mode = fx.mode;
    var seq = ++fx.seq;
    if (!results || !query || !fx.root) return null;
    renderFiles();
    if (mode === 'contents' && query.length < 2) {
      results.innerHTML = '';
      results.appendChild(el('div', 'fx-empty', 'Type at least 2 characters.'));
      return null;
    }
    results.innerHTML = '';
    results.appendChild(el('div', 'fx-empty', 'Searching…'));
    return rpc('fsSearch', { root: fx.root, query: query, mode: mode }).then(function (res) {
      if (seq !== fx.seq) return;
      results.innerHTML = '';
      var rows = res.results || [];
      if (!rows.length && !res.truncated) {
        results.appendChild(el('div', 'fx-empty', 'No ' + (mode === 'contents' ? 'matches' : 'files') + ' found.'));
        return;
      }
      var lastFile = '';
      for (var i = 0; i < rows.length; i++) {
        var hit = rows[i];
        var parts = String(hit.path).split('/');
        var base = parts.pop();
        if (mode === 'contents' && hit.path !== lastFile) {
          lastFile = hit.path;
          var head = el('div', 'fx-hit-file');
          var icon = el('span', 'fx-icon');
          icon.innerHTML = ICONS.file;
          head.appendChild(icon);
          head.appendChild(el('span', 'fx-name', base));
          head.appendChild(el('span', 'fx-dir', parts.join('/')));
          head.dataset.path = hit.path;
          head.title = hit.path;
          results.appendChild(head);
        }
        var row = el('button', mode === 'contents' ? 'fx-hit fx-hit-line' : 'fx-hit');
        row.type = 'button';
        row.dataset.path = hit.path;
        row.setAttribute('role', 'listitem');
        if (mode === 'contents') {
          row.appendChild(el('span', 'fx-line mono', String(hit.line)));
          row.appendChild(el('span', 'fx-text', hit.text));
          row.title = hit.path + ':' + hit.line;
        } else {
          var ic = el('span', 'fx-icon');
          ic.innerHTML = ICONS.file;
          row.appendChild(ic);
          row.appendChild(el('span', 'fx-name', base));
          row.appendChild(el('span', 'fx-dir', parts.join('/')));
          var letter = fx.status[hit.path];
          if (letter) {
            row.classList.add('git-' + letter);
            row.appendChild(el('span', 'fx-git', letter));
          }
          row.title = hit.path;
        }
        results.appendChild(row);
      }
      if (res.truncated) {
        results.appendChild(el('div', 'fx-empty', 'Search limit reached. Refine the query for more results.'));
      } else if (res.total > rows.length) {
        results.appendChild(el('div', 'fx-empty', 'Showing ' + rows.length + ' of ' + res.total + '.'));
      }
    }, function (err) {
      if (seq !== fx.seq) return;
      results.textContent = '';
      results.appendChild(el('div', 'fx-empty error', 'File search failed: ' + message(err)));
    });
  }

  function onResultsClick(ev) {
    var hit = ev.target && ev.target.closest ? ev.target.closest('[data-path]') : null;
    if (!hit) return;
    if (ev.detail === 2) return fxOpenFile(hit.dataset.path);
    return previewFile(hit.dataset.path);
  }

  function onResultsContext(ev) {
    var hit = ev.target && ev.target.closest ? ev.target.closest('[data-path]') : null;
    if (!hit) return;
    ev.preventDefault();
    fxMenu(hit, hit.dataset.path, false);
  }

  function bindFiles() {
    var on = function (id, type, fn) {
      var node = $(id);
      if (node) node.addEventListener(type, guard(fn));
    };
    on('rs-tab-files', 'click', function () { setRsPane('files'); });
    on('rs-tab-agents', 'click', function () { setRsPane('agents'); });
    ['files', 'agents'].forEach(function (pane) {
      on('rs-tab-' + pane, 'keydown', function (ev) {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(ev.key)) return;
        ev.preventDefault();
        var next = ev.key === 'Home' ? 'files' : ev.key === 'End' ? 'agents' : pane === 'files' ? 'agents' : 'files';
        if (next !== pane) setRsPane(next);
        $('rs-tab-' + next).focus();
      });
    });
    on('files-mode-names', 'click', function () { setFilesMode('names'); });
    on('files-mode-contents', 'click', function () { setFilesMode('contents'); });
    on('files-refresh', 'click', function () { return ensureFiles(true); });
    on('preview-open', 'click', function () {
      if (previewRequest && previewRequest.root === fxRoot()) return fxOpenFile(previewRequest.path);
    });
    function dismissPreview() {
      closeFilePreview();
      if (fx.query || !fx.selected) $('files-query').focus();
      else fxFocus(fx.selected);
    }
    on('preview-close', 'click', dismissPreview);
    on('files-pane', 'keydown', function (ev) {
      if (ev.key === 'Escape' && previewRequest && !ev.defaultPrevented) {
        ev.preventDefault();
        dismissPreview();
      }
    });
    on('files-collapse', 'click', function () { fx.open = Object.create(null); renderFiles(); });
    on('files-query', 'input', onFilesQuery);
    on('files-query', 'keydown', function (ev) {
      if (ev.key === 'Escape' && fx.query) {
        ev.preventDefault();
        ev.stopPropagation();
        ev.target.value = '';
        onFilesQuery();
      } else if (ev.key === 'ArrowDown') {
        var first = fx.query ? $('files-results') : $('files-tree');
        var node = first && first.querySelector ? first.querySelector('.fx-row, .fx-hit') : null;
        if (node) {
          ev.preventDefault();
          if (node.dataset.path && !fx.query) fxFocus(node.dataset.path);
          else node.focus();
        }
      }
    });
    on('files-tree', 'click', onFilesClick);
    on('files-tree', 'dblclick', onFilesDblClick);
    on('files-tree', 'contextmenu', onFilesContext);
    on('files-tree', 'keydown', onFilesKey);
    on('files-results', 'click', onResultsClick);
    on('files-results', 'keydown', function (ev) {
      if (ev.key !== 'Enter' || !ev.target.dataset.path) return;
      ev.preventDefault();
      return fxOpenFile(ev.target.dataset.path);
    });
    on('files-results', 'contextmenu', onResultsContext);
    document.addEventListener('visibilitychange', fxPollUpdate);
  }

  /* ---------- quick commands (Orca's "Command" button in the tab strip) ---------- */

  /* Saved per user in localStorage: { id, label, action, command, appendEnter,
     agent, prompt, scope: { type: 'global' } | { type: 'repo', repoId } }. */
  var QC_KEY = 'omnix.quickCommands';
  var qcMenuNode = null;
  var qcEditing = null;
  var qcAction = 'terminal-command';

  function qcRepo() {
    return activeScope || normPath(appRoot);
  }

  function qcAll() {
    var raw = storeGet(QC_KEY);
    var list = [];
    try { list = JSON.parse(raw || '[]'); } catch (err) { list = []; }
    return Array.isArray(list) ? list.filter(function (c) {
      return c && c.id && c.label && (c.action === 'agent-prompt' ? c.prompt && c.agent : c.command);
    }) : [];
  }

  function qcSaveAll(list) {
    storeSet(QC_KEY, JSON.stringify(list));
    paintQuickCommands();
  }

  /* This project's commands first, then the global ones, like Orca. */
  function qcVisible() {
    var repo = qcRepo();
    var all = qcAll();
    var own = all.filter(function (c) { return c.scope && c.scope.type === 'repo' && normPath(c.scope.repoId) === repo; });
    var global = all.filter(function (c) { return !c.scope || c.scope.type !== 'repo'; });
    return own.concat(global);
  }

  function qcLast() {
    var list = qcVisible();
    if (!list.length) return null;
    var id = storeGet('omnix.quickCommandLast:' + qcRepo());
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return list[0];
  }

  function qcText(c) {
    return c.action === 'agent-prompt' ? c.prompt : c.command;
  }

  function paintQuickCommands() {
    var main = $('strip-command');
    var more = $('qc-more');
    var label = $('qc-label');
    var icon = $('qc-icon');
    var box = $('qc');
    if (!main) return;
    var last = qcLast();
    if (box) box.classList.toggle('has-commands', !!last);
    if (more) more.hidden = !last;
    if (!last) {
      if (label) label.textContent = 'Command';
      if (icon) icon.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>';
      main.setAttribute('aria-label', 'Add quick command');
      main.title = 'Save a quick command for this repo';
      return;
    }
    if (label) label.textContent = last.label;
    if (icon) icon.innerHTML = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M5 3.5v9l7-4.5z"/></svg>';
    main.setAttribute('aria-label', 'Run quick command: ' + last.label);
    main.title = last.action === 'agent-prompt'
      ? 'Start ' + agentLabel(last.agent) + ': ' + last.prompt
      : 'Run: ' + last.command;
  }

  function runQuickCommand(c) {
    if (!c) return null;
    storeSet('omnix.quickCommandLast:' + qcRepo(), c.id);
    paintQuickCommands();
    var cwd = fxRoot();
    if (c.action === 'agent-prompt') {
      var launch = launchPrompt(c.agent, c.prompt);
      return createTerminal({
        paneKey: 'qc:' + c.agent + ':' + Date.now(),
        agent: c.agent,
        cwd: cwd,
        title: c.label,
        handoffPrompt: launch.handoffPrompt,
        prompt: launch.prompt
      });
    }
    /* Several lines become one line joined with "; ", as Orca sends them. */
    var text = String(c.command).split(/\r\n|\r|\n/).map(function (l) { return l.trim(); })
      .filter(Boolean).join('; ');
    var data = c.appendEnter === false ? text : text + '\r';
    var tab = activeTab;
    if (tab && tab.kind === 'terminal' && tab.paneKey && !tab.readOnly && !tab.closed && !tab.exited && tabInScope(tab)) {
      if (tab.status === 'queued') {
        toast('warn', 'Focus a running terminal first.');
        return null;
      }
      if (!tab.spawned) {
        tab.pendingWrites = (tab.pendingWrites || '') + data;
        return tab;
      }
      call('ptyWrite', { paneKey: tab.paneKey, data: data }).then(function (res) {
        if (!res || tab.closed || tab.exited) return;
        noteInput(tab);
        focusTerm(tab);
      });
      return tab;
    }
    var fresh = createTerminal({ title: c.label, cwd: cwd });
    if (fresh) fresh.pendingWrites = (fresh.pendingWrites || '') + data;
    return fresh;
  }

  function closeQuickMenu() {
    if (qcMenuNode && qcMenuNode.parentNode) qcMenuNode.parentNode.removeChild(qcMenuNode);
    qcMenuNode = null;
    var more = $('qc-more');
    if (more) more.setAttribute('aria-expanded', 'false');
  }

  function openQuickMenu() {
    if (qcMenuNode) {
      closeQuickMenu();
      return;
    }
    var more = $('qc-more');
    var anchor = $('qc') || more;
    var menu = el('div', 'qc-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Quick commands');
    var search = el('input', 'qc-search');
    search.type = 'text';
    search.placeholder = 'Search quick commands...';
    search.setAttribute('aria-label', 'Search quick commands');
    search.spellcheck = false;
    menu.appendChild(search);
    var list = el('div', 'qc-list');
    menu.appendChild(list);
    var add = el('button', 'qc-add', '+ Add Quick Command');
    add.type = 'button';
    add.addEventListener('click', guard(function () {
      closeQuickMenu();
      openQuickCommandDialog(null);
    }));
    menu.appendChild(add);
    var at = 0;
    var shown = [];
    function draw() {
      var q = String(search.value || '').trim().toLowerCase();
      var all = qcVisible();
      shown = all.filter(function (c) {
        return !q || (c.label + ' ' + qcText(c)).toLowerCase().indexOf(q) >= 0;
      });
      list.innerHTML = '';
      if (!shown.length) {
        list.appendChild(el('div', 'qc-empty', all.length ? 'No commands match' : 'No commands'));
        return;
      }
      at = Math.min(at, shown.length - 1);
      shown.forEach(function (c, i) {
        var row = el('div', 'qc-row' + (i === at ? ' is-active' : ''));
        row.setAttribute('role', 'menuitem');
        var run = el('button', 'qc-run');
        run.type = 'button';
        run.appendChild(el('span', 'qc-row-label', c.label));
        run.appendChild(el('span', 'qc-row-cmd mono',
          c.action === 'agent-prompt' ? agentLabel(c.agent) + ': ' + c.prompt : c.command));
        if (c.scope && c.scope.type === 'repo') run.appendChild(el('span', 'qc-row-scope', 'Project'));
        run.addEventListener('click', guard(function () {
          closeQuickMenu();
          runQuickCommand(c);
        }));
        row.appendChild(run);
        var dots = el('button', 'qc-dots icon-btn');
        dots.type = 'button';
        dots.setAttribute('aria-label', 'Quick command actions');
        dots.innerHTML = '<svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3.5" cy="8" r="1.3"/><circle cx="8" cy="8" r="1.3"/><circle cx="12.5" cy="8" r="1.3"/></svg>';
        dots.addEventListener('click', guard(function (ev) {
          if (ev && ev.stopPropagation) ev.stopPropagation();
          openTeamMenu(dots, [
            { value: 'edit', label: 'Edit ' + c.label },
            { value: 'copy', label: 'Copy ' + c.label },
            { value: 'remove', label: 'Remove ' + c.label }
          ], function (what) {
            if (what === 'edit') {
              closeQuickMenu();
              openQuickCommandDialog(c);
            } else if (what === 'copy') {
              copyText(qcText(c), 'Command');
            } else if (what === 'remove') {
              closeQuickMenu();
              askConfirm('Delete', 'This quick command will be removed from your saved list.', 'Delete')
                .then(function (ok) {
                  if (ok) qcSaveAll(qcAll().filter(function (x) { return x.id !== c.id; }));
                });
            }
          }, { className: 'qc-actions' });
        }));
        row.appendChild(dots);
        list.appendChild(row);
      });
    }
    search.addEventListener('input', guard(function () { at = 0; draw(); }));
    search.addEventListener('keydown', guard(function (ev) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        if (!shown.length) return;
        at = (at + (ev.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
        draw();
      } else if (ev.key === 'Home' || ev.key === 'End') {
        ev.preventDefault();
        at = ev.key === 'Home' ? 0 : Math.max(0, shown.length - 1);
        draw();
      } else if (ev.key === 'Enter') {
        ev.preventDefault();
        var pick = shown[at];
        closeQuickMenu();
        if (pick) runQuickCommand(pick);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        closeQuickMenu();
        if (more && more.focus) more.focus();
      }
    }));
    draw();
    document.body.appendChild(menu);
    qcMenuNode = menu;
    if (more) more.setAttribute('aria-expanded', 'true');
    var rect = anchor.getBoundingClientRect();
    var width = 320;
    menu.style.width = width + 'px';
    menu.style.left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)) + 'px';
    menu.style.top = Math.round(rect.bottom + 4) + 'px';
    search.focus();
  }

  function setQcAction(action) {
    qcAction = action === 'agent-prompt' ? 'agent-prompt' : 'terminal-command';
    var agent = qcAction === 'agent-prompt';
    var t = $('qc-act-terminal');
    var a = $('qc-act-agent');
    if (t) t.setAttribute('aria-pressed', agent ? 'false' : 'true');
    if (a) a.setAttribute('aria-pressed', agent ? 'true' : 'false');
    var tf = $('qc-terminal-fields');
    var af = $('qc-agent-fields');
    if (tf) tf.hidden = agent;
    if (af) af.hidden = !agent;
  }

  function openQuickCommandDialog(c) {
    var modal = $('qc-modal');
    if (!modal) return;
    qcEditing = c || null;
    $('qc-title').textContent = c ? 'Edit Quick Command' : 'Add Quick Command';
    $('qc-name').value = c ? c.label : '';
    $('qc-command').value = c && c.action !== 'agent-prompt' ? c.command : '';
    $('qc-prompt').value = c && c.action === 'agent-prompt' ? c.prompt : '';
    $('qc-enter').checked = !c || c.appendEnter !== false;
    var select = $('qc-agent');
    select.innerHTML = '';
    var names = (agentsInfo || []).filter(function (a) { return a.available !== false; })
      .map(function (a) { return a.name; });
    if (!names.length) names = ['claude', 'codex'];
    names.forEach(function (name) {
      var opt = el('option', null, agentLabel(name));
      opt.value = name;
      select.appendChild(opt);
    });
    if (c && c.agent) select.value = c.agent;
    var scope = $('qc-scope');
    var repo = qcRepo();
    scope.options[0].textContent = 'Project' + (repo ? ' (' + repo.split(/[\\/]/).pop() + ')' : '');
    scope.options[0].disabled = !repo;
    scope.value = c ? (c.scope && c.scope.type === 'repo' ? 'repo' : 'global') : (repo ? 'repo' : 'global');
    $('qc-error').textContent = '';
    setQcAction(c ? c.action : 'terminal-command');
    showModal(modal);
    $('qc-name').focus();
  }

  function saveQuickCommand() {
    var label = String($('qc-name').value || '').trim();
    var agent = qcAction === 'agent-prompt';
    var text = agent ? String($('qc-prompt').value || '').replace(/\s+$/, '')
      : String($('qc-command').value || '').replace(/\s+$/, '');
    var err = $('qc-error');
    if (!label) { err.textContent = 'Give it a label.'; $('qc-name').focus(); return; }
    if (!text) {
      err.textContent = agent ? 'Write a prompt.' : 'Write a command.';
      $(agent ? 'qc-prompt' : 'qc-command').focus();
      return;
    }
    var repo = qcRepo();
    var scope = $('qc-scope').value === 'repo' && repo ? { type: 'repo', repoId: repo } : { type: 'global' };
    if (qcEditing && qcEditing.scope && qcEditing.scope.type === 'repo' && $('qc-scope').value === 'repo') {
      scope = qcEditing.scope;
    }
    var item = {
      id: qcEditing ? qcEditing.id : 'qc-' + Date.now().toString(36),
      label: label.slice(0, 80),
      scope: scope,
      action: agent ? 'agent-prompt' : 'terminal-command'
    };
    if (agent) {
      item.agent = $('qc-agent').value;
      item.prompt = text;
    } else {
      item.command = text.slice(0, 4000);
      item.appendEnter = !!$('qc-enter').checked;
    }
    var list = qcAll();
    var at = -1;
    for (var i = 0; i < list.length; i++) if (list[i].id === item.id) at = i;
    if (at >= 0) list[at] = item;
    else list.push(item);
    qcSaveAll(list);
    storeSet('omnix.quickCommandLast:' + repo, item.id);
    paintQuickCommands();
    hideModal($('qc-modal'));
    toast('ok', 'Quick command saved');
  }

  function onQuickCommandMain() {
    var last = qcLast();
    if (last) return runQuickCommand(last);
    openQuickCommandDialog(null);
    return null;
  }

  function bindQuickCommands() {
    var on = function (id, type, fn) {
      var node = $(id);
      if (node) node.addEventListener(type, guard(fn));
    };
    on('qc-more', 'click', openQuickMenu);
    on('qc-act-terminal', 'click', function () { setQcAction('terminal-command'); });
    on('qc-act-agent', 'click', function () { setQcAction('agent-prompt'); });
    on('qc-save', 'click', saveQuickCommand);
    on('qc-cancel', 'click', function () { hideModal($('qc-modal')); });
    on('qc-close', 'click', function () { hideModal($('qc-modal')); });
    on('qc-modal', 'keydown', function (ev) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        hideModal($('qc-modal'));
      } else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
        ev.preventDefault();
        saveQuickCommand();
      }
    });
    document.addEventListener('mousedown', function (ev) {
      if (!qcMenuNode) return;
      var t = ev.target;
      if (qcMenuNode.contains(t)) return;
      if (teamMenuNode && teamMenuNode.contains(t)) return;
      var more = $('qc-more');
      if (more && more.contains(t)) return;
      closeQuickMenu();
    }, true);
    paintQuickCommands();
  }

  /* ---------- command palette ---------- */

  function stopAgentBrowser() {
    call('browserStop').then(function (res) {
      if (res && res.stopped && res.session) {
        toast('ok', 'Sesi browser ' + res.session + ' ditutup' +
          (res.daemon ? '; Lightpanda bersama tetap berjalan' : ''));
      } else if (res && res.stopped) {
        toast('ok', 'Lightpanda bersama dihentikan');
      } else {
        toast('warn', 'Tidak ada sesi browser milik terminal ini.');
      }
    }).catch(function (err) {
      toast('error', 'Stop browser: ' + message(err));
    });
  }

  var paletteItems = [
    { label: 'New Terminal', hint: '', run: function () { createTerminal({ title: 'Terminal' }); } },
    { label: 'New Browser', hint: '', run: function () { openStatic('browser'); } },
    { label: 'New Agent Session', hint: '', run: function () { toggleTabMenu(); } },
    { label: 'Custom CLI', hint: '', run: openCmdModal },
    { label: 'Search History', hint: '', run: function () {
      openStatic('search');
      var input = $('search-query');
      if (input) input.focus();
    } },
    { label: 'Hand Off to Another Agent', hint: '', run: function () { openHandoff(null); } },
    { label: 'Docs', hint: '', run: function () { openStatic('docs'); } },
    { label: 'Agent Settings', hint: '', run: openAgentSettings },
    { label: 'About & Support', hint: 'GPL', run: function () { openSettings('about'); } },
    { label: 'Support Omnix on Tako', hint: 'Coffee', run: openSupport },
    { label: 'Setup Omnix Again', hint: 'Wizard', run: function () { openSetupAgain(); } },
    { label: 'Plugins', hint: 'API 1', run: openPluginsSettings },
    { label: 'Kembangkan Omnix', hint: 'DEV', run: openDevSettings },
    { label: 'Split Terminal', hint: 'Ctrl+Shift+D', run: splitActive },
    { label: 'AI Usage', hint: 'Quota', run: openUsage },
    { label: 'Usage Dashboard', hint: 'Cost, tokens & history', run: openAnalytics },
    { label: 'Memory', hint: 'RAM', run: openMemory },
    { label: 'Stop Agent Browser', hint: 'Lightpanda', run: stopAgentBrowser },
    { label: 'Add Project Folder', hint: '', run: pickProject },
    { label: 'Add as Folder Workspace', hint: '', run: function () { return pickProject('folder'); } },
    { label: 'Add Project by Path', hint: '', run: openProjectModal },
    { label: 'Rescan History', hint: '', run: function () { return loadHistory(); } },
    { label: 'Resume Last Session', hint: '', run: resumeLastSession }
  ];

  var paletteReturn = null;
  var paletteMatches = [];
  var paletteIndex = 0;

  function resumeLastSession() {
    var s = hist.sessions[0] || hist.lastSession;
    if (!s) {
      toast('warn', 'No indexed session to resume yet.');
      return;
    }
    resumeSession({
      paneKey: 'h:' + s.agent + ':' + s.sessionId,
      agent: s.agent,
      sessionId: s.sessionId,
      cwd: s.cwd,
      title: s.title
    });
  }

  var MODAL_IDS = [
    'agent-send-modal', 'gc-modal', 'handoff-modal', 'fallback-modal',
    'confirm-modal', 'project-modal', 'team-modal', 'cmd-modal',
    'usage-modal', 'analytics-modal', 'memory-modal', 'plugin-panel-modal', 'plugin-output-modal',
    'setup-modal', 'qc-modal'
  ];

  function anyModalOpen() {
    for (var i = 0; i < MODAL_IDS.length; i++) {
      var node = $(MODAL_IDS[i]);
      if (node && !node.hidden) return true;
    }
    return false;
  }

  function paletteVisible() {
    var box = $('palette');
    return !!box && !box.hidden;
  }

  /* "Search everything" (Ctrl+K), like Orca's Jump palette: open tabs,
     workspaces, actions, and past sessions in one ranked, grouped list.
     Ctrl+P is "Go to file" in the same box. */
  var paletteMode = 'all';
  var paletteRows = [];
  var paletteSeq = 0;
  var paletteTimer = null;

  function paletteOpen(mode) {
    if (anyModalOpen() || paletteVisible()) return;
    var box = $('palette');
    if (!box) return;
    closeQuickMenu();
    paletteMode = mode === 'files' ? 'files' : 'all';
    paletteReturn = document.activeElement || null;
    box.hidden = false;
    var input = $('palette-input');
    if (input) {
      input.value = '';
      input.placeholder = paletteMode === 'files' ? 'Go to file...'
        : 'Search chats, terminals, workspaces, settings, and actions...';
      input.setAttribute('aria-label', paletteMode === 'files' ? 'Go to file' : 'Search everything');
      input.focus();
    }
    var label = $('palette-label');
    if (label) label.textContent = paletteMode === 'files' ? 'Go to file' : 'Jump to...';
    var extra = $('palette-foot-extra');
    if (extra) {
      extra.innerHTML = paletteMode === 'files' ? '<kbd>Ctrl Enter</kbd> Insert path' : '';
    }
    paletteFilter('');
  }

  function paletteClose() {
    var box = $('palette');
    if (!box || box.hidden) return;
    box.hidden = true;
    paletteSeq++;
    clearTimeout(paletteTimer);
    var back = paletteReturn;
    paletteReturn = null;
    if (back && typeof back.focus === 'function') {
      try { back.focus(); } catch (err) { /* element gone */ }
    }
  }

  function dynamicPaletteItems() {
    var out = [];
    var folder = savedProjects.find(function (p) { return p.kind === 'folder' && normPath(p.path) === activeScope; });
    if (folder) {
      out.push({ label: translateUi('Attach Existing Git Checkout'), hint: folder.path,
        run: function () { return changeAttachment(folder); } });
      (folder.worktrees || []).forEach(function (tree) {
        if (tree.attached) out.push({ label: translateUi('Detach Checkout') + ': ' + tree.path, hint: folder.path,
          run: function () { return changeAttachment(folder, tree); } });
      });
    }
    for (var c = 0; c < pluginCommands.length; c++) {
      (function (row) {
        var name = String(row[0] || '');
        var title = String(row[1] || name);
        out.push({
          label: 'Plugin: ' + title,
          hint: name,
          run: function () { return runPluginCommand(name, title); }
        });
      })(pluginCommands[c]);
    }
    for (var p = 0; p < pluginPanels.length; p++) {
      (function (panel) {
        out.push({
          label: 'Panel: ' + (panel.title || panel.name),
          hint: panel.plugin + ':' + panel.name,
          run: function () { return openPluginPanel(panel.plugin, panel.name); }
        });
      })(pluginPanels[p]);
    }
    qcVisible().forEach(function (q) {
      out.push({
        label: 'Run Quick Command: ' + q.label,
        hint: 'Command',
        keywords: qcText(q),
        run: function () { return runQuickCommand(q); }
      });
    });
    AWAKE_MODES.forEach(function (m) {
      out.push({
        label: 'Keep Computer Awake: ' + m.label,
        hint: awake.mode === m.value ? 'Current' : 'Power',
        keywords: 'awake sleep power caffeinate ' + m.brief,
        run: function () { return setAwake(m.value); }
      });
    });
    return out;
  }

  /* ---- ranking: Orca's tiers, smaller is better ---- */
  function paletteWords(text) {
    return String(text || '')
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/([A-Za-z])(\d)|(\d)([A-Za-z])/g, '$1$3 $2$4')
      .toLowerCase()
      .split(/[^a-z0-9À-￿]+/)
      .filter(Boolean);
  }

  function oneEditApart(a, b) {
    if (Math.abs(a.length - b.length) > 1) return false;
    var i = 0;
    var j = 0;
    var edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (a.length > b.length) i++;
      else if (a.length < b.length) j++;
      else { i++; j++; }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
  }

  function tokenTier(tok, field) {
    var text = String(field || '').toLowerCase();
    if (!text) return -1;
    if (text === tok) return 0;
    var words = paletteWords(field);
    if (words.indexOf(tok) >= 0) return 0;
    if (text.indexOf(tok) === 0) return 1;
    for (var w = 0; w < words.length; w++) if (words[w].indexOf(tok) === 0) return 1;
    var single = tok.length === 1 && /[a-z]/.test(tok);
    if (single) return -1;
    var at = text.indexOf(tok);
    if (at > 0 && /[^a-z0-9]/.test(text.charAt(at - 1))) return 2;
    if (at >= 0) return 3;
    var squash = tok.replace(/[^a-z0-9]/g, '');
    if (squash.length >= 2 && text.replace(/[^a-z0-9]/g, '').indexOf(squash) >= 0) return 4;
    if (/^[a-z]{4,}$/.test(tok)) {
      for (var k = 0; k < words.length; k++) {
        if (words[k].length >= 4 && oneEditApart(tok, words[k])) return 5;
      }
    }
    return -1;
  }

  /* Every token must match some field; the label counts a bit more. */
  function paletteScore(tokens, fields) {
    var total = 0;
    for (var t = 0; t < tokens.length; t++) {
      var best = -1;
      for (var f = 0; f < fields.length; f++) {
        var tier = tokenTier(tokens[t], fields[f]);
        if (tier < 0) continue;
        tier += f === 0 ? 0 : 0.5;
        if (best < 0 || tier < best) best = tier;
      }
      if (best < 0) return -1;
      total += best;
    }
    return total;
  }

  function paletteTokens(query) {
    var norm = String(query || '').normalize ? String(query || '').normalize('NFC') : String(query || '');
    var seen = {};
    return norm.toLowerCase().slice(0, 2048).split(/\s+/).filter(function (t) {
      if (!t || seen[t]) return false;
      seen[t] = true;
      return true;
    }).slice(0, 16);
  }

  function scopeName(path) {
    var owner = projectForPath(path, activeScope);
    var p = savedProjects.find(function (row) { return normPath(row.path) === owner; });
    return p ? disambiguatedName(p.name || baseName(p.path), p.path, savedProjects) : baseName(path);
  }

  function paletteTabItems() {
    var out = [];
    var list = tabs.filter(function (t) { return t && !t.closed && t.el; });
    for (var i = list.length - 1; i >= 0; i--) {
      (function (tab) {
        var kind = tab.kind === 'browser' ? 'Browser' : (tab.agent ? agentLabel(tab.agent) : 'Terminal');
        out.push({
          label: tab.title || kind,
          sub: kind + (tab.scope ? ' · ' + scopeName(tab.scope) : ''),
          hint: tab === activeTab ? 'Current Tab' : '',
          icon: tab.kind === 'browser' ? 'browser' : (tab.agent || 'terminal'),
          fields: [tab.title, kind, tab.agent, tab.cwd, tab.scope ? scopeName(tab.scope) : ''],
          run: function () {
            if (tab.closed || tabs.indexOf(tab) < 0) {
              toast('warn', 'Tab no longer exists');
              return null;
            }
            if (tab.scope && tab.scope !== activeScope) {
              activeScope = tab.scope;
              fxScopeSoon();
              renderProjects(savedProjects);
            }
            activate(tab);
            return null;
          }
        });
      })(list[i]);
    }
    return out;
  }

  function paletteWorkspaceItems() {
    var out = [];
    (savedProjects || []).forEach(function (p) {
      if (!p || !p.path) return;
      var name = p.name || baseName(p.path);
      var current = normScope(p.path) === activeScope;
      out.push({
        label: name,
        sub: p.path,
        hint: current ? 'Current Project' : '',
        icon: 'folder',
        fields: [name, p.path],
        run: function () { return openProject(p); }
      });
      (Array.isArray(p.worktrees) ? p.worktrees : []).forEach(function (tree) {
        if (!tree || tree.primary || !tree.path) return;
        var branch = tree.branch || baseName(tree.path);
        out.push({
          label: branch,
          sub: name + ' · ' + tree.path,
          hint: tree.attached ? translateUi('attached') : '',
          icon: 'folder',
          fields: [branch, name, tree.path, name + '/' + branch],
          run: function () { return openWorktree(p, tree, name); }
        });
      });
    });
    return out;
  }

  function paletteSessionItems() {
    return (hist.sessions || []).slice(0, 400).map(function (s) {
      return {
        label: s.title || s.sessionId,
        sub: agentLabel(s.agent) + (s.cwd ? ' · ' + baseName(s.cwd) : '') +
          (s.updatedAt ? ' · ' + relTime(s.updatedAt) : ''),
        hint: '',
        icon: s.agent,
        fields: [s.title, s.agent, s.cwd],
        run: function () { return resumeSession(s); }
      };
    });
  }

  function paletteActionItems() {
    return paletteItems.concat(dynamicPaletteItems()).map(function (item) {
      return {
        label: item.label,
        sub: '',
        hint: item.hint || '',
        icon: 'command',
        fields: [item.label, item.hint, item.keywords],
        run: item.run
      };
    });
  }

  function looksLikeUrl(text) {
    var t = String(text || '').trim();
    if (!t || /\s/.test(t)) return '';
    if (/^https?:\/\/\S+$/i.test(t)) return t;
    if (/^(localhost|127\.0\.0\.1)(:\d+)?(\/\S*)?$/i.test(t)) return 'http://' + t;
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(t)) return 'https://' + t;
    return '';
  }

  function paletteFilter(query) {
    var q = String(query == null ? '' : query).trim();
    if (paletteMode === 'files') return paletteFiles(q);
    var tokens = paletteTokens(q);
    var groups = [];
    if (!tokens.length) {
      groups.push({ title: 'Recent Chats & Terminals', items: paletteTabItems().slice(0, 6) });
      var tabCount = groups[0].items.length;
      var cap = tabCount ? Math.max(1, Math.min(5, 10 - tabCount)) : 10;
      groups.push({ title: 'Recent Workspaces', items: paletteWorkspaceItems().slice(0, cap) });
      groups.push({ title: 'Actions', items: paletteActionItems().slice(0, 6) });
    } else {
      var url = looksLikeUrl(q);
      if (url) {
        groups.push({ title: 'Browser', order: -1, items: [{
          label: 'Go to ' + q, sub: 'Open in a new browser tab', hint: '', icon: 'browser', score: 0,
          run: function () { EVENTS.browserNav({ url: url, open: true }); }
        }] });
      }
      var spec = [
        { title: 'Open Tabs', items: paletteTabItems(), cap: 50 },
        { title: 'Workspaces', items: paletteWorkspaceItems(), cap: 50 },
        { title: 'Actions & Settings', items: q.replace(/\s+/g, '').length >= 2 ? paletteActionItems() : [], cap: 50 },
        { title: 'Past Sessions', items: paletteSessionItems(), cap: 20 }
      ];
      spec.forEach(function (g, order) {
        var hits = [];
        g.items.forEach(function (item, at) {
          var score = paletteScore(tokens, item.fields || [item.label]);
          if (score >= 0) {
            item.score = score;
            item.at = at;
            hits.push(item);
          }
        });
        hits.sort(function (a, b) { return a.score - b.score || a.at - b.at; });
        if (!hits.length) return;
        groups.push({ title: g.title, order: order, best: hits[0].score, items: hits.slice(0, g.cap),
          more: Math.max(0, hits.length - g.cap) });
      });
      /* The group holding the best match moves up, as in Orca. */
      groups.sort(function (a, b) {
        if (a.order < 0 || b.order < 0) return a.order - b.order;
        return a.best - b.best || a.order - b.order;
      });
    }
    paletteShow(groups, tokens, tokens.length ? 'No results match your search'
      : 'No active worktrees, settings, actions, or open tabs');
    return null;
  }

  function paletteFiles(q) {
    var seq = ++paletteSeq;
    clearTimeout(paletteTimer);
    var root = fxRoot();
    if (!root) {
      paletteShow([], [], 'Open a project to search its files.');
      return null;
    }
    if (!q) {
      paletteShow([], [], 'Type to search files in ' + (scopeName(root) || root) + '.');
      return null;
    }
    paletteTimer = setTimeout(function () {
      call('fsSearch', { root: root, query: q, mode: 'names' }, { quiet: true }).then(function (res) {
        if (seq !== paletteSeq || root !== fxRoot() || !paletteVisible()) return;
        if (!res) return paletteShow([], [], 'File search failed.');
        var rows = (res.results || []).slice(0, 50);
        var items = rows.map(function (hit) {
          var parts = String(hit.path).split('/');
          var base = parts.pop();
          return {
            label: base,
            sub: parts.join('/'),
            hint: fx.root === root && fx.status[hit.path] ? fx.status[hit.path] : '',
            icon: 'file',
            path: hit.path,
            run: function () {
              return call('fsOpen', { root: root, path: hit.path });
            },
            alt: function () { return fxInsertPath(hit.path, root); }
          };
        });
        var groups = items.length ? [{ title: 'Files', items: items }] : [];
        if (res.truncated || res.total > items.length) {
          groups.push({ title: '', note: 'More matches may be available. Refine your search to narrow the results.', items: [] });
        }
        paletteShow(groups, paletteTokens(q), 'No matching files.');
      });
    }, 120);
    paletteShow([], [], 'Loading files...');
    return null;
  }

  function paletteMark(text, tokens) {
    var frag = document.createDocumentFragment ? document.createDocumentFragment() : el('span');
    var s = String(text || '');
    var lower = s.toLowerCase();
    var marks = [];
    tokens.forEach(function (t) {
      var at = lower.indexOf(t);
      if (at >= 0) marks.push([at, at + t.length]);
    });
    marks.sort(function (a, b) { return a[0] - b[0]; });
    var pos = 0;
    marks.forEach(function (m) {
      if (m[0] < pos) return;
      if (m[0] > pos) frag.appendChild(document.createTextNode(s.slice(pos, m[0])));
      frag.appendChild(el('b', null, s.slice(m[0], m[1])));
      pos = m[1];
    });
    if (pos < s.length) frag.appendChild(document.createTextNode(s.slice(pos)));
    return frag;
  }

  function paletteShow(groups, tokens, emptyText) {
    var list = $('palette-list');
    if (!list) return;
    list.textContent = '';
    paletteMatches = [];
    paletteRows = [];
    paletteIndex = 0;
    groups.forEach(function (g) {
      if (g.title && g.items.length) list.appendChild(el('div', 'palette-group', g.title));
      g.items.forEach(function (item) {
        var index = paletteMatches.length;
        paletteMatches.push(item);
        var row = el('div', 'palette-item');
        row.id = 'palette-item-' + index;
        row.dataset.index = String(index);
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', index === 0 ? 'true' : 'false');
        if (item.icon) row.appendChild(iconNode(item.icon, 'palette-icon'));
        var text = el('span', 'palette-text');
        var title = el('span', 'palette-label');
        title.appendChild(paletteMark(item.label, tokens));
        text.appendChild(title);
        if (item.sub) text.appendChild(el('span', 'palette-sub', item.sub));
        row.appendChild(text);
        row.appendChild(el('span', 'palette-hint', item.hint || ''));
        row.addEventListener('click', guard(function () { paletteRun(index); }));
        row.addEventListener('mousemove', function () {
          if (paletteIndex !== index) paletteSelect(index, false);
        });
        paletteRows.push(row);
        list.appendChild(row);
      });
      if (g.more) list.appendChild(el('div', 'palette-more', g.more + ' more'));
      if (g.note) list.appendChild(el('div', 'palette-empty', g.note));
    });
    if (!paletteMatches.length && !list.firstChild) list.appendChild(el('div', 'palette-empty', emptyText || 'No results'));
    syncPaletteSelection();
  }

  function renderPalette() {
    paletteFilter(($('palette-input') || {}).value || '');
  }

  function syncPaletteSelection() {
    var input = $('palette-input');
    if (!input) return;
    if (paletteMatches.length) {
      input.setAttribute('aria-activedescendant', 'palette-item-' + paletteIndex);
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function paletteSelect(index, scroll) {
    var old = paletteRows[paletteIndex];
    if (old) old.setAttribute('aria-selected', 'false');
    paletteIndex = index;
    var row = paletteRows[index];
    if (row) {
      row.setAttribute('aria-selected', 'true');
      if (scroll && row.scrollIntoView) row.scrollIntoView({ block: 'nearest' });
    }
    syncPaletteSelection();
  }

  function paletteMove(delta, clamp) {
    if (!paletteMatches.length) return;
    var n = paletteMatches.length;
    var next = clamp ? Math.max(0, Math.min(n - 1, paletteIndex + delta))
      : (paletteIndex + delta + n) % n;
    paletteSelect(next, true);
  }

  function paletteRun(index, alt) {
    var item = paletteMatches[index];
    if (!item) return;
    paletteClose();
    guard(alt && item.alt ? item.alt : item.run)();
  }

  function onPaletteKey(ev) {
    if (!paletteVisible()) return;
    var key = ev.key;
    if (key === 'Escape') {
      ev.preventDefault();
      paletteClose();
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      ev.preventDefault();
      paletteMove(key === 'ArrowDown' ? 1 : -1, false);
    } else if (key === 'PageDown' || key === 'PageUp') {
      ev.preventDefault();
      paletteMove(key === 'PageDown' ? 8 : -8, true);
    } else if ((key === 'Home' || key === 'End') && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      paletteSelect(key === 'Home' ? 0 : Math.max(0, paletteMatches.length - 1), true);
    } else if (key === 'Enter') {
      ev.preventDefault();
      paletteRun(paletteIndex, !!(ev.ctrlKey || ev.metaKey));
    } else if (key === 'Tab') {
      ev.preventDefault();
      var input = $('palette-input');
      if (input) input.focus();
    }
  }

  function onPaletteInput() {
    var input = $('palette-input');
    paletteFilter(input ? input.value : '');
  }

  /* Orca's Linux tab keys. They also work while a terminal has focus (its
     helper textarea), but not while typing in a field or a dialog. */
  function tabKey(ev, take) {
    var target = ev.target || document.activeElement;
    var tag = target && target.tagName ? target.tagName.toLowerCase() : '';
    var inTerm = target && target.classList && target.classList.contains('xterm-helper-textarea');
    if ((tag === 'input' || tag === 'textarea' || tag === 'select') && !inTerm) return false;
    if (target && target.closest && target.closest('.modal')) return false;
    var confirm = $('confirm-modal');
    if (confirm && !confirm.hidden) return false;
    var ctrl = ev.ctrlKey && !ev.metaKey;
    var code = ev.code || '';
    var key = String(ev.key || '');
    if (ctrl && !ev.altKey && !ev.shiftKey && (key === 't' || key === 'T')) {
      take();
      createTerminal({ title: 'Terminal', cwd: launchCwd() });
      return true;
    }
    if (ctrl && !ev.altKey && !ev.shiftKey && (key === 'w' || key === 'W')) {
      take();
      if (activeTab) closeTabAsk(activeTab);
      return true;
    }
    if (ctrl && ev.shiftKey && !ev.altKey && (key === 't' || key === 'T')) {
      take();
      reopenClosedTab();
      return true;
    }
    if (ctrl && ev.shiftKey && !ev.altKey && (code === 'BracketRight' || code === 'BracketLeft')) {
      take();
      cycleTab(code === 'BracketRight' ? 1 : -1, false);
      return true;
    }
    if (ctrl && !ev.shiftKey && !ev.altKey && (key === 'PageDown' || key === 'PageUp')) {
      take();
      cycleTab(key === 'PageDown' ? 1 : -1, true);
      return true;
    }
    if (ctrl && !ev.shiftKey && !ev.altKey && key === 'Tab') {
      take();
      previousRecentTab();
      return true;
    }
    var digit = /^Digit([1-9])$/.exec(code);
    if (digit && ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
      take();
      var list = stripTabs();
      var pick = list[Number(digit[1]) - 1];
      if (pick) activate(pick);
      return true;
    }
    if (digit && ctrl && !ev.altKey && !ev.shiftKey) {
      take();
      var rows = document.querySelectorAll('#workspace-list .proj-row');
      var row = rows[Number(digit[1]) - 1];
      if (row) row.click();
      return true;
    }
    return false;
  }

  /* Capture phase: xterm stops keydown at its textarea, so a bubble listener
     never sees app shortcuts while a terminal has focus. */
  function onGlobalKey(ev) {
    var key = ev && ev.key ? String(ev.key) : '';
    var mod = ev && (ev.ctrlKey || ev.metaKey);
    function take() {
      ev.preventDefault();
      if (ev.stopPropagation) ev.stopPropagation();
    }
    var report = $('analytics-modal');
    var dialog = report && !report.hidden ? report : $('usage-modal');
    if (dialog && !dialog.hidden) {
      if (key === 'Escape') { take(); if (dialog === report) closeAnalytics(); else closeUsage(); }
      if (key === 'Tab') {
        var focusable = Array.from(dialog.querySelectorAll('button:not(:disabled), select, input, summary, [tabindex="0"]')).filter(function (n) { return n.getClientRects().length; });
        var edge = ev.shiftKey ? 0 : focusable.length - 1;
        if (focusable.length && (focusable[edge] === document.activeElement || !dialog.contains(document.activeElement))) {
          take(); focusable[ev.shiftKey ? focusable.length - 1 : 0].focus();
        }
      }
      return;
    }
    if (mod && !ev.shiftKey && (key === 'k' || key === 'K')) {
      take();
      if (paletteVisible()) paletteClose();
      else paletteOpen('all');
      return;
    }
    /* Go to file. Inside a terminal Ctrl+P stays the shell's "previous
       command", so it only fires from the rest of the window. */
    var inTerm = document.activeElement && document.activeElement.classList &&
      document.activeElement.classList.contains('xterm-helper-textarea');
    if (mod && !ev.shiftKey && !ev.altKey && (key === 'p' || key === 'P') && !inTerm) {
      take();
      if (paletteVisible() && paletteMode === 'files') paletteClose();
      else if (!paletteVisible()) paletteOpen('files');
      return;
    }
    if (mod && ev.shiftKey && (key === 'e' || key === 'E')) {
      take();
      setRsPane('files', true);
      setHistoryCollapsed(false);
      return;
    }
    if (mod && ev.shiftKey && (key === 'p' || key === 'P')) {
      take();
      paletteOpen();
      return;
    }
    if (mod && ev.shiftKey && (key === 'd' || key === 'D')) {
      take();
      splitActive();
      return;
    }
    if (tabKey(ev, take)) return;
    if (key === 'Escape') {
      var pickerMenu = $('handoff-target-menu');
      if (pickerMenu && !pickerMenu.hidden) { take(); closeHandoffPicker(); }
      else if (teamMenuNode) { take(); closeTeamMenu(); }
      else if (qcMenuNode) { take(); closeQuickMenu(); }
      else if (sessionMenuNode) { take(); closeSessionMenu(); }
      else if (!$('confirm-modal').hidden) { take(); settleConfirm(false); }
      else if (paletteVisible()) { take(); paletteClose(); }
      else if (!$('handoff-modal').hidden) { take(); hideModal($('handoff-modal')); }
      else if (!$('project-modal').hidden) { take(); hideModal($('project-modal')); }
      else if (!$('team-modal').hidden) { take(); hideModal($('team-modal')); }
      else if (!$('cmd-modal').hidden) { take(); hideModal($('cmd-modal')); }
      else if ($('qc-modal') && !$('qc-modal').hidden) { take(); hideModal($('qc-modal')); }
      else if (!$('memory-modal').hidden) { take(); hideModal($('memory-modal')); }
      else if (!($('tab-new-menu') || {}).hidden) { take(); closeTabMenu(); }
    }
  }

  /* ---------- panel resize ---------- */

  /* The sidebar and history panel are px-wide CSS variables, so a drag only
     rewrites one custom property. The tabstrip brand reads the same variable,
     which keeps the window bar aligned with the sidebar at any width. */
  var PANEL_CFG = {
    side: { key: 'omnix.sideW', varName: '--side-w', min: 180, max: 420, def: 236 },
    hist: { key: 'omnix.histW', varName: '--hist-w', min: 220, max: 520, def: 292 }
  };

  function panelViewport() {
    var width = Number(window.innerWidth);
    return width > 0 ? width : 1240;
  }

  function panelStored(kind) {
    var width = Number(storeGet(PANEL_CFG[kind].key));
    return width > 0 ? width : 0;
  }

  function panelLimit(kind) {
    var cfg = PANEL_CFG[kind];
    var room = panelViewport() - (kind === 'side' ? 500 : currentPanelWidth('side') + 280);
    return Math.max(cfg.min, Math.min(cfg.max, room));
  }

  function setPanelWidth(kind, px) {
    var cfg = PANEL_CFG[kind];
    var width = Math.round(Number(px));
    if (!isFinite(width) || width <= 0) return 0;
    width = Math.max(cfg.min, Math.min(panelLimit(kind), width));
    var app = $('app');
    if (app && app.style) {
      if (typeof app.style.setProperty === 'function') {
        app.style.setProperty(cfg.varName, width + 'px');
      } else {
        app.style[cfg.varName] = width + 'px';
      }
    }
    return width;
  }

  function clearPanelWidth(kind) {
    var cfg = PANEL_CFG[kind];
    var app = $('app');
    if (app && app.style) {
      if (typeof app.style.removeProperty === 'function') app.style.removeProperty(cfg.varName);
      else delete app.style[cfg.varName];
    }
  }

  function applyStoredPanelWidth(kind) {
    var stored = panelStored(kind);
    if (stored) setPanelWidth(kind, stored);
  }

  function forgetPanelWidth(kind) {
    clearPanelWidth(kind);
    try {
      if (window.localStorage) window.localStorage.removeItem(PANEL_CFG[kind].key);
    } catch (err) { /* private mode */ }
  }

  function currentPanelWidth(kind) {
    var node = kind === 'side' ? $('sidebar') : $('agents-panel');
    var rect = node && node.getBoundingClientRect ? node.getBoundingClientRect() : null;
    return (rect && rect.width) || PANEL_CFG[kind].def;
  }

  function wirePanelResizer(kind) {
    var handle = $(kind + '-resize');
    if (!handle) return;
    var cfg = PANEL_CFG[kind];
    var startX = 0;
    var startW = 0;
    var last = 0;
    var next = 0;
    var frame = 0;
    var dragging = false;

    function paint(px) {
      last = setPanelWidth(kind, px);
    }

    function begin(ev) {
      if (ev && ev.button != null && ev.button !== 0) return;
      dragging = true;
      startX = Number(ev && ev.clientX) || 0;
      startW = currentPanelWidth(kind);
      last = startW;
      if (handle.classList) handle.classList.add('dragging');
      if (document.body && document.body.classList) document.body.classList.add('is-resizing');
      if (ev && ev.preventDefault) ev.preventDefault();
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', stop);
      window.addEventListener('pointercancel', stop);
    }

    function move(ev) {
      if (!dragging) return;
      var delta = (Number(ev && ev.clientX) || 0) - startX;
      next = kind === 'side' ? startW + delta : startW - delta;
      if (typeof window.requestAnimationFrame === 'function') {
        if (frame) return;
        frame = window.requestAnimationFrame(function () { frame = 0; paint(next); });
      } else {
        paint(next);
      }
    }

    function stop() {
      if (!dragging) return;
      dragging = false;
      if (frame) {
        if (typeof window.cancelAnimationFrame === 'function') window.cancelAnimationFrame(frame);
        frame = 0;
        paint(next);
      }
      if (handle.classList) handle.classList.remove('dragging');
      if (document.body && document.body.classList) document.body.classList.remove('is-resizing');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      if (last) storeSet(cfg.key, String(last));
      refreshBusyDots();
    }

    handle.addEventListener('pointerdown', guard(begin));
    handle.addEventListener('dblclick', guard(function () { forgetPanelWidth(kind); }));
    handle.addEventListener('keydown', guard(function (ev) {
      var step = ev && ev.shiftKey ? 48 : 16;
      var dir = ev && ev.key === 'ArrowRight' ? 1 : ev && ev.key === 'ArrowLeft' ? -1 : 0;
      if (!dir) return;
      if (ev.preventDefault) ev.preventDefault();
      var next = kind === 'side'
        ? currentPanelWidth(kind) + dir * step
        : currentPanelWidth(kind) - dir * step;
      var width = setPanelWidth(kind, next);
      if (width) storeSet(cfg.key, String(width));
    }));
  }

  function wirePanelResizers() {
    wirePanelResizer('side');
    wirePanelResizer('hist');
    var resizeTimer = 0;
    window.addEventListener('resize', function () {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(function () {
        resizeTimer = 0;
        var app = $('app');
        if (!app || !app.classList) return;
        if (!app.classList.contains('side-collapsed')) applyStoredPanelWidth('side');
        if (!app.classList.contains('hist-collapsed')) applyStoredPanelWidth('hist');
      }, 120);
    });
    var app = $('app');
    if (!app || !app.classList || !app.classList.contains('side-collapsed')) applyStoredPanelWidth('side');
    if (app && app.classList && !app.classList.contains('hist-collapsed')) applyStoredPanelWidth('hist');
  }

  /* ---------- panel collapse ---------- */

  function setSideCollapsed(collapsed) {
    var app = $('app');
    var btn = $('side-toggle');
    if (app) {
      if (collapsed) app.classList.add('side-collapsed');
      else app.classList.remove('side-collapsed');
    }
    if (collapsed) clearPanelWidth('side');
    else applyStoredPanelWidth('side');
    if (btn) {
      btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      btn.title = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
      btn.setAttribute('aria-label', btn.title);
    }
    storeSet('omnix.sideCollapsed', collapsed ? '1' : '0');
  }

  function setHistoryCollapsed(collapsed) {
    if (collapsed) closeFilePreview();
    var app = $('app');
    var panel = $('agents-panel');
    var btn = $('history-collapse');
    var rail = $('rail-agents');
    if (app) {
      if (collapsed) app.classList.add('hist-collapsed');
      else app.classList.remove('hist-collapsed');
    }
    if (panel) {
      if (collapsed) panel.classList.add('collapsed');
      else panel.classList.remove('collapsed');
    }
    if (btn) btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    if (collapsed) clearPanelWidth('hist');
    else applyStoredPanelWidth('hist');
    if (rail) {
      rail.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      rail.setAttribute('aria-current', collapsed ? 'false' : 'true');
    }
    storeSet('omnix.histCollapsed', collapsed ? '1' : '0');
    if (!collapsed) {
      if (rsPane() === 'files') ensureFiles(false);
      else ensureHistory();
      loadWorkers();
    }
    fxPollUpdate();
  }

  /* Index work starts only while the panel is open. Saved rows render first,
     so a restart shows the existing index before the incremental rescan ends. */
  function ensureHistory() {
    var list = loadSessions();
    if (historyScanPending) return historyScanPending;
    if (!hist.scan && !hist.scanError) return loadHistory(true);
    return list;
  }

  function setHistoryFilter(open) {
    var box = $('history-agents');
    var btn = $('history-filter');
    if (box) box.hidden = !open;
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.title = open ? 'Hide Agent Filter' : 'Filter Agents';
      btn.setAttribute('aria-label', btn.title);
    }
    storeSet('omnix.histFilter', open ? '1' : '0');
  }

  function toggleHistorySort() {
    hist.sort = hist.sort === 'asc' ? 'desc' : 'asc';
    storeSet('omnix.histSort', hist.sort);
    return loadSessions();
  }

  /* ---------- workers / orchestrator ---------- */

  var workersQueued = [];
  var workerSendTarget = null;
  var headlessRuns = [];

  function headlessName(row) {
    return row.handoff || row.title || row.label || '';
  }

  function headlessStatus(row) {
    return row.uiStatus || row.status || row.state || 'working';
  }

  function headlessStart(row) {
    return row.startedAtLocal || row.startedAt || row.updatedAt || 0;
  }

  function setHeadlessRuns(list) {
    var next = Array.isArray(list) ? list : [];
    var changed = next.length !== headlessRuns.length || next.some(function (row, i) {
      var old = headlessRuns[i];
      return row.paneKey !== old.paneKey || row.cwd !== old.cwd || row.agent !== old.agent ||
        row.model !== old.model || row.sessionId !== old.sessionId || row.log !== old.log ||
        headlessName(row) !== headlessName(old) || headlessStatus(row) !== headlessStatus(old) ||
        headlessStart(row) !== headlessStart(old);
    });
    headlessRuns = next;
    if (changed && savedProjects.length) renderProjects(savedProjects);
  }

  function headlessByProject() {
    var projects = new Map();
    for (var i = 0; i < headlessRuns.length; i++) {
      var row = headlessRuns[i];
      if (!row.cwd) continue;
      var owner = projectForPath(row.cwd);
      var rows = projects.get(owner);
      if (!rows) projects.set(owner, rows = []);
      rows.push(row);
    }
    return projects;
  }

  function openHeadlessLog(row) {
    var name = headlessName(row);
    if (!name) return Promise.resolve(null);
    return call('openLog', { name: name }).then(function (res) {
      if (!res || !res.paneKey) return null;
      var tab = byPaneKey(res.paneKey);
      if (tab) {
        activate(tab);
        return tab;
      }
      tab = createTerminal({
        paneKey: res.paneKey,
        attach: true,
        title: res.title || ('log:' + name),
        cwd: row.cwd,
        handoff: name,
        readOnly: true
      });
      return tab;
    });
  }

  function headlessRow(row) {
    var name = headlessName(row);
    var status = headlessStatus(row);
    var wrap = el('div', 'headless-row');
    var line = button('', 'sess-row is-headless', openRow);
    var summary = (name || 'handoff') + ' \u00b7 ' + statusLabel(status, 1);
    line.setAttribute('aria-label', summary);
    line.title = summary + (row.log ? ' \u00b7 ' + row.log : row.cwd ? ' \u00b7 ' + row.cwd : '');
    line.appendChild(iconNode(row.agent || 'terminal'));
    line.appendChild(el('span', 'inv-title', name || 'handoff'));
    line.appendChild(workingGlyph(statusLabel(status, 1), status));
    wrap.appendChild(line);
    var meta = workerAgentMeta(row.agent || 'agent', row.model);
    meta.title = meta.textContent;
    wrap.appendChild(meta);
    if (row.log) {
      var label = translateUi('Open log');
      var open = button(label, 'worker-btn', function () { return openHeadlessLog(row); });
      open.setAttribute('aria-label', label + ': ' + name);
      open.title = row.log;
      wrap.appendChild(open);
    }
    var start = headlessStart(row);
    wrap.appendChild(el('span', 'proj-time', typeof start === 'string'
      ? start.replace(/ (\S+)$/, '\u00a0$1') : relTime(start)));
    /* Prefer the live pane, then its log or resumable session. */
    function openRow() {
      var live = byPaneKey(row.paneKey);
      if (live && !live.closed) return activate(live);
      if (row.log) return openHeadlessLog(row);
      if (row.sessionId && row.agent) {
        return resumeSession({ agent: row.agent, sessionId: row.sessionId, cwd: row.cwd,
          paneKey: 'h:' + row.agent + ':' + row.sessionId });
      }
      if (!row.cwd) return null;
      var same = tabs.find(function (t) {
        return t.kind === 'terminal' && !t.closed && t.cwd === row.cwd;
      });
      return same ? activate(same) : createTerminal({ title: name || baseName(row.cwd), cwd: row.cwd });
    }
    return wrap;
  }

  function workerAgentMeta(agent, model) {
    var node = el('span', 'worker-meta');
    var badge = profileBadge(agent, 'worker-profile');
    if (badge) node.appendChild(badge);
    node.appendChild(document.createTextNode((agent || 'shell') + (model ? ':' + model : '')));
    return node;
  }

  function workerRow(tab) {
    var row = el('div', 'worker' + (tab.orchestrator ? ' is-orchestrator' : ''));
    row.setAttribute('role', 'listitem');
    var dot = el('span');
    paintStatus(dot, tab.status || 'idle', statusLabel(tab.status || 'idle', 1));
    row.appendChild(dot);
    var label = tabLabel(tab) || tab.paneKey;
    if (tab.parent) label = '\u21b3 ' + label;
    var name = el('span', 'worker-name', label);
    name.title = tab.handoff || label;
    row.appendChild(name);
    var agentMeta = workerAgentMeta(tab.agent || 'shell');
    agentMeta.title = agentMeta.textContent;
    row.appendChild(agentMeta);
    row.appendChild(el('span', 'worker-state', tab.orchestrator
      ? 'orchestrator'
      : statusLabel(tab.status || 'idle', 1)));

    var open = el('button', 'worker-btn', 'open');
    open.type = 'button';
    open.title = 'Open this pane';
    open.addEventListener('click', guard(function () { activate(tab); }));
    row.appendChild(open);

    if (tab.agent && !tab.readOnly && !tab.exited && tab.status !== 'queued') {
      var send = el('button', 'worker-btn', 'send');
      send.type = 'button';
      send.title = 'Send a message to this worker';
      send.addEventListener('click', guard(function () { openWorkerSend(tab); }));
      row.appendChild(send);
    }
    var close = el('button', 'worker-btn', 'close');
    close.type = 'button';
    close.title = 'Close this pane';
    close.addEventListener('click', guard(function () { return closeTabAsk(tab); }));
    row.appendChild(close);
    return row;
  }

  function queuedRow(record) {
    var row = el('div', 'worker is-queued');
    row.setAttribute('role', 'listitem');
    var dot = el('span');
    paintStatus(dot, 'queued', statusLabel('queued', 1));
    row.appendChild(dot);
    var name = el('span', 'worker-name', record.name || 'handoff');
    name.title = record.queued_reason || 'queued';
    row.appendChild(name);
    row.appendChild(workerAgentMeta(record.agent || ''));
    row.appendChild(el('span', 'worker-state', statusLabel('queued', 1)));
    var close = el('button', 'worker-btn', 'close');
    close.type = 'button';
    close.title = 'Close this handoff';
    close.addEventListener('click', guard(function () {
      call('handoffClose', { name: record.name }).then(function (res) {
        if (res) {
          toast('ok', 'Handoff closed: ' + record.name);
          loadWorkers();
        }
      });
    }));
    row.appendChild(close);
    return row;
  }

  function isWorkerTab(tab) {
    return tab.handoff || tab.orchestrator || tab.parent;
  }

  function renderWorkers() {
    var section = $('workers');
    var box = $('workers-list');
    if (!section || !box) return;
    box.textContent = '';
    var rows = [];
    for (var i = 0; i < tabs.length; i++) {
      var tab = tabs[i];
      if (tab.kind !== 'terminal' || tab.closed) continue;
      if (!isWorkerTab(tab)) continue;
      rows.push(tab);
    }
    rows.sort(function (a, b) {
      if (!!a.orchestrator !== !!b.orchestrator) return a.orchestrator ? -1 : 1;
      return String(a.handoff || a.title).localeCompare(String(b.handoff || b.title));
    });
    for (var j = 0; j < rows.length; j++) box.appendChild(workerRow(rows[j]));
    for (var k = 0; k < workersQueued.length; k++) box.appendChild(queuedRow(workersQueued[k]));
    section.hidden = rows.length === 0 && workersQueued.length === 0;
  }

  function loadWorkers() {
    return call('handoffList', {}, { quiet: true }).then(function (res) {
      var list = res && Array.isArray(res.handoffs) ? res.handoffs : [];
      workersQueued = list.filter(function (record) {
        return !record.closed && record.outcome === 'queued' && !byPaneKey(record.pane_key || 'ho:' + record.name);
      });
      renderWorkers();
      return list;
    });
  }

  function openWorkerSend(tab) {
    workerSendTarget = tab;
    var title = $('agent-send-title');
    var target = $('agent-send-target');
    var text = $('agent-send-text');
    var note = $('agent-send-note');
    if (target) target.textContent = tab.handoff || tab.title || tab.paneKey;
    if (note) {
      note.textContent = tab.status === 'approval'
        ? 'Pane is waiting for approval; answer it first.'
        : '';
    }
    if (text) text.value = '';
    showModal($('agent-send-modal'));
    if (text && text.focus) text.focus();
  }

  function sendToWorker() {
    if (!workerSendTarget) return;
    var text = $('agent-send-text');
    var body = text ? text.value : '';
    if (!body.trim()) {
      toast('warn', 'Message is empty.');
      return;
    }
    var tab = workerSendTarget;
    call('agentSend', {
      target: tab.paneKey,
      text: body,
      force: false
    }).then(function (res) {
      if (!res) return;
      hideModal($('agent-send-modal'));
      if (res.accepted === 'pending') {
        toast('info', 'Message queued; waiting for the agent to accept it.');
      } else {
        toast('ok', 'Message accepted by ' + (tab.handoff || tab.title));
      }
    });
  }

  function previewGc() {
    call('gc', { dryRun: true }).then(function (res) {
      if (!res) return;
      var lines = Array.isArray(res.actions) ? res.actions : [];
      var box = $('gc-actions');
      if (box) box.textContent = lines.length ? lines.join('\n') : 'Nothing to clean.';
      showModal($('gc-modal'));
    });
  }

  function runGc() {
    call('gc', { dryRun: false }).then(function (res) {
      if (!res) return;
      hideModal($('gc-modal'));
      toast('ok', 'Bersihkan selesai: ' +
        (Array.isArray(res.actions) ? res.actions.length : 0) + ' langkah');
      loadWorkers();
    });
  }

  /* ---------- events from host ---------- */

  /* Backend-authoritative state (OSC 7501, stall timer, exit). This handler
     only paints; it never publishes back, so it cannot ping-pong. */
  EVENTS.paneState = function (payload) {
    var tab = byPaneKey(payload.paneKey);
    if (!tab || tab.closed || tab.exited) return;
    var wasQueued = tab.status === 'queued';
    tab.oscState = payload.status || '';
    if (payload.hooked) tab.hooked = true;
    clearTimeout(tab.settleTimer);
    tab.settleTimer = 0;
    setTabStatus(tab, payload.status, true);
    if (wasQueued && tab.status !== 'queued') {
      if (tab.queueNote) {
        tab.el.removeChild(tab.queueNote);
        tab.queueNote = null;
      }
      if (tab.status === 'working') pushResize(tab);
    }
  };

  EVENTS.ptyData = function (payload) {
    var tab = byPaneKey(payload.paneKey);
    if (!tab || tab.closed || tab.exited || !tab.term) return;
    var bytes = b64ToBytes(payload.dataBase64);
    if (!bytes) return;
    if (tab.status === 'queued') {
      tab.term.write(bytes);
      return;
    }
    noteOutput(tab, bytes);
    if (tab.handoffSend) {
      var send = tab.handoffSend;
      tab.handoffSend = null;
      clearTimeout(tab.handoffTimer);
      tab.handoffTimer = setTimeout(send, 400);
    }
    if (isOpenCode(tab.agent)) {
      tab.term.write(bytes, function () { sampleOpenCodeStatus(tab); });
    } else {
      tab.term.write(bytes);
    }
  };

  EVENTS.ptyExit = function (payload) {
    var tab = byPaneKey(payload.paneKey);
    if (!tab || tab.exited) return;
    tab.exited = true;
    tab.spawned = false;
    clearTimeout(tab.titleIdleTimer);
    clearTimeout(tab.titleTimer);
    clearTimeout(tab.openCodeTimer);
    clearTimeout(tab.handoffTimer);
    tab.handoffSend = null;
    tab.onHandoffSent = null;
    if (tab.settleTimer) {
      clearTimeout(tab.settleTimer);
      tab.settleTimer = 0;
    }
    var code = payload.code == null ? '?' : payload.code;
    if (tab.term) {
      tab.term.write('\r\n\x1b[38;5;244m[pty exit ' + code + ']\x1b[0m\r\n');
    }
    setTabStatus(tab, code === 0 ? 'done' : 'failed', true);
    paintPaneTitle(tab);
    updateWorkingMarks();
    setLast('Terminal exited (code ' + code + ')');
  };

  EVENTS.paneOpen = function (payload) {
    if (!payload || !payload.paneKey || byPaneKey(payload.paneKey)) return;
    if (payload.handoff && workersQueued.length) {
      workersQueued = workersQueued.filter(function (record) {
        return (record.pane_key || 'ho:' + record.name) !== payload.paneKey;
      });
    }
    var tab = createTerminal({
      paneKey: payload.paneKey,
      status: payload.status || 'idle',
      attach: true,
      title: payload.title || payload.handoff || payload.label || payload.agent,
      agent: payload.agent || null,
      sessionId: payload.sessionId || null,
      cwd: payload.cwd || null,
      handoff: payload.handoff || null,
      parent: payload.parent || null,
      orchestrator: !!payload.orchestrator,
      readOnly: !!payload.readOnly
    });
    if (!tab) return;
    if (tab.status === 'queued') {
      var labels = { workers: 'Worker slots', after: 'After', at: 'Start time', ram: 'Free RAM' };
      var reason = String(payload.queueReason || '').replace(/\b(workers|after|at|ram):/g,
        function (_, key) { return translateUi(labels[key]) + ': '; }).replace(/MB</g, ' MB < ');
      tab.queueNote = el('div', 'queue-note', translateUi('Queued · starts automatically') + (reason ? '\n' + reason : ''));
      tab.queueNote.setAttribute('role', 'status');
      tab.el.appendChild(tab.queueNote);
    }
    tab.hooked = !!payload.hooked;
    /* paneOpen is a registry snapshot, not an OSC status frame. */
    paintTabStatus(tab);
    updateWorkingMarks();
    renderWorkers();
  };

  /* Codex, OpenCode, OMP, and Antigravity pick their own session id; the
     host reads it from the CLI's store once it exists. */
  EVENTS.paneSession = function (payload) {
    if (!payload || !payload.paneKey || !payload.sessionId) return;
    var tab = byPaneKey(payload.paneKey);
    if (!tab || tab.closed || tab.sessionId) return;
    tab.sessionId = String(payload.sessionId);
    rememberTrackedSession(payload.trackedSession);
    if (savedProjects.length) renderProjects(savedProjects);
    renderWorkers();
  };

  /* A desktop notification was clicked: show that pane, scrolled to the end. */
  /* `omnix agent read`: the host asks for the rendered screen of a pane, so
     an orchestrator reads a worker the way a person would see it, without
     the cursor moves and repaints of the raw PTY stream. */
  window.__omnixReadPane = function (paneKey, lines) {
    var tab = byPaneKey(String(paneKey || ''));
    if (tab && tab.queueNote) return { text: tab.queueNote.textContent };
    if (!tab || !tab.term || !tab.term.buffer || !tab.term.buffer.active) return null;
    var buf = tab.term.buffer.active;
    var want = Math.max(1, Math.min(Number(lines) || 80, 2000));
    var end = buf.length;
    var out = [];
    for (var i = Math.max(0, end - want - 400); i < end; i++) {
      var line = buf.getLine(i);
      out.push(line ? line.translateToString(true) : '');
    }
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return { text: out.slice(-want).join('\n') };
  };

  EVENTS.showFile = function (payload) {
    var tab = byPaneKey(payload.paneKey);
    if (!tab || tab.closed || tab.exited || !payload.path) return;
    activate(tab);
    setRsPane('files', true);
    setHistoryCollapsed(false);
    // An agent may run in a subdirectory of the displayed checkout.
    var cwd = normPath(tab.cwd);
    if (!pathMatches(cwd, fx.root)) return;
    // Case folding can change the number of UTF-16 units on Windows.
    var prefix = pathKey(cwd).slice(pathKey(fx.root).length).replace(/^\//, '');
    if (prefix && PLATFORM === 'windows') {
      prefix = cwd.split('\\').slice(-prefix.split('/').length).join('/');
    }
    previewFile((prefix ? prefix + '/' : '') + payload.path);
  };

  EVENTS.focusPane = function (payload) {
    var tab = payload && byPaneKey(payload.paneKey);
    if (!tab || tab.closed) return;
    activate(tab);
    if (tab.term && typeof tab.term.scrollToBottom === 'function') tab.term.scrollToBottom();
    readOnScreen();
  };

  EVENTS.paneClosed = function (payload) {
    var tab = byPaneKey(payload.paneKey);
    if (tab) closeTab(tab, true);
  };

  EVENTS.browserState = function (state) {
    if (!browser.loadedUrl || browser.engine !== 'native' || browser.url !== browser.loadedUrl) return;
    var url = normalizeUrl(state.url);
    if (!url) return;
    var input = $('browser-url');
    if (document.activeElement !== input || input.value === browser.url) input.value = url;
    browser.url = browser.loadedUrl = url;
    browserControls(state);
  };

  EVENTS.browserNav = function (payload) {
    var url = normalizeUrl(payload.url);
    if (payload.open && url) {
      browser.url = $('browser-url').value = url;
      browser.engine = 'native';
      var engine = $('browser-engine');
      if (engine) engine.value = 'native';
      var pre = $('browser-text');
      if (pre) pre.hidden = true;
      browser.fetchSeq++;
      openStatic('browser');
    }
    if (payload.title) setLast('Browser: ' + payload.title);
  };

  EVENTS.toast = function (payload) {
    toast(payload.level || 'info', payload.message || 'host message');
  };

  /* ---------- boot ---------- */

  function fillAgents(select, placeholder, fallback) {
    if (!select) return;
    select.textContent = '';
    if (placeholder) {
      var any = el('option', null, placeholder);
      any.value = '';
      select.appendChild(any);
    }
    for (var i = 0; i < agentsInfo.length; i++) {
      var opt = el('option', null, agentDisplay(agentsInfo[i]));
      opt.value = agentsInfo[i].name;
      select.appendChild(opt);
    }
    select.value = fallback || '';
  }

  function ensureDocs() {
    var frame = $('docs-frame');
    if (frame && !frame.getAttribute('src')) frame.setAttribute('src', '/tutorial.html');
  }

  function wire() {
    wirePanelResizers();
    fillAgents($('search-agent'), 'any agent', '');
    fillAgentPicker('opencode2');

    var newProject = $('new-project');
    if (newProject) newProject.addEventListener('click', guard(pickProject));

    var workspaceRefresh = $('workspace-refresh');
    if (workspaceRefresh) workspaceRefresh.addEventListener('click', guard(function () {
      return Promise.all([refreshProjects(), refreshStatus()]);
    }));

    var projectAdd = $('project-add');
    if (projectAdd) projectAdd.addEventListener('click', guard(submitProject));
    var projectCancel = $('project-cancel');
    if (projectCancel) projectCancel.addEventListener('click', guard(function () {
      hideModal($('project-modal'));
    }));
    var projectClose = $('project-close');
    if (projectClose) projectClose.addEventListener('click', guard(function () {
      hideModal($('project-modal'));
    }));

    var teamClose = $('team-close');
    if (teamClose) teamClose.addEventListener('click', guard(function () {
      hideModal($('team-modal'));
    }));
    var teamCancel = $('team-cancel');
    if (teamCancel) teamCancel.addEventListener('click', guard(function () {
      hideModal($('team-modal'));
    }));
    var teamAddMember = $('team-add-member');
    if (teamAddMember) teamAddMember.addEventListener('click', guard(function () {
      if (teamDraft.members.length >= 8) {
        teamError('A team can have at most 8 members.');
        return;
      }
      var used = teamDraft.members.map(function (member) { return member.agent; });
      var choices = teamAgentChoices();
      var available = choices.find(function (agent) {
        return agent.available !== false && used.indexOf(agent.name) < 0;
      });
      var choice = available ? available.name : teamDefaultAgent();
      teamDraft.members.push({ agent: choice, model: '', role: '', roleCustom: false });
      renderTeam();
    }));
    var teamSave = $('team-save');
    if (teamSave) teamSave.addEventListener('click', guard(function () {
      saveTeam().then(function () {
        hideModal($('team-modal'));
        toast('ok', 'Team saved for ' + baseName(teamProjectPath));
      }).catch(function (err) {
        teamError(message(err));
      });
    }));
    var teamStart = $('team-start');
    if (teamStart) teamStart.addEventListener('click', guard(startTeam));
    var teamRadios = document.querySelectorAll('#team-modal input[name="team-mode"]');
    for (var tr = 0; tr < teamRadios.length; tr++) {
      teamRadios[tr].addEventListener('change', guard(function (ev) {
        if (!ev.target || !ev.target.checked) return;
        teamDraft.mode = ev.target.value === 'auto' ? 'auto' : 'manual';
        renderTeamMode();
        updateTeamStart();
      }));
    }
    var teamOnQuota = $('team-on-quota');
    if (teamOnQuota) {
      teamOnQuota.addEventListener('change', guard(function () {
        teamDraft.on_quota = teamOnQuota.value || 'orchestrator';
      }));
    }
    var teamFallbackBtn = $('team-fallback-btn');
    if (teamFallbackBtn) {
      teamFallbackBtn.addEventListener('click', guard(function () {
        openFallbackModal(teamDraft.orchestrator.agent);
      }));
    }
    var projectPath = $('project-path');
    if (projectPath) projectPath.addEventListener('keydown', guard(function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        submitProject();
      }
    }));

    var emptyBtn = $('pane-empty-terminal');
    if (emptyBtn) {
      emptyBtn.addEventListener('click', guard(function () {
        createTerminal({ title: 'Terminal' });
      }));
    }

    var emptyBrowser = $('pane-empty-browser');
    if (emptyBrowser) {
      emptyBrowser.addEventListener('click', guard(function () {
        openStatic('browser');
      }));
    }

    var projectAddIcon = $('project-add-icon');
    if (projectAddIcon) projectAddIcon.addEventListener('click', guard(pickProject));

    var sideSettings = $('side-settings');
    if (sideSettings) sideSettings.addEventListener('click', guard(openAgentSettings));
    var sideSupport = $('side-support');
    if (sideSupport) sideSupport.addEventListener('click', guard(openSupport));

    var setupNextBtn = $('setup-next');
    if (setupNextBtn) setupNextBtn.addEventListener('click', guard(setupNext));
    var setupBackBtn = $('setup-back');
    if (setupBackBtn) setupBackBtn.addEventListener('click', guard(setupBack));
    var setupSkipBtn = $('setup-skip');
    if (setupSkipBtn) setupSkipBtn.addEventListener('click', guard(setupSkip));
    var setupBrowseBtn = $('setup-browse');
    if (setupBrowseBtn) setupBrowseBtn.addEventListener('click', guard(setupBrowse));
    var setupSupportBtn = $('setup-support');
    if (setupSupportBtn) setupSupportBtn.addEventListener('click', guard(openSupport));
    var setupProjectInput = $('setup-project');
    if (setupProjectInput) setupProjectInput.addEventListener('keydown', guard(function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        setupNext();
      }
    }));

    var aboutSupport = $('about-support');
    if (aboutSupport) aboutSupport.addEventListener('click', guard(openSupport));
    var aboutRepo = $('about-repo');
    if (aboutRepo) aboutRepo.addEventListener('click', guard(openRepo));
    var aboutSetup = $('about-setup');
    if (aboutSetup) aboutSetup.addEventListener('click', guard(openSetupAgain));

    var winMin = $('win-min');
    if (winMin) winMin.addEventListener('click', guard(function () {
      /* A popup left open would otherwise outlive the window it belongs to. */
      closeHandoffPicker();
      closeSessionMenu();
      closeTeamMenu();
      call('windowMinimize', {});
    }));

    document.addEventListener('pointerdown', function (ev) {
      if (!teamMenuNode) return;
      if (teamMenuNode.contains(ev.target)) return;
      if (teamMenuAnchor && teamMenuAnchor.contains(ev.target)) return;
      closeTeamMenu();
    }, true);
    var teamModal = $('team-modal');
    if (teamModal) teamModal.addEventListener('scroll', closeTeamMenu, true);
    var teamMembers = $('team-members');
    if (teamMembers) teamMembers.addEventListener('scroll', closeTeamMenu);

    window.addEventListener('blur', function () {
      closeHandoffPicker();
      closeSessionMenu();
      closeTeamMenu();
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) return;
      closeHandoffPicker();
      closeSessionMenu();
      closeTeamMenu();
    });
    window.addEventListener('resize', function () {
      closeHandoffPicker();
      closeSessionMenu();
      closeTeamMenu();
    });
    var winMax = $('win-max');
    if (winMax) winMax.addEventListener('click', guard(function () {
      call('windowMaximize', {});
    }));
    var winClose = $('win-close');
    if (winClose) winClose.addEventListener('click', guard(function () {
      call('windowClose', {});
    }));

    /* Don't give the window manager the pointer until a drag actually starts.
       A grab on the first press steals the release needed for dblclick. */
    var strip = $('tabstrip');
    if (strip) {
      strip.addEventListener('pointerdown', function (ev) {
        if (PLATFORM === 'macos' || ev.button !== 0 || !ev.isPrimary || !chromeDrag(ev.target)) return;
        function stop(e) {
          if (e.pointerId !== ev.pointerId) return;
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', stop);
          window.removeEventListener('pointercancel', stop);
        }
        function move(e) {
          if (e.pointerId !== ev.pointerId) return;
          if (!(e.buttons & 1)) return stop(e);
          if (Math.max(Math.abs(e.clientX - ev.clientX), Math.abs(e.clientY - ev.clientY)) < 4) return;
          stop(e);
          call('windowDrag', {}, { quiet: true });
        }
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', stop);
        window.addEventListener('pointercancel', stop);
      });
      strip.addEventListener('dblclick', guard(function (ev) {
        if (ev.button === 0 && chromeDrag(ev.target)) return call('windowMaximize', {});
      }));
    }

    var stripTabsBox = $('tabstrip-scroll');
    if (stripTabsBox) stripTabsBox.addEventListener('wheel', function (ev) {
      if (ev.ctrlKey || ev.deltaX || !ev.deltaY || stripTabsBox.scrollWidth <= stripTabsBox.clientWidth) return;
      var delta = ev.deltaY * (ev.deltaMode === 1 ? 24 : ev.deltaMode === 2 ? stripTabsBox.clientWidth : 1);
      stripTabsBox.scrollLeft += delta;
      ev.preventDefault();
    }, { passive: false });

    var edges = document.querySelectorAll ? document.querySelectorAll('#resize-edges .rz') : [];
    for (var edge = 0; edge < edges.length; edge++) {
      edges[edge].addEventListener('mousedown', guard(function (ev) {
        if (ev.button !== 0) return;
        ev.preventDefault();
        call('windowResize', { dir: ev.currentTarget.dataset.dir }, { quiet: true });
      }));
    }

    var appVersion = $('app-version');
    if (appVersion) appVersion.addEventListener('click', guard(function () {
      checkUpdates(true);
    }));
    var updateChip = $('update-chip');
    if (updateChip) updateChip.addEventListener('click', guard(function () { showUpdateNotice(updateInfo, true); }));
    var updateInstall = $('update-install');
    if (updateInstall) updateInstall.addEventListener('click', guard(installUpdate));
    var updateSupport = $('update-support');
    if (updateSupport) updateSupport.addEventListener('click', guard(openSupport));
    var updateDismiss = $('update-dismiss');
    if (updateDismiss) updateDismiss.addEventListener('click', guard(function () {
      if (updateInfo) dismissUpdateNotice(updateInfo.version);
      hideUpdateNotice();
    }));

    setSideCollapsed(storeGet('omnix.sideCollapsed') === '1');

    var sideToggle = $('side-toggle');
    if (sideToggle) sideToggle.addEventListener('click', guard(function () {
      var app = $('app');
      setSideCollapsed(!(app && app.classList.contains('side-collapsed')));
    }));

    var sideSearchBox = $('side-search-box');
    if (sideSearchBox) sideSearchBox.addEventListener('click', function () {
      var app = $('app');
      if (!app || !app.classList.contains('side-collapsed')) return;
      setSideCollapsed(false);
      var input = $('side-search');
      if (input) {
        input.value = '';
        projFilter = '';
        renderProjects(savedProjects);
        if (input.focus) input.focus();
      }
    });

    var sideSearch = $('side-search');
    if (sideSearch) {
      sideSearch.addEventListener('input', guard(onSideSearch));
      sideSearch.addEventListener('keydown', guard(onSideSearchKey));
    }

    var usageOpen = $('usage-open');
    if (usageOpen) usageOpen.addEventListener('click', guard(openUsage));
    var usageStripRefresh = $('usage-strip-refresh');
    if (usageStripRefresh) usageStripRefresh.addEventListener('click', guard(function () {
      return refreshUsage();
    }));
    var usageRefresh = $('usage-refresh');
    if (usageRefresh) usageRefresh.addEventListener('click', guard(function () {
      return refreshUsage();
    }));
    var usageClose = $('usage-close');
    if (usageClose) usageClose.addEventListener('click', guard(closeUsage));
    var usageTabs = document.querySelectorAll('[data-usage-mode]');
    for (var t = 0; t < usageTabs.length; t++) {
      usageTabs[t].addEventListener('click', guard(function (ev) {
        var mode = ev.currentTarget.getAttribute('data-usage-mode');
        if (mode) usageMode = mode;
        renderUsage();
      }));
    }
    var usageSort = $('usage-sort');
    if (usageSort) usageSort.addEventListener('click', guard(function () {
      usageSortDesc = !usageSortDesc;
      renderUsage();
    }));
    var usageDetails = $('usage-details');
    if (usageDetails) usageDetails.addEventListener('click', guard(openAnalytics));
    bindAnalytics();
    var usageAccounts = $('usage-accounts');
    if (usageAccounts) usageAccounts.addEventListener('click', guard(function () {
      hideModal($('usage-modal'));
      openSettings('agents');
    }));
    var usageModal = $('usage-modal');
    var usageBox = $('usage-box'), inspector = $('usage-inspector');
    function collapseInspector() {
      if (!usageSelected) return;
      usageSelected = '';
      renderUsageInspect(null);
      var rows = $('usage-list').children;
      for (var i = 0; i < rows.length; i++) rows[i].setAttribute('aria-expanded', 'false');
    }
    usageBox.addEventListener('mouseleave', guard(function () {
      if (!inspector.contains(document.activeElement)) collapseInspector();
    }));
    usageBox.addEventListener('focusout', guard(function (ev) {
      if (!usageBox.contains(ev.relatedTarget)) collapseInspector();
    }));
    if (usageModal) usageModal.addEventListener('click', guard(function (ev) {
      if (ev && ev.target === usageModal) closeUsage();
    }));

    bindFiles();
    setRsPane(rsPane(), true);
    var awakeChip = $('awake-chip');
    if (awakeChip) awakeChip.addEventListener('click', guard(openAwakeMenu));
    var memoryChip = $('memory-chip');
    if (memoryChip) memoryChip.addEventListener('click', guard(openMemory));
    var memoryRefresh = $('memory-refresh');
    if (memoryRefresh) memoryRefresh.addEventListener('click', guard(function () {
      return refreshMemory();
    }));
    var memoryClose = $('memory-close');
    if (memoryClose) memoryClose.addEventListener('click', guard(function () {
      hideModal($('memory-modal'));
    }));
    var memoryModal = $('memory-modal');
    if (memoryModal) memoryModal.addEventListener('click', guard(function (ev) {
      if (ev && ev.target === memoryModal) hideModal($('memory-modal'));
    }));

    var panelButtons = document.querySelectorAll('.panel-btn[data-panel]');
    for (var i = 0; i < panelButtons.length; i++) {
      (function (node) {
        var panel = node.dataset ? node.dataset.panel : null;
        if (!panel) return;
        node.addEventListener('click', guard(function () {
          if (panel === 'handoff') {
            openHandoff(null);
            return;
          }
          openStatic(panel);
        }));
      })(panelButtons[i]);
    }

    var settingsRefresh = $('agent-settings-refresh');
    if (settingsRefresh) settingsRefresh.addEventListener('click', guard(loadSettingsSection));

    var settingsBack = $('settings-back');
    if (settingsBack) settingsBack.addEventListener('click', guard(function () {
      var tab = tabByKind('settings');
      if (tab) closeTab(tab);
    }));

    var settingsSearch = $('settings-search');
    if (settingsSearch) settingsSearch.addEventListener('input', guard(settingsSearchChanged));

    var settingsNavs = document.querySelectorAll('.settings-nav-item[data-settings]');
    for (var sn = 0; sn < settingsNavs.length; sn++) {
      (function (node) {
        if (!node || !node.dataset) return;
        node.addEventListener('click', guard(function () {
          setSettingsSection(node.dataset.settings);
        }));
      })(settingsNavs[sn]);
    }

    var pluginInstall = $('plugin-install-btn');
    if (pluginInstall) pluginInstall.addEventListener('click', guard(function () {
      var source = $('plugin-install-source');
      return installPlugin(source ? source.value : '');
    }));
    var pluginInstallSource = $('plugin-install-source');
    if (pluginInstallSource) {
      pluginInstallSource.addEventListener('keydown', guard(function (ev) {
        if (ev.key !== 'Enter') return;
        ev.preventDefault();
        return installPlugin(pluginInstallSource.value);
      }));
    }
    var pluginSearch = $('plugin-search-btn');
    if (pluginSearch) pluginSearch.addEventListener('click', guard(function () {
      return searchPluginCatalog();
    }));
    var pluginSearchInput = $('plugin-search');
    if (pluginSearchInput) {
      pluginSearchInput.addEventListener('keydown', guard(function (ev) {
        if (ev.key !== 'Enter') return;
        ev.preventDefault();
        return searchPluginCatalog(pluginSearchInput.value);
      }));
    }
    var pluginDoctor = $('plugin-doctor-btn');
    if (pluginDoctor) pluginDoctor.addEventListener('click', guard(function () {
      return rpc('pluginAction', { action: 'doctor', name: '', names: [] }, 60000).then(function (res) {
        showPluginOutput('Plugin doctor', res, 'Pemeriksaan manifest dan izin');
        return res;
      }, function (err) {
        showPluginError('Plugin doctor', err);
        return null;
      });
    }));

    var devTask = $('dev-task-btn');
    if (devTask) devTask.addEventListener('click', guard(createDevTask));
    var devBuild = $('dev-build-btn');
    if (devBuild) devBuild.addEventListener('click', guard(function () {
      return devJob('Build release', 'devBuild', {});
    }));
    var devTest = $('dev-test-btn');
    if (devTest) devTest.addEventListener('click', guard(function () {
      return devJob('Test', 'devTest', {});
    }));
    var devRun = $('dev-run-btn');
    if (devRun) devRun.addEventListener('click', guard(function () {
      return devJob('Jalankan build', 'devRun', {});
    }));
    var devRestore = $('dev-restore-btn');
    if (devRestore) devRestore.addEventListener('click', guard(function () {
      return rpc('devRestore', {}, 60000).then(function (res) {
        if (!res) return null;
        toast('ok', res.message || 'Binary sebelumnya dikembalikan. Restart Omnix.');
        return loadDev();
      }, function (err) {
        toast('error', 'Kembalikan: ' + message(err));
        return null;
      });
    }));

    var pluginPanelClose = $('plugin-panel-close');
    if (pluginPanelClose) pluginPanelClose.addEventListener('click', guard(closePluginPanel));
    var pluginPanelOk = $('plugin-panel-ok');
    if (pluginPanelOk) pluginPanelOk.addEventListener('click', guard(closePluginPanel));
    var pluginPanelModal = $('plugin-panel-modal');
    if (pluginPanelModal) pluginPanelModal.addEventListener('click', guard(function (ev) {
      if (ev && ev.target === pluginPanelModal) closePluginPanel();
    }));
    var pluginOutputClose = $('plugin-output-close');
    if (pluginOutputClose) pluginOutputClose.addEventListener('click', guard(function () {
      hideModal($('plugin-output-modal'));
    }));
    var pluginOutputOk = $('plugin-output-ok');
    if (pluginOutputOk) pluginOutputOk.addEventListener('click', guard(function () {
      hideModal($('plugin-output-modal'));
    }));
    var pluginOutputModal = $('plugin-output-modal');
    if (pluginOutputModal) pluginOutputModal.addEventListener('click', guard(function (ev) {
      if (ev && ev.target === pluginOutputModal) hideModal($('plugin-output-modal'));
    }));

    var perms = $('agent-default-perms');
    if (perms) perms.addEventListener('change', guard(function () {
      var full = perms.value === 'full';
      return rpc('agentDefaultsSave', { fullAccess: full }).then(function (res) {
        if (!res) {
          if (agentSettingsData && agentSettingsData.defaults) {
            perms.value = agentSettingsData.defaults.fullAccess ? 'full' : 'ask';
          }
          return null;
        }
        if (agentSettingsData) {
          agentSettingsData.defaults = { fullAccess: full };
        }
        renderAgentSettings(agentSettingsData);
        toast('ok', full ? 'New agents start with full access' : 'New agents ask before acting');
        return res;
      });
    }));

    var wsCollapse = $('workspace-collapse');
    if (wsCollapse) wsCollapse.addEventListener('click', guard(toggleWorkspace));

    var wsTitle = $('side-workspace');
    if (wsTitle) {
      wsTitle.addEventListener('focus', guard(function () {
        wsTitle.isEditing = true;
      }));
      wsTitle.addEventListener('blur', guard(saveWorkspaceTitle));
      wsTitle.addEventListener('keydown', guard(function (ev) {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          if (wsTitle.blur) wsTitle.blur();
          else saveWorkspaceTitle();
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          wsTitle.isEditing = false;
          applyWorkspaceTitle();
          if (wsTitle.blur) wsTitle.blur();
        }
      }));
    }

    var stripCmd = $('strip-command');
    if (stripCmd) stripCmd.addEventListener('click', guard(function () {
      if (anyModalOpen() || paletteVisible()) return null;
      return onQuickCommandMain();
    }));
    bindQuickCommands();


    ['back', 'forward', 'reload'].forEach(function (action) {
      var button = $('browser-' + action);
      button.addEventListener('click', guard(function () {
        if (!button.disabled && browser.loadedUrl && browserSlot()) {
          $('browser-url').value = browser.url;
          return call('browserNavigate', { action: action });
        }
      }));
    });
    $('browser-open').addEventListener('click', guard(onBrowserOpen));
    $('browser-engine').addEventListener('change', guard(onEngineChange));
    $('browser-url').addEventListener('keydown', guard(function (ev) {
      if (ev.key === 'Enter') onBrowserOpen();
      if (ev.key === 'Escape') $('browser-url').value = browser.url;
    }));

    $('search-form').addEventListener('submit', guard(runSearch));

    $('tab-new').addEventListener('click', guard(toggleTabMenu));

    /* handoff modal */
    $('handoff-close').addEventListener('click', guard(function () {
      hideModal($('handoff-modal'));
    }));
    $('handoff-cancel').addEventListener('click', guard(function () {
      hideModal($('handoff-modal'));
    }));
    $('handoff-start').addEventListener('click', guard(startHandoff));
    $('handoff-modal').addEventListener('click', guard(function (ev) {
      if (ev && ev.target === $('handoff-modal')) hideModal($('handoff-modal'));
    }));

    $('fallback-close').addEventListener('click', guard(function () {
      hideModal($('fallback-modal'));
    }));
    $('fallback-cancel').addEventListener('click', guard(function () {
      hideModal($('fallback-modal'));
    }));
    $('fallback-save').addEventListener('click', guard(saveFallback));
    $('fallback-modal').addEventListener('click', guard(function (ev) {
      if (ev && ev.target === $('fallback-modal')) hideModal($('fallback-modal'));
    }));

    var teamModal = $('team-modal');
    if (teamModal) teamModal.addEventListener('click', guard(function (ev) {
      if (ev && ev.target === teamModal) hideModal(teamModal);
    }));

    var handoffTargetButton = $('handoff-target');
    if (handoffTargetButton) {
      handoffTargetButton.addEventListener('click', guard(function (ev) {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        toggleHandoffPicker();
      }));
      handoffTargetButton.addEventListener('keydown', guard(function (ev) {
        if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
        ev.preventDefault();
        openHandoffPicker();
      }));
    }
    var handoffTargetMenu = $('handoff-target-menu');
    if (handoffTargetMenu) {
      handoffTargetMenu.addEventListener('keydown', guard(handoffPickerKeydown));
    }

    var confirmOk = $('confirm-ok');
    if (confirmOk) confirmOk.addEventListener('click', guard(function () {
      settleConfirm(true);
    }));
    var confirmCancel = $('confirm-cancel');
    if (confirmCancel) confirmCancel.addEventListener('click', guard(function () {
      settleConfirm(false);
    }));
    var confirmClose = $('confirm-close');
    if (confirmClose) confirmClose.addEventListener('click', guard(function () {
      settleConfirm(false);
    }));
    var confirmModal = $('confirm-modal');
    if (confirmModal) confirmModal.addEventListener('click', guard(function (ev) {
      if (ev && ev.target === confirmModal) settleConfirm(false);
    }));

    document.addEventListener('click', function (ev) {
      var picker = $('handoff-target-picker');
      if (picker && ev.target && !picker.contains(ev.target)) closeHandoffPicker();
      if (sessionMenuNode && ev.target && !sessionMenuNode.contains(ev.target)) {
        closeSessionMenu();
      }
    });

    var sendClose = $('agent-send-close');
    if (sendClose) sendClose.addEventListener('click', guard(function () {
      hideModal($('agent-send-modal'));
    }));
    var sendCancel = $('agent-send-cancel');
    if (sendCancel) sendCancel.addEventListener('click', guard(function () {
      hideModal($('agent-send-modal'));
    }));
    var sendOk = $('agent-send-ok');
    if (sendOk) sendOk.addEventListener('click', guard(sendToWorker));
    var sendModal = $('agent-send-modal');
    if (sendModal) sendModal.addEventListener('click', guard(function (ev) {
      if (ev && ev.target === sendModal) hideModal(sendModal);
    }));

    var gcPreview = $('gc-preview');
    if (gcPreview) gcPreview.addEventListener('click', guard(previewGc));
    var gcClose = $('gc-close');
    if (gcClose) gcClose.addEventListener('click', guard(function () { hideModal($('gc-modal')); }));
    var gcCancel = $('gc-cancel');
    if (gcCancel) gcCancel.addEventListener('click', guard(function () { hideModal($('gc-modal')); }));
    var gcRun = $('gc-run');
    if (gcRun) gcRun.addEventListener('click', guard(runGc));
    var workersRefresh = $('workers-refresh');
    if (workersRefresh) workersRefresh.addEventListener('click', guard(function () {
      loadWorkers();
    }));
    var radios = document.querySelectorAll('#handoff-modal .radio-row');
    for (var r = 0; r < radios.length; r++) {
      (function (row) {
        row.addEventListener('click', guard(function () {
          setHandoffContext(row.dataset ? row.dataset.context : 'focused');
        }));
      })(radios[r]);
    }

    /* custom CLI modal */
    $('cmd-close').addEventListener('click', guard(function () { hideModal($('cmd-modal')); }));
    $('cmd-cancel').addEventListener('click', guard(function () { hideModal($('cmd-modal')); }));
    $('cmd-start').addEventListener('click', guard(startCmd));
    $('cmd-modal').addEventListener('click', guard(function (ev) {
      if (ev && ev.target === $('cmd-modal')) hideModal($('cmd-modal'));
    }));
    $('cmd-line').addEventListener('keydown', guard(function (ev) {
      if (ev.key === 'Enter') startCmd();
    }));

    window.addEventListener('focus', function () {
      if (document.activeElement === document.body) focusTerm(activeTab);
      readOnScreen();
    });
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) readOnScreen();
    });

    /* WebKitGTK sometimes keeps DOM focus on the body after a tab switch.
       Any plain typing then goes nowhere, so pull focus back to the pty. */
    document.addEventListener('keydown', function (ev) {
      if (ev.target !== document.body || document.activeElement !== document.body ||
          ev.metaKey || ev.ctrlKey || ev.altKey || ev.key.length !== 1 ||
          !activeTab || activeTab.kind !== 'terminal' || paletteVisible() || anyModalOpen()) return;
      focusTerm(activeTab);
    }, true);

    var railAgents = $('rail-agents');
    if (railAgents) {
      railAgents.addEventListener('click', guard(function () {
        setHistoryCollapsed(!(document.getElementById('app') || {}).classList.contains('hist-collapsed'));
      }));
    }

    $('history-rescan').addEventListener('click', guard(loadHistory));
    $('history-search').addEventListener('input', guard(onHistorySearch));

    var historyFilter = $('history-filter');
    if (historyFilter) historyFilter.addEventListener('click', guard(function () {
      var box = $('history-agents');
      setHistoryFilter(!(box && !box.hidden));
    }));

    var historySort = $('history-sort');
    if (historySort) historySort.addEventListener('click', guard(toggleHistorySort));

    var collapseAll = $('history-collapse-all');
    if (collapseAll) collapseAll.addEventListener('click', guard(toggleAllHistoryGroups));

    var scopeBox = $('history-scope');
    if (scopeBox && scopeBox.children) {
      for (var s = 0; s < scopeBox.children.length; s++) {
        (function (chip) {
          var scope = chip.dataset ? chip.dataset.scope : null;
          if (!scope) return;
          chip.addEventListener('click', guard(function () {
            if (hist.scope === scope) return;
            hist.scope = scope;
            storeSet('omnix.histScope2', scope);
            return loadSessions();
          }));
        })(scopeBox.children[s]);
      }
    }

    $('history-collapse').addEventListener('click', guard(function () {
      setHistoryCollapsed(true);
    }));

    $('palette-input').addEventListener('keydown', guard(onPaletteKey));
    $('palette-input').addEventListener('input', guard(onPaletteInput));
    $('palette').addEventListener('mousedown', guard(function (ev) {
      if (ev && ev.target === $('palette')) paletteClose();
    }));

    document.addEventListener('keydown', guard(onGlobalKey), true);

    window.addEventListener('resize', guard(function () {
      if (activeTab && activeTab.kind === 'terminal') {
        var panes = activeTab.group ? activeTab.group.panes : [activeTab];
        for (var j = 0; j < panes.length; j++) scheduleFit(panes[j]);
      }
      syncBrowser();
    }));

    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(guard(syncBrowser)).observe($('browser-native'));
    }

    if (window.matchMedia) {
      try {
        var scheme = window.matchMedia('(prefers-color-scheme: light)');
        var onScheme = function () { refreshTermThemes(); };
        if (scheme.addEventListener) scheme.addEventListener('change', onScheme);
        else if (scheme.addListener) scheme.addListener(onScheme);
      } catch (err) { /* older webkit */ }
    }
  }

  function boot() {
    UI_LANG = readLang();
    if (document.body) collectStaticLabels(document.body);
    paintStaticLabels();
    wirePreferences();
    wire();
    renderTabs();
    var histCollapsed = storeGet('omnix.histCollapsed');
    setHistoryCollapsed(histCollapsed === null ? true : histCollapsed === '1');
    setHistoryFilter(storeGet('omnix.histFilter') === '1');
    renderHistory();

    refreshAppInfo().then(function () { checkUpdates(false); });
    refreshStatus().then(refreshProjects);
    startMemoryPoll();
    startUsageLocal();
    startWorkingSpin();
    var awakeSaved = 'off';
    try { awakeSaved = localStorage.getItem('omnix.keepAwake') || 'off'; } catch (err) { /* none */ }
    if (awakeSaved !== 'on' && awakeSaved !== 'agent') awakeSaved = 'off';
    setAwake(awakeSaved, true);
    setInterval(function () { checkUpdates(false); }, 6 * 60 * 60 * 1000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
