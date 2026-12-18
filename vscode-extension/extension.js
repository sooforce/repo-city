// Repo City for VS Code: shows the open workspace as a 3D city in a side panel and keeps it in sync as you code.
// The page is the same app as https://sooforce.github.io/repo-city/, bundled in media/. Nothing leaves your computer
// except optional dependency checks against the public OSV database, which you start yourself.
const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

let panel = null;
let state = null; // { folder, files: Map(path -> size), excludeRe }

function activate(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('repoCity.open', () => open(context)),
    vscode.commands.registerCommand('repoCity.reveal', async (uri) => {
      uri = uri || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);
      await open(context);
      if (uri) focus(uri);
    }),
  );
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
  item.text = '$(globe) City';
  item.tooltip = 'Open this workspace as a city';
  item.command = 'repoCity.open';
  item.show();
  context.subscriptions.push(item);
}

async function pickFolder() {
  const folders = vscode.workspace.workspaceFolders || [];
  if (!folders.length) { vscode.window.showInformationMessage('Repo City: open a folder first.'); return null; }
  if (folders.length === 1) return folders[0];
  return vscode.window.showWorkspaceFolderPick({ placeHolder: 'Which folder should become a city?' });
}

async function open(context) {
  if (panel) { panel.reveal(vscode.ViewColumn.Beside); return; }
  const folder = await pickFolder();
  if (!folder) return;
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  panel = vscode.window.createWebviewPanel('repoCity', `City · ${folder.name}`, vscode.ViewColumn.Beside, {
    enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media],
  });
  panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'icon.png');
  panel.webview.html = page(panel.webview, media);
  const cfg = vscode.workspace.getConfiguration('repoCity');
  state = { folder, files: new Map(), exclude: cfg.get('exclude'), max: cfg.get('maxFiles') };
  state.excludeRe = globDirsToRegex(state.exclude);
  const subs = [];
  panel.webview.onDidReceiveMessage((m) => onMessage(m), null, subs);
  subs.push(watch(folder));
  subs.push(vscode.window.onDidChangeActiveTextEditor((e) => { if (e) focus(e.document.uri); }));
  panel.onDidDispose(() => { subs.forEach((s) => s.dispose()); panel = null; state = null; });
}

// Rewrite the site's index.html for the webview: resource base, strict CSP with a nonce, no analytics.
function page(webview, media) {
  const nonce = crypto.randomBytes(16).toString('base64');
  const base = webview.asWebviewUri(media).toString() + '/';
  let html = fs.readFileSync(path.join(media.fsPath, 'index.html'), 'utf8');
  const csp = [
    "default-src 'none'",
    `img-src ${webview.cspSource} data: blob: https://avatars.githubusercontent.com`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `font-src ${webview.cspSource}`,
    `script-src ${webview.cspSource} 'nonce-${nonce}'`,
    `connect-src ${webview.cspSource} https://api.osv.dev`,
    `worker-src ${webview.cspSource} blob:`,
  ].join('; ');
  html = html.replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, '');
  html = html.replace(/<script[^>]*cloudflareinsights[^>]*><\/script>/gi, '');
  html = html.replace(/<script(?![^>]*\bsrc=)/gi, `<script nonce="${nonce}"`);
  html = html.replace(/<script([^>]*\bsrc=)/gi, `<script nonce="${nonce}"$1`);
  html = html.replace(/<head>/i, `<head>\n<base href="${base}">\n<meta http-equiv="Content-Security-Policy" content="${csp}">\n<meta name="rc-host" content="vscode">`);
  return html;
}

function globDirsToRegex(glob) {
  const m = /\{([^}]+)\}/.exec(glob || '');
  const names = m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
  if (!names.length) return null;
  const esc = names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`(^|/)(${esc.join('|')})(/|$)`);
}

const rel = (uri) => state && path.relative(state.folder.uri.fsPath, uri.fsPath).split(path.sep).join('/');
const inside = (r) => r && !r.startsWith('..') && !path.isAbsolute(r);

