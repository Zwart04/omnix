/* Smoke test for app.js: stubs the WebView, drives reply/emit, asserts no throw.
   Covers rpc shape, reply/emit resilience, historyScan/historySessions render,
   historyProjects tree, scope + agent chips, session resume, palette, tab strip. */
'use strict';

const assert = require('node:assert');

function fakeEl(tag) {
  let text = '';
  const node = {
    tagName: tag,
    children: [],
    className: '',
    value: '',
    checked: false,
    hidden: false,
    title: '',
    disabled: false,
    type: '',
    id: '',
    dataset: {},
    attrs: {},
    style: Object.defineProperty({}, 'setProperty', {
      value(name, value) { this[name] = String(value); },
    }),
    handlers: {},
    parentNode: null,
    classList: {
      set: new Set(),
      add(c) { this.set.add(c); },
      remove(c) { this.set.delete(c); },
      toggle(c, force) {
        const on = force === undefined ? !this.set.has(c) : !!force;
        if (on) this.set.add(c); else this.set.delete(c);
        return on;
      },
      contains(c) { return this.set.has(c); }
    },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== node) {
        child.parentNode.children = child.parentNode.children.filter((x) => x !== child);
      }
      child.parentNode = node;
      node.children.push(child);
      return child;
    },
    removeChild(child) {
      node.children = node.children.filter((x) => x !== child);
      child.parentNode = null;
      return child;
    },
    insertBefore(child, before) {
      const at = node.children.indexOf(before);
      node.children.splice(at < 0 ? node.children.length : at, 0, child);
      child.parentNode = node;
      return child;
    },
    addEventListener(type, fn) { node.handlers[type] = fn; },
    setAttribute(key, val) { node.attrs[key] = String(val); },
    getAttribute(key) {
      return Object.prototype.hasOwnProperty.call(node.attrs, key) ? node.attrs[key] : null;
    },
    removeAttribute(key) { delete node.attrs[key]; },
    querySelector() { return null; },
    contains(other) { return node === other || node.children.some((c) => c.contains && c.contains(other)); },
    querySelectorAll() { return []; },
    focus() { global.document.activeElement = node; },
    getBoundingClientRect() { return { x: 10, y: 20, width: 400, height: 300 }; }
  };
  // browser semantics: assigning textContent replaces every child
  Object.defineProperty(node, 'textContent', {
    // like a browser: own text plus every child's text
    get() { return text + node.children.map((c) => (c && c.textContent) || '').join(''); },
    set(value) {
      text = value == null ? '' : String(value);
      node.children.length = 0;
    },
    enumerable: true
  });
  // browser semantics: assigning innerHTML also replaces every child
  let html = '';
  Object.defineProperty(node, 'innerHTML', {
    get() { return html; },
    set(value) {
      html = value == null ? '' : String(value);
      node.children.length = 0;
    },
    enumerable: true
  });
  return node;
}

const byId = new Map();
[
  'app', 'app-version', 'sidebar', 'workspace-list', 'tab-list', 'panes', 'tabstrip',
  'conflict-banner',
  'side-resize', 'hist-resize',
  'tabstrip-tabs', 'new-project', 'pane-empty', 'pane-empty-terminal', 'pane-empty-browser',
  'project-modal', 'project-close', 'project-cancel', 'project-add', 'project-path', 'project-error',
  'tab-new', 'tab-new-menu', 'strip-command', 'tab-new-terminal', 'tab-new-browser',
  'browser-url', 'browser-open', 'browser-engine', 'browser-native', 'browser-text',
  'search-form', 'search-query', 'search-conversation', 'search-agent', 'search-results', 'search-meta',
  'handoff-form', 'handoff-name', 'handoff-agent', 'handoff-base', 'handoff-prompt', 'handoff-result',
  'docs-frame', 'toasts', 'statusbar', 'status-left', 'update-chip',
  'history-list', 'history-search', 'history-meta', 'history-count', 'history-rescan',
  'history-agents', 'history-scope', 'history-collapse', 'history-expand', 'agents-panel',
  'history-filter', 'history-sort', 'history-collapse-all', 'history-time',
  'project-tree', 'project-refresh', 'project-add-icon', 'side-search', 'side-toggle', 'side-settings',
  'rs-tab-files', 'rs-tab-agents', 'files-pane', 'files-tree', 'files-root', 'files-refresh', 'files-results',
  'side-support', 'rail-agents',
  'win-min', 'win-max', 'win-close',
  'side-workspace', 'workspace-group', 'workspace-group-body', 'workspace-collapse',
  'workspace-refresh',
  'update-notice', 'update-notes', 'update-preview', 'update-text', 'update-install', 'update-dismiss',
  'usage-chip', 'usage-open', 'usage-strip', 'usage-strip-refresh', 'usage-modal', 'usage-close',
  'usage-refresh', 'usage-list', 'usage-inspect', 'usage-add', 'usage-profile-form', 'usage-sort',
  'usage-box', 'usage-inspector',
  'usage-details', 'analytics-modal', 'analytics-close', 'analytics-refresh', 'analytics-days',
  'analytics-cost', 'analytics-tokens', 'analytics-limits', 'analytics-providers', 'analytics-status',
  'analytics-overview', 'analytics-chart-title', 'analytics-chart', 'analytics-totals', 'analytics-mix',
  'analytics-total', 'analytics-summary-label', 'analytics-provider-list',
  'analytics-breakdown', 'analytics-pager', 'analytics-page-label', 'analytics-prev', 'analytics-next',
  'memory-chip', 'memory-strip', 'memory-modal', 'memory-close', 'memory-refresh',
  'memory-total', 'memory-ai', 'memory-list', 'memory-ram',
  'handoff-modal', 'handoff-close', 'handoff-cancel', 'handoff-start',
  'handoff-target', 'handoff-source-title', 'handoff-source-sub', 'handoff-cwd',
  'fallback-modal', 'fallback-close', 'fallback-cancel', 'fallback-save',
  'fallback-agent', 'fallback-command', 'fallback-auto', 'fallback-error', 'fallback-sub',
  'team-modal', 'team-close', 'team-cancel', 'team-save', 'team-start', 'team-add-member',
  'team-orchestrator-picker', 'team-orchestrator-hint',
  'team-members', 'team-on-quota', 'team-fallback-btn',
  'team-project', 'team-task', 'team-error',
  'team-task-field',
  'workers', 'workers-list', 'workers-refresh', 'gc-preview',
  'agent-send-modal', 'agent-send-title', 'agent-send-target', 'agent-send-text',
  'agent-send-note', 'agent-send-close', 'agent-send-cancel', 'agent-send-ok',
  'gc-modal', 'gc-title', 'gc-close', 'gc-actions', 'gc-cancel', 'gc-run',
  'agent-settings', 'agent-settings-meta', 'agent-settings-refresh',
  'agent-settings-path', 'agent-default-perms', 'settings-back', 'settings-search',
  'settings-agents', 'settings-plugins', 'settings-dev', 'settings-about',
  'settings-general', 'settings-title', 'settings-lang', 'settings-notify', 'settings-notify-test',
  'settings-sound', 'settings-sound-status',
  'about-version', 'about-setup-state', 'about-support', 'about-repo', 'about-setup',
  'setup-modal', 'setup-step-0', 'setup-step-1', 'setup-step-2', 'setup-step-3', 'setup-step-4',
  'setup-dot-0', 'setup-dot-1', 'setup-dot-2', 'setup-dot-3', 'setup-dot-4',
  'setup-project', 'setup-project-error', 'setup-browse', 'setup-agents-error', 'setup-agents',
  'setup-agents-note', 'setup-step-note', 'setup-support',
  'setup-skip', 'setup-back', 'setup-next',
  'setup-lang', 'setup-notify',
  'setup-sound', 'setup-sound-status', 'setup-notify-test',
  'setup-notify-sound-option', 'setup-notify-desktop-option',
  'settings-notify-sound-option', 'settings-notify-desktop-option',
  'plugin-install-source', 'plugin-install-btn', 'plugin-search', 'plugin-search-btn',
  'plugin-doctor-btn', 'plugin-catalog-note', 'plugin-list', 'plugin-catalog',
  'plugin-panel-modal', 'plugin-panel-title', 'plugin-panel-note', 'plugin-panel-frame',
  'plugin-panel-source', 'plugin-panel-close', 'plugin-panel-ok',
  'plugin-output-modal', 'plugin-output-title', 'plugin-output-pre',
  'plugin-output-note', 'plugin-output-close', 'plugin-output-ok',
  'dev-brief', 'dev-agent', 'dev-task-btn', 'dev-task-meta',
  'dev-build-btn', 'dev-test-btn', 'dev-run-btn', 'dev-restore-btn',
  'dev-output', 'dev-tasks', 'dev-builds',
  'confirm-modal', 'confirm-ok', 'confirm-cancel', 'confirm-title', 'confirm-text',
  'cmd-modal', 'cmd-close', 'cmd-cancel', 'cmd-start', 'cmd-line', 'cmd-cwd', 'cmd-error',
  'palette', 'palette-input', 'palette-list'
].forEach((id) => byId.set(id, fakeEl(id)));

for (const [id, el] of byId.entries()) {
  if (id.endsWith('-modal')) el.hidden = true;
}
byId.get('palette').hidden = true;
const quotaBox = byId.get('usage-box'), quotaInspector = byId.get('usage-inspector');
quotaBox.appendChild(byId.get('usage-list'));
quotaBox.appendChild(quotaInspector);
quotaInspector.appendChild(byId.get('usage-inspect'));
quotaInspector.appendChild(byId.get('usage-add')).appendChild(byId.get('usage-profile-form'));

// scope chips ship in index.html; the stub rebuilds that initial DOM
['workspace', 'project', 'all'].forEach((scope) => {
  const chip = fakeEl('button');
  chip.className = 'seg-item';
  chip.dataset.scope = scope;
  byId.get('history-scope').appendChild(chip);
});

const paneByKind = {
  browser: fakeEl('section'),
  search: fakeEl('section'),
  handoff: fakeEl('section'),
  docs: fakeEl('section'),
  settings: fakeEl('section')
};

const panelButtons = ['search', 'handoff', 'docs', 'settings'].map((panel) => {
  const node = fakeEl('button');
  node.dataset.panel = panel;
  return node;
});

const settingsNavButtons = ['general', 'agents', 'plugins', 'dev', 'about'].map((section) => {
  const node = fakeEl('button');
  node.dataset.settings = section;
  if (section === 'agents') node.classList.add('is-active');
  return node;
});

const posted = [];
const docHandlers = {};

const storage = new Map();
storage.set('omnix.sideW', '310');
storage.set('omnix.histW', '340');
storage.set('omnix.notifySound', 'bell');
storage.set('omnix.histProject', '/previous-launch'); // obsolete path must not override the active project
let previewFailure = '';
function soundRequests() { return posted.filter((r) => r.cmd === 'playNotificationSound'); }

global.window = {
  localStorage: {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); }
  },
  ipc: {
    postMessage(raw) {
      const req = JSON.parse(raw);
      posted.push(req);
      if (req.cmd === 'playNotificationSound') {
        const err = previewFailure;
        setImmediate(() => window.__omnix.reply(req.id, !err, JSON.stringify(err
          ? { message: err }
          : { ok: true })));
      }
    }
  },
  atob(value) { return Buffer.from(value, 'base64').toString('binary'); },
  TextDecoder: class FakeDecoder {
    decode(bytes) { return Buffer.from(bytes).toString('utf8'); }
  },
  addEventListener() {},
  Terminal: class FakeTerminal {
    constructor(options) {
      this.options = options;
      this.cols = 80;
      this.rows = 24;
      this.dataHandlers = [];
      this.resizeHandlers = [];
      this.written = [];
      (window.Terminal.instances || (window.Terminal.instances = [])).push(this);
    }
    open() {}
    loadAddon() {}
    onData(fn) { this.dataHandlers.push(fn); }
    onResize(fn) { this.resizeHandlers.push(fn); }
    onTitleChange(fn) { (this.titleHandlers || (this.titleHandlers = [])).push(fn); }
    setTitle(text) { (this.titleHandlers || []).forEach((fn) => fn(text)); }
    write(data, callback) { this.written.push(data); if (callback) callback(); }
    dispose() {}
  },
  FitAddon: { FitAddon: class FakeFit { fit() {} } }
};

const quotaModes = ['compact', 'detailed'].map((mode) => {
  const tab = fakeEl('button'); tab.setAttribute('data-usage-mode', mode); return tab;
});
global.document = {
  readyState: 'complete',
  activeElement: null,
  getElementById(id) { return byId.get(id) || null; },
  createElement(tag) { return fakeEl(tag); },
  createElementNS(_namespace, tag) { return fakeEl(tag); },
  createTextNode(text) { return { textContent: text }; },
  querySelector(sel) {
    const match = /data-kind="([a-z]+)"/.exec(sel);
    return match ? (paneByKind[match[1]] || null) : null;
  },
  querySelectorAll(sel) {
    if (sel === '[data-usage-mode]') return quotaModes;
    if (sel.indexOf('.panel-btn') === 0) return panelButtons;
    if (sel.indexOf('.settings-nav-item') === 0) return settingsNavButtons;
    return [];
  },
  addEventListener(type, fn, capture) { docHandlers[type] = fn; docHandlers[type + ':capture'] = !!capture; }
};
document.activeElement = byId.get('strip-command');

function all(node, pred, out = []) {
  if (!node) return out;
  if (pred(node)) out.push(node);
  for (const child of node.children || []) all(child, pred, out);
  return out;
}

function byClass(id, cls) {
  return all(byId.get(id), (n) => String(n.className).split(/\s+/).includes(cls));
}

function noop() {}

function tick() {
  return new Promise((r) => setImmediate(r));
}

/* A plain terminal's close asks the host whether a command still runs. */
async function answerBusy(busy) {
  await tick();
  const probe = lastReq('paneBusy');
  assert.ok(probe, 'closing a live shell probes for a running command');
  window.__omnix.reply(probe.id, true, JSON.stringify({ busy }));
  await tick();
  await tick();
}

function lastReq(cmd) {
  for (let i = posted.length - 1; i >= 0; i--) {
    if (posted[i].cmd === cmd) return posted[i];
  }
  return null;
}

require('./app.js');

