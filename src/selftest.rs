//! Headless end-to-end check for the app shell.
//!
//! Enabled with `OMNIX_SELFTEST=1`. The embedded UI is loaded for real, then driven
//! through `window.ipc`, so the WebView, the IPC bridge, the assets and every Rust
//! command run together without needing a screenshot or a human.

use std::fs;
use std::path::Path;

/// The GUI check needs one transcript it can index and search no matter what
/// the developer's real history looks like. Seeded only under OMNIX_SELFTEST.
pub fn seed(root: &Path) {
    let dir = root.join(".omnix").join("transcripts").join("codex");
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let body = "{\"role\":\"user\",\"text\":\"selftest needle\"}\n\
                {\"role\":\"assistant\",\"text\":\"blank restore path\"}\n";
    let _ = fs::write(dir.join("selftest.jsonl"), body);
    let _ = fs::write(dir.join("selftest.png"), include_bytes!("../app/logo.png"));
}

pub const JS: &str = r#"
(async () => {
  const outer = window.__omnix || {};
  const originalReply = outer.reply || function () {};
  const originalEmit = outer.emit || function () {};
  const waiting = new Map();
  let next = 9000;
  const ptyChunks = [];
  let ptyKey = 'selftest-pane';

  window.__omnix = Object.assign({}, outer, {
    reply(id, ok, payload) {
      const entry = waiting.get(id);
      if (entry) {
        waiting.delete(id);
        entry.resolve({ ok, payload: safeParse(payload) });
        return;
      }
      originalReply(id, ok, payload);
    },
    emit(event, payload) {
      if (event === 'ptyData') {
        const data = safeParse(payload);
        if (data && data.paneKey === ptyKey) ptyChunks.push(data.dataBase64 || '');
        return;
      }
      originalEmit(event, payload);
    },
  });

  function safeParse(text) {
    if (typeof text !== 'string') return text;
    try { return JSON.parse(text); } catch (e) { return null; }
  }

  function ask(cmd, args) {
    return new Promise(function (resolve) {
      const id = next++;
      waiting.set(id, { resolve: resolve });
      setTimeout(function () {
        if (waiting.has(id)) {
          waiting.delete(id);
          resolve({ ok: false, payload: { code: 'timeout', message: cmd } });
        }
      }, 180000);
      window.ipc.postMessage(JSON.stringify({ id: id, cmd: cmd, args: args || {} }));
    });
  }

  const steps = [];
  function record(step, ok, detail) {
    steps.push({ step: step, ok: ok, detail: detail });
    window.ipc.postMessage(JSON.stringify({
      id: 1,
      cmd: 'selftest',
      args: { step: step, ok: ok, detail: detail },
    }));
  }

  try {
    const info = await ask('appInfo', {});
    record('appInfo', info.ok && !!(info.payload && info.payload.version),
      JSON.stringify(info.payload));

    const lang = document.getElementById('setup-lang');
    const notify = document.getElementById('setup-notify');
    const welcome = document.querySelector('#setup-step-0 h3');
    const change = (node, value) => {
      node.value = value;
      node.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const savedLanguage = lang.value;
    const savedNotify = notify.value;
    const tone = document.getElementById('setup-sound');
    const settingsTone = document.getElementById('settings-sound');
    const savedTone = tone.value;
    change(lang, 'id');
    const Indonesian = welcome.textContent === 'Selamat datang di Omnix' &&
      document.querySelector('#setup-step-1 h3').textContent === 'Buka proyek' &&
      document.getElementById('settings-lang').value === 'id';
    change(notify, 'desktop');
    change(tone, 'bell');
    const settingsNotify = document.getElementById('settings-notify');
    const synced = settingsNotify.value === 'desktop' && /desktop saja/.test(notify.selectedOptions[0].textContent) &&
      settingsTone.value === 'bell' && tone.selectedOptions[0].textContent === 'Lonceng';
    change(settingsNotify, 'off');
    change(lang, 'en');
    const prefs = document.getElementById('setup-step-3');
    record('setupPreferences', [lang, notify, tone].every((control) => prefs.contains(control)) &&
      !document.getElementById('setup-step-0').contains(lang) && Indonesian && synced &&
      notify.value === 'off' && welcome.textContent === 'Welcome to Omnix',
      'preferences belong to a later step and stay in sync with Settings');
    change(lang, savedLanguage);
    change(settingsNotify, savedNotify);
    change(settingsTone, savedTone);

    /* Linux WebKitGTK smears and unlinks backdrop-filter layers. Keep the
       blur off there, and prove the tab menu still sits above the terminal,
       while an open modal blocks the top-bar Command button behind its backdrop
       without hiding the window controls. */
    const layers = (function () {
      const strip = document.getElementById('tabstrip');
      const menu = document.getElementById('tab-new-menu');
      const btn = document.getElementById('tab-new');
      const cmd = document.getElementById('strip-command');
      const modal = document.getElementById('confirm-modal');
      const closeBtn = document.getElementById('win-close');
      const cs = getComputedStyle(strip);
      const blur = cs.backdropFilter || cs.webkitBackdropFilter || '';
      // The first-run wizard may open on a fresh home; it is not what this
      // step measures, so it steps aside while the layers are checked.
      const setup = document.getElementById('setup-modal');
      const setupWasHidden = setup ? setup.hidden : true;
      if (setup) setup.hidden = true;
      btn.click();
      const item = menu.querySelector('.menu-item');
      const rect = item ? item.getBoundingClientRect() : null;
      const hit = rect ? document.elementFromPoint(rect.left + 10, rect.top + 10) : null;
      const onTop = !!(item && (hit === item || item.contains(hit)));
      const who = hit ? (hit.id || hit.className || hit.tagName) : (rect ? 'none@' + Math.round(rect.left) + ',' + Math.round(rect.top) : 'noitem');
      menu.hidden = true;

      let modalCoversCmd = false;
      let winControlsOnTop = false;
      let cmdHitWho = 'missing';
      if (cmd && modal) {
        const wasHidden = modal.hidden;
        modal.hidden = false;
        const cmdRect = cmd.getBoundingClientRect();
        const cmdHit = cmdRect.width > 0 && cmdRect.height > 0
          ? document.elementFromPoint(cmdRect.left + cmdRect.width / 2, cmdRect.top + cmdRect.height / 2)
          : null;
        modalCoversCmd = !!(cmdHit && cmdHit !== cmd && !cmd.contains(cmdHit));
        cmdHitWho = cmdHit ? (cmdHit.id || cmdHit.className || cmdHit.tagName) : 'none';
        if (closeBtn) {
          const winRect = closeBtn.getBoundingClientRect();
          const winHit = winRect.width > 0 && winRect.height > 0
            ? document.elementFromPoint(winRect.left + winRect.width / 2, winRect.top + winRect.height / 2)
            : null;
          winControlsOnTop = !!(winHit && (winHit === closeBtn || closeBtn.contains(winHit)));
        }
        modal.hidden = wasHidden;
      }
      if (setup) setup.hidden = setupWasHidden;

      return {
        blur: blur,
        onTop: onTop,
        who: String(who),
        modalCoversCmd: modalCoversCmd,
        winControlsOnTop: winControlsOnTop,
        cmdHitWho: String(cmdHitWho),
      };
    })();
    const noBlur = !info.payload || info.payload.platform !== 'linux' || layers.blur === 'none';
    record('layers', noBlur && layers.onTop && layers.modalCoversCmd && layers.winControlsOnTop,
      'tabstrip=' + layers.blur + ' menuHit=' + layers.onTop +
      (layers.onTop ? '' : ' hit=' + layers.who) +
      ' modalCoversCmd=' + layers.modalCoversCmd + '(' + layers.cmdHitWho + ')' +
      ' winControlsOnTop=' + layers.winControlsOnTop);

    const status = await ask('status', {});
    record('status', status.ok && Array.isArray(status.payload.workspaces) &&
      Array.isArray(status.payload.conflicts), status.payload);

    const index = await ask('historyIndex', {});
    record('historyIndex', index.ok && index.payload.files >= 1,
      index.ok ? 'files=' + index.payload.files + ' messages=' + index.payload.messages : index.payload);

    const scan = await ask('historyScan', {});
    record('historyScan', scan.ok && Array.isArray(scan.payload.agents),
      scan.ok ? 'agents=' + scan.payload.agents.length + ' files=' + scan.payload.files : JSON.stringify(scan.payload));

    const listing = await ask('historySessions', { scope: 'all', limit: 5 });
    const listed = (listing.ok && listing.payload.sessions) || [];
    record('historySessions', listing.ok && Array.isArray(listed),
      listing.ok ? 'sessions=' + listed.length + ' first=' + (listed[0] ? listed[0].agent : '-') : JSON.stringify(listing.payload));

    const proj = await ask('historyProjects', { limit: 10 });
    const projects = (proj.ok && proj.payload.projects) || [];
    record('historyProjects', proj.ok && Array.isArray(projects) && projects.every(p => typeof p.name === 'string'),
      proj.ok ? 'projects=' + projects.length + ' first=' + (projects[0] ? projects[0].name : '-') : JSON.stringify(proj.payload));

    const search = await ask('historySearch', { query: 'selftest needle', limit: 5 });
    const hits = (search.ok && search.payload.hits) || [];
    record('historySearch', search.ok && hits.some((h) => h.resumeCommand.indexOf('resume') >= 0),
      hits.length ? hits.map((h) => h.resumeCommand).join(' | ') : 'no hits');

    const blocked = await ask('browserOpen', { url: 'file:///etc/passwd', rect: { x: 0, y: 0, width: 10, height: 10 } });
    record('browserBlockedScheme', blocked.ok && blocked.payload.ok === false && blocked.payload.code === 'blocked_scheme',
      blocked.payload && blocked.payload.code);

    const spawn = await ask('ptySpawn', { paneKey: ptyKey });
    record('ptySpawn', spawn.ok && spawn.payload.pid > 0, spawn.ok ? 'pid=' + spawn.payload.pid : spawn.payload);

    if (spawn.ok) {
      const summary = await ask('memory', {});
      const mem = await ask('memory', { details: true });
      const panes = (mem.ok && mem.payload.panes) || [];
      const own = panes.filter((p) => p.pid === spawn.payload.pid);
      record('memory', summary.ok && summary.payload.panes === null &&
        summary.payload.app.rss > 0 && mem.ok && own.length === 1,
        mem.ok ? 'app=' + mem.payload.app.rss + ' panes=' + panes.length : mem.payload);
      await ask('ptyWrite', { paneKey: ptyKey, data: "printf 'selftest-pty-marker\\n'\n" });
      await new Promise((r) => setTimeout(r, 1200));
      const text = ptyChunks.join('');
      record('ptyData', text.length > 0, 'chunks=' + ptyChunks.length);
      const killed = await ask('ptyKill', { paneKey: ptyKey });
      record('ptyKill', killed.ok, killed.ok ? 'killed' : killed.payload);
    }

    const fetched = await ask('browserFetch', { url: 'https://example.com', dump: 'markdown' });
    const body = (fetched.ok && fetched.payload.text) || '';
    record('browserFetch', body.toLowerCase().indexOf('example') >= 0,
      fetched.ok ? 'chars=' + body.length : fetched.payload);

    const navUrl = 'https://example.com/omnix-nav';
    window.__omnix.emit('browserNav', JSON.stringify({ url: navUrl, open: true }));
    /* The status line that used to echo the URL was removed with the usage
       strip (933c9c2); prove the event instead through what it drives: the
       Browser panel is shown and its address field holds the new URL. */
    const navStart = Date.now();
    const navState = () => {
      const pane = document.querySelector('.pane[data-kind="browser"]');
      const input = document.getElementById('browser-url');
      return { pane: pane ? (pane.hidden ? 'hidden' : 'visible') : 'missing', url: input ? input.value : '' };
    };
    while ((navState().pane !== 'visible' || navState().url !== navUrl) && Date.now() - navStart < 5000) {
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 300));
    const nav = navState();
    const navToasts = Array.from(document.querySelectorAll('#toasts .toast-error, #toasts .toast-warn'))
      .map((t) => t.textContent);
    record('browserNav', nav.pane === 'visible' && nav.url === navUrl && navToasts.length === 0,
      'pane=' + nav.pane + ' url=' + nav.url + (navToasts.length ? ' toasts=' + navToasts.join(' | ') : ''));
    const navClosed = await ask('browserClose', {});
    record('browserNavClose', navClosed.ok === true, JSON.stringify(navClosed.payload));

    const opened = await ask('browserOpen', {
      url: 'https://example.com',
      rect: { x: 0, y: 0, width: 320, height: 200 },
    });
    record('browserOpen', opened.ok && opened.payload.url === 'https://example.com',
      JSON.stringify(opened.payload));
    await new Promise((r) => setTimeout(r, 800));
    const closed = await ask('browserClose', {});
    record('browserClose', closed.ok === true, JSON.stringify(closed.payload));

    const awakeOn = await ask('keepAwake', { mode: 'on' });
    record('keepAwakeOn', awakeOn.ok && awakeOn.payload.mode === 'on' &&
      (awakeOn.payload.active === true || !!awakeOn.payload.error), JSON.stringify(awakeOn.payload));
    const awakeAgent = await ask('keepAwake', { mode: 'agent' });
    record('keepAwakeAgentIdle', awakeAgent.ok && awakeAgent.payload.active === false,
      JSON.stringify(awakeAgent.payload));
    const awakeOff = await ask('keepAwake', { mode: 'off' });
    record('keepAwakeOff', awakeOff.ok && awakeOff.payload.active === false, JSON.stringify(awakeOff.payload));

    const fsRoot = info.payload && info.payload.root;
    const fsTop = await ask('fsList', { root: fsRoot, path: '' });
    record('filesList', fsTop.ok && Array.isArray(fsTop.payload.entries), JSON.stringify(fsTop.payload).slice(0, 200));
    const fsOut = await ask('fsList', { root: fsRoot, path: '../' });
    record('filesStayInside', !fsOut.ok, JSON.stringify(fsOut.payload).slice(0, 200));
    const sample = '.omnix/transcripts/codex/selftest.';
    const source = await ask('fsPreview', { root: fsRoot, path: sample + 'jsonl' });
    const outside = await ask('fsPreview', { root: fsRoot, path: '../' });
    record('filePreview', source.ok && source.payload.text.includes('selftest needle') && !outside.ok, 'UTF-8 and project boundary');
    const picture = await ask('fsPreview', { root: fsRoot, path: sample + 'png' });
    const image = new Image();
    if (picture.ok) {
      image.src = 'data:' + picture.payload.mime + ';base64,' + picture.payload.data;
      await image.decode();
    }
    record('imagePreview', picture.ok && image.naturalWidth > 0 && image.naturalWidth === picture.payload.width && image.naturalHeight === picture.payload.height, image.naturalWidth + 'x' + image.naturalHeight);
    const fsStatus = await ask('fsStatus', { root: fsRoot });
    record('filesStatus', fsStatus.ok && typeof fsStatus.payload.repo === 'boolean', JSON.stringify(fsStatus.payload).slice(0, 200));
    const fsFind = await ask('fsSearch', { root: fsRoot, query: 'x', mode: 'names' });
    record('filesSearch', fsFind.ok && Array.isArray(fsFind.payload.results), JSON.stringify(fsFind.payload).slice(0, 200));

    const layoutPath = fsRoot + '/.omnix/transcripts';
    const pinsBefore = await ask('projects', {});
    if (pinsBefore.ok && !pinsBefore.payload.projects.some(p => p.path === layoutPath)) {
      const added = await ask('projectAdd', {path: layoutPath, kind: 'folder'});
      if (added.ok) {
        document.getElementById('workspace-refresh').click();
        const selector = '.proj-row .proj-remove';
        const until = Date.now() + 3000;
        const button = () => Array.from(document.querySelectorAll(selector)).find(b => b.closest('.proj-row').getAttribute('aria-label').endsWith(added.payload.path));
        while (!button() && Date.now() < until) await new Promise(r => setTimeout(r, 25));
        const close = button(), body = close && close.parentElement.querySelector('.proj-body');
        const a = close && close.getBoundingClientRect(), b = body && body.getBoundingClientRect();
        record('folderRemoveInline', !!(a && b && a.width && b.width && a.left >= b.right && a.top < b.bottom && a.bottom > b.top), 'remove beside folder name');
        await ask('projectRemove', {path: added.payload.path});
      }
    }

    const analytics = await ask('usageAnalytics', { days: 30 });
    record('usageAnalytics', analytics.ok && Array.isArray(analytics.payload.rows) && analytics.payload.rows.every(row =>
      !('cwd' in row) && !('sessionId' in row) && !('file_path' in row)), 'aggregate rows only');
    const invalidPeriod = await ask('usageAnalytics', { days: 36500 });
    record('usageAnalyticsRange', !invalidPeriod.ok, 'unsupported range rejected');
    document.getElementById('usage-details').click();
    const dashboard = document.getElementById('analytics-modal');
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const bounds = dashboard.getBoundingClientRect();
    record('usageDashboardVisible', !dashboard.hidden && bounds.width > 0 && bounds.height > 0 &&
      dashboard.contains(document.getElementById('analytics-totals')) && dashboard.contains(document.getElementById('analytics-chart')),
      Math.round(bounds.width) + 'x' + Math.round(bounds.height));

    const failed = steps.filter((s) => !s.ok).length;
    record('done', failed === 0, failed + ' failed of ' + steps.length);
  } catch (err) {
    record('done', false, String(err));
  }
})();
"#;