async function statSize(uri) {
  try {
    if (uri.scheme === 'file') return (await fs.promises.stat(uri.fsPath)).size;
    return (await vscode.workspace.fs.stat(uri)).size;
  } catch { return null; }
}

async function scan() {
  const pattern = new vscode.RelativePattern(state.folder, '**/*');
  const uris = await vscode.workspace.findFiles(pattern, state.exclude, state.max + 1);
  const truncated = uris.length > state.max;
  const list = uris.slice(0, state.max);
  const files = new Map();
  let next = 0;
  await Promise.all(Array.from({ length: 64 }, async () => {
    while (next < list.length) {
      const u = list[next++];
      const size = await statSize(u);
      if (size != null) files.set(rel(u), size);
    }
  }));
  state.files = files;
  state.truncated = truncated;
}

function sendTree() {
  if (!panel || !state) return;
  const files = [...state.files].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  panel.webview.postMessage({ type: 'tree', name: state.folder.name, files, truncated: !!state.truncated });
}

async function onMessage(m) {
  if (!state) return;
  if (m.type === 'ready') {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Repo City: reading files' }, scan);
    sendTree();
    if (vscode.window.activeTextEditor) setTimeout(() => focus(vscode.window.activeTextEditor.document.uri), 1500);
  } else if (m.type === 'read' && typeof m.path === 'string') {
    const uri = vscode.Uri.joinPath(state.folder.uri, ...m.path.split('/'));
    if (!inside(rel(uri)) || !state.files.has(m.path)) { panel.webview.postMessage({ type: 'file', id: m.id, error: 'not in workspace' }); return; }
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      const text = bytes.length > 2_000_000 ? '' : new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      panel.webview.postMessage({ type: 'file', id: m.id, text });
    } catch (e) { panel.webview.postMessage({ type: 'file', id: m.id, error: String(e.message || e) }); }
  } else if (m.type === 'open' && typeof m.path === 'string') {
    const uri = vscode.Uri.joinPath(state.folder.uri, ...m.path.split('/'));
    if (inside(rel(uri))) vscode.window.showTextDocument(uri, { preview: true, viewColumn: vscode.ViewColumn.One });
  }
}

function focus(uri) {
  if (!panel || !state) return;
  const r = rel(uri);
  if (inside(r) && state.files.has(r)) panel.webview.postMessage({ type: 'focus', path: r });
}

// Keep the city in sync: new, changed and deleted files are batched and sent about once a second.
function watch(folder) {
  const w = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**/*'));
  let timer = null;
  const pending = new Map();
  const flush = async () => {
    timer = null;
    if (!state) return;
    let changed = false;
    for (const [r, kind] of pending) {
      if (kind === 'delete') {
        if (state.files.delete(r)) changed = true;
        const prefix = r + '/';
        for (const k of [...state.files.keys()]) if (k.startsWith(prefix)) { state.files.delete(k); changed = true; }
      } else {
        const size = await statSize(vscode.Uri.joinPath(state.folder.uri, ...r.split('/')));
        if (size == null) continue;
        let isFile = true;
        try { isFile = (await vscode.workspace.fs.stat(vscode.Uri.joinPath(state.folder.uri, ...r.split('/')))).type & vscode.FileType.File; } catch { isFile = false; }
        if (!isFile) continue;
        if (state.files.get(r) !== size) { state.files.set(r, size); changed = true; }
      }
    }
    pending.clear();
    if (changed) sendTree();
  };
  const on = (kind) => (uri) => {
    const r = rel(uri);
    if (!inside(r) || !r || (state && state.excludeRe && state.excludeRe.test(r))) return;
    pending.set(r, kind);
    clearTimeout(timer);
    timer = setTimeout(flush, 900);
  };
  w.onDidCreate(on('create'));
  w.onDidChange(on('change'));
  w.onDidDelete(on('delete'));
  return w;
}

function deactivate() {}
module.exports = { activate, deactivate };