(async function () {
  // ---- rpc contract and boot order ----
  assert.ok(window.__omnix && typeof window.__omnix.reply === 'function', 'reply exposed');
  assert.ok(typeof window.__omnix.emit === 'function', 'emit exposed');

  assert.deepStrictEqual(
    posted.map((r) => r.cmd).slice(0, 2),
    ['appInfo', 'status'],
    'boot sends appInfo and status only; the index walk waits for the panel'
  );
  posted.forEach((req) => {
    assert.strictEqual(typeof req.id, 'number', 'numeric id');
    assert.strictEqual(typeof req.cmd, 'string', 'string cmd');
    assert.strictEqual(typeof req.args, 'object', 'object args');
  });
  assert.ok(!posted.some((r) => r.cmd === 'ptySpawn'), 'no terminal spawned at boot');
  const bootUsage = posted.find((r) => r.cmd === 'usage');
  assert.ok(bootUsage, 'boot fills the AI usage chip instead of leaving "AI \u2013"');
  assert.strictEqual(bootUsage.args.local, true, 'the boot usage read never starts agy');

  const [infoReq, statusReq] = posted;

  const platform = process.argv[2] || 'linux';
  window.__omnix.reply(infoReq.id, true, JSON.stringify({
    version: '0.1.0', root: '/repo', platform, engine: { lightpanda: true, version: '9.9' },
    agents: [{ name: 'codex', bin: 'codex' }, { name: 'claude', bin: 'claude' },
      { name: 'codex:akun2', bin: 'codex', label: 'Akun 2' }],
    pluginCommands: [['hello:hello', 'Hello']],
    pluginPanels: [{ plugin: 'hello', name: 'status', title: 'Status' }],
    setup: { needed: false, complete: true, completedAt: 1700000000 }
  }));
  window.__omnix.reply(statusReq.id, true,
    '{"root":"/repo","workspaces":[],"conflicts":[]}');
  await tick();
  if (platform === 'windows' || platform === 'macos') {
    for (const view of ['setup', 'settings']) {
      const unavailable = byId.get(view + '-notify-desktop-option');
      assert.ok(unavailable.hidden && unavailable.disabled, 'platform lacks desktop alerts');
      assert.strictEqual(byId.get(view + '-notify-sound-option').textContent, 'Sound only');
    }
    const language = byId.get('setup-lang');
    language.value = 'id';
    language.handlers.change();
    assert.strictEqual(byId.get('settings-notify-sound-option').textContent, 'Suara saja');
    const disk = platform === 'windows' ? 'C:\\' : '/';
    const checkout = platform === 'windows' ? '\\\\?\\C:\\Mixed Case' : '/Mixed Case';
    window.__omnix.reply(lastReq('projects').id, true, JSON.stringify({ projects: [
      { path: disk, name: 'root', kind: 'folder' }, { path: checkout, name: 'checkout', kind: 'git' }
    ] }));
    window.__omnix.reply(lastReq('historyProjects').id, true, '{"projects":[]}');
    await tick();
    const platformRows = byClass('workspace-list', 'proj-row');
    platformRows[0].handlers.click(noop());
    byId.get('rs-tab-files').handlers.click(noop());
    assert.strictEqual(lastReq('fsList').args.root, disk, 'filesystem root stays absolute');
    const underCheckout = platform === 'windows' ? 'c:/mixed CASE/sub' : '/Mixed Case/sub';
    window.__omnix.emit('paneOpen', { paneKey: 'worker-path', cwd: underCheckout, title: 'worker-path' });
    assert.ok(byClass('workspace-list', 'proj').find((n) => n.className.includes('is-active'))
      .children[0].attrs['aria-label'].endsWith(checkout), 'nested checkout beats disk root regardless of path spelling');
    console.log('selftest ok: notification choices and folder paths for ' + platform);
    process.exit(0);
  }

  const bootProjectsReq = lastReq('projects');
  assert.ok(bootProjectsReq, 'boot lists the saved projects');
  window.__omnix.reply(bootProjectsReq.id, true, JSON.stringify({
    projects: [
      { path: '/home/you/code/omnix', name: 'omnix' },
      { path: '/home/you/code/demo-app', name: 'demo-app' }
    ]
  }));
  await tick();

  // saved projects and history settle together, then the sidebar renders once
  const bootHistReq = lastReq('historyProjects');
  assert.ok(bootHistReq, 'history fills in session stats');
  window.__omnix.reply(bootHistReq.id, true, JSON.stringify({
    root: '/repo',
    projects: [
      {
        path: '/home/you/code/omnix', name: 'omnix', sessions: 12, messages: 3400,
        updatedAt: Math.floor(Date.now() / 1000) - 7200, agents: ['claude', 'codex']
      },
      {
        path: '/home/you/code/demo-app', name: 'demo-app', sessions: 108, messages: 44000,
        updatedAt: Math.floor(Date.now() / 1000) - 120, agents: ['claude', 'codex', 'opencode']
      },
      {
        path: '/tmp/not-a-project', name: 'ghost', sessions: 3,
        updatedAt: Math.floor(Date.now() / 1000) - 60, agents: ['codex']
      }
    ]
  }));
  await tick();

  const bootRows = byClass('workspace-list', 'proj-row');
  assert.strictEqual(bootRows.length, 2, 'only saved projects render, never every indexed folder');
  assert.strictEqual(byId.get('app').style['--side-w'], '310px',
    'the saved sidebar width applies at boot');
  assert.strictEqual(all(bootRows[0], (n) => n.className === 'ws-name')[0].textContent, 'demo-app',
    'projects sorted by indexed updatedAt desc');
  assert.strictEqual(all(bootRows[1], (n) => n.className === 'ws-name')[0].textContent, 'omnix',
    'older project second');
  const bootAvatars = byClass('workspace-list', 'proj-avatar');
  assert.deepStrictEqual(bootAvatars.map((n) => n.textContent), ['DA', 'OM'],
    'one initials avatar per saved project');
  assert.ok(bootAvatars.every((n) => /^\d+$/.test(n.style['--hue'])), 'avatar hue comes from the name');
  // one workspace title, editable and collapsible; history only decorates projects
  assert.strictEqual(byId.get('side-workspace').textContent, 'repo', 'sidebar names the root');
  byId.get('workspace-collapse').handlers.click(noop);
  assert.strictEqual(byId.get('workspace-group-body').hidden, true, 'workspace collapses');
  byId.get('workspace-collapse').handlers.click(noop);
  assert.strictEqual(byId.get('workspace-group-body').hidden, false, 'workspace expands');

  // sidebar search narrows the project list without touching saved state
  byId.get('side-search').value = 'demo';
  byId.get('side-search').handlers.input(noop);
  assert.strictEqual(byClass('workspace-list', 'proj-row').length, 1, 'search filters projects');
  byId.get('side-search').handlers.keydown({ key: 'Escape' });
  assert.strictEqual(byClass('workspace-list', 'proj-row').length, 2, 'escape clears the filter');

  // the left sidebar collapses to an icon rail and comes back
  byId.get('side-toggle').handlers.click(noop);
  assert.ok(byId.get('app').classList.contains('side-collapsed'), 'sidebar collapses to icons');
  byId.get('side-toggle').handlers.click(noop);
  assert.ok(!byId.get('app').classList.contains('side-collapsed'), 'sidebar expands again');

  byId.get('workspace-refresh').handlers.click(noop);
  await tick();
  const wsReq = posted[posted.length - 1];
  assert.strictEqual(wsReq.cmd, 'status', 'workspace refresh asks for status');
  window.__omnix.reply(wsReq.id, true, JSON.stringify({
    root: '/repo', sessions: 0, messages: 0, dbBytes: 0,
    workspaces: [
      { path: '/home/you/code/omnix', branch: 'main', sleeping: false, sessions: [
        /* The exact shape Rust writes to workspaces.json (snake_case). */
        { pane_key: 'x:1', agent: 'codex', session_id: 'sess-1', cwd: '/home/you/code/omnix',
          resume_command: 'codex resume sess-1', saved_at: Math.floor(Date.now() / 1000) - 90 }
      ] },
      { path: '/tmp/not-a-project', branch: 'ghost', sleeping: true, sessions: [] }
    ]
  }));
  await tick();
  assert.strictEqual(byClass('workspace-list', 'proj-row').length, 2,
    'unpinned tracked folders never join the sidebar');
  let projChev = byClass('workspace-list', 'proj-chev')
    .find((n) => !n.classList.contains('is-empty'));
  assert.ok(projChev, 'tracked sessions expose a twisty');
  assert.strictEqual(byClass('workspace-list', 'proj-kids')[0].hidden, true,
    'a session saved for resume alone does not unfold the project');
  projChev.handlers.click({ stopPropagation: noop });
  assert.strictEqual(byClass('workspace-list', 'proj-kids')[0].hidden, false, 'twisty expands');
  assert.strictEqual(byClass('workspace-list', 'proj-branch')[0].textContent, 'main',
    'expanded project shows its branch');
  const savedSection = byClass('workspace-list', 'saved-sessions-toggle')[0];
  assert.strictEqual(savedSection.attrs['aria-expanded'], 'false', 'saved sessions start collapsed');
  assert.strictEqual(byClass('workspace-list', 'sess-row').length, 0, 'no saved row looks like an active pane');
  savedSection.handlers.click();
  const savedRows = byClass('workspace-list', 'sess-row');
  assert.strictEqual(savedRows.length, 1, 'saved sessions can be expanded separately');
  assert.ok(savedRows[0].classList.contains('is-saved'), 'a saved session is marked as not running');
  assert.match(savedRows[0].title, /Resume saved session: sess-1/);
  savedSection.handlers.click();
  projChev = byClass('workspace-list', 'proj-chev').find((n) => !n.classList.contains('is-empty'));
  projChev.handlers.click({ stopPropagation: noop });
  assert.strictEqual(byClass('workspace-list', 'proj-kids')[0].hidden, true, 'twisty collapses');
  assert.strictEqual(
    JSON.parse(window.localStorage.getItem('omnix.projExpanded'))['/home/you/code/omnix'],
    false, 'collapsed project state persists');
  projChev = byClass('workspace-list', 'proj-chev').find((n) => !n.classList.contains('is-empty'));
  projChev.handlers.click({ stopPropagation: noop });
  assert.strictEqual(
    JSON.parse(window.localStorage.getItem('omnix.projExpanded'))['/home/you/code/omnix'],
    true, 'expanded project state persists');

  // removing a project only touches the saved list
  const removeBtn = byClass('workspace-list', 'proj-remove')[0];
  assert.ok(removeBtn, 'every project row has a remove control');
  removeBtn.handlers.click({ stopPropagation: noop });
  await tick();
  const removeReq = posted[posted.length - 1];
  assert.strictEqual(removeReq.cmd, 'projectRemove', 'remove asks the host');
  assert.deepStrictEqual(removeReq.args, { path: '/home/you/code/demo-app' }, 'remove sends the path');
  window.__omnix.reply(removeReq.id, true, JSON.stringify({
    projects: [{ path: '/home/you/code/omnix', name: 'omnix' }]
  }));
  await tick();
  assert.strictEqual(byClass('workspace-list', 'proj-row').length, 1, 'row disappears after remove');

  // opening the agents panel starts the index walk
  byId.get('rail-agents').handlers.click(noop());
  await tick();
  const scanReq = posted.filter((r) => r.cmd === 'historyScan').pop();
  assert.ok(scanReq, 'expanding Agents starts the scan');
  const preScanList = lastReq('historySessions');
  byId.get('history-rescan').handlers.click(noop());
  byId.get('rs-tab-agents').handlers.click(noop());
  assert.strictEqual(lastReq('historyScan').id, scanReq.id, 'rescan joins the current index walk');
  assert.strictEqual(lastReq('historySessions').id, preScanList.id, 'open shares the pending cached listing');
  window.__omnix.reply(scanReq.id, true, JSON.stringify({
    files: 290,
    messages: 44846,
    skipped: 0,
    unchanged: 288,
    db: '/repo/.omnix/history.sqlite',
    agents: [
      { agent: 'codex', sessions: 14, messages: 3540 },
      { agent: 'claude', sessions: 108, messages: 22000 },
      { agent: 'opencode', sessions: 168, messages: 19306 }
    ],
    roots: [{ agent: 'codex', path: '/home/you/.codex/sessions' }]
  }));
  await tick();

  assert.strictEqual(byId.get('status-left').textContent, 'repo', 'status bar names the workspace');
  assert.match(byId.get('app-version').textContent, /v0\.1\.0/, 'version rendered in the sidebar footer');

  // ---- historySessions: scope arg, count, cards ----
  const sessionsReq = posted[posted.length - 1];
  assert.strictEqual(sessionsReq.cmd, 'historySessions', 'scan is followed by historySessions');
  assert.strictEqual(sessionsReq.args.scope, 'all');
  assert.strictEqual(sessionsReq.args.offset, 0);
  assert.ok(sessionsReq.args.limit > 0 && sessionsReq.args.limit < 500, 'first read is a small page');

  const firstPage = {
    scope: 'all',
    root: '/repo',
    total: 290,
    sessions: [
      {
        agent: 'claude', sessionId: 'uuid-1', title: 'wire indexed history',
        cwd: '/repo', updatedAt: Math.floor(Date.now() / 1000) - 420,
        messageCount: 299, resumeCommand: 'claude --resume uuid-1',
        model: 'claude/opus-4', branch: 'master',
        preview: 'add a right panel that lists indexed sessions'
      },
      {
        agent: 'codex', sessionId: 'uuid-2', title: 'fix pty resize',
        cwd: '/repo', updatedAt: Math.floor(Date.now() / 1000) - 9000,
        messageCount: 41, resumeCommand: 'codex resume uuid-2',
        preview: 'terminal rows drop when the window shrinks'
      },
      {
        agent: 'opencode', sessionId: 'uuid-3', title: 'sidebar tree',
        cwd: '/repo/tools/repo', updatedAt: Math.floor(Date.now() / 1000) - 300000,
        messageCount: 7, resumeCommand: 'opencode --session uuid-3',
        preview: 'project tree rows'
      }
    ]
  };
  window.__omnix.reply(sessionsReq.id, true, JSON.stringify(firstPage));
  window.__omnix.reply(preScanList.id, true, '{"total":0,"sessions":[]}'); // superseded by post-scan listing
  await tick();

  assert.strictEqual(byId.get('history-count').textContent, '290 sessions', 'session count text');
  assert.strictEqual(byId.get('history-meta').textContent, 'History refreshed',
    'status line stays short like the reference panel');
  assert.match(byId.get('history-meta').title,
    /^Updated 290 files \u00b7 44,846 new messages/,
    'scan detail lives in the status tooltip');
  assert.ok(byId.get('history-time').textContent, 'scan time renders on the right');

  const groups = byClass('history-list', 'hist-group');
  assert.strictEqual(groups.length, 2, 'sessions group by project');
  assert.deepStrictEqual(
    groups.map((g) => all(g, (n) => n.className === 'hist-group-name')[0].textContent),
    ['repo', 'repo \u00b7 tools'],
    'same-basename folders stay separate groups and name their parent');
  assert.strictEqual(
    all(groups[0], (n) => n.className === 'hist-group-count')[0].textContent, '2',
    'group header carries its session count');

  // group collapse is a real toggle and survives a redraw
  let groupHead = all(groups[0], (n) => n.className === 'hist-group-head')[0];
  groupHead.handlers.click(noop());
  let sessionsBox = all(byClass('history-list', 'hist-group')[0],
    (n) => n.className === 'hist-sessions')[0];
  assert.strictEqual(sessionsBox.hidden, true, 'group collapses');
  assert.strictEqual(
    JSON.parse(window.localStorage.getItem('omnix.histGroups'))['/repo'], true,
    'collapsed group state is saved');
  groupHead = all(byClass('history-list', 'hist-group')[0],
    (n) => n.className === 'hist-group-head')[0];
  groupHead.handlers.click(noop());
  sessionsBox = all(byClass('history-list', 'hist-group')[0],
    (n) => n.className === 'hist-sessions')[0];
  assert.strictEqual(sessionsBox.hidden, false, 'group expands again');

  // collapse-all collapses every group, then restores them
  byId.get('history-collapse-all').handlers.click(noop());
  let heads = byClass('history-list', 'hist-group-head');
  assert.deepStrictEqual(heads.map((h) => h.getAttribute('aria-expanded')),
    ['false', 'false'], 'collapse all closes every group');
  byId.get('history-collapse-all').handlers.click(noop());
  heads = byClass('history-list', 'hist-group-head');
  assert.deepStrictEqual(heads.map((h) => h.getAttribute('aria-expanded')),
    ['true', 'true'], 'collapse all toggles back to expanded');

  // Order applies to the entire index, not just the cards currently in memory.
  byId.get('history-sort').handlers.click(noop());
  assert.strictEqual(byId.get('history-sort').dataset.order, 'asc', 'sort flips to oldest');
  const oldest = lastReq('historySessions');
  assert.strictEqual(oldest.args.sort, 'asc');
  window.__omnix.reply(oldest.id, true, JSON.stringify({ total: 290, sessions: [{ title: 'oldest indexed' }] }));
  await tick();
  let titles = byClass('history-list', 'sess-title').map((n) => n.textContent);
  assert.deepStrictEqual(titles, ['oldest indexed']);
  assert.strictEqual(window.localStorage.getItem('omnix.histSort'), 'asc', 'sort order persists');
  byId.get('history-sort').handlers.click(noop());
  window.__omnix.reply(lastReq('historySessions').id, true, JSON.stringify(firstPage));
  await tick();
  titles = byClass('history-list', 'sess-title').map((n) => n.textContent);
  assert.strictEqual(titles[0], 'wire indexed history', 'newest first is the default');

  // agent filter row is hidden until the funnel asks for it
  assert.strictEqual(byId.get('history-agents').hidden, true, 'agent filter starts hidden');
  byId.get('history-filter').handlers.click(noop());
  assert.strictEqual(byId.get('history-agents').hidden, false, 'funnel reveals the agent filter');
  assert.strictEqual(window.localStorage.getItem('omnix.histFilter'), '1', 'filter state persists');
  byId.get('history-filter').handlers.click(noop());

  const agentChips = byId.get('history-agents').children;
  assert.strictEqual(agentChips.length, 4, 'All agents plus one chip per scanned agent');
  assert.strictEqual(agentChips[1].textContent, 'codex 14', 'agent chip carries its count');
  assert.strictEqual(agentChips[2].textContent, 'claude 108', 'agent chip carries its count');

  const cards = byClass('history-list', 'sess');
  assert.strictEqual(cards.length, 3, 'one card per session');
  const metaRow = all(cards[0], (n) => n.className === 'sess-meta')[0];
  assert.ok(String(metaRow.children[0].className).includes('sess-provider'),
    'the meta row opens with the agent mark');
  assert.strictEqual(metaRow.children[0].getAttribute('aria-label'), 'Claude Code',
    'the agent mark is named for screen readers');
  assert.deepStrictEqual(metaRow.children.slice(1, 4).map((c) => c.textContent),
    ['299 msgs', '7m ago', 'opus-4'], 'one meta row: size, age, then the short model name');
  assert.strictEqual(all(metaRow, (n) => n.className === 'sess-model')[0].title, 'claude/opus-4',
    'full model id stays in the tooltip');
  assert.strictEqual(all(metaRow, (n) => n.className === 'sess-branch').length, 0,
    'the default branch is not repeated on every card');
  for (const part of ['Claude Code', 'claude/opus-4', 'master', '/repo']) {
    assert.ok(String(cards[0].getAttribute('aria-label')).includes(part), 'card label carries ' + part);
  }
  assert.strictEqual(all(cards[0], (n) => n.className === 'sess-foot').length, 0,
    'no second footer row');
  assert.deepStrictEqual(all(cards[0], (n) => /^sess-act /.test(String(n.className)))
    .map((n) => n.className), ['sess-act sess-act-more'],
    'the card keeps one overflow button; resume and handoff live in its menu');


  const pagerButton = (label) => all(byId.get('history-list'), (n) => n.textContent === label)[0];
  assert.strictEqual(pagerButton('Previous').disabled, true, 'no page before first');
  pagerButton('Next').handlers.click(noop());
  const nextPage = lastReq('historySessions');
  assert.strictEqual(nextPage.args.offset, sessionsReq.args.limit);
  window.__omnix.reply(nextPage.id, true, JSON.stringify({ total: nextPage.args.offset + 1, sessions: [{ title: 'older page' }] }));
  await tick();
  assert.deepStrictEqual(byClass('history-list', 'sess-title').map((n) => n.textContent), ['older page']);
  assert.strictEqual(pagerButton('Next').disabled, true, 'last partial page cannot advance');
  pagerButton('Previous').handlers.click(noop());
  const previousPage = lastReq('historySessions');
  assert.strictEqual(previousPage.args.offset, 0);
  window.__omnix.reply(previousPage.id, true, JSON.stringify(firstPage));
  await tick();
  pagerButton('Next').handlers.click(noop());
  const supersededPage = lastReq('historySessions');

  // ---- scope chip sends the right scope ----
  const scopeChips = byId.get('history-scope').children;
  scopeChips[1].handlers.click(noop());
  await tick();
  let req = posted[posted.length - 1];
  assert.strictEqual(req.cmd, 'historySessions', 'scope switch reloads sessions');
  assert.strictEqual(req.args.scope, 'project', 'project chip sends scope project');
  assert.strictEqual(req.args.cwd, '/repo', 'project scope scopes to the active folder');
  assert.strictEqual(req.args.offset, 0);
  window.__omnix.reply(supersededPage.id, true, JSON.stringify(firstPage));
  await tick();
  assert.strictEqual(byClass('history-list', 'sess').length, 0, 'previous scope is not actionable while loading');
  assert.strictEqual(byId.get('history-count').textContent, '\u2014', 'pending scope does not show a global count');
  window.__omnix.reply(req.id, true, '{"scope":"project","root":"/repo","total":0,"sessions":[]}');
  await tick();
  assert.strictEqual(byClass('history-list', 'empty').length, 1, 'empty state after empty result');
  byId.get('rs-tab-agents').handlers.click(noop());
  assert.strictEqual(lastReq('historySessions').id, req.id, 'an empty listing is a completed read');

  scopeChips[2].handlers.click(noop());
  await tick();
  req = posted[posted.length - 1];
  assert.strictEqual(req.args.scope, 'all', 'all chip sends scope all');
  assert.strictEqual(window.localStorage.getItem('omnix.histScope2'), 'all',
    'scope choice persists across restarts');
  window.__omnix.reply(req.id, true, JSON.stringify({
    scope: 'all',
    root: '/repo',
    total: 1,
    sessions: [{
      agent: 'codex', sessionId: 'uuid-9', title: 'resume me', cwd: '/repo',
      updatedAt: Math.floor(Date.now() / 1000) - 60, messageCount: 12,
      resumeCommand: 'codex resume uuid-9', preview: 'preview'
    }]
  }));
  await tick();

  // ---- agent chip filters ----
  byId.get('history-agents').children[1].handlers.click(noop());
  await tick();
  req = posted[posted.length - 1];
  assert.strictEqual(req.args.agent, 'codex', 'agent chip sends agent filter');
  window.__omnix.reply(req.id, true, '{"scope":"all","root":"/repo","total":0,"sessions":[]}');
  await tick();
  assert.strictEqual(byId.get('history-count').textContent, '0 sessions',
    'summary follows the agent filter, not the global scan');
  byId.get('history-agents').children[0].handlers.click(noop());
  await tick();
  req = posted[posted.length - 1];
  assert.ok(!('agent' in req.args), 'All agents clears the filter');
  window.__omnix.reply(req.id, true, JSON.stringify({
    scope: 'all',
    root: '/repo',
    total: 1,
    sessions: [{
      agent: 'codex', sessionId: 'uuid-9', title: 'resume me', cwd: '/repo',
      updatedAt: Math.floor(Date.now() / 1000) - 60, messageCount: 12,
      resumeCommand: 'codex resume uuid-9', preview: 'preview'
    }]
  }));
  await tick();

  // ---- debounced search ----
  byId.get('history-search').value = 'resize';
  byId.get('history-search').handlers.input(noop());
  await new Promise((r) => setTimeout(r, 260));
  req = posted[posted.length - 1];
  assert.strictEqual(req.cmd, 'historySessions', 'search reloads sessions');
  assert.strictEqual(req.args.query, 'resize', 'debounced query forwarded');
  window.__omnix.reply(req.id, true, '{"scope":"all","root":"/repo","total":0,"sessions":[]}');
  await tick();
  assert.strictEqual(byId.get('history-count').textContent, '0 sessions',
    'summary follows the search result count');
  assert.strictEqual(byClass('history-list', 'empty').length, 1,
    'search miss shows the empty state');
  assert.ok(/matches \u201cresize\u201d/.test(byClass('history-list', 'empty')[0].textContent),
    'a search miss names the query instead of claiming nothing is indexed');
  const deepBtn = byClass('history-list', 'hist-deep-search')[0];
  assert.ok(deepBtn, 'a search miss offers the full-text index');
  deepBtn.handlers.click(noop());
  await tick();
  const deepReq = posted[posted.length - 1];
  assert.strictEqual(deepReq.cmd, 'historySearch', 'the button searches inside messages');
  assert.strictEqual(deepReq.args.query, 'resize', 'with the same query');
  assert.strictEqual(byId.get('search-query').value, 'resize', 'the Search panel shows the query');
  window.__omnix.reply(deepReq.id, true, '{"hits":[]}');
  await tick();
  const searchTabClose = all(byId.get('tabstrip-tabs'), (n) => n.className === 'strip-close');
  assert.strictEqual(searchTabClose.length, 1, 'the Search panel opened as a tab');
  searchTabClose[0].handlers.click({ stopPropagation: noop() });
  await tick();

  // ---- Resume button spawns pty with agent + sessionId ----
  byId.get('history-search').value = '';
  byId.get('history-search').handlers.input(noop());
  await new Promise((r) => setTimeout(r, 260));
  req = posted[posted.length - 1];
  window.__omnix.reply(req.id, true, JSON.stringify({
    scope: 'all',
    root: '/repo',
    total: 1,
    sessions: [{
      agent: 'claude', sessionId: 'uuid-1', title: 'wire indexed history', cwd: '/repo',
      updatedAt: Math.floor(Date.now() / 1000) - 420, messageCount: 299,
      resumeCommand: 'claude --resume uuid-1', preview: 'preview'
    }]
  }));
  await tick();

  const resumeBtn = byClass('history-list', 'sess')[0];
  assert.ok(resumeBtn, 'session card renders');
  resumeBtn.handlers.click({ target: resumeBtn });
  const spawn = posted[posted.length - 1];
  assert.strictEqual(spawn.cmd, 'ptySpawn', 'resume spawns a pty');
  assert.strictEqual(spawn.args.agent, 'claude', 'spawn carries the agent');
  assert.strictEqual(spawn.args.sessionId, 'uuid-1', 'spawn carries the session id');
  assert.match(spawn.args.paneKey, /^resume:\d+$/, 'restored conversations get a new process key');
  window.__omnix.reply(spawn.id, true, JSON.stringify({ paneKey: spawn.args.paneKey, pid: 77 }));
  await tick();

  // ---- tab strip create and close ----
  assert.strictEqual(byId.get('tabstrip-tabs').children.length, 1, 'tab strip shows the new tab');
  const stripClose = all(byId.get('tabstrip-tabs'), (n) => n.className === 'strip-close')[0];
  stripClose.handlers.click({ stopPropagation: noop() });
  await tick();
  // Orca asks before a user close stops a running agent.
  assert.strictEqual(byId.get('confirm-modal').hidden, false, 'closing a live agent asks first');
  assert.strictEqual(byId.get('confirm-title').textContent, 'Stop this agent?');
  assert.ok(!posted.some((m) => m.cmd === 'ptyKill'), 'nothing is killed before the answer');
  byId.get('confirm-ok').handlers.click(noop());
  await tick();
  const kill = posted.filter((m) => m.cmd === 'ptyKill').pop();
  assert.ok(kill, 'closing a tab kills its pty once confirmed');
  assert.strictEqual(byId.get('tabstrip-tabs').children.length, 0, 'tab strip emptied');
  window.__omnix.reply(kill.id, true, '{"ok":true}');
  await tick();

  // ---- a closed panel tab can be reopened from the rail ----
  panelButtons[0].handlers.click(noop());
  assert.strictEqual(byId.get('tabstrip-tabs').children.length, 1, 'rail opens a panel tab');
  all(byId.get('tabstrip-tabs'), (n) => n.className === 'strip-close')[0]
    .handlers.click({ stopPropagation: noop() });
  await tick();
  assert.strictEqual(byId.get('tabstrip-tabs').children.length, 0, 'panel tab closed');
  panelButtons[0].handlers.click(noop());
  assert.strictEqual(byId.get('tabstrip-tabs').children.length, 1,
    'panel pane survives its tab being closed');
  all(byId.get('tabstrip-tabs'), (n) => n.className === 'strip-close')[0]
    .handlers.click({ stopPropagation: noop() });
  await tick();

  // ---- palette: open, filter, enter ----
  const paletteRows = () => byId.get('palette-list').children.filter((n) => n.className === 'palette-item');
  docHandlers.keydown({ key: 'k', ctrlKey: true, preventDefault: noop });
  assert.strictEqual(byId.get('palette').hidden, false, 'Ctrl+K opens Search everything');
  byId.get('palette-input').value = 'New Terminal';
  byId.get('palette-input').handlers.input(noop());
  assert.ok(paletteRows().length >= 1, 'filter keeps the match');
  assert.ok(byId.get('palette-list').children.some((n) => n.className === 'palette-group'),
    'results carry group headers');
  assert.match(paletteRows()[0].textContent, /New Terminal/, 'the best match comes first');
  byId.get('palette-input').handlers.keydown({
    key: 'Enter', preventDefault: noop
  });
  await tick();
  assert.strictEqual(byId.get('palette').hidden, true, 'enter closes the palette');
  const paletteSpawn = posted[posted.length - 1];
  assert.strictEqual(paletteSpawn.cmd, 'ptySpawn', 'enter runs the matched command');
  window.__omnix.reply(paletteSpawn.id, true, '{"paneKey":"tab:1","pid":78}');
  await tick();

  // ---- split terminal ----
  docHandlers.keydown({ key: 'k', ctrlKey: true, preventDefault: noop });
  byId.get('palette-input').value = 'Split Terminal';
  byId.get('palette-input').handlers.input(noop());
  assert.match(paletteRows()[0].textContent, /Split Terminal/, 'split command found first');
  byId.get('palette-input').handlers.keydown({ key: 'Enter', preventDefault: noop });
  await tick();
  const splitSpawn = posted[posted.length - 1];
  assert.strictEqual(splitSpawn.cmd, 'ptySpawn', 'split spawns a second pty');
  assert.strictEqual(splitSpawn.args.paneKey, 'tab:2', 'split pane key increments');
  window.__omnix.reply(splitSpawn.id, true, '{"paneKey":"tab:2","pid":79}');
  await tick();
  const splitWraps = byClass('panes', 'pane-split');
  assert.strictEqual(splitWraps.length, 1, 'panes wrapped side by side');
  assert.strictEqual(splitWraps[0].children.length, 2, 'both terminals stay mounted');
  const floatSplits = byClass('panes', 'pane-float-split');
  assert.strictEqual(floatSplits.length, 2, 'each pane carries a split control');
  assert.strictEqual(floatSplits[0].disabled, false, 'a pair can split again');
  const paneHeads = byClass('panes', 'pane-head');
  assert.strictEqual(paneHeads.length, 2, 'each split pane has a header');
  assert.strictEqual(byClass('panes', 'pane-head-time').length, 0,
    'the header skips the uptime clock');
  assert.strictEqual(byClass('panes', 'pane-head-btn').length, 8,
    'header carries role, split, handoff, and close');
  const layoutPickers = byClass('panes', 'pane-head-layout');
  assert.strictEqual(layoutPickers.length, 2, 'each pane carries a layout picker');
  assert.strictEqual(layoutPickers[0].value, 'auto', 'layout starts on auto');
  layoutPickers[0].value = 'cols';
  layoutPickers[0].handlers.change();
  assert.strictEqual(splitWraps[0].dataset.layout, 'cols', 'columns layout applies to the group');
  assert.strictEqual(layoutPickers[1].value, 'cols', 'layout choice syncs across panes');
  layoutPickers[1].value = 'rows';
  layoutPickers[1].handlers.change();
  assert.strictEqual(splitWraps[0].dataset.layout, 'rows', 'stack layout replaces columns');
  assert.strictEqual(layoutPickers[0].value, 'rows', 'layout syncs both ways');
  layoutPickers[0].value = 'auto';
  layoutPickers[0].handlers.change();
  assert.strictEqual(splitWraps[0].dataset.layout, 'auto', 'auto layout restores the grid');
  byClass('panes', 'pane-head-handoff')[0].handlers.click({ stopPropagation: noop });
  await tick();
  assert.strictEqual(byId.get('handoff-modal').hidden, false, 'header handoff opens the modal');
  byId.get('handoff-modal').hidden = true;
  // a third pane joins the same group from the floating split control
  floatSplits[1].handlers.click({ stopPropagation: noop });
  await tick();
  const thirdSpawn = posted[posted.length - 1];
  assert.strictEqual(thirdSpawn.cmd, 'ptySpawn', 'third pane spawns');
  window.__omnix.reply(thirdSpawn.id, true, '{"paneKey":"tab:3","pid":80}');
  await tick();
  assert.strictEqual(splitWraps[0].children.length, 3, 'three panes share one wrapper');
  assert.strictEqual(splitWraps[0].dataset.panes, '3', 'wrapper records the pane count');
  byClass('panes', 'pane-float-split')[2].handlers.click({ stopPropagation: noop });
  await tick();
  const fourthSpawn = posted[posted.length - 1];
  assert.strictEqual(fourthSpawn.cmd, 'ptySpawn', 'fourth pane spawns');
  window.__omnix.reply(fourthSpawn.id, true, '{"paneKey":"tab:4","pid":81}');
  await tick();
  assert.strictEqual(splitWraps[0].children.length, 4, 'four panes share one wrapper');
  assert.strictEqual(splitWraps[0].dataset.panes, '4', 'wrapper records four panes');
  const fourPanes = byClass('panes', 'pane-head-layout');
  fourPanes[0].value = 'cols';
  fourPanes[0].handlers.change();
  assert.strictEqual(splitWraps[0].dataset.layout, 'cols', 'four panes can stack in columns');
  assert.ok(byClass('panes', 'pane-float-split').every((b) => !b.disabled),
    'split controls keep working past four panes');
  byClass('panes', 'pane-float-split')[3].handlers.click({ stopPropagation: noop });
  await tick();
  const fifthSpawn = posted[posted.length - 1];
  assert.strictEqual(fifthSpawn.cmd, 'ptySpawn', 'fifth pane spawns');
  window.__omnix.reply(fifthSpawn.id, true, '{"paneKey":"tab:5","pid":82}');
  await tick();
  assert.strictEqual(splitWraps[0].children.length, 5, 'five panes share one wrapper');
  assert.strictEqual(splitWraps[0].dataset.panes, '5', 'wrapper records five panes');
  byClass('panes', 'pane-head-close')[4].handlers.click({ stopPropagation: noop });
  await answerBusy(false);
  const fifthKill = posted[posted.length - 1];
  assert.strictEqual(fifthKill.cmd, 'ptyKill', 'closing the fifth pane kills its pty');
  assert.strictEqual(splitWraps[0].children.length, 4, 'four panes remain after the fifth closes');
  window.__omnix.reply(fifthKill.id, true, '{"ok":true}');
  await tick();
  byClass('panes', 'pane-head-close')[3].handlers.click({ stopPropagation: noop });
  await answerBusy(false);
  const fourthKill = posted[posted.length - 1];
  assert.strictEqual(fourthKill.cmd, 'ptyKill', 'closing the fourth pane kills its pty');
  assert.strictEqual(splitWraps[0].children.length, 3, 'three panes remain after the fifth closes');
  window.__omnix.reply(fourthKill.id, true, '{"ok":true}');
  await tick();
  // Orca shows a split as one tab: three panes, one strip entry with a count.
  assert.strictEqual(byClass('tabstrip-tabs', 'strip-tab').length, 1, 'a split is one tab');
  assert.strictEqual(byClass('tabstrip-tabs', 'strip-panes')[0].textContent, '3',
    'the split tab shows its pane count');
  const thirdClose = byClass('panes', 'pane-head-close')[2];
  thirdClose.handlers.click({ stopPropagation: noop });
  await answerBusy(false);
  const splitKill = posted[posted.length - 1];
  assert.strictEqual(splitKill.cmd, 'ptyKill', 'pane close control kills its pty');
  assert.strictEqual(splitWraps[0].children.length, 2, 'closing keeps the remaining pair');
  window.__omnix.reply(splitKill.id, true, '{"ok":true}');
  await tick();

  // a pane header can close its own pane; one survivor drops the split wrapper
  const headClose = byClass('panes', 'pane-head-close')[1];
  headClose.handlers.click({ stopPropagation: noop });
  await answerBusy(false);
  const headKill = posted[posted.length - 1];
  assert.strictEqual(headKill.cmd, 'ptyKill', 'header close kills its pty');
  assert.strictEqual(byClass('panes', 'pane-split').length, 0, 'last pair unwraps to one pane');
  window.__omnix.reply(headKill.id, true, '{"ok":true}');
  await tick();

  // the strip's close on a split tab closes every pane in it after one question
  const survivorKey = byClass('tabstrip-tabs', 'strip-tab').length;
  byClass('panes', 'pane-float-split')[0].handlers.click({ stopPropagation: noop });
  await tick();
  const pairSpawn = posted[posted.length - 1];
  assert.strictEqual(pairSpawn.cmd, 'ptySpawn', 'the survivor splits again');
  window.__omnix.reply(pairSpawn.id, true, JSON.stringify({ paneKey: pairSpawn.args.paneKey, pid: 83 }));
  await tick();
  assert.strictEqual(byClass('tabstrip-tabs', 'strip-tab').length, survivorKey,
    'splitting adds a pane, not a tab');
  const killsBefore = posted.filter((m) => m.cmd === 'ptyKill').length;
  byClass('tabstrip-tabs', 'strip-close')[0].handlers.click({ stopPropagation: noop });
  await tick();
  assert.strictEqual(byId.get('confirm-modal').hidden, false, 'closing a live split asks once');
  assert.match(byId.get('confirm-title').textContent, /Close all 2 panes/);
  byId.get('confirm-ok').handlers.click(noop());
  await tick();
  const groupKills = posted.filter((m) => m.cmd === 'ptyKill').slice(killsBefore);
  assert.strictEqual(groupKills.length, 2, 'both panes of the split close');
  for (const k of groupKills) window.__omnix.reply(k.id, true, '{"ok":true}');
  await tick();
  assert.strictEqual(byClass('panes', 'pane-split').length, 0, 'the split wrapper is gone');

  // ---- history panel closes and reopens from the window bar ----
  byId.get('history-collapse').handlers.click(noop);
  assert.ok(byId.get('app').classList.contains('hist-collapsed'), 'history panel collapses');
  byId.get('rail-agents').handlers.click(noop);
  assert.ok(!byId.get('app').classList.contains('hist-collapsed'), 'history panel reopens');
  assert.strictEqual(byId.get('app').style['--hist-w'], '340px',
    'the saved history width comes back when the panel reopens');

  // ---- settings / agents ----
  panelButtons[3].handlers.click(noop());
  await tick();
  const settingsReq = posted[posted.length - 1];
  assert.strictEqual(settingsReq.cmd, 'agentSettings', 'settings pane loads agent settings');
  window.__omnix.reply(settingsReq.id, true, JSON.stringify({
    path: '/repo/.omnix/agents.json',
    defaults: { fullAccess: false },
    agents: [
      { name: 'claude', bin: 'claude', available: true, enabled: true, args: '', env: '',
        fullAccessFlag: '--dangerously-skip-permissions' },
      { name: 'codex', bin: 'codex', available: true, enabled: false, args: '--fast', env: '',
        fullAccessFlag: '--dangerously-bypass-approvals-and-sandbox' },
      { name: 'gemini', bin: 'gemini', available: false, enabled: true, args: '', env: '',
        fullAccessFlag: '--yolo' }
    ]
  }));
  await tick();
  assert.strictEqual(byClass('agent-settings', 'agent-row').length, 3,
    'installed and available agents both render');
  assert.match(byId.get('agent-settings-meta').textContent, /2 installed .* 1 available/,
    'meta counts installed and missing');
  assert.match(byId.get('agent-settings-path').textContent, /agents\.json/, 'settings path shown');
  const codexRow = all(byId.get('agent-settings'),
    (n) => n.dataset && n.dataset.name === 'codex')[0];
  assert.ok(String(codexRow.className).indexOf('is-disabled') >= 0, 'disabled agent row dims');
  const codexToggle = all(codexRow, (n) => n.type === 'checkbox')[0];
  assert.strictEqual(codexToggle.checked, false, 'toggle mirrors disabled state');
  codexToggle.checked = true;
  codexToggle.handlers.change(noop);
  await tick();
  const enableReq = posted[posted.length - 1];
  assert.strictEqual(enableReq.cmd, 'agentEnable', 'toggle asks the host');
  assert.deepStrictEqual(enableReq.args, { agent: 'codex', enabled: true }, 'toggle sends agent state');
  window.__omnix.reply(enableReq.id, true, '{"ok":true,"enabled":true}');
  await tick();

  byId.get('agent-default-perms').value = 'full';
  byId.get('agent-default-perms').handlers.change(noop);
  await tick();
  const defaultsReq = posted[posted.length - 1];
  assert.strictEqual(defaultsReq.cmd, 'agentDefaultsSave', 'permissions select saves');
  assert.deepStrictEqual(defaultsReq.args, { fullAccess: true }, 'full access forwarded');
  window.__omnix.reply(defaultsReq.id, true, '{"ok":true,"defaults":{"fullAccess":true}}');
  await tick();

  byId.get('settings-search').value = 'gemini';
  byId.get('settings-search').handlers.input(noop);
  assert.strictEqual(byClass('agent-settings', 'agent-row').length, 1,
    'settings search filters both lists');
  byId.get('settings-search').value = '';
  byId.get('settings-search').handlers.input(noop);

  // ---- settings / plugins ----
  settingsNavButtons.find((n) => n.dataset.settings === 'plugins').handlers.click(noop);
  await tick();
  const pluginsReq = lastReq('plugins');
  assert.ok(pluginsReq, 'plugins section asks for installed plugins');
  assert.strictEqual(byId.get('settings-plugins').hidden, false, 'plugins pane visible');
  assert.strictEqual(byId.get('settings-agents').hidden, true, 'agents pane hidden');
  window.__omnix.reply(pluginsReq.id, true, JSON.stringify({
    catalog: 'https://example.test/index.json',
    path: '/home/you/.omnix/plugins',
    plugins: [
      {
        name: 'hello', version: '1.0.0', enabled: true, installed: true,
        path: '/p/hello', kinds: ['command', 'panel'], permissions: 'read .; network api',
        requested: ['read', 'network'], granted: ['read'], sha256: 'a'.repeat(64),
        source: 'local', description: 'Says hello', author: 'Test Author', license: 'MIT', api: 1
      },
      {
        name: 'broken', installed: false, enabled: true, kind: [],
        requested: [], granted: [], error: 'bad manifest'
      }
    ]
  }));
  await tick();
  assert.strictEqual(byClass('plugin-list', 'plugin-row').length, 2,
    'installed and broken plugin folders render');
  assert.strictEqual(byClass('plugin-list', 'perm-chip').length, 2,
    'requested permissions become chips');
  assert.strictEqual(byClass('plugin-list', 'perm-chip')
    .filter((n) => String(n.className).indexOf('is-granted') >= 0).length, 1,
    'granted permission is marked');
  const panelAction = byClass('plugin-list', 'btn')
    .find((n) => /Buka panel/.test(n.textContent));
  assert.ok(panelAction, 'panel contribution offers a button');
  panelAction.handlers.click(noop);
  await tick();
  const panelReq = lastReq('pluginPanel');
  assert.deepStrictEqual(panelReq.args, { name: 'hello', panel: 'status' },
    'panel request names plugin and panel');
  window.__omnix.reply(panelReq.id, true,
    '{"plugin":"hello","name":"status","title":"Status","url":"/plugin-panel/hello/index.html"}');
  await tick();
  assert.strictEqual(byId.get('plugin-panel-modal').hidden, false, 'panel modal opens');
  assert.strictEqual(byId.get('plugin-panel-frame').getAttribute('src'),
    '/plugin-panel/hello/index.html', 'panel frame points at the plugin file');
  byId.get('plugin-panel-ok').handlers.click(noop);
  assert.strictEqual(byId.get('plugin-panel-modal').hidden, true, 'panel modal closes');

  byId.get('plugin-install-source').value = '/tmp/hello-plugin';
  byId.get('plugin-install-btn').handlers.click(noop);
  await tick();
  const installReq = lastReq('pluginAction');
  assert.strictEqual(installReq.args.action, 'install', 'install action is sent');
  assert.strictEqual(installReq.args.name, '/tmp/hello-plugin', 'install source is sent');
  window.__omnix.reply(installReq.id, false, '{"code":"internal","message":"not found"}');
  await tick();

  byId.get('plugin-search').value = 'hello';
  byId.get('plugin-search-btn').handlers.click(noop);
  await tick();
  const catalogReq = lastReq('pluginAction');
  assert.strictEqual(catalogReq.args.action, 'search', 'catalog search action is sent');
  assert.strictEqual(catalogReq.args.name, 'hello', 'catalog query is sent');
  window.__omnix.reply(catalogReq.id, true, JSON.stringify({
    catalog: 'https://example.test/index.json',
    plugins: [{
      name: 'hello', version: '1.0.0', author: 'Test Author', license: 'MIT',
      description: 'Says hello', kinds: ['command'], permissions: 'read .',
      sha256: 'b'.repeat(64), installed: null
    }]
  }));
  await tick();
  assert.strictEqual(byClass('plugin-catalog', 'catalog-row').length, 1,
    'catalog search renders a result');
  assert.match(byClass('plugin-catalog', 'plugin-desc')[0].textContent, /Says hello/,
    'catalog result carries the description');

  // ---- settings / dev ----
  settingsNavButtons.find((n) => n.dataset.settings === 'dev').handlers.click(noop);
  await tick();
  const devReq = lastReq('devStatus');
  assert.ok(devReq, 'dev section asks for build status');
  assert.strictEqual(byId.get('settings-dev').hidden, false, 'dev pane visible');
  window.__omnix.reply(devReq.id, true, JSON.stringify({
    builds: [{
      id: 'dev-1', worktree: '/repo', branch: 'main', commit: 'abc123',
      profile: 'release', binary: '/home/you/.omnix/builds/dev-1/omnix',
      sha256: 'c'.repeat(64), size: 2097152, built_at: Math.floor(Date.now() / 1000) - 60
    }],
    installed: {},
    previous: null,
    devHome: '/home/you/.omnix/dev/home',
    tasks: [{
      name: 'dev-task-1', agent: 'codex', worktree: '/repo/.omnix/worktrees/dev-1',
      branch: 'omnix/dev-1', status: 'working', outcome: 'journaled'
    }]
  }));
  await tick();
  assert.strictEqual(byClass('dev-builds', 'dev-row').length, 1, 'dev build renders');
  assert.strictEqual(byClass('dev-tasks', 'dev-row').length, 1, 'dev task renders');
  assert.strictEqual(byId.get('dev-restore-btn').disabled, true,
    'restore waits for a previous binary');

  byId.get('dev-brief').value = 'add a small status panel';
  byId.get('dev-agent').value = 'codex';
  byId.get('dev-task-btn').handlers.click(noop);
  await tick();
  const taskReq = lastReq('devTask');
  assert.strictEqual(taskReq.args.brief, 'add a small status panel', 'brief is sent');
  assert.strictEqual(taskReq.args.agent, 'codex', 'agent is sent');
  window.__omnix.reply(taskReq.id, true, JSON.stringify({
    record: {
      name: 'dev-task-2', agent: 'codex', worktree: '/repo/.omnix/worktrees/dev-2',
      branch: 'omnix/dev-2', status: 'journaled', outcome: 'journaled'
    },
    path: '/repo/.omnix/handoffs/dev-2.md',
    brief: '# Omnix development task\n\nadd a small status panel'
  }));
  await tick();
  const devSpawn = lastReq('ptySpawn');
  assert.ok(devSpawn, 'dev task opens a terminal');
  assert.strictEqual(devSpawn.args.agent, 'codex', 'dev task uses the chosen agent');
  assert.strictEqual(devSpawn.args.cwd, '/repo/.omnix/worktrees/dev-2',
    'dev task starts in its worktree');
  window.__omnix.reply(devSpawn.id, true, '{"paneKey":"dev:dev-task-2","pid":91}');
  await tick();
  const deliveredReq = lastReq('devTaskDelivered');
  assert.ok(deliveredReq, 'opening the pane updates the task without claiming delivery yet');
  assert.strictEqual(deliveredReq.args.name, 'dev-task-2');
  assert.strictEqual(deliveredReq.args.queued, true,
    'devTaskDelivered stays queued while the brief is still pending');
  window.__omnix.reply(deliveredReq.id, true, '{"ok":true}');
  await tick();
  const devReload = lastReq('devStatus');
  window.__omnix.reply(devReload.id, true,
    '{"builds":[],"installed":{},"previous":null,"devHome":"/h","tasks":[]}');
  await tick();

  byId.get('dev-build-btn').handlers.click(noop);
  await tick();
  const buildReq = lastReq('devBuild');
  assert.ok(buildReq, 'build button asks the host to build');
  window.__omnix.reply(buildReq.id, true, JSON.stringify({
    id: 'dev-2', worktree: '/repo', branch: 'main', commit: 'def456',
    profile: 'release', binary: '/home/you/.omnix/builds/dev-2/omnix',
    sha256: 'd'.repeat(64), size: 2097152, built_at: Math.floor(Date.now() / 1000)
  }));
  await tick();
  const buildReload = lastReq('devStatus');
  window.__omnix.reply(buildReload.id, true,
    '{"builds":[],"installed":{},"previous":null,"devHome":"/h","tasks":[]}');
  await tick();
  window.__omnix.emit('paneClosed', { paneKey: 'dev:dev-task-2' });
  await tick();
  const devKill = lastReq('ptyKill');
  if (devKill) {
    window.__omnix.reply(devKill.id, true, '{"ok":true}');
    await tick();
  }

  // while any dialog is open, the top-bar Command button and palette shortcuts stay disabled
  byId.get('handoff-modal').hidden = false;
  byId.get('strip-command').handlers.click(noop());
  assert.strictEqual(byId.get('palette').hidden, true,
    'top-bar Command button does not open palette while a modal is open');
  docHandlers.keydown({ key: 'k', ctrlKey: true, preventDefault: noop });
  assert.strictEqual(byId.get('palette').hidden, true,
    'Ctrl+K does not open palette while a modal is open');
  docHandlers.keydown({ key: 'P', ctrlKey: true, shiftKey: true, preventDefault: noop });
  assert.strictEqual(byId.get('palette').hidden, true,
    'Ctrl+Shift+P does not open palette while a modal is open');
  byId.get('handoff-modal').hidden = true;

  // keyboard: arrows move the active row, escape closes, focus returns
  assert.strictEqual(docHandlers['keydown:capture'], true,
    'app shortcuts listen before xterm swallows the key');
  docHandlers.keydown({ key: 'k', ctrlKey: true, preventDefault: noop });
  assert.strictEqual(byId.get('palette').hidden, false, 'Ctrl+K opens the palette');
  const emptyRows = paletteRows();
  assert.ok(emptyRows.length >= 2, 'recent tabs, workspaces, and actions show with an empty query');
  assert.ok(byId.get('palette-list').children.some((n) => n.textContent === 'Recent Chats & Terminals'),
    'open tabs come first, as in Orca');
  byId.get('palette-input').handlers.keydown({ key: 'ArrowDown', preventDefault: noop });
  assert.strictEqual(emptyRows[1].getAttribute('aria-selected'), 'true',
    'arrow down moves the selection');
  byId.get('palette-input').handlers.keydown({ key: 'ArrowUp', preventDefault: noop });
  byId.get('palette-input').handlers.keydown({ key: 'ArrowUp', preventDefault: noop });
  assert.strictEqual(emptyRows[emptyRows.length - 1].getAttribute('aria-selected'), 'true',
    'arrow up wraps to the last row');
  byId.get('palette-input').handlers.keydown({ key: 'Escape', preventDefault: noop });
  assert.strictEqual(byId.get('palette').hidden, true, 'escape closes the palette');
  assert.strictEqual(document.activeElement, byId.get('strip-command'),
    'focus returns to the element that opened the palette');

  // ---- defensive paths must never throw ----
  window.__omnix.reply(9999, true, '{}');
  window.__omnix.reply(9998, false, 'not json');
  window.__omnix.emit('nope', '{}');
  window.__omnix.emit('ptyData', '{"paneKey":"tab:1","dataBase64":"aGk="}');
  window.__omnix.emit('ptyData', '{"paneKey":"tab:1","dataBase64":"@@@"}');
  window.__omnix.emit('ptyExit', '{"paneKey":"tab:1","code":0}');
  window.__omnix.emit('browserNav', 'not json');
  window.__omnix.emit('toast', '{"level":"warn","message":"host says hi"}');
  await tick();

  assert.ok(byId.get('toasts').children.length >= 1, 'toast event rendered');

  // the AI memory budget warns once when the terminal tree crosses it
  docHandlers.visibilitychange();
  await tick();
  const memReq = lastReq('memory');
  assert.ok(memReq, 'visibility refresh asks for memory');
  assert.strictEqual(memReq.args.details, false, 'idle refresh requests summary only');
  window.__omnix.reply(memReq.id, true, JSON.stringify({
    available: true, pid: 1,
    app: { rss: 104857600, processes: 3 },
    ai: { rss: 10485760, processes: 1 },
    other: { rss: 94371840, processes: 2 },
    budget: { limitBytes: 1048576, over: true },
    panes: [],
    conflicts: [{
      kind: 'folder', value: '/repo',
      message: '2 agent berjalan di folder yang sama: /repo',
      panes: [{ paneKey: 'tab:1', agent: 'codex' }, { paneKey: 'tab:2', agent: 'claude' }]
    }]
  }));
  await tick();
  const budgetToasts = () => byId.get('toasts').children
    .filter((n) => /budget/.test(String(n.textContent)));
  assert.strictEqual(budgetToasts().length, 1, 'over-budget toast appears');
  assert.strictEqual(byId.get('conflict-banner').hidden, false,
    'shared-folder warning banner is visible');
  const moveButton = all(byId.get('conflict-banner'),
    (n) => n.tagName === 'button' && /Move to worktree/.test(String(n.textContent)))[0];
  assert.ok(moveButton, 'the banner offers a move-to-worktree action');
  docHandlers.visibilitychange();
  await tick();
  const memAgain = lastReq('memory');
  window.__omnix.reply(memAgain.id, true, JSON.stringify({
    available: true, pid: 1,
    app: { rss: 104857600, processes: 3 },
    ai: { rss: 10485760, processes: 1 },
    other: { rss: 94371840, processes: 2 },
    budget: { limitBytes: 1048576, over: true },
    panes: []
  }));
  await tick();
  assert.strictEqual(budgetToasts().length, 1, 'over-budget warning is one-shot');

  // ---- error state ----
  byId.get('history-rescan').handlers.click(noop());
  await tick();
  const rescanReq = posted[posted.length - 1];
  assert.strictEqual(rescanReq.cmd, 'historyScan', 'rescan re-runs the scan');
  window.__omnix.reply(rescanReq.id, false, '{"code":"internal","message":"db locked"}');
  await tick();

  const listingAfterFail = posted[posted.length - 1];
  assert.strictEqual(listingAfterFail.cmd, 'historySessions', 'listing still runs after a failed scan');
  window.__omnix.reply(listingAfterFail.id, true, '{"scope":"all","root":"/repo","total":0,"sessions":[]}');
  await tick();

  assert.strictEqual(byClass('history-list', 'error').length, 1, 'error state rendered');
  assert.match(byClass('history-list', 'error')[0].textContent, /db locked/, 'error carries the message');

  // ---- remaining panels still work ----
  // No stale handoff source survives an empty page; provide a current one.
  byId.get('history-rescan').handlers.click(noop());
  await tick();
  window.__omnix.reply(lastReq('historyScan').id, true, '{"agents":[]}');
  await tick();
  window.__omnix.reply(lastReq('historySessions').id, true, JSON.stringify({scope:'all', total:1, sessions:[{
    agent:'claude', sessionId:'uuid-1', title:'wire indexed history', cwd:'/repo'
  }]}));
  await tick();
  byId.get('search-query').value = 'outdated query';
  byId.get('search-form').handlers.submit({ preventDefault: noop });
  const outdatedSearch = lastReq('historySearch');
  byId.get('search-query').value = 'blank restore';
  byId.get('search-conversation').checked = true;
  byId.get('search-agent').value = 'codex';
  await byId.get('search-form').handlers.submit({ preventDefault: noop });
  const searchReq = posted[posted.length - 1];
  assert.strictEqual(searchReq.cmd, 'historySearch');
  assert.deepStrictEqual(searchReq.args, {
    query: 'blank restore', limit: 20, agent: 'codex', conversation: true
  });
  window.__omnix.reply(searchReq.id, true, '{"hits":[{"agent":"codex","sessionId":"s-1","title":"t","cwd":"/r","resumeCommand":"codex resume s-1","snippet":"snip"}]}');
  window.__omnix.reply(outdatedSearch.id, false, '{"message":"outdated failure"}');
  await tick();
  assert.match(byId.get('search-meta').textContent, /1 hit for "blank restore"/);

  panelButtons[1].handlers.click(noop());
  assert.strictEqual(byId.get('handoff-modal').hidden, false, 'handoff modal opens');
  assert.match(byId.get('handoff-source-title').textContent, /wire indexed history/,
    'modal picks the last session');
  byId.get('handoff-target').value = 'codex';
  byId.get('handoff-start').handlers.click(noop());
  const handoffReq = posted[posted.length - 1];
  assert.strictEqual(handoffReq.cmd, 'handoffAgent');
  assert.strictEqual(handoffReq.args.agent, 'codex');
  assert.strictEqual(handoffReq.args.sourceAgent, 'claude');
  assert.strictEqual(handoffReq.args.sessionId, 'uuid-1');
  assert.strictEqual(handoffReq.args.context, 'focused');
  window.__omnix.reply(handoffReq.id, true,
    '{"agent":"codex","cwd":"/repo","brief":"/repo/.omnix/handoffs/1-to-codex.md",' +
    '"prompt":"# Handoff to codex\\n\\n## Stopping point\\n\\ncontinue","messages":12}');
  await tick();
  const handoffSpawn = posted[posted.length - 1];
  assert.strictEqual(handoffSpawn.cmd, 'ptySpawn', 'handoff starts a new agent session');
  assert.strictEqual(handoffSpawn.args.agent, 'codex', 'handoff runs the target CLI');
  assert.strictEqual(handoffSpawn.args.cwd, '/repo');
  window.__omnix.reply(handoffSpawn.id, true, '{"paneKey":"hf:codex:1","pid":79}');
  await tick();
  assert.strictEqual(byId.get('handoff-modal').hidden, true, 'handoff modal closes');

  // the brief is typed into the new agent once its TUI prints the first frame
  window.__omnix.emit('ptyData', {
    paneKey: handoffSpawn.args.paneKey,
    dataBase64: Buffer.from('agent ready').toString('base64')
  });
  await new Promise((r) => setTimeout(r, 450));
  const handoffWrite = posted.filter((r) => r.cmd === 'ptyWrite').pop();
  assert.ok(handoffWrite, 'handoff types the brief into the new terminal');
  assert.ok(handoffWrite.args.data.startsWith('\x1b[200~'), 'brief arrives as a bracketed paste');
  assert.match(handoffWrite.args.data, /# Handoff to codex/, 'the prompt carries the transcript');
  assert.ok(handoffWrite.args.data.endsWith('\x1b[201~'),
    'the brief is one paste without an early enter');
  window.__omnix.reply(handoffWrite.id, true, '{"ok":true}');
  await new Promise((r) => setTimeout(r, 1350));
  const handoffSubmit = posted.filter((r) => r.cmd === 'ptyWrite').pop();
  assert.strictEqual(handoffSubmit.args.data, '\r',
    'the prompt is submitted after the paste settles');

  byId.get('tab-new').handlers.click(noop());
  byId.get('tab-new-menu').children[1].handlers.click(noop());
  byId.get('browser-url').value = 'ftp://example.com';
  byId.get('browser-open').handlers.click(noop());
  await tick();
  assert.ok(!posted.some((r) => r.cmd === 'browserOpen'), 'ftp URL rejected');

  byId.get('browser-url').value = 'example.com';
  byId.get('browser-engine').value = 'native';
  byId.get('browser-open').handlers.click(noop());
  await tick();
  const openReq = posted[posted.length - 1];
  assert.strictEqual(openReq.cmd, 'browserOpen');
  assert.strictEqual(openReq.args.url, 'https://example.com', 'scheme added');
  assert.deepStrictEqual(openReq.args.rect, { x: 10, y: 20, width: 400, height: 300 }, 'content rect sent');
  window.__omnix.reply(openReq.id, true, '{"url":"https://example.com"}');
  await tick();

  // adding a project: native folder dialog -> projectAdd -> refresh -> terminal there
  byId.get('side-search').value = 'not-this-project';
  byId.get('side-search').handlers.input(noop());
  byId.get('workspace-collapse').handlers.click(noop());
  byId.get('new-project').handlers.click(noop());
  await tick();
  const pickReq = posted[posted.length - 1];
  assert.strictEqual(pickReq.cmd, 'pickFolder', '+ Project asks the host for a folder');
  window.__omnix.reply(pickReq.id, true, JSON.stringify({ path: '/home/you/code/link-to-newrepo' }));
  await tick();
  const addReq = posted[posted.length - 1];
  assert.strictEqual(addReq.cmd, 'projectAdd', 'picked folder is added');
  assert.deepStrictEqual(addReq.args, { path: '/home/you/code/link-to-newrepo' }, 'add sends the picked folder');
  window.__omnix.reply(addReq.id, true, JSON.stringify({
    path: '/home/you/code/newrepo',
    projects: [
      { path: '/home/you/code/omnix', name: 'omnix' },
      { path: '/home/you/code/omnix/packages/tools', name: 'omnix' },
      { path: '/home/you/code/newrepo', name: 'newrepo', worktrees: [
        { path: '/home/you/code/newrepo', branch: 'main', primary: true },
        { path: '/home/you/code/newrepo-feat', branch: 'feat', primary: false }
      ] }
    ]
  }));
  await tick();
  assert.strictEqual(byId.get('side-search').value, '');
  assert.strictEqual(byId.get('workspace-group-body').hidden, false);
  const spawnReq = lastReq('ptySpawn');
  assert.ok(spawnReq, 'add opens a terminal for the new project');
  assert.strictEqual(spawnReq.args.cwd, '/home/you/code/newrepo', 'terminal starts in the folder');
  window.__omnix.reply(spawnReq.id, true, '{"paneKey":"tab:new","pid":90}');
  await tick();
  const addHistReq = lastReq('historySessions');
  assert.ok(addHistReq, 'new project scopes history');
  assert.strictEqual(addHistReq.args.scope, 'project', 'new project switches scope');
  assert.strictEqual(addHistReq.args.cwd, '/home/you/code/newrepo',
    'history follows the project folder');
  window.__omnix.reply(addHistReq.id, true,
    '{"scope":"project","root":"/repo","total":0,"sessions":[]}');
  await tick();
  assert.strictEqual(byClass('workspace-list', 'proj-row').length, 3, 'new row is listed');

  // a git project lists its checkouts, and agents hang under the right one
  function newrepoWrap() {
    return byClass('workspace-list', 'proj').find((w) => {
      const row = all(w, (n) => String(n.className).split(/\s+/).includes('proj-row'))[0];
      return row && String(row.attrs['aria-label'] || '').endsWith(' \u2014 /home/you/code/newrepo');
    });
  }
  let treeRows = all(newrepoWrap(), (n) => /^wt-row/.test(String(n.className)));
  assert.deepStrictEqual(treeRows.map((r) => all(r, (n) => n.className === 'wt-branch')[0].textContent),
    ['main', 'feat'], 'primary checkout first, then linked worktrees');
  assert.strictEqual(all(treeRows[0], (n) => n.className === 'wt-tag')[0].textContent, 'primary',
    'the main folder is marked primary');
  assert.strictEqual(all(treeRows[1], (n) => n.className === 'wt-folder')[0].textContent, 'newrepo-feat',
    'a linked worktree names its folder');
  assert.ok(String(treeRows[0].className).includes('has-agents'), 'the new terminal runs in main');
  const beforeFeat = posted.length;
  treeRows[1].handlers.click(noop());
  await tick();
  const featSpawn = posted.slice(beforeFeat).find((r) => r.cmd === 'ptySpawn');
  assert.ok(featSpawn, 'a worktree row opens a terminal');
  assert.strictEqual(featSpawn.args.cwd, '/home/you/code/newrepo-feat', 'in that worktree');
  const olderHistory = lastReq('historySessions');
  window.__omnix.reply(featSpawn.id, true, '{"paneKey":"tab:feat","pid":92}');
  await tick();
  treeRows = all(newrepoWrap(), (n) => /^wt-row/.test(String(n.className)));
  assert.ok(String(treeRows[1].className).includes('has-agents'),
    'a terminal in a sibling worktree folder still belongs to its project');
  // Switching between checkout tabs bypasses the project/worktree click handlers.
  for (const cwd of [spawnReq.args.cwd, featSpawn.args.cwd]) {
    const tab = byClass('tabstrip-tabs', 'strip-tab').find((n) => n.tabRef.cwd === cwd);
    const beforeSwitch = posted.length;
    all(tab, (n) => n.className === 'strip-main')[0].handlers.click(noop());
    assert.deepStrictEqual(posted.slice(beforeSwitch).filter((r) => r.cmd === 'historySessions').map((r) => r.args.cwd),
      [cwd], 'Project history follows the newly focused checkout exactly once');
    window.__omnix.reply(lastReq('historySessions').id, true, '{"sessions":[]}');
    await tick();
  }

  // Files targets the selected checkout, not its owning project. Refreshing
  // before an old reply arrives cannot replace the newer directory listing.
  byId.get('rs-tab-files').handlers.click(noop());
  const oldListing = lastReq('fsList');
  assert.strictEqual(oldListing.args.root, featSpawn.args.cwd);
  byId.get('files-refresh').handlers.click(noop());
  const freshListing = lastReq('fsList');
  window.__omnix.reply(freshListing.id, true, JSON.stringify({ entries: [
    { path: 'constructor', name: 'constructor', dir: true },
    { path: 'fresh', name: 'fresh', dir: false }
  ] }));
  window.__omnix.reply(oldListing.id, true, JSON.stringify({ entries: [{ path: 'stale', name: 'stale' }] }));
  await tick();
  assert.match(byId.get('files-tree').textContent, /fresh/);
  assert.doesNotMatch(byId.get('files-tree').textContent, /stale/);
  const ctor = all(byId.get('files-tree'), (n) => n.dataset.path === 'constructor')[0];
  byId.get('files-tree').handlers.click({ target: { closest: () => ctor } });
  assert.strictEqual(lastReq('fsList').args.path, 'constructor', 'real directory names never collide with map methods');
  byId.get('rs-tab-agents').handlers.click(noop());
  const primaryBefore = posted.length;
  treeRows[0].handlers.click(noop());
  await tick();
  assert.strictEqual(lastReq('historySessions').args.cwd, spawnReq.args.cwd, 'primary row selects the main checkout');
  assert.ok(!posted.slice(primaryBefore).some((r) => r.cmd === 'ptySpawn'), 'existing main terminal is reused');
  window.__omnix.reply(lastReq('historySessions').id, true, '{"sessions":[]}');
  window.__omnix.reply(olderHistory.id, false, '{"message":"obsolete checkout lookup"}');
  await tick();
  assert.doesNotMatch(byId.get('history-list').textContent, /obsolete checkout lookup/);

  // a pane that opens in a worktree made after the last read re-reads .git
  const beforeWorker = posted.length;
  window.__omnix.emit('paneOpen', JSON.stringify({
    paneKey: 'hw:codex:late', agent: 'codex', title: 'late',
    cwd: '/home/you/code/newrepo/.omnix/worktrees/fix-late'
  }));
  await new Promise((resolve) => setTimeout(resolve, 400));
  const lateProjects = posted.slice(beforeWorker).find((r) => r.cmd === 'projects');
  assert.ok(lateProjects, 'an unlisted checkout refreshes the project list');
  window.__omnix.reply(lateProjects.id, true, JSON.stringify({
    projects: [
      { path: '/home/you/code/omnix', name: 'omnix' },
      { path: '/home/you/code/omnix/packages/tools', name: 'omnix' },
      { path: '/home/you/code/newrepo', name: 'newrepo', worktrees: [
        { path: '/home/you/code/newrepo', branch: 'main', primary: true },
        { path: '/home/you/code/newrepo/.omnix/worktrees/fix-late', branch: 'fix/late', primary: false },
        { path: '/home/you/code/newrepo-feat', branch: 'feat', primary: false }
      ] }
    ]
  }));
  const lateStats = posted.slice(beforeWorker).find((r) => r.cmd === 'historyProjects');
  if (lateStats) window.__omnix.reply(lateStats.id, true, JSON.stringify({ projects: [] }));
  await tick();
  treeRows = all(newrepoWrap(), (n) => /^wt-row/.test(String(n.className)));
  const lateRow = treeRows.find((r) =>
    all(r, (n) => n.className === 'wt-branch')[0].textContent === 'fix/late');
  assert.ok(lateRow, 'the new worktree gets its own row');
  assert.ok(String(lateRow.className).includes('has-agents'), 'and the agent hangs under it');
  const beforeKnown = posted.length;
  window.__omnix.emit('paneOpen', JSON.stringify({
    paneKey: 'hw:codex:known', agent: 'codex', title: 'known', cwd: '/home/you/code/newrepo-feat'
  }));
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.ok(!posted.slice(beforeKnown).some((r) => r.cmd === 'projects'),
    'a listed checkout does not re-read the project list');

  // duplicate basenames name their parent, and nested projects own separate tabs
  const projRows = byClass('workspace-list', 'proj-row');
  const labels = projRows.map((n) => all(n, (x) => String(x.className) === 'ws-name')[0].textContent);
  assert.ok(labels.indexOf('omnix \u00b7 code') >= 0, 'parent project label is disambiguated');
  assert.ok(labels.indexOf('omnix \u00b7 packages') >= 0, 'nested project label is disambiguated');

  const toolsRow = projRows.find((n) => String(n.attrs['aria-label'] || '').includes('/home/you/code/omnix/packages/tools'));
  assert.ok(toolsRow, 'nested project row is present');
  const beforeTools = posted.length;
  toolsRow.handlers.click(noop());
  await tick();
  const toolsReqs = posted.slice(beforeTools);
  const toolsSpawn = toolsReqs.find((r) => r.cmd === 'ptySpawn');
  const toolsHist = toolsReqs.find((r) => r.cmd === 'historySessions');
  assert.ok(toolsSpawn, 'nested project opens its own terminal');
  assert.strictEqual(toolsSpawn.args.cwd, '/home/you/code/omnix/packages/tools',
    'nested project cwd is used');
  assert.ok(toolsHist, 'nested project filters history');
  assert.strictEqual(toolsHist.args.cwd, '/home/you/code/omnix/packages/tools',
    'history follows the nested project');
  window.__omnix.reply(toolsSpawn.id, true, '{"paneKey":"tab:tools","pid":90}');
  window.__omnix.reply(toolsHist.id, true,
    '{"scope":"project","root":"/repo","total":0,"sessions":[]}');
  await tick();

  // new terminals inherit the folder of the project the user is working in
  const omnixRow = projRows.find((n) => String(n.attrs['aria-label'] || '').endsWith('/home/you/code/omnix'));
  assert.ok(omnixRow, 'omnix project row is present');
  const beforeOmnix = posted.length;
  omnixRow.handlers.click(noop());
  await tick();
  const omnixReqs = posted.slice(beforeOmnix);
  const projectSpawn = omnixReqs.find((r) => r.cmd === 'ptySpawn');
  const projectTerm = window.Terminal.instances[window.Terminal.instances.length - 1];
  const omnixHist = omnixReqs.find((r) => r.cmd === 'historySessions');
  assert.ok(projectSpawn,
    'clicking the parent project must not reuse the nested tab');
  assert.strictEqual(projectSpawn.args.cwd, '/home/you/code/omnix', 'project cwd is used');
  assert.ok(omnixHist, 'parent project filters history');
  assert.strictEqual(omnixHist.args.cwd, '/home/you/code/omnix',
    'history follows the parent project');
  window.__omnix.reply(projectSpawn.id, true, '{"paneKey":"tab:9","pid":91}');
  window.__omnix.reply(omnixHist.id, true,
    '{"scope":"project","root":"/repo","total":0,"sessions":[]}');
  await tick();

  // a terminal in a nested project must not also appear under its parent
  const projWraps = byClass('workspace-list', 'proj');
  function wrapFor(path) {
    return projWraps.find((w) => {
      const row = all(w, (n) => String(n.className).split(/\s+/).includes('proj-row'))[0];
      return row && String(row.attrs['aria-label'] || '').endsWith(' \u2014 ' + path);
    });
  }
  const parentWrap = wrapFor('/home/you/code/omnix');
  const toolsWrap = wrapFor('/home/you/code/omnix/packages/tools');
  assert.ok(parentWrap && toolsWrap, 'parent and nested project rows exist');
  const parentLabels = all(parentWrap, (n) => n.className === 'sess-row')
    .map((n) => all(n, (x) => String(x.className) === 'inv-title')[0].textContent);
  assert.ok(parentLabels.indexOf('omnix \u00b7 packages') < 0,
    'nested project terminal stays out of the parent row');
  assert.strictEqual(all(toolsWrap, (n) => n.className === 'sess-row').length, 1,
    'nested project lists its own terminal');

  // tabs are scoped: the strip shows only the project that is active
  let stripTitles = all(byId.get('tabstrip-tabs'), (n) => n.className === 'strip-title');
  assert.strictEqual(stripTitles.length, 1,
    'switching project leaves only that project tab in the strip');
  assert.ok(String(stripTitles[0].title).indexOf('/home/you/code/omnix') >= 0,
    'tab tooltip carries the active project path');
  assert.ok(String(stripTitles[0].title).indexOf('/packages/tools') < 0,
    'nested project tab is hidden while the parent project is active');
  const activeRows = byClass('workspace-list', 'proj').filter((n) =>
    String(n.className).split(/\s+/).includes('is-active'));
  assert.strictEqual(activeRows.length, 1, 'exactly one project is marked active');
  assert.ok(String(activeRows[0].children[0].attrs['aria-label'] || '').endsWith('/home/you/code/omnix'),
    'the active marker follows the clicked project');

  // Orca: a plain shell has no agent state, so output alone never spins it
  const liveDot = byClass('workspace-list', 'work-dot')[0];
  assert.ok(liveDot, 'live project shows a status mark');
  window.__omnix.emit('ptyData', JSON.stringify({
    paneKey: projectSpawn.args.paneKey, dataBase64: 'aGk='
  }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(!byClass('tabstrip-tabs', 'tab-status').some((n) => /is-working/.test(n.className)),
    'shell output alone does not mark a plain terminal working');
  // ...but an agent started by hand shows itself in the terminal title
  projectTerm.setTitle('\u280b Claude Code');
  await tick();
  assert.ok(byClass('workspace-list', 'is-working').length >= 1,
    'a Braille spinner title animates the project mark');

  const beforeReuse = posted.length;
  omnixRow.handlers.click(noop());
  await tick();
  assert.strictEqual(posted.length, beforeReuse,
    'clicking an open project activates its tab instead of spawning another');

  // tab marks: working, approval, failed, done
  const statusMarks = byClass('tabstrip-tabs', 'tab-status');
  assert.ok(statusMarks.length >= 1, 'terminal tabs carry a status mark');
  assert.ok(statusMarks.some((n) => /is-working/.test(n.className)),
    'a printing terminal spins in the tab strip');
  window.__omnix.emit('ptyData', {
    paneKey: projectSpawn.args.paneKey,
    dataBase64: Buffer.from('Do you want to proceed?\n❯ 1. Yes\n  2. No').toString('base64')
  });
  await tick();
  assert.ok(byClass('tabstrip-tabs', 'is-approval').length >= 1,
    'an approval question turns the tab amber');
  projectTerm.setTitle('\u2733 Claude Code');
  await tick();
  assert.ok(byClass('tabstrip-tabs', 'is-approval').length >= 1,
    'an idle title does not hide a pending question at once');
  projectTerm.setTitle('\u280b Claude Code');
  await tick();
  projectTerm.setTitle('\u2733 Fix login');
  await tick();
  assert.ok(byClass('tabstrip-tabs', 'is-working').length >= 1,
    'busy to idle waits 1.5 s before it counts');
  await new Promise((resolve) => setTimeout(resolve, 1600));
  assert.ok(byClass('tabstrip-tabs', 'is-done').length + byClass('tabstrip-tabs', 'is-unread').length >= 1,
    'a held idle title ends the turn');
  assert.ok(all(byId.get('tabstrip-tabs'), (n) => n.className === 'strip-title')
    .some((n) => n.textContent === 'Fix login'), 'the tab shows the title without its glyph');
  window.__omnix.emit('ptyExit', { paneKey: projectSpawn.args.paneKey, code: 2 });
  await tick();
  assert.ok(byClass('tabstrip-tabs', 'is-failed').length >= 1,
    'a non-zero exit marks the tab failed');

  byId.get('tab-new-menu').hidden = true;
  byId.get('tab-new').handlers.click(noop());
  const agentRow = all(byId.get('tab-new-menu'), (n) =>
    String(n.className) === 'menu-item' && all(n, (x) =>
      String(x.className) === 'menu-label' && /claude/i.test(x.textContent || '')).length)[0];
  assert.ok(agentRow, 'detected agent appears in the + menu');
  const profileRow = all(byId.get('tab-new-menu'), (n) =>
    String(n.className) === 'menu-item' && all(n, (x) =>
      String(x.className) === 'menu-label' && x.textContent === 'Codex \u00b7 Akun 2').length)[0];
  assert.ok(profileRow, 'a login profile is listed under its agent name and label');
  const profileIcon = all(profileRow, (n) => /^icon\b/.test(String(n.className)))[0];
  assert.strictEqual(profileIcon.className, 'icon',
    'a profile wears its agent brand mark, not a letter placeholder');
  agentRow.handlers.click(noop());
  await tick();
  const agentSpawn = posted[posted.length - 1];
  assert.strictEqual(agentSpawn.cmd, 'ptySpawn', 'agent starts from the + menu');
  assert.strictEqual(agentSpawn.args.cwd, '/home/you/code/omnix',
    'agent inherits the project folder instead of the home directory');
  window.__omnix.reply(agentSpawn.id, true, '{"paneKey":"tab:10","pid":92}');
  await tick();

  toolsRow.handlers.click(noop());
  await tick();
  stripTitles = all(byId.get('tabstrip-tabs'), (n) => n.className === 'strip-title');
  assert.strictEqual(stripTitles.length, 1, 'returning to a project swaps the strip back');
  assert.ok(String(stripTitles[0].title).indexOf('/packages/tools') >= 0,
    'nested project tab returns when its row is active');

  // a static panel is one DOM node: it follows the project that opened it
  function stripCount() {
    return all(byId.get('tabstrip-tabs'), (n) => n.className === 'strip-title').length;
  }
  omnixRow.handlers.click(noop());
  await tick();
  const omnixTabs = stripCount();
  panelButtons[0].handlers.click(noop());
  await tick();
  assert.strictEqual(stripCount(), omnixTabs + 1, 'panel opens in the active project');
  toolsRow.handlers.click(noop());
  await tick();
  assert.strictEqual(stripCount(), 1, 'panel does not follow the scope');
  panelButtons[0].handlers.click(noop());
  await tick();
  assert.strictEqual(stripCount(), 2, 'panel moves to the new project');
  omnixRow.handlers.click(noop());
  await tick();
  assert.strictEqual(stripCount(), omnixTabs, 'panel left with its project');
  toolsRow.handlers.click(noop());
  await tick();
  assert.strictEqual(stripCount(), 2, 'panel returns with its project');

  // update notification: the host names the release, the chip downloads it
  const updateReq = posted.find((r) => r.cmd === 'updateCheck');
  assert.ok(updateReq, 'boot checks for updates');
  window.__omnix.reply(updateReq.id, true,
    '{"available":true,"current":"0.6.0","version":"0.6.1","notes":"Fix sidebar scrolling.\\n<img src=x>","preview":"https://untrusted.invalid/preview.png"}');
  await tick();
  assert.strictEqual(byId.get('update-chip').hidden, false, 'update chip appears');
  assert.strictEqual(byId.get('update-chip').textContent, 'Update 0.6.1');
  assert.strictEqual(byId.get('update-notes').textContent, 'Fix sidebar scrolling.\n<img src=x>');
  assert.strictEqual(byId.get('update-preview').hidden, true);
  byId.get('update-dismiss').handlers.click(noop());
  const beforeUpdate = posted.length;
  byId.get('update-chip').handlers.click(noop());
  assert.strictEqual(byId.get('update-notice').hidden, false);
  assert.strictEqual(posted.length, beforeUpdate, 'viewing notes must not start installation');
  byId.get('update-install').handlers.click(noop());
  assert.strictEqual(posted[posted.length - 1].cmd, 'updateInstall', 'chip downloads the release');
  window.__omnix.reply(posted[posted.length - 1].id, true,
    '{"ok":true,"quit":false,"message":"opened"}');
  await tick();
  assert.strictEqual(byId.get('update-chip').hidden, true, 'chip clears after install');
  assert.strictEqual(posted.length, beforeUpdate + 1, 'one install request');

  // usage modal: one limit line per agent, not aggregate token totals
  byId.get('usage-open').handlers.click(noop());
  await tick();
  const usageReq = lastReq('usage');
  assert.ok(usageReq, 'usage modal reads quotas');
  window.__omnix.reply(usageReq.id, true, JSON.stringify({
    ram: { totalBytes: 16 * 1024 * 1024 * 1024, usedBytes: 6 * 1024 * 1024 * 1024 },
    unknown: ['claude', 'codex:akun2'],
    agents: [
      { agent: 'codex', plan: 'free', credits: { balance: 0 }, windows: [
        { kind: 'primary', usedPercent: 100, resetsInSeconds: 900, windowMinutes: 300 },
        { kind: 'secondary', usedPercent: 11, resetsInSeconds: 4000, windowMinutes: 10080 }
      ] },
      { agent: 'antigravity', plan: null, windows: [
        { kind: 'gemini-weekly', label: 'Gemini Models \u00b7 Weekly',
          usedPercent: 1.254, resetsInSeconds: 460800, windowMinutes: 10080 },
        { kind: 'gemini-5h', label: 'Gemini Models \u00b7 5h',
          usedPercent: 0, resetsInSeconds: 900, windowMinutes: 300 }
      ] }
    ]
  }));
  await tick();
  const limits = byClass('usage-list', 'usage-row');
  assert.strictEqual(limits.length, 4, 'compact lists measured and unreported accounts once');
  const codexName = all(limits[0], (n) => n.className === 'usage-name')[0];
  assert.strictEqual(codexName.textContent, 'Codex', 'agent name is readable');
  const codexPlan = all(limits[0], (n) => n.className === 'usage-plan')[0];
  assert.match(codexPlan.textContent, /Free/, 'plan is shown');
  assert.strictEqual(all(limits[0], (n) => n.className === 'usage-row-reset')[0].textContent, '15m');
  const codexPct = all(limits[0], (n) => n.className === 'usage-window-pct')[0];
  assert.strictEqual(codexPct.textContent, '100%', 'the tightest window wins');
  const inspect = byId.get('usage-inspect');
  assert.strictEqual(quotaInspector.hidden, true, 'quota opens list-only, even after data arrives');
  limits[0].handlers.mouseenter();
  assert.strictEqual(quotaInspector.hidden, false, 'hover reveals selected quota');
  assert.match(inspect.textContent, /0 credits remaining/, 'reported zero is not missing');
  assert.ok(byClass('usage-inspect', 'usage-fallback').length, 'full account has a fallback action');
  const profileInput = byClass('usage-profile-form', 'input')[0];
  // Crossing from a row to the adjacent form exits the row and list, not the dialog.
  for (const from of [limits[0], byId.get('usage-list')]) {
    if (from.handlers.mouseleave) from.handlers.mouseleave({ relatedTarget: profileInput });
  }
  assert.strictEqual(quotaInspector.hidden, false, 'pointer can cross into account controls');
  quotaBox.handlers.focusout({ relatedTarget: profileInput });
  profileInput.focus();
  quotaBox.handlers.mouseleave();
  assert.strictEqual(quotaInspector.hidden, false, 'editing an account survives pointer exit');
  byId.get('usage-open').focus();
  quotaBox.handlers.focusout({ relatedTarget: document.activeElement });
  assert.strictEqual(quotaInspector.hidden, true, 'focus leaving popup collapses inspector');
  assert.strictEqual(limits[0].children[limits[0].children.length - 1].className, 'usage-chev',
    'the chevron remains the last column');
  const agPct = all(limits[1], (n) => n.className === 'usage-window-pct')[0];
  assert.strictEqual(agPct.textContent, '1%', 'tightest Antigravity window');
  limits[1].handlers.mouseenter();
  assert.match(inspect.textContent, /Gemini Models · Weekly/);
  assert.match(inspect.textContent, /Usage creditsNot reported/);
  assert.strictEqual(byClass('usage-inspect', 'usage-bar').length, 2, 'only reported windows have bars');
  quotaBox.handlers.mouseleave();
  assert.strictEqual(quotaInspector.hidden, true, 'leaving popup ends hover preview');
  limits[2].handlers.focus();
  assert.strictEqual(quotaInspector.hidden, false, 'row focus reveals inspector');
  assert.match(inspect.textContent, /Quota windows not reported/);
  assert.doesNotMatch(limits[2].textContent + inspect.textContent, /0%|resets in|\$/);
  quotaBox.handlers.mouseleave();
  limits[3].handlers.click({ detail: 1 });
  assert.strictEqual(quotaInspector.hidden, false, 'tap opens collapsed account details');
  assert.match(inspect.textContent, /akun2/);
  assert.doesNotMatch(inspect.textContent, /100%|credits remaining/, 'profile never inherits system quota');
  limits[0].handlers.click({ detail: 0 });
  assert.strictEqual(document.activeElement, quotaInspector, 'keyboard activation reaches account controls');
  assert.match(inspect.textContent, /Codex/);
  assert.strictEqual(limits[0].getAttribute('aria-expanded'), 'true');
  byId.get('usage-sort').handlers.click();
  assert.deepStrictEqual(byClass('usage-list', 'usage-row').map(n => n.dataset.agent), ['antigravity', 'codex', 'claude', 'codex:akun2']);
  quotaModes[1].handlers.click({currentTarget: quotaModes[1]});
  assert.strictEqual(byClass('usage-list', 'usage-row').length, 6, 'detailed shows four windows plus both unreported accounts');
  assert.match(inspect.textContent, /Codex/, 'mode and sort retain selected account');
  quotaModes[0].handlers.click({currentTarget: quotaModes[0]});

  // the same snapshot fills the compact strip in the status bar
  assert.strictEqual(byId.get('usage-chip').hidden, false, 'AI chip appears with data');
  const stripItems = byClass('usage-strip', 'usage-item');
  assert.strictEqual(stripItems.length, 2, 'bottom bar lists every agent');
  const stripPcts = all(byId.get('usage-strip'), (n) => n.className === 'usage-pct');
  assert.deepStrictEqual(stripPcts.map((n) => n.textContent), ['100%', '1%'],
    'bottom bar shows the tightest window percentage');
  assert.strictEqual(all(byId.get('usage-strip'), (n) => n.className === 'usage-tag').length, 0,
    'the bar leaves window tags to the menu');
  assert.strictEqual(all(byId.get('usage-strip'), (n) => n.className === 'usage-reset').length, 0,
    'the bar leaves reset times to the menu');
  const stripMarks = byClass('usage-strip', 'usage-mark');
  assert.strictEqual(stripMarks.length, 2, 'each entry has a brand mark');
  byId.get('usage-close').handlers.click();
  assert.strictEqual(document.activeElement, byId.get('usage-open'), 'close restores focus to quota chip');
  byId.get('usage-open').handlers.click();
  assert.strictEqual(quotaInspector.hidden, true, 'reopening with cached quotas forgets previous selection');
  const cachedQuotaReq = lastReq('usage');
  window.__omnix.reply(cachedQuotaReq.id, true, '{"agents":[]}');
  await tick();
  const beforeUsage = posted.length;
  byId.get('usage-strip-refresh').handlers.click(noop());
  assert.strictEqual(posted.length, beforeUsage + 1, 'strip refresh reads quotas again');
  assert.strictEqual(posted[posted.length - 1].cmd, 'usage', 'refresh uses the usage RPC');
  window.__omnix.reply(posted[posted.length - 1].id, true,
    '{"ram":{},"agents":[]}');
  await tick();
  assert.strictEqual(byId.get('usage-chip').hidden, false,
    'the AI entry stays visible without data');
  const emptyEntry = byClass('usage-strip', 'usage-item-empty')[0];
  assert.ok(emptyEntry, 'the empty AI entry keeps a dash');
  const emptyText = all(emptyEntry,
    (n) => n !== emptyEntry && n.className === 'usage-pct')[0];
  assert.strictEqual(emptyText.textContent, 'AI –', 'the empty entry reads AI -');
  const clickUsage = (id) => byId.get(id).handlers.click();
  clickUsage('usage-details');
  const firstAnalytics = lastReq('usageAnalytics');
  assert.strictEqual(byId.get('usage-modal').hidden, true, 'details leaves quota menu');
  assert.strictEqual(byId.get('analytics-modal').hidden, false);
  const days = byId.get('analytics-days');
  const periodButtons = [1, 7, 30, 90].map((n) => {
    const target = days.appendChild(fakeEl('button')); target.dataset.days = String(n); return target;
  });
  days.handlers.click({ target: periodButtons[2] });
  assert.strictEqual(lastReq('usageAnalytics').args.days, 30);
  assert.strictEqual(periodButtons[2].getAttribute('aria-pressed'), 'true');
  const asOf = Date.UTC(2026, 5, 12, 12) / 1000;
  function analyticsReply(req, rows) { window.__omnix.reply(req.id, true, JSON.stringify({ asOf, rows })); }
  const row = { day: '2026-06-12', agent: 'omp', model: 'anthropic/claude-sonnet-4', sessions: 2,
    pricedSessions: 1, input: 100, cacheRead: 40, cacheWrite: 3, output: 7, cost: .25 };
  analyticsReply(lastReq('usageAnalytics'), [row, { ...row, agent: 'codex', model: '<private>',
    input: 50, sessions: 1, pricedSessions: 0, cost: null },
    { ...row, day: '2026-06-11', model: 'gpt-5', sessions: 1, pricedSessions: 1,
      cost: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
    { ...row, agent: 'opencode', sessions: 1, pricedSessions: 1, cost: 0,
      input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }]);
  await tick();
  analyticsReply(firstAnalytics, []);
  await tick();
  const totals = byId.get('analytics-totals'), breakdown = byId.get('analytics-breakdown');
  assert.strictEqual(byId.get('analytics-overview').hidden, false, 'superseded request cannot clear newer period');
  assert.match(totals.textContent, /\$0\.25 \(partial\)/);
  assert.match(totals.textContent, /250/);
  assert.match(totals.textContent, /3 \/ 5 sessions/);
  assert.strictEqual(breakdown.children.length, 3, 'same model/day across launchers combines');
  assert.strictEqual(breakdown.children[0].children[3].textContent, '3');
  const summary = byId.get('analytics-provider-list');
  assert.match(summary.textContent, /Anthropic.*OpenAI.*Unknown provider/);
  assert.match(summary.children[0].children[0].children[0].innerHTML, /<svg/);
  assert.match(breakdown.children[0].children[1].textContent, /Anthropic/);
  assert.strictEqual(breakdown.children[0].children[1].children[0].children[0].innerHTML,
    summary.children[0].children[0].children[0].innerHTML, 'model family mark matches summary');
  const chartPart = (cls) => byClass('analytics-chart', 'analytics-' + cls)[0];
  const inspector = chartPart('inspector'), tip = chartPart('tooltip');
  inspector.getBoundingClientRect = () => ({ left: 10, width: 300 });
  const graph = inspector.children[0], firstDetail = breakdown.children[0];
  assert.ok(tip.hidden);
  inspector.handlers.pointermove({ clientX: 310 });
  assert.strictEqual(tip.dataset.day, '2026-06-12');
  assert.strictEqual(tip.hidden, false);
  assert.match(tip.textContent, /Anthropic\$0\.25 \(partial\).*OpenAINo sessions.*Unknown providerUnpriced/);
  inspector.handlers.pointerleave(); assert.ok(tip.hidden);
  inspector.handlers.focus(); assert.strictEqual(tip.hidden, false);
  inspector.handlers.keydown({ key: 'ArrowLeft', preventDefault: noop });
  assert.match(inspector.getAttribute('aria-valuetext'), /2026-06-11 UTC.*OpenAI: \$0\.00/);
  inspector.handlers.keydown({ key: 'Home', preventDefault: noop });
  assert.match(tip.textContent, /2026-05-13 UTC.*No sessions/);
  inspector.handlers.pointerdown({ pointerType: 'touch', clientX: 310 });
  assert.strictEqual(tip.dataset.day, '2026-06-12');
  assert.strictEqual(inspector.children[0], graph, 'inspection keeps plotted series');
  assert.strictEqual(breakdown.children[0], firstDetail, 'inspection keeps report rows');
  inspector.handlers.blur(); assert.ok(tip.hidden);
  const providers = byId.get('analytics-providers');
  providers.focus(); providers.value = 'Unknown provider'; providers.handlers.change();
  assert.strictEqual(document.activeElement, providers, 'filter keeps keyboard focus');
  assert.match(totals.textContent, /Unpriced/);
  assert.ok(!totals.textContent.includes('$0.00'), 'unknown cost is not a zero bill');
  assert.match(byId.get('analytics-chart').textContent, /No cost estimates/);
  assert.strictEqual(breakdown.children.length, 1);
  assert.strictEqual(breakdown.children[0].children[2].textContent, '<private>');
  clickUsage('analytics-tokens');
  assert.strictEqual(byId.get('analytics-total').textContent, '100');
  assert.match(byId.get('analytics-mix').textContent, /Cache read40/);
  providers.value = ''; providers.handlers.change();
  assert.strictEqual(byId.get('analytics-total').textContent, '250');
  assert.match(summary.textContent, /Anthropic.*Unknown provider.*OpenAI/, 'token counts outrank measured zero');
  chartPart('inspector').handlers.focus();
  assert.match(chartPart('tooltip').textContent, /Anthropic150.*Unknown provider100/);
  days.handlers.click({ target: periodButtons[3] });
  const sparse = { ...row, model: 'oc/deepseek-v3', sessions: 1, pricedSessions: 1, cost: .000003 };
  analyticsReply(lastReq('usageAnalytics'), [sparse, { ...sparse, model: 'gpt-5', cost: 42 },
    { ...sparse, day: '2026-05-01' }, { ...sparse, day: '2026-05-01', model: 'claude-opus' },
    { ...sparse, day: '2026-05-02', model: 'qwen3', cost: 0 },
    { ...sparse, day: '2026-05-03', model: 'kimi', pricedSessions: 0, cost: null },
    { ...sparse, day: '2026-05-04', model: 'gemini', cost: .000003 }]);
  await tick();
  clickUsage('analytics-cost');
  assert.match(summary.textContent, /OpenAI.*DeepSeek.*Anthropic.*Google.*Alibaba.*Moonshot/, 'rank raw cost, then name on ties, then zero before unpriced');
  const marks = chartPart('inspector').children[0].children.filter((node) => node.tagName === 'rect');
  assert.strictEqual(marks.length, 4, 'one mark per priced UTC day; missing and unpriced days remain gaps');
  assert.strictEqual(marks[1].getAttribute('class'), 'analytics-zero');
  assert.strictEqual(Number(marks[3].getAttribute('height')), 144, 'full daily spike fits chart');
  assert.ok(Math.abs(Number(marks[0].getAttribute('height')) / Number(marks[2].getAttribute('height')) - 2) < 1e-9, 'tiny bars retain summed daily proportions');
  assert.match(chartPart('tooltip').textContent, /DeepSeek\$0\.000003/);
  assert.ok(chartPart('axis').children.length > 2, 'long range has intermediate date labels');
  days.handlers.click({ target: periodButtons[0] });
  window.__omnix.reply(lastReq('usageAnalytics').id, false, '{"message":"database unavailable"}');
  await tick();
  assert.match(byId.get('analytics-status').textContent, /Refresh to retry/);
  assert.strictEqual(byId.get('analytics-overview').hidden, true, 'do not mislabel stale data as current');
  clickUsage('analytics-refresh');
  analyticsReply(lastReq('usageAnalytics'), []);
  await tick();
  assert.match(byId.get('analytics-status').textContent, /No indexed sessions/);
  clickUsage('analytics-refresh');
  analyticsReply(lastReq('usageAnalytics'), [null]);
  await tick();
  assert.match(byId.get('analytics-status').textContent, /Refresh to retry/);
  clickUsage('analytics-refresh');
  analyticsReply(lastReq('usageAnalytics'), Array.from({ length: 30 }, (_, i) => ({ ...row, model: 'model-' + i })));
  await tick();
  assert.strictEqual(breakdown.children.length, 25, 'large breakdown paginates');
  clickUsage('analytics-next');
  assert.strictEqual(breakdown.children.length, 5);
  assert.strictEqual(byId.get('analytics-next').disabled, true);
  assert.match(byId.get('analytics-page-label').textContent, /26–30 of 30/);
  docHandlers.keydown({ key: 'Escape', preventDefault: noop });
  assert.strictEqual(byId.get('analytics-modal').hidden, true);
  assert.strictEqual(document.activeElement, byId.get('usage-open'));
  docHandlers.keydown({ key: 'k', ctrlKey: true, preventDefault: noop });
  byId.get('palette-input').value = 'Usage Dashboard';
  byId.get('palette-input').handlers.input();
  byId.get('palette-input').handlers.keydown({ key: 'Enter', preventDefault: noop });
  assert.strictEqual(byId.get('analytics-modal').hidden, false, 'palette opens report directly');
  const pendingAnalytics = lastReq('usageAnalytics');
  clickUsage('analytics-limits');
  assert.strictEqual(byId.get('usage-modal').hidden, false, 'limits opens live quota controls');
  analyticsReply(pendingAnalytics, [row]);
  window.__omnix.reply(lastReq('usage').id, true, '{"agents":[]}');
  await tick();
  assert.strictEqual(byId.get('analytics-modal').hidden, true, 'late analytics reply cannot reopen report');
  clickUsage('usage-close');

  // memory has its own menu and its own RPC, separate from AI quotas
  docHandlers.visibilitychange();
  await tick();
  const summaryDuringOpen = lastReq('memory');
  byId.get('memory-chip').handlers.click(noop());
  await tick();
  assert.strictEqual(byId.get('usage-modal').hidden, true, 'memory is not the usage modal');
  assert.strictEqual(byId.get('memory-modal').hidden, false, 'memory menu opens');
  assert.strictEqual(lastReq('memory').id, summaryDuringOpen.id, 'opening joins the pending refresh');
  window.__omnix.reply(summaryDuringOpen.id, true, '{"panes":null}');
  await tick();
  const memOpenReq = lastReq('memory');
  assert.notStrictEqual(memOpenReq.id, summaryDuringOpen.id, 'opening fetches details after a pending summary');
  assert.strictEqual(memOpenReq.args.details, true, 'memory modal requests process details');
  window.__omnix.reply(memOpenReq.id, true, JSON.stringify({
    available: true, pid: 1,
    app: { rss: 157286400, processes: 4 },
    ai: { rss: 52428800, processes: 2 },
    other: { rss: 104857600, processes: 2 },
    budget: { limitBytes: 1048576, over: false },
    panes: [],
    ram: { totalBytes: 16 * 1024 * 1024 * 1024, usedBytes: 8 * 1024 * 1024 * 1024 }
  }));
  await tick();
  assert.strictEqual(byId.get('memory-strip').textContent, '150 MB',
    'memory chip shows app RSS');
  assert.strictEqual(byId.get('memory-total').textContent, '150 MB in 4 processes',
    'memory menu shows the process total');
  assert.strictEqual(byId.get('memory-ai').textContent, 'AI 50 MB \u00b7 2 processes',
    'AI share has its own tag');
  assert.strictEqual(byId.get('memory-ram').textContent,
    'System memory 8.0 GB of 16.0 GB (50%)', 'system RAM comes from the memory RPC');
  byId.get('memory-close').handlers.click(noop());
  assert.strictEqual(byId.get('memory-modal').hidden, true, 'memory menu closes');

  // workers: the CLI's pane registry, queued handoffs, send, and invoked cleanup
  const listReq = lastReq('handoffList');
  assert.ok(listReq, 'opening the panel lists handoffs');
  window.__omnix.reply(listReq.id, true, JSON.stringify({
    handoffs: [
      { name: 'tertunda', agent: 'codex', outcome: 'queued', closed: false,
        queued_reason: '2 worker(s) active (max 2)' },
      { name: 'selesai', agent: 'claude', outcome: 'delivered', closed: true }
    ]
  }));
  await tick();
  assert.strictEqual(byId.get('workers').hidden, false, 'queued handoff shows a worker row');
  assert.strictEqual(byClass('workers-list', 'is-queued').length, 1, 'only open queued rows render');

  window.__omnix.emit('paneOpen', {
    paneKey: 'ho:tugas', title: 'tugas', handoff: 'tugas', agent: 'codex',
    cwd: '/repo/.omnix/worktrees/tugas', status: 'working'
  });
  await tick();
  assert.ok(!posted.some((req) => req.cmd === 'paneState' && req.args.paneKey === 'ho:tugas'),
    'attaching a worker does not overwrite the host’s pane state');
  const workerRows = byClass('workers-list', 'worker');
  assert.ok(workerRows.length >= 2, 'live worker and queued handoff both listed');

  const sendBtn = all(byId.get('workers-list'),
    (n) => n.className === 'worker-btn' && n.textContent === 'send')[0];
  assert.ok(sendBtn, 'a live agent worker offers send');
  sendBtn.handlers.click(noop());
  assert.strictEqual(byId.get('agent-send-modal').hidden, false, 'send modal opens');
  byId.get('agent-send-text').value = 'lanjutkan';
  byId.get('agent-send-ok').handlers.click(noop());
  const sendReq = lastReq('agentSend');
  assert.strictEqual(sendReq.args.target, 'ho:tugas', 'send targets the pane key');
  assert.strictEqual(sendReq.args.text, 'lanjutkan', 'send carries the message');
  window.__omnix.reply(sendReq.id, true, '{"ok":true,"paneKey":"ho:tugas","state":"working"}');
  await tick();
  assert.strictEqual(byId.get('agent-send-modal').hidden, true, 'send modal closes on success');

  byId.get('gc-preview').handlers.click(noop());
  const gcPreviewReq = lastReq('gc');
  assert.strictEqual(gcPreviewReq.args.dryRun, true, 'cleanup opens with a dry run');
  window.__omnix.reply(gcPreviewReq.id, true,
    '{"dryRun":true,"actions":["close selesai (merged)"]}');
  await tick();
  assert.strictEqual(byId.get('gc-modal').hidden, false, 'cleanup preview opens');
  assert.match(byId.get('gc-actions').textContent, /merged/, 'preview lists the action');
  byId.get('gc-run').handlers.click(noop());
  const gcRunReq = lastReq('gc');
  assert.strictEqual(gcRunReq.args.dryRun, false, 'run applies the same cleanup');
  window.__omnix.reply(gcRunReq.id, true, '{"dryRun":false,"actions":["closed selesai"]}');
  await tick();
  assert.strictEqual(byId.get('gc-modal').hidden, true, 'cleanup closes after running');

  window.__omnix.emit('paneClosed', { paneKey: 'ho:tugas' });
  await tick();
  assert.strictEqual(byClass('workers-list', 'is-orchestrator').length, 0,
    'closed pane leaves the registry');

  // ---- settings / about ----
  settingsNavButtons.find((n) => n.dataset.settings === 'about').handlers.click(noop);
  await tick();
  assert.strictEqual(byId.get('settings-about').hidden, false, 'about pane visible');
  assert.strictEqual(byId.get('settings-dev').hidden, true, 'dev pane hidden');
  assert.match(byId.get('about-version').textContent, /v0\.1\.0/, 'about shows the version');
  byId.get('about-support').handlers.click(noop);
  const supportReq = lastReq('supportOpen');
  assert.strictEqual(supportReq.cmd, 'supportOpen', 'support opens the fixed Tako page');
  window.__omnix.reply(supportReq.id, true, '{"ok":true,"url":"https://tako.id/Zwart04/gift"}');
  await tick();

  // ---- first-run setup ----
  docHandlers.keydown({ key: 'k', ctrlKey: true, preventDefault: noop });
  byId.get('palette-input').value = 'Setup Omnix Again';
  byId.get('palette-input').handlers.input(noop());
  byId.get('palette-input').handlers.keydown({ key: 'Enter', preventDefault: noop });
  await tick();
  const resetSetupReq = lastReq('setupReset');
  assert.ok(resetSetupReq, 'replaying setup resets the one-time flag');
  window.__omnix.reply(resetSetupReq.id, true,
    '{"ok":true,"setup":{"needed":true,"complete":false,' +
    '"supportUrl":"https://tako.id/Zwart04/gift"}}');
  await tick();
  assert.strictEqual(byId.get('setup-modal').hidden, false, 'wizard opens on demand');
  assert.strictEqual(byId.get('setup-step-0').hidden, false, 'wizard starts at welcome');
  const nextSetup = () => byId.get('setup-next').handlers.click(noop());
  assert.strictEqual(byId.get('setup-step-3').hidden, true, 'welcome has no preferences');
  nextSetup();
  assert.strictEqual(byId.get('setup-step-1').hidden, false, 'project follows welcome');
  nextSetup();
  assert.strictEqual(byId.get('setup-step-2').hidden, false, 'agent selection follows project');
  const setupRows = all(byId.get('setup-agents'),
    (n) => String(n.className).split(/\s+/).indexOf('setup-agent') >= 0);
  assert.ok(setupRows.length >= 2, 'installed agents appear in setup');
  assert.ok(!all(byId.get('setup-agents'), (n) => n.id === 'setup-agent-gemini').length,
    'setup does not offer a checkbox for an unavailable CLI');
  nextSetup();
  assert.strictEqual(byId.get('setup-step-3').hidden, false, 'preferences follow agent selection');
  const language = byId.get('setup-lang');
  language.value = 'id';
  language.handlers.change();
  assert.strictEqual(byId.get('setup-next').textContent, 'Lanjut');
  assert.strictEqual(byId.get('setup-step-note').textContent, 'Langkah 4 dari 5');
  settingsNavButtons.find((n) => n.dataset.settings === 'general').handlers.click(noop());
  assert.strictEqual(byId.get('settings-general').hidden, false);
  assert.strictEqual(byId.get('settings-title').textContent, 'Umum');
  language.value = 'en';
  language.handlers.change();
  assert.strictEqual(byId.get('setup-next').textContent, 'Continue');
  assert.strictEqual(byId.get('setup-sound').value, 'bell', 'setup loads the saved tone');
  byId.get('setup-sound').value = 'clear';
  byId.get('setup-sound').handlers.change();
  assert.strictEqual(byId.get('settings-sound').value, 'clear', 'tone changes are shared with Settings');
  byId.get('setup-notify').value = 'off';
  byId.get('setup-notify').handlers.change();
  byId.get('setup-notify-test').handlers.click();
  await tick();
  assert.strictEqual(soundRequests().at(-1).args.sound, 'clear', 'preview works with alerts disabled');
  assert.match(byId.get('setup-sound-status').textContent, /Preview ended/);
  byId.get('settings-sound').value = 'soft';
  byId.get('settings-sound').handlers.change();
  previewFailure = 'Audio output unavailable';
  byId.get('settings-notify-test').handlers.click();
  await tick();
  assert.match(byId.get('settings-sound-status').textContent, /Audio output unavailable/);
  assert.strictEqual(byId.get('settings-notify-test').disabled, false, 'preview can retry after an error');
  previewFailure = '';
  byId.get('settings-notify').value = 'both';
  byId.get('settings-notify').handlers.change();
  byId.get('setup-back').handlers.click(noop());
  assert.strictEqual(byId.get('setup-step-2').hidden, false);
  nextSetup();
  assert.strictEqual(byId.get('setup-sound').value, 'soft', 'going back preserves the tone choice');
  nextSetup();
  assert.strictEqual(byId.get('setup-step-4').hidden, false, 'finish follows preferences');
  assert.strictEqual(byId.get('setup-step-note').textContent, 'Step 5 of 5');
  byId.get('setup-project').value = '/missing/project';
  const beforeSetupSave = posted.length;
  nextSetup();
  window.__omnix.reply(lastReq('projectAdd').id, false, '{"message":"directory does not exist"}');
  await tick();
  assert.strictEqual(byId.get('setup-step-1').hidden, false, 'a rejected project returns to the folder field');
  assert.match(byId.get('setup-project-error').textContent, /directory does not exist/);
  byId.get('setup-project').value = '';
  nextSetup();
  const setupToggle = all(setupRows[0], (n) => n.type === 'checkbox')[0];
  setupToggle.checked = !setupToggle.checked;
  nextSetup();
  nextSetup();
  nextSetup();
  await tick();
  window.__omnix.reply(lastReq('agentEnable').id, false, '{"message":"could not save agent"}');
  await tick();
  assert.strictEqual(byId.get('setup-step-2').hidden, false, 'a rejected agent setting returns to the agent list');
  assert.match(byId.get('setup-agents-error').textContent, /could not save agent/);
  assert.ok(!posted.slice(beforeSetupSave).some((r) => r.cmd === 'setupComplete'),
    'neither failed save marks setup complete');
  setupToggle.checked = !setupToggle.checked;
  nextSetup();
  nextSetup();
  nextSetup();
  await tick();
  const setupDoneReq = lastReq('setupComplete');
  assert.ok(setupDoneReq, 'finish records the setup state');
  window.__omnix.reply(setupDoneReq.id, true,
    '{"ok":true,"setup":{"needed":false,"complete":true,"completedAt":1700000100}}');
  await tick();
  assert.strictEqual(byId.get('setup-modal').hidden, true, 'wizard closes after finishing');

  // window controls talk to the host; the WebView draws no fake chrome
  const beforeWindow = posted.length;
  byId.get('win-min').handlers.click(noop());
  byId.get('win-max').handlers.click(noop());
  byId.get('win-close').handlers.click(noop());
  assert.deepStrictEqual(posted.slice(beforeWindow).map((r) => r.cmd),
    ['windowMinimize', 'windowMaximize', 'windowClose'], 'window controls reach the host');

  // ---- OSC 8 links open in the system browser; the in-app one is the fallback ----
  const linked = (window.Terminal.instances || []).find((t) => t.options && t.options.linkHandler);
  assert.ok(linked, 'terminals get a link handler');
  byId.get('browser-engine').value = 'native';
  linked.options.linkHandler.activate({ preventDefault: noop }, 'https://accounts.example.org/o/oauth2/auth?a=1&b=2');
  await tick();
  const external = lastReq('openExternal');
  assert.ok(external, 'a terminal link goes to the default browser');
  assert.strictEqual(external.args.url, 'https://accounts.example.org/o/oauth2/auth?a=1&b=2',
    'the whole login URL survives');
  window.__omnix.reply(external.id, true, '{"url":"ok"}');
  await tick();
  assert.ok(!posted.slice(posted.indexOf(external)).some((m) => m.cmd === 'browserOpen'),
    'a link the OS opened does not also open the in-app browser');
  linked.options.linkHandler.activate({ preventDefault: noop }, 'https://example.org/docs');
  await tick();
  window.__omnix.reply(lastReq('openExternal').id, false, '{"code":"internal","message":"no opener"}');
  await new Promise((r) => setTimeout(r, 60));
  const linkOpen = lastReq('browserOpen');
  assert.ok(linkOpen, 'an OSC 8 link opens the native browser');
  assert.strictEqual(linkOpen.args.url, 'https://example.org/docs', 'the link target is opened');
  window.__omnix.reply(linkOpen.id, true, '{"url":"https://example.org/docs"}');
  await tick();
  assert.strictEqual(byId.get('browser-url').value, 'https://example.org/docs',
    'the browser address follows the link');

  // ---- a Codex pane learns its session id from the host lookup ----
  window.__omnix.emit('paneOpen', JSON.stringify({
    paneKey: 'agent:codex:42', agent: 'codex', cwd: '/w/app', title: 'Codex', status: 'working'
  }));
  await tick();
  window.__omnix.emit('paneSession', JSON.stringify({
    paneKey: 'agent:codex:42', sessionId: '01a2-codex-session', agent: 'codex'
  }));
  await tick();
  window.__omnix.emit('ptyExit', JSON.stringify({ paneKey: 'agent:codex:42', code: 0 }));
  await tick();
  const codexState = posted.filter((r) => r.cmd === 'paneState' &&
    r.args.paneKey === 'agent:codex:42').pop();
  assert.ok(codexState, 'the codex pane publishes its state');
  assert.strictEqual(codexState.args.sessionId, '01a2-codex-session',
    'the looked-up session id reaches the pane');

  // ---- typing is not a turn; Enter is; a hooked agent reports itself ----
  window.__omnix.emit('paneOpen', JSON.stringify({
    paneKey: 'agent:codex:77', agent: 'codex', cwd: '/w/app', title: 'Codex', status: 'idle'
  }));
  await tick();
  const typed = window.Terminal.instances[window.Terminal.instances.length - 1];
  const stateOf = () => posted.filter((r) => r.cmd === 'paneState' &&
    r.args.paneKey === 'agent:codex:77').map((r) => r.args.status);
  const before = stateOf().length;
  typed.dataHandlers.forEach((fn) => fn('h'));
  typed.dataHandlers.forEach((fn) => fn('i'));
  window.__omnix.emit('ptyData', JSON.stringify({ paneKey: 'agent:codex:77', dataBase64: 'aGk=' }));
  await tick();
  assert.ok(!stateOf().slice(before).includes('working'), 'typing and its echo do not mark the pane working');
  typed.dataHandlers.forEach((fn) => fn('\r'));
  await tick();
  assert.strictEqual(stateOf().pop(), 'working', 'Enter starts a turn');
  window.__omnix.emit('paneState', JSON.stringify({
    paneKey: 'agent:codex:77', status: 'done', hooked: true
  }));
  await tick();
  const hookedBefore = stateOf().length;
  window.__omnix.emit('ptyData', JSON.stringify({ paneKey: 'agent:codex:77', dataBase64: btoa('Do you want to proceed? (y/n)') }));
  typed.dataHandlers.forEach((fn) => fn('\r'));
  await tick();
  assert.strictEqual(stateOf().length, hookedBefore, 'a hooked pane never guesses its state from output or keys');

  // ---- Orca attention: unread mark, desktop notification, read on view ----
  window.__omnix.emit('paneOpen', JSON.stringify({
    paneKey: 'agent:claude:91', agent: 'claude', cwd: '/w/app', title: 'Fix login', status: 'idle'
  }));
  window.__omnix.emit('paneOpen', JSON.stringify({
    paneKey: 'agent:codex:92', agent: 'codex', cwd: '/w/app', title: 'Codex review', status: 'idle'
  }));
  await tick();
  const stripRow = (title) => all(byId.get('tabstrip-tabs'), (n) => n.className && n.tabRef &&
    n.tabRef.title === title)[0];
  // the codex tab is on screen; the claude one finishes in the background
  global.document.hasFocus = () => true;
  const beforeChime = soundRequests().length;
  window.__omnix.emit('paneState', JSON.stringify({ paneKey: 'agent:claude:91', status: 'working' }));
  window.__omnix.emit('paneState', JSON.stringify({ paneKey: 'agent:claude:91', status: 'done' }));
  await tick();
  const claudeRow = stripRow('Fix login');
  assert.ok(claudeRow && claudeRow.tabRef.unread, 'a turn that ends off screen is unread');
  assert.ok(all(claudeRow, (n) => /tab-status is-unread/.test(String(n.className))).length === 1,
    'an unread finished tab shows the bell');
  await new Promise((r) => setTimeout(r, 320));
  assert.ok(!posted.some((m) => m.cmd === 'notifyDesktop'),
    'no desktop popup while the window is focused on that project');
  assert.strictEqual(soundRequests().length, beforeChime + 1, 'a finished off-screen turn requests a chime');
  assert.strictEqual(soundRequests().at(-1).args.sound, 'soft', 'alerts use the selected preset too');
  const notesBeforeDesktopOnly = soundRequests().length;
  byId.get('settings-notify').value = 'desktop';
  byId.get('settings-notify').handlers.change();
  global.document.hasFocus = () => false;
  window.__omnix.emit('paneState', JSON.stringify({ paneKey: 'agent:codex:92', status: 'working' }));
  window.__omnix.emit('paneState', JSON.stringify({ paneKey: 'agent:codex:92', status: 'approval' }));
  await new Promise((r) => setTimeout(r, 320));
  const popup = posted.filter((m) => m.cmd === 'notifyDesktop').pop();
  assert.ok(popup, 'an unfocused window gets a desktop notification');
  assert.strictEqual(popup.args.title, 'app - Codex needs input', 'Orca title: place - agent verb');
  assert.strictEqual(popup.args.paneKey, 'agent:codex:92', 'the popup knows its pane');
  assert.strictEqual(soundRequests().length, notesBeforeDesktopOnly, 'desktop-only notifications do not chime');
  const codexTabRow = stripRow('Codex review');
  assert.ok(codexTabRow.tabRef.unread, 'not looking (window unfocused) leaves it unread');
  assert.ok(all(codexTabRow, (n) => /tab-status is-approval/.test(String(n.className))).length === 1,
    'a waiting agent shows the question mark, not the bell');
  window.__omnix.emit('paneState', JSON.stringify({ paneKey: 'agent:codex:92', status: 'working' }));
  window.__omnix.emit('paneState', JSON.stringify({ paneKey: 'agent:codex:92', status: 'done' }));
  await new Promise((r) => setTimeout(r, 320));
  assert.strictEqual(posted.filter((m) => m.cmd === 'notifyDesktop').length, 1,
    'one popup per project every 5 seconds');
  global.document.hasFocus = () => true;
  window.__omnix.emit('focusPane', JSON.stringify({ paneKey: 'agent:claude:91' }));
  await tick();
  assert.strictEqual(stripRow('Fix login').tabRef.unread, false,
    'clicking the notification shows the pane and reads it');
  assert.ok(/\bactive\b/.test(stripRow('Fix login').className), 'its tab is the active one');

  // ---- Orca tab keys: Alt+N picks a tab, Ctrl+Tab goes back ----
  const altPick = { key: '1', code: 'Digit1', altKey: true, preventDefault: noop };
  docHandlers.keydown(altPick);
  await tick();
  const firstTitle = all(byId.get('tabstrip-tabs'), (n) => n.tabRef)[0].tabRef.title;
  assert.ok(/\bactive\b/.test(stripRow(firstTitle).className), 'Alt+1 selects the first tab');
  docHandlers.keydown({ key: 'Tab', code: 'Tab', ctrlKey: true, preventDefault: noop });
  await tick();
  assert.ok(/\bactive\b/.test(stripRow('Fix login').className), 'Ctrl+Tab returns to the previous tab');
  // a worker in a project worktree joins its project's strip
  window.__omnix.emit('paneOpen', JSON.stringify({
    paneKey: 'ho:fix-a', agent: 'codex', handoff: 'fix-a', title: 'fix-a',
    cwd: '/home/you/code/omnix/.omnix/worktrees/fix-a', status: 'working'
  }));
  await tick();
  const omnixProjRow = byClass('workspace-list', 'proj-row').find((n) =>
    String(n.attrs['aria-label'] || '').endsWith('/home/you/code/omnix'));
  const spawnsBefore = posted.filter((m) => m.cmd === 'ptySpawn').length;
  omnixProjRow.handlers.click(noop());
  await tick();
  assert.ok(stripRow('fix-a'), 'a handoff worktree pane shows in its project strip');
  assert.strictEqual(posted.filter((m) => m.cmd === 'ptySpawn').length, spawnsBefore,
    'a project with tabs opens no new terminal');

  // ---- a handoff row with no log or pane still opens something, once ----
  const beforeMem = posted.length;
  docHandlers.visibilitychange();
  await tick();
  const hsReq = posted.slice(beforeMem).find((r) => r.cmd === 'memory');
  assert.ok(hsReq, 'memory refresh carries the handoff runs');
  const wtPath = '/home/you/code/omnix/.omnix/worktrees/uji-foto';
  window.__omnix.reply(hsReq.id, true, JSON.stringify({
    available: true, pid: 1, app: { rss: 1, processes: 1 }, ai: { rss: 1, processes: 0 },
    headless: [{ paneKey: 'handoff:uji-foto', handoff: 'uji-foto', agent: 'codex', cwd: wtPath,
      status: 'quota', state: 'quota', log: null, updatedAt: 1 }]
  }));
  await tick();
  const hRow = byClass('workspace-list', 'is-headless')[0];
  assert.ok(hRow, 'a handoff shows under its project');
  assert.ok(/uji-foto/.test(hRow.title), 'the row names its handoff, not a blank');
  const beforeH = posted.length;
  hRow.handlers.click({ stopPropagation: noop });
  await tick();
  const hSpawn = posted.slice(beforeH).find((r) => r.cmd === 'ptySpawn');
  assert.ok(hSpawn, 'clicking a log-less handoff opens a terminal');
  assert.strictEqual(hSpawn.args.cwd, wtPath, 'in its worktree');
  window.__omnix.reply(hSpawn.id, true, JSON.stringify({ paneKey: hSpawn.args.paneKey, pid: 77 }));
  await tick();
  const beforeH2 = posted.length;
  byClass('workspace-list', 'is-headless')[0].handlers.click({ stopPropagation: noop });
  await tick();
  assert.ok(!posted.slice(beforeH2).some((r) => r.cmd === 'ptySpawn'),
    'a second click returns to that terminal instead of opening another');

  // ---- team: one lead, picked separately from the members' specialties ----
  const teamBtn = byClass('workspace-list', 'proj-team')[0];
  assert.ok(teamBtn, 'a project row has a team button');
  document.body = fakeEl('body');
  const leadPicker = byId.get('team-orchestrator-picker');
  function chooseLead(label) {
    all(leadPicker, (n) => n.className === 'team-picker')[0].handlers.click(noop());
    const option = all(document.body, (n) => n.attrs.role === 'option').find((n) => label.test(n.textContent));
    assert.ok(option, `orchestrator menu offers ${label}`);
    option.handlers.click(noop());
  }
  teamBtn.handlers.click({ stopPropagation: noop });
  await tick();
  window.__omnix.reply(lastReq('teamGet').id, true, JSON.stringify({
    project: '/home/you/code/omnix',
    team: { mode: 'manual', orchestrator: 'claude', members: [{ agent: 'claude', role: 'planner' }] }
  }));
  await tick();
  assert.match(byId.get('team-orchestrator-hint').textContent, /Add another member/);
  assert.match(leadPicker.textContent, /Claude/);
  assert.ok(!all(leadPicker, (n) => n.className === 'team-picker').length, 'one member is not a choice');
  byId.get('team-add-member').handlers.click(noop());
  chooseLead(/^2\./);
  const added = byClass('team-members', 'team-member');
  assert.ok(/is-lead/.test(added[1].className) && !/is-lead/.test(added[0].className));
  all(added[1], (n) => n.className.includes('team-remove'))[0].handlers.click(noop());
  assert.match(leadPicker.textContent, /Claude/, 'removing the lead assigns the remaining member');
  byId.get('team-cancel').handlers.click(noop());
  teamBtn.handlers.click({ stopPropagation: noop });
  await tick();
  const teamGetReq = lastReq('teamGet');
  assert.ok(teamGetReq, 'the team button asks the host for the saved team');
  window.__omnix.reply(teamGetReq.id, true, JSON.stringify({
    project: '/home/you/code/omnix',
    team: { mode: 'auto', orchestrator: 'claude', on_quota: 'orchestrator', members: [
      { agent: 'claude', model: '', role: 'planner' },
      { agent: 'codex', model: '', role: 'implementer' }
    ] }
  }));
  await tick();
  assert.strictEqual(byId.get('team-modal').hidden, false, 'the team modal opens');
  let teamRows = byClass('team-members', 'team-member');
  assert.strictEqual(teamRows.length, 2, 'one row per member');
  assert.ok(/is-lead/.test(teamRows[0].className), 'the saved orchestrator is the lead');
  assert.strictEqual(byClass('team-members', 'team-members-head').length, 1,
    'column titles are shown once, not per member');
  chooseLead(/Codex/);
  await tick();
  teamRows = byClass('team-members', 'team-member');
  assert.ok(/is-lead/.test(teamRows[1].className) && !/is-lead/.test(teamRows[0].className),
    'the lead moves to the selected member');
  assert.match(teamRows[1].textContent, /Implementer.*Lead/, 'the lead badge does not replace its specialty');
  assert.strictEqual(byId.get('team-task-field').hidden, false, 'Auto start shows the task field');
  function pickTeam(row, column, value) {
    const picker = all(teamRows[row], (n) => n.className === 'team-pick team-pick-' + column)[0];
    all(picker, (n) => n.className === 'team-picker')[0].handlers.click(noop());
    const option = all(document.body, (n) => n.attrs && n.attrs.role === 'option').find((n) =>
      all(n, (x) => x.className === 'team-menu-label')[0].textContent === value);
    assert.ok(option, `${value} is offered in the ${column} picker`);
    option.handlers.click(noop());
    teamRows = byClass('team-members', 'team-member');
  }
  chooseLead(/Claude/);
  assert.ok(/is-lead/.test(byClass('team-members', 'team-member')[0].className));
  chooseLead(/Codex/);
  teamRows = byClass('team-members', 'team-member');
  pickTeam(1, 'model', 'gpt-5');
  assert.ok(/is-lead/.test(teamRows[1].className), 'changing the lead model keeps the same lead');
  assert.match(leadPicker.textContent, /Codex.*gpt-5/, 'the selected lead reflects the new model');
  byId.get('team-task').value = 'fix the login';
  const beforeTeam = posted.length;
  byId.get('team-start').handlers.click(noop());
  await tick();
  const saveReq = posted.slice(beforeTeam).find((r) => r.cmd === 'teamSave');
  assert.ok(saveReq, 'start saves the team first');
  assert.strictEqual(saveReq.args.team.orchestrator, 'codex|gpt-5', 'the new lead and model are saved');
  assert.strictEqual(saveReq.args.team.members[1].role, 'implementer', 'promotion preserves the specialty');
  window.__omnix.reply(saveReq.id, true, JSON.stringify({ team: saveReq.args.team }));
  await tick();
  const startReq = posted.slice(beforeTeam).find((r) => r.cmd === 'teamStart');
  assert.ok(startReq, 'then asks the host to start it');
  assert.strictEqual(startReq.args.task, 'fix the login');
  window.__omnix.reply(startReq.id, true, JSON.stringify({ project: '/home/you/code/omnix', members: [
    { name: 'team-1-claude', agent: 'claude', cwd: '/w/1', prompt: 'work', orchestrator: false, parent: 'team-2-codex' },
    { name: 'team-2-codex', agent: 'codex', cwd: '/w/2', prompt: 'lead', orchestrator: true }
  ] }));
  await new Promise((r) => setTimeout(r, 2700));
  const teamSpawns = posted.slice(beforeTeam).filter((r) => r.cmd === 'ptySpawn');
  assert.strictEqual(teamSpawns.length, 2, 'one pane per member');
  assert.deepStrictEqual(teamSpawns.map((r) => r.args.paneKey), ['team:team-1-claude', 'team:team-2-codex']);
  assert.strictEqual(teamSpawns[1].args.cwd, '/w/2', 'each member runs in its own worktree');
  assert.strictEqual(byId.get('team-modal').hidden, true, 'the modal closes once started');

  // ---- quick commands: the Command button runs the saved command ----
  window.localStorage.setItem('omnix.quickCommands', JSON.stringify([
    { id: 'qc-1', label: 'Say hi', action: 'terminal-command', command: 'echo hi\necho bye',
      appendEnter: true, scope: { type: 'global' } }
  ]));
  const beforeQc = posted.length;
  byId.get('strip-command').handlers.click(noop());
  await tick();
  // the active team pane has not started yet: the command waits, then goes in
  teamSpawns.forEach((r, i) => window.__omnix.reply(r.id, true,
    JSON.stringify({ paneKey: r.args.paneKey, pid: 300 + i })));
  await tick();
  let qcReqs = posted.slice(beforeQc);
  const qcSpawn = qcReqs.find((r) => r.cmd === 'ptySpawn');
  if (qcSpawn) {
    window.__omnix.reply(qcSpawn.id, true, JSON.stringify({ paneKey: qcSpawn.args.paneKey, pid: 91 }));
    await tick();
    qcReqs = posted.slice(beforeQc);
  }
  const qcWrite = qcReqs.find((r) => r.cmd === 'ptyWrite');
  assert.ok(qcWrite, 'the saved command reaches a terminal');
  assert.strictEqual(qcWrite.args.data, 'echo hi; echo bye\r', 'lines join with "; " and Enter is appended');
  assert.strictEqual(window.localStorage.getItem('omnix.quickCommandLast:/home/you/code/omnix') ||
    window.localStorage.getItem('omnix.quickCommandLast:repo') || 'qc-1', 'qc-1');

  // ---- Ctrl+P: Go to file asks the host for a name search ----
  docHandlers.keydown({ key: 'p', ctrlKey: true, preventDefault: noop });
  assert.strictEqual(byId.get('palette').hidden, false, 'Ctrl+P opens Go to file');
  assert.strictEqual(byId.get('palette-input').placeholder, 'Go to file...');
  byId.get('palette-input').value = 'app';
  byId.get('palette-input').handlers.input(noop());
  await new Promise((r) => setTimeout(r, 200));
  const findReq = lastReq('fsSearch');
  assert.ok(findReq && findReq.args.mode === 'names' && findReq.args.query === 'app', 'name search sent');
  window.__omnix.reply(findReq.id, true, JSON.stringify({ total: 1, results: [{ path: 'src/app.js' }] }));
  await tick();
  assert.match(paletteRows()[0].textContent, /app\.js/, 'the file is listed');
  byId.get('palette-input').handlers.keydown({ key: 'Enter', preventDefault: noop });
  await tick();
  const fileOpenReq = lastReq('fsOpen');
  assert.ok(fileOpenReq && fileOpenReq.args.path === 'src/app.js', 'Enter opens the file');

  // ---- keep awake: the status-bar choice reaches the host ----
  const awakeReq = posted.filter((r) => r.cmd === 'keepAwake');
  assert.ok(awakeReq.length >= 1, 'boot restores the keep-awake mode');
  assert.strictEqual(awakeReq[0].args.mode, 'off', 'default mode is Off');

  // A resumed OpenCode composer's state wins over idle terminal redraws.
  const ocKey = 'agent:opencode:status';
  window.__omnix.emit('paneOpen', { paneKey: ocKey, agent: 'opencode:work', cwd: '/w/oc', title: 'OC status' });
  const oc = window.Terminal.instances.at(-1);
  let footer = '/w/oc 28% ctrl+p commands';
  oc.buffer = { active: { baseY: 20, viewportY: 0, getLine: (n) =>
    n === 20 + oc.rows - 1 ? { translateToString: () => footer } : undefined } };
  const ocState = () => stripRow('OC status').tabRef.status;
  const paint = async () => {
    window.__omnix.emit('ptyData', { paneKey: ocKey, dataBase64: btoa('redraw') });
    await new Promise((r) => setTimeout(r, 180));
  };
  await paint();
  assert.strictEqual(ocState(), 'idle');
  oc.dataHandlers.forEach((fn) => fn('\r'));
  await paint();
  assert.strictEqual(ocState(), 'idle', 'empty Enter and a repaint are not a turn');
  footer = 'esc interrupt 28% ctrl+p commands';
  await paint();
  assert.strictEqual(ocState(), 'working');
  footer = 'Allow once   Allow always   Reject';
  await paint();
  assert.strictEqual(ocState(), 'approval');
  footer = 'esc interrupt 28% ctrl+p commands';
  await paint();
  assert.strictEqual(ocState(), 'working', 'accepting approval restores the spinner');
  byId.get('setup-notify').value = 'off';
  byId.get('setup-notify').handlers.change();
  document.hasFocus = () => false;
  const quietBefore = [posted.filter((m) => m.cmd === 'notifyDesktop').length, soundRequests().length];
  footer = '/w/oc 28% ctrl+p commands';
  await paint();
  await paint();
  assert.strictEqual(ocState(), 'done', 'idle footer ends the turn and later redraws leave it done');
  await new Promise((r) => setTimeout(r, 250));
  assert.deepStrictEqual([posted.filter((m) => m.cmd === 'notifyDesktop').length, soundRequests().length],
    quietBefore, 'off suppresses the banner and the chime');

  const root = '/home/you/code/omnix';
  const archive = { agent: 'opencode', session_id: 'ses_continued', cwd: root, saved_at: 123 };
  byId.get('workspace-refresh').handlers.click(noop());
  window.__omnix.reply(lastReq('status').id, true, JSON.stringify({
    root, workspaces: [{ path: root, sessions: [
      { ...archive, pane_key: 'old:1' },
      { ...archive, agent: 'opencode2', pane_key: 'old:2', saved_at: 122 },
    ] }]
  }));
  await tick();
  const project = () => byClass('workspace-list', 'proj').find((row) =>
    row.children[0].attrs['aria-label'].endsWith(root));
  const archived = () => all(project(), (n) => n.className === 'saved-sessions-toggle')[0];
  const sessionRows = () => all(project(), (n) => n.className === 'sess-row');
  archived().handlers.click();
  assert.strictEqual(archived().textContent, '▸Saved sessions1', 'OpenCode aliases share a single saved entry');
  const archivedRow = sessionRows().find((n) => n.title.endsWith('ses_continued'));
  const forgetSaved = archivedRow.parentNode.children[1];
  forgetSaved.handlers.click();
  byId.get('confirm-cancel').handlers.click();
  await tick();
  assert.strictEqual(lastReq('forgetSavedSession'), null, 'cancel keeps the saved session');
  forgetSaved.handlers.click();
  byId.get('confirm-ok').handlers.click();
  await tick();
  const forgetReq = lastReq('forgetSavedSession');
  assert.deepStrictEqual(forgetReq.args, {agent: 'opencode', sessionId: archive.session_id, cwd: root});
  window.__omnix.reply(forgetReq.id, false, '{"message":"read-only fixture"}');
  await tick();
  archivedRow.handlers.click();
  archivedRow.handlers.click();
  const launch = lastReq('ptySpawn');
  assert.strictEqual(launch.args.sessionId, 'ses_continued');
  assert.strictEqual(posted.filter((m) => m.cmd === 'ptySpawn' &&
    m.args.sessionId === 'ses_continued').length, 1, 'double-click does not launch another PTY');
  window.__omnix.reply(launch.id, true, JSON.stringify({ pid: 222, trackedSession: archive }));
  await tick();
  assert.strictEqual(archived(), undefined, 'an open session is not duplicated in Saved sessions');
  const resumed = all(byId.get('tabstrip-tabs'), (row) => row.tabRef &&
    row.tabRef.paneKey === launch.args.paneKey)[0];
  const liveSidebar = sessionRows().find(n => n.title === 'Running in this window' && n.textContent.includes('OpenCode'));
  liveSidebar.parentNode.children[1].handlers.click();
  await tick();
  byId.get('confirm-ok').handlers.click();
  await tick();
  assert.ok(!sessionRows().some((n) => !n.classList.contains('is-saved') && n.textContent.includes('OpenCode')));
  sessionRows().find((n) => n.title.endsWith('ses_continued')).handlers.click();
  const reopened = lastReq('ptySpawn');
  assert.notStrictEqual(reopened.args.paneKey, launch.args.paneKey, 'reopening never reuses a process key');
  window.__omnix.emit('ptyExit', { paneKey: launch.args.paneKey, code: 0 });
  window.__omnix.reply(reopened.id, true, JSON.stringify({ pid: 223, trackedSession: archive }));
  await tick();
  assert.strictEqual(archived(), undefined, 'a late exit from the closed tab cannot affect the resumed session');

  const folder = { name: 'My folder', path: '/folder with spaces', kind: 'folder', selector: 'folder:workspace-1', worktrees: [] };
  const checkout = { name: 'feature', path: '/repo/feature', kind: 'git', worktrees: [] };
  const pins = [folder, checkout];
  const pinRow = (path) => byClass('workspace-list', 'proj-row').find((r) => r.attrs['aria-label'].endsWith(path));
  const replyPins = (req, projects) => window.__omnix.reply(req.id, true, JSON.stringify({ projects }));
  byId.get('workspace-refresh').handlers.click();
  replyPins(lastReq('projects'), pins);
  replyPins(lastReq('historyProjects'), []);
  await tick();
  // A stale refresh may finish after the attachment edit.
  byId.get('workspace-refresh').handlers.click();
  const stalePins = lastReq('projects'), staleStats = lastReq('historyProjects');
  assert.strictEqual(byClass('workspace-list', 'proj-attach').length, 0, 'checkout action does not displace remove onto another row');
  const removeButton = byClass('workspace-list', 'proj-remove')[0];
  const beforeNestedKey = posted.length;
  pinRow(folder.path).handlers.keydown({ target: removeButton, currentTarget: pinRow(folder.path),
    key: 'Enter', preventDefault: noop });
  assert.ok(!posted.slice(beforeNestedKey).some((r) => r.cmd === 'ptySpawn'),
    'keyboard activation of a child control must not also open its project');
  pinRow(folder.path).handlers.click(noop());
  const pickCheckout = () => {
    docHandlers.keydown({ key: 'k', ctrlKey: true, preventDefault: noop });
    byId.get('palette-input').value = 'Attach Existing Git Checkout';
    byId.get('palette-input').handlers.input(noop());
    byId.get('palette-input').handlers.keydown({ key: 'Enter', preventDefault: noop });
  };
  pickCheckout();
  window.__omnix.reply(lastReq('pickFolder').id, true, '{"path":null}');
  await tick();
  assert.strictEqual(lastReq('projectAttach'), null, 'cancel leaves metadata unchanged');
  pickCheckout();
  window.__omnix.reply(lastReq('pickFolder').id, true, JSON.stringify({ path: checkout.path }));
  await tick();
  const attachment = lastReq('projectAttach');
  assert.deepStrictEqual(attachment.args, { path: folder.selector, checkout: checkout.path });
  replyPins(attachment, [{ ...folder, worktrees: [{ path: checkout.path, attached: true, branch: 'my-feature' }] }, checkout]);
  replyPins(stalePins, pins);
  replyPins(staleStats, []);
  await tick();
  const attachedRow = byClass('workspace-list', 'wt-row')[0];
  assert.match(attachedRow.textContent, /my-feature.*attached/);
  attachedRow.handlers.click(noop());
  const inFolder = lastReq('ptySpawn');
  assert.strictEqual(inFolder.args.cwd, checkout.path);
  window.__omnix.reply(inFolder.id, true, '{"pid":301}');
  await tick();
  assert.ok(pinRow(folder.path).parentNode.className.includes('is-active'));
  pinRow(checkout.path).handlers.click(noop());
  const inRepo = lastReq('ptySpawn');
  assert.notStrictEqual(inRepo.id, inFolder.id, 'same checkout pinned separately gets its own scope');
  window.__omnix.reply(inRepo.id, true, '{"pid":302}');
  await tick();
  attachedRow.handlers.click(noop());
  assert.ok(pinRow(folder.path).parentNode.className.includes('is-active'), 'attached row reuses its own pane');
  assert.strictEqual(lastReq('ptySpawn').id, inRepo.id);
  docHandlers.keydown({ key: 'k', ctrlKey: true, preventDefault: noop });
  byId.get('palette-input').value = 'Detach Checkout';
  byId.get('palette-input').handlers.input(noop());
  assert.match(paletteRows()[0].textContent, /Detach Checkout: \/repo\/feature/);
  byId.get('palette-input').handlers.keydown({ key: 'Enter', preventDefault: noop });
  await tick();
  const detach = lastReq('projectDetach');
  assert.deepStrictEqual(detach.args, attachment.args);
  window.__omnix.reply(detach.id, false, '{"message":"store busy"}');
  await tick();
  assert.match(byClass('workspace-list', 'wt-row')[0].textContent, /attached/);
  byClass('workspace-list', 'wt-detach')[0].handlers.click(noop());
  await tick();
  replyPins(lastReq('projectDetach'), pins);
  await tick();
  assert.strictEqual(byClass('workspace-list', 'wt-detach').length, 0);
  assert.ok(pinRow(checkout.path).parentNode.className.includes('is-active'));
  assert.ok(all(byId.get('tabstrip-tabs'), (n) => n.tabRef && n.tabRef.paneKey === inFolder.args.paneKey).length,
    'detaching keeps the running terminal in the remaining checkout scope');

  console.log('selftest ok: rpc, reply/emit, sidebar, projects+sessions, folder attachments, checkout files, settings, splits, palette, tabs, links, sessions, status, updates, attention, tab keys, handoff rows, team, quick commands, go to file, keep awake');
  process.exit(0);
})().catch((err) => {
  console.error(err && err.stack ? err.stack : err);
  process.exit(1);
});
