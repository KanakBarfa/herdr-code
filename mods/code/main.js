// Code: a VS Code-style tab for one folder. Top bar with file search (any path, /tmp/a.png too),
// explorer tree, search in files, source control (stage, diff, commit, push/pull, branches),
// a tabbed editor with git blame for the cursor line, an image viewer and Markdown/SVG preview.
// Each Code tab keeps its own session (open files, unsaved drafts, expanded folders, view) in
// localStorage, keyed by the tab's props, so it comes back exactly as it was after a restart.
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input, Scrollbar, ScrollHandle, v_virtual_list, VirtualListScrollHandle, TextView } from "gpui-base";
import { exec, readTextFile, writeTextFile, theme, settings, window, props, spaces, panes, focused, nextCommand, home, appHome, run, openOverlay } from "herdr";

import { READ, CAPPED, HEAVY, HEAVY_RE, LIST_FILES, APPLY, diffRows, splitRows, hunkPatch, parseDetails, parseChanges, parseBlame, DETAILS_FORMAT, LOG_FORMAT, parseLog, layoutGraph, rowSvg, LIST_WORKTREES, parseWorktrees, POLL, LIST_DIRS } from "./git.js";

const SESSION = "session.v1";
// Pop or drop a stash only if stash@{n} is still the one shown ($1 sha, $2 ref, $3 pop|drop).
const STASH_SAFE = '[ "$(git rev-parse -q --verify "$2")" = "$1" ] || { echo "The stash list changed; try again" >&2; exit 1; }; git stash "$3" "$2"';
const ICON = name => `mods/code/icons/${name}.svg`;

// File icons: language logos from Material Icon Theme (MIT, icons/lang/LICENSE), as in VS Code.
// They're full-color, so they're drawn as images; files without one get the plain page icon.
const LOGO_EXT = new Map([
  ["python", "py pyi pyx pyw"], ["javascript", "js mjs cjs"], ["typescript", "ts mts cts"], ["react", "jsx"], ["react_ts", "tsx"],
  ["go", "go"], ["rust", "rs"], ["java", "java"], ["kotlin", "kt kts"], ["c", "c"], ["cpp", "cc cpp cxx hpp hh"], ["h", "h"],
  ["csharp", "cs"], ["ruby", "rb"], ["php", "php"], ["swift", "swift"], ["html", "html htm"], ["css", "css"], ["sass", "scss sass"],
  ["less", "less"], ["vue", "vue"], ["svelte", "svelte"], ["json", "json jsonc json5 geojson"], ["yaml", "yaml yml"], ["toml", "toml"],
  ["xml", "xml plist xsd"], ["markdown", "md markdown mdx"], ["console", "sh bash zsh fish ps1 bat cmd"], ["lock", "lock"],
  ["database", "sql sqlite db"], ["image", "png jpg jpeg gif webp bmp ico svg avif tif tiff"], ["zip", "zip tar gz tgz bz2 xz 7z rar jar whl"],
  ["pdf", "pdf"], ["settings", "ini cfg conf properties"], ["document", "txt text rst adoc"], ["log", "log"], ["table", "csv tsv xls xlsx"],
  ["graphql", "graphql gql"], ["proto", "proto"], ["terraform", "tf tfvars hcl"], ["nix", "nix"], ["lua", "lua"], ["dart", "dart"],
  ["r", "r"], ["julia", "jl"], ["scala", "scala sc"], ["elixir", "ex exs"], ["erlang", "erl hrl"], ["haskell", "hs"], ["clojure", "clj cljs"],
  ["certificate", "pem crt cer"], ["key", "key"], ["jupyter", "ipynb"], ["prisma", "prisma"], ["zig", "zig"],
].flatMap(([logo, exts]) => exts.split(" ").map(e => [e, logo])));
const LOGO_NAME = new Map([
  ["dockerfile", "docker"], [".dockerignore", "docker"], ["docker-compose.yml", "docker"], ["docker-compose.yaml", "docker"],
  ["makefile", "makefile"], ["license", "certificate"], ["license.md", "certificate"], ["jenkinsfile", "jenkins"],
  [".gitignore", "git"], [".gitattributes", "git"], [".gitmodules", "git"], [".gitkeep", "git"],
  ["package.json", "npm"], ["package-lock.json", "npm"], [".npmrc", "npm"],
]);
const logoOf = name => {
  const n = String(name).split("/").pop().toLowerCase();
  return LOGO_NAME.get(n) ?? (n.startsWith("dockerfile") ? "docker" : n.startsWith("jenkinsfile") ? "jenkins" : n.startsWith(".env") ? "tune" : null)
    ?? (n.includes(".") ? LOGO_EXT.get(n.slice(n.lastIndexOf(".") + 1)) : null) ?? null;
};
// The icon for a file name; `dim` for gitignored entries.
const fileIconEl = (name, size, t, dim = false) => {
  const logo = logoOf(name);
  return logo ? image(ICON(`lang/${logo}`)).size(size).flex_none().when(dim, el => el.opacity(0.45))
    : svg(ICON("file")).size(size).flex_none().text_color(dim ? t.dim : t.muted);
};
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js", toml: "yaml", yml: "yaml", jsonc: "json", svelte: "html", vue: "html", markdown: "md", htm: "html" };
const IMAGES = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "tif", "tiff", "avif"]);
const PREVIEW = new Set(["md", "markdown", "mdx", "svg"]);
const PER_FOLDER = 500, TOTAL = 5000, MAX_MATCHES = 2000, MAX_ROWS = 600, DRAFT_CAP = 2_000_000;
const CACHE = "data/code"; // under appHome(): image() only loads from the app's own folder

const base = p => p.split("/").pop();
const dirOf = p => p.includes("/") ? p.slice(0, p.lastIndexOf("/")) || "/" : "";
const join = (a, b) => `${a.endsWith("/") ? a.slice(0, -1) : a}/${b}`;
const extOf = p => { const n = base(p).toLowerCase(); return n.includes(".") ? n.split(".").pop() : n; };
const langOf = p => LANG[extOf(p)] ?? extOf(p);
const capLine = s => s.length > 300 ? s.slice(0, 300) + "…" : s;
const untab = text => text.replace(/[^\t]*\t/g, s => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));
const bytes = n => n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36); }
function ago(sec) {
  const d = Date.now() / 1000 - sec;
  for (const [n, u] of [[31536000, "year"], [2592000, "month"], [604800, "week"], [86400, "day"], [3600, "hour"], [60, "minute"]]) {
    if (d >= n) { const k = Math.floor(d / n); return `${k} ${u}${k > 1 ? "s" : ""} ago`; }
  }
  return "just now";
}

function here() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on: space?.machine ?? null };
}

// A 1-based UTF-8 byte column (git grep --column) as a 1-based UTF-16 column.
function utf16Col(text, col) {
  if (col <= 1 || !/[^\x00-\x7f]/.test(text)) return col;
  let bytes = 0, i = 0;
  for (const ch of text) {
    if (bytes >= col - 1) break;
    const c = ch.codePointAt(0);
    bytes += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    i += ch.length;
  }
  return i + 1;
}

// Subsequence match with bonuses for runs, word starts and the file name.
function fuzzy(q, path) {
  const t = path.toLowerCase(), start = t.lastIndexOf("/") + 1;
  let i = 0, score = 0, last = -2;
  for (let j = 0; j < t.length && i < q.length; j++) {
    if (t[j] !== q[i]) continue;
    const prev = t[j - 1];
    score += (j === last + 1 ? 6 : 1) + (j >= start ? 3 : 0) + (j === 0 || prev === "/" || prev === "-" || prev === "_" || prev === "." ? 4 : 0);
    last = j; i++;
  }
  return i === q.length ? score - t.length * 0.02 : -1;
}

async function listDir(path, on) {
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  const r = await exec("sh", ["-c", script, "code", path], { on });
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  return parseList(r.stdout);
}
function parseList(out) {
  const f = out.split("\0"), list = [];
  for (let i = 0; i + 1 < f.length; i += 2) list.push({ name: f[i + 1], dir: f[i] === "d" });
  return list.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

// Writes a file here or on another machine. Refuses (like writeTextFile) when the file no longer
// matches `expected` (null: it must not exist yet). Remote text goes through a local temp file and
// hc's stdin to a temp file there, then `cat >` keeps the file's mode.
async function saveFile(abs, text, expected, on) {
  if (!on) return writeTextFile(abs, text, expected);
  const now = await readTextFile(abs, { on });
  if (now !== expected) throw new Error("The file changed since it was opened");
  const tmp = `${appHome()}/${CACHE}/save-${hash(`${on}|${abs}`)}-${Date.now()}.txt`;
  await exec("mkdir", ["-p", dirOf(tmp)]);
  try {
    await writeTextFile(tmp, text, null);
    const put = 't=$1.herdr-code-tmp; cat > "$t" && cat "$t" > "$1" && rm -f "$t"';
    const r = await exec("sh", ["-c", 'hc exec --on "$1" -i --timeout 120 sh -c "$4" code "$2" < "$3"', "code", on, abs, tmp, put], { timeout: 130000 });
    if (r.code !== 0) throw new Error(r.stderr || "write failed");
  } finally { await exec("rm", ["-f", tmp]).catch(() => null); }
}

// size and mtime, on Linux (GNU stat) or macOS (BSD stat).
async function statFile(abs, on) {
  const r = await exec("sh", ["-c", 'stat -L -c "%s %Y %F" "$1" 2>/dev/null || stat -L -f "%z %m %HT" "$1"', "code", abs], { on });
  if (r.code !== 0) return null;
  const [size, mtime, ...kind] = r.stdout.trim().split(" ");
  return { size: Number(size), mtime: Number(mtime), dir: /directory/i.test(kind.join(" ")) };
}

// A local copy under the app's folder that image() can show, named by path, size and mtime
// so an edited image gets a new copy. Remote files come through `hc exec cat`.
async function cacheCopy(abs, on, st) {
  const rel = `${CACHE}/${hash(`${on}|${abs}|${st.size}|${st.mtime}`)}.${extOf(abs)}`, dst = `${appHome()}/${rel}`;
  if ((await exec("test", ["-s", dst])).code === 0) return rel;
  await exec("mkdir", ["-p", dirOf(dst)]);
  const r = on
    ? await exec("sh", ["-c", 'hc exec --on "$1" --timeout 300 cat "$2" > "$3.part" && mv "$3.part" "$3"', "code", on, abs, dst], { timeout: 310000 })
    : await exec("cp", [abs, dst]);
  if (r.code !== 0) throw new Error(r.stderr || "Could not copy the file");
  return rel;
}

// Pixel size of a cached copy (macOS sips), so small images show at their own size, not stretched.
async function imageSize(rel) {
  const r = await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", `${appHome()}/${rel}`]).catch(() => null);
  const w = Number(/pixelWidth: (\d+)/.exec(r?.stdout ?? "")?.[1]), h = Number(/pixelHeight: (\d+)/.exec(r?.stdout ?? "")?.[1]);
  return w && h ? { w, h } : null;
}

function readSession() {
  try { return JSON.parse(localStorage.getItem(SESSION) || "null"); } catch { return null; }
}

export default class Code extends View {
  init(_p, cx) {
    const p = props() ?? {}, loc = here();
    this.root = (p.folder || loc.cwd || home()).replace(/\/$/, "") || "/";
    this.on = p.folder ? (p.on ?? null) : loc.on;
    this.handle = cx.focus_handle();

    const s = readSession() ?? {};
    // base: the folder the tab was opened on; root: where it is now (base, or a worktree of its repo).
    this.base = this.root;
    if (typeof s.root === "string" && s.root) this.root = s.root;
    this.wt = { list: [], loaded: false, error: null, menu: null, menuFor: null, confirm: null, busy: null };
    this.view = s.view ?? "files"; this.sideHidden = !!s.sideHidden;
    this.entries = new Map(); this.folders = new Set(s.folders ?? []); this.pending = new Set();
    this.docs = []; this.active = null; this.closing = null; this.history = []; this.ahead = [];
    this.marks = {}; this.git = { repo: null, staged: [], changes: [], conflicts: [], stashes: [] };
    this.search = { results: [], count: 0, busy: false, error: null, cs: !!s.search?.cs, re: !!s.search?.re, ign: !!s.search?.ign, seq: 0 };
    this.quick = null; this.files = null; this.ignoredFiles = []; this.filesAt = 0; this.dirCache = new Map();
    this.discarding = null; this.creating = false; this.ignored = new Set();
    this.diffSplit = true; // diffs always open side by side; the toggle lasts for this run
    this.amend = false; this.remotes = new Set(); this.remotesRepo = null; this.head = null; this.stashOpen = true;
    // The Graph section of Source Control: the commit chain, newest first; a commit expands in place.
    this.zoom = Number(s.zoom) || 0; // Ctrl+scroll: points added to the editor font size, like VS Code's mouse-wheel zoom
    this.wheel = 0;
    this.graph = { open: s.graphOpen ?? true, all: !!s.graphAll, file: null, rows: [], limit: 200, width: 12, expanded: null, details: null };
    this.graphScroll = ScrollHandle.new();
    this.blames = new Map(); // "rev|repo|path" -> parsed blame, for diff lines

    // Find in the open file (Cmd/Ctrl-F): matches are UTF-16 ranges, like the editor's selection.
    this.find = { open: false, replacing: false, cs: false, re: false, matches: [], index: -1, error: null };
    this.findInput = InputState.new({ placeholder: "Find" });
    this.findInput.on("change", (_e, cx) => { this.findRun(true, cx); cx.notify(); });
    this.findInput.on("submit", (_e, cx) => { this.findStep(1, cx); cx.notify(); });
    this.replaceInput = InputState.new({ placeholder: "Replace" });
    this.replaceInput.on("submit", (_e, cx) => { this.replaceOne(cx); cx.notify(); });
    this.searchInput = InputState.new({ placeholder: "Search", value: s.search?.q ?? "" });
    this.searchInput.on("change", (_e, cx) => this.queueSearch(cx));
    this.searchInput.on("submit", (_e, cx) => this.runSearch(cx));
    this.quickInput = InputState.new({ placeholder: "Search files by name, or a path: /tmp/a.png, ~/x.md, src/app.py:42" });
    this.quickInput.on("change", (_e, cx) => this.filterQuick(cx));
    this.quickInput.on("submit", (_e, cx) => this.pickQuick(this.quick?.index ?? 0, cx));
    this.commitInput = InputState.new({ placeholder: "Message (Enter to commit)", value: s.msg ?? "" });
    this.commitInput.on("change", (_e, cx) => { this.persistSoon(); cx.notify(); });
    this.commitInput.on("submit", (_e, cx) => this.commit(cx));
    this.branchInput = InputState.new({ placeholder: "Switch to a branch, or type a name to create one" });
    this.branchInput.on("change", (_e, cx) => this.filterBranches(cx));
    this.branchInput.on("submit", (_e, cx) => this.pickQuick(this.quick?.index ?? 0, cx));
    this.graphBranchInput = InputState.new({ placeholder: "New branch name (Enter)" });
    this.graphBranchInput.on("submit", (_e, cx) => this.branchAt(cx));
    this.wtInput = InputState.new({ placeholder: "Open a worktree in this tab" });
    this.wtInput.on("change", (_e, cx) => this.filterWorktrees(cx));
    this.wtInput.on("submit", (_e, cx) => this.pickQuick(this.quick?.index ?? 0, cx));
    this.newInput = InputState.new({ placeholder: "path/to/file.ext  (end with / for a folder)" });
    this.newInput.on("submit", (_e, cx) => this.createEntry(cx));

    // Reopen the session: files (with unsaved drafts), diffs and commits, in order.
    for (const d of Array.isArray(s.docs) ? s.docs : []) {
      if (!d || typeof d !== "object") continue;
      if (d.kind === "file" && d.abs) this.addFile(d.abs, cx, { draft: d.draft, focus: false, preview: d.preview });
      else if (d.kind === "diff" && d.abs && d.rel) this.addDiff(d.abs, d.rel, d.staged, d.fresh, cx, false);
      else if (d.kind === "commit" && d.sha) this.addCommit(d.sha, d.cwd, d.title, cx, false, d.stash);
      else if (d.kind === "rev" && d.repo && d.sha && d.rel) this.openRev(d.repo, d.sha, d.rel, d.old, cx, false);
    }
    this.active = this.docs.find(d => d.id === s.active)?.id ?? this.docs[0]?.id ?? null;
    // props.file: a file to show when the tab first opens (absolute, or relative to the folder).
    if (p.file && !s.docs) this.addFile(p.file.startsWith("/") ? p.file : join(this.root, p.file), cx, { preview: PREVIEW.has(extOf(p.file)) });
    if (this.searchInput.value()) this.runSearch(cx);

    this.reloadTree(cx);
    this.refreshGit(cx);
    // One remote call every 3 s while the window is focused (refreshGit); it reloads the tree, the
    // open file or diff, and the worktree list only when something they show changed.
    let tick = 0;
    cx.timer.every(1000, cx => {
      tick++;
      if (this.persistDirty && tick % 3 === 0) this.persist();
      if (window()?.active === false || tick % 3) return;
      this.refreshGit(cx);
      if (tick % 30 === 0) this.reloadTree(cx); // gitignored files (build output) don't show in status
      if (tick % 9 === 0 && this.view === "wt" && !this.sideHidden) this.loadWorktrees(cx); // their own changes
    });
    cx.spawn(async cx => {
      for (;;) {
        const c = await nextCommand();
        this.command(c, cx);
        cx.notify();
      }
    });
  }

  async close() { this.persist(); }

  command(c, cx) {
    if (c === "focus") this.focusEditor();
    else if (c === "save") this.save(cx);
    else if (c === "quick_open") { if (this.quick) { this.quick = null; this.focusEditor(); } else this.openQuick(cx); }
    else if (c === "close_doc") { if (this.quick) this.quick = null; else if (this.active) this.closeDoc(this.active, cx); }
    else if (c === "search") { this.view = "search"; this.sideHidden = false; this.searchInput.focus(); this.persistSoon(); }
    else if (c === "git") { this.view = "git"; this.sideHidden = false; this.commitInput.focus(); this.refreshGit(cx); this.persistSoon(); }
    else if (c === "files") { this.view = "files"; this.sideHidden = false; this.persistSoon(); }
    else if (c === "toggle_sidebar") { this.sideHidden = !this.sideHidden; this.persistSoon(); }
    else if (c === "preview") {
      const d = this.doc();
      if (d?.canPreview) { d.preview = !d.preview; if (d.preview) this.refreshPreview(d, cx); else d.state?.focus(); this.persistSoon(); cx.notify(); }
    }
    else if (c === "graph") this.showGraph(cx);
    else if (c === "branch") this.openBranches(cx);
    else if (c === "fetch") this.fetch(cx);
    else if (c === "history") { const d = this.doc(); if (d?.kind === "file") this.fileHistory(d, cx); }
    else if (c === "find") this.openFind(cx);
    else if (c === "find_next") this.findStep(1, cx, true);
    else if (c === "find_prev") this.findStep(-1, cx, true);
    else if (c === "worktrees") { this.view = "wt"; this.sideHidden = false; this.loadWorktrees(cx); this.persistSoon(); }
    else if (c === "switch_worktree") { if (this.quick?.mode === "wt") { this.quick = null; this.focusEditor(); } else this.openWorktreePick(cx); }
    else if (c === "zoom_reset") { this.zoom = 0; const d = this.doc(); if (d) d.imgZoom = null; this.persistSoon(); }
    else if (c === "back") this.goBack(cx);
    else if (c === "forward") this.goForward(cx);
  }

  // ---------- session ----------
  persistSoon() { this.persistDirty = true; }
  persist() {
    this.persistDirty = false;
    let budget = DRAFT_CAP;
    const docs = this.docs.map(d => {
      if (d.kind === "diff") return { kind: "diff", abs: d.abs, rel: d.rel, staged: d.staged, fresh: d.fresh };
      if (d.kind === "commit") return { kind: "commit", sha: d.sha, cwd: d.cwd, title: d.title, stash: d.stash || undefined };
      if (d.kind === "rev") return { kind: "rev", repo: d.repo, sha: d.sha, rel: d.rel, old: d.old };
      let draft;
      if (d.dirty && d.state) { const v = d.state.value(); if (v.length <= budget) { draft = v; budget -= v.length; } }
      return { kind: "file", abs: d.abs, draft, preview: d.preview || undefined };
    });
    try {
      localStorage.setItem(SESSION, JSON.stringify({
        view: this.view, sideHidden: this.sideHidden, folders: [...this.folders], docs, active: this.active,
        search: { q: this.searchInput.value(), cs: this.search.cs, re: this.search.re, ign: this.search.ign }, graphOpen: this.graph.open, graphAll: this.graph.all, zoom: this.zoom || undefined,
        root: this.root !== this.base ? this.root : undefined,
        msg: this.commitInput.value(),
      }));
    } catch { /* storage full: the session just isn't saved this time */ }
  }

  rel(abs) { return abs === this.root ? base(abs) : abs.startsWith(this.root + "/") ? abs.slice(this.root.length + 1) : abs; }
  doc() { return this.docs.find(d => d.id === this.active) ?? null; }
  focusEditor() { const d = this.doc(); if (d?.state) d.state.focus(); else this.handle.focus(); }

  // Back/forward walk the order docs were shown in, like VS Code's ⌃- / ⌃⇧-.
  activate(id, cx) {
    if (this.active && this.active !== id) { this.history.push(this.active); this.ahead = []; }
    this.active = id;
    this.persistSoon();
    this.loadShown(cx);
  }
  loadShown(cx) {
    const d = this.doc();
    if (d?.kind === "diff") this.loadDiff(d, cx);
    if (d?.kind === "file" && !d.blame && d.state) this.loadBlame(d, cx);
  }
  goBack(cx) {
    while (this.history.length) {
      const id = this.history.pop();
      if (this.docs.some(d => d.id === id)) { if (this.active) this.ahead.push(this.active); this.active = id; this.loadShown(cx); this.focusEditor(); this.persistSoon(); cx.notify(); return; }
    }
  }
  goForward(cx) {
    while (this.ahead.length) {
      const id = this.ahead.pop();
      if (this.docs.some(d => d.id === id)) { if (this.active) this.history.push(this.active); this.active = id; this.loadShown(cx); this.focusEditor(); this.persistSoon(); cx.notify(); return; }
    }
  }

  // ---------- explorer ----------
  reloadTree(cx) {
    if (this.treeLoading) { this.treeAgain = true; return; }
    this.treeLoading = true;
    const root = this.root, paths = ["", ...this.folders];
    cx.spawn(async cx => {
      let changed = false;
      try {
        const r = await exec("sh", ["-c", LIST_DIRS, "code", ...paths.map(p => p ? join(root, p) : root)], { cwd: root, on: this.on, timeout: 30000 });
        if (root !== this.root || r.stdout === this.lastTree) return;
        this.lastTree = r.stdout; changed = true;
        const [dirs, ign = ""] = r.stdout.split("\x03");
        if (!dirs.startsWith("\x02")) throw new Error(r.stderr || "Cannot list this folder");
        dirs.split("\x02").slice(1).forEach((block, i) => {
          const path = paths[i], body = block.slice(block.indexOf("\x01") + 1);
          if (body !== "!") { this.entries.set(path, parseList(body).slice(0, PER_FOLDER)); return; }
          if (!path) throw new Error("This folder no longer exists");
          this.folders.delete(path); this.entries.delete(path);
        });
        this.treeError = null;
        // Gitignored entries, collapsed to their top folder, so the tree can dim them like VS Code.
        this.ignored = new Set(ign.split("\n").filter(Boolean).map(p => join(root, p.replace(/\/$/, ""))));
      } catch (e) { if (root === this.root) { this.treeError = String(e.message ?? e); this.lastTree = null; changed = true; } }
      finally {
        this.treeLoading = false;
        if (root !== this.root || this.treeAgain) { this.treeAgain = false; this.reloadTree(cx); }
        if (changed) cx.notify();
      }
    });
  }

  isIgnored(abs) {
    if (!this.ignored.size) return false;
    for (let p = abs; p.length > this.root.length; p = dirOf(p)) if (this.ignored.has(p)) return true;
    return false;
  }

  toggleFolder(path, cx) {
    if (this.folders.has(path)) {
      for (const f of [...this.folders]) if (f === path || f.startsWith(path + "/")) { this.folders.delete(f); this.entries.delete(f); }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        this.pending.add(path);
        cx.spawn(async cx => {
          const root = this.root;
          try { const list = await listDir(join(root, path), this.on); if (root === this.root) this.entries.set(path, list.slice(0, PER_FOLDER)); }
          catch (e) { this.treeError = String(e.message ?? e); }
          finally { this.pending.delete(path); cx.notify(); }
        });
      }
    }
    this.persistSoon();
    cx.notify();
  }

  createEntry(cx) {
    const name = this.newInput.value().trim().replace(/^\/+/, "");
    if (!name) return;
    const abs = join(this.root, name.replace(/\/+$/, ""));
    cx.spawn(async cx => {
      try {
        if (name.endsWith("/")) {
          const r = await exec("mkdir", ["-p", abs], { on: this.on });
          if (r.code !== 0) throw new Error(r.stderr);
        } else {
          await exec("mkdir", ["-p", dirOf(abs)], { on: this.on });
          await saveFile(abs, "", null, this.on);
          this.addFile(abs, cx, { focus: true });
        }
        const parts = this.rel(abs).split("/");
        for (let i = 1; i < parts.length; i++) this.folders.add(parts.slice(0, i).join("/"));
        this.creating = false; this.newInput.set_value(""); this.treeError = null;
        this.reloadTree(cx);
      } catch (e) { this.treeError = `Could not create ${name}: ${e.message ?? e}`; }
      cx.notify();
    });
  }

  // ---------- documents ----------
  addFile(abs, cx, { draft, focus = true, line, col, len, preview } = {}) {
    let d = this.docs.find(x => x.kind === "file" && x.abs === abs);
    if (!d) {
      d = { id: `file:${abs}`, kind: "file", abs, state: null, saved: null, dirty: false, error: null, canPreview: PREVIEW.has(extOf(abs)), preview: !!preview };
      const i = this.docs.findIndex(x => x.id === this.active);
      this.docs.splice(i < 0 ? this.docs.length : i + 1, 0, d);
      this.loadFile(d, cx, draft);
    }
    if (line) d.goto = { line, col: col ?? 1, len: len ?? 0 };
    if (focus) { this.activate(d.id, cx); this.applyGoto(d, cx); d.state?.focus(); }
    this.persistSoon();
    cx.notify();
    return d;
  }

  loadFile(d, cx, draft) {
    cx.spawn(async cx => {
      try {
        const st = await statFile(d.abs, this.on);
        if (!st) { d.error = "File not found"; return; }
        if (st.dir) { d.error = "That is a folder"; return; }
        d.size = st.size;
        if (IMAGES.has(extOf(d.abs))) {
          if (st.size > 60 * 1048576) { d.binary = true; return; }
          d.image = await cacheCopy(d.abs, this.on, st);
          d.dims = await imageSize(d.image);
          return;
        }
        let text = null;
        try { text = await readTextFile(d.abs, { on: this.on }); }
        catch {
          // Over readTextFile's 1 MiB: read it whole (exec returns up to 8 MiB) and keep it read-only.
          const r = st.size < 7 * 1048576 ? await exec("cat", [d.abs], { on: this.on }) : null;
          if (r?.code !== 0) { d.binary = true; return; }
          text = r.stdout; d.readonly = true;
        }
        if (text === null) { d.error = "File not found"; return; }
        if (text.includes("\0")) { d.binary = true; return; }
        d.saved = text;
        const value = typeof draft === "string" ? draft : text, t = theme(), s = settings();
        d.state = EditorState.new({
          language: langOf(d.abs), value, readonly: !!d.readonly, font_family: s.font_family,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6, boolean: t.ansi6, heading: t.ansi4, link: t.ansi6 },
        });
        const indent = /^( +)\S/m.exec(text)?.[1].length;
        if (/^\t/m.test(text)) d.state.set_tab_size(4, true); else if (indent === 4) d.state.set_tab_size(4, false);
        d.dirty = value !== text;
        d.state.on("change", (_e, cx) => {
          const dirty = d.state.value() !== d.saved;
          d.linesStale = true;
          if (dirty !== d.dirty) { d.dirty = dirty; cx.notify(); }
          if (dirty || d.wasDirty) this.persistSoon();
          d.wasDirty = dirty;
          if (d.preview) this.refreshPreview(d, cx);
        });
        if (d.preview) this.refreshPreview(d, cx);
        this.cursorMoved(d, cx);
        if (this.active === d.id) { this.applyGoto(d, cx); d.state.focus(); this.loadBlame(d, cx); }
      } catch (e) { d.error = `Cannot open this file: ${e.message ?? e}`; }
      finally { cx.notify(); }
    });
  }

  // The preview follows the buffer: Markdown renders as is, SVG through a local copy of the text.
  refreshPreview(d, cx) {
    if (!d.state) return;
    const text = d.state.value();
    if (extOf(d.abs) !== "svg") { d.previewText = text; cx.notify(); return; }
    const rel = `${CACHE}/${hash(text)}.svg`;
    if (d.previewImage === rel) return;
    cx.spawn(async cx => {
      try {
        await exec("mkdir", ["-p", `${appHome()}/${CACHE}`]);
        await writeTextFile(`${appHome()}/${rel}`, text, null).catch(() => null); // exists already: same text
        d.previewImage = rel;
      } catch { /* keep the last preview */ }
      cx.notify();
    });
  }

  // Cursor line and column, from the selection end; line starts are cached until the text changes.
  cursorMoved(d, cx) {
    if (!d.state) return;
    const off = d.state.selected_range().end;
    if (!d.lines || d.linesStale) {
      const v = d.state.value(), lines = [0];
      for (let i = v.indexOf("\n"); i >= 0; i = v.indexOf("\n", i + 1)) lines.push(i + 1);
      d.lines = lines; d.linesStale = false;
    }
    let lo = 0, hi = d.lines.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (d.lines[mid] <= off) lo = mid; else hi = mid - 1; }
    const cursor = { line: lo + 1, col: off - d.lines[lo] + 1 };
    if (cursor.line !== d.cursor?.line || cursor.col !== d.cursor?.col) { d.cursor = cursor; cx.notify(); }
  }

  // `git blame --porcelain` for the whole saved file, looked up per line as the cursor moves.
  loadBlame(d, cx) {
    if (d.blameLoading || !d.state || d.size > 2 * 1048576) return;
    this.loadChanges(d, cx);
    d.blameLoading = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("git", [...READ, "blame", "--porcelain", "--", base(d.abs)], { cwd: dirOf(d.abs), on: this.on, timeout: 60000 });
        if (r.code !== 0) { d.blame = { none: true }; return; }
        d.blame = { ...parseBlame(r.stdout), cwd: dirOf(d.abs) };
      } catch { d.blame = { none: true }; }
      finally { d.blameLoading = false; cx.notify(); }
    });
  }

  // Where the saved file differs from HEAD, for "next/previous change" (VS Code's gutter marks).
  loadChanges(d, cx) {
    cx.spawn(async cx => {
      const r = await exec("git", [...READ, "diff", "--no-ext-diff", "--no-color", "-U0", "HEAD", "--", base(d.abs)], { cwd: dirOf(d.abs), on: this.on }).catch(() => null);
      d.changes = r?.code === 0 ? parseChanges(r.stdout) : [];
      cx.notify();
    });
  }

  jumpChange(d, dir, cx) {
    const lines = (d.changes ?? []).map(c => c.line);
    if (!lines.length || !d.state) return;
    const cur = d.cursor?.line ?? 1;
    const line = dir > 0 ? (lines.find(l => l > cur) ?? lines[0]) : ([...lines].reverse().find(l => l < cur) ?? lines[lines.length - 1]);
    d.goto = { line, col: 1, len: 0 };
    this.applyGoto(d, cx);
    d.state.focus();
  }

  blameText(info, sha, cwd) {
    if (!sha) return null;
    if (/^0+$/.test(sha)) return { text: "You · Not committed yet" };
    const i = info[sha] ?? {};
    return { sha, cwd, summary: i.summary ?? "", text: `${i.author ?? "?"}, ${i["author-time"] ? ago(Number(i["author-time"])) : ""} · ${i.summary ?? ""} (${sha.slice(0, 7)})` };
  }

  blameFor(d) {
    if (!d?.blame || d.blame.none || !d.cursor) return null;
    if (d.dirty) return { text: "Unsaved changes" };
    return this.blameText(d.blame.info, d.blame.lines[d.cursor.line], d.blame.cwd);
  }

  // Blame for the selected diff line: added lines aren't committed yet (or, in a commit, came
  // from that commit); others are blamed on the side and version they came from.
  diffBlameTarget(d) {
    const x = d.sel?.x;
    if (!x || d.stash || !(x.kind === "+" || x.kind === "-" || x.kind === " ")) return null;
    const work = d.kind === "diff", newSide = x.kind === "+" || (x.kind === " " && d.sel.side === "r" && !work);
    if (x.kind === "+" && work) return { text: d.staged ? "Staged · Not committed yet" : "You · Not committed yet" };
    const repo = work ? this.git.repo : d.kind === "rev" ? d.repo : d.cwd;
    const rev = work ? "HEAD" : newSide ? d.sha : `${d.sha}^`;
    const path = newSide ? (x.file ?? d.rel) : (x.oldFile ?? d.old ?? x.file ?? d.rel);
    if (!repo || !path) return null;
    return { key: `${rev}|${repo}|${path}`, rev, repo, path, line: newSide ? x.num : x.old };
  }
  diffBlame(d) {
    const tg = this.diffBlameTarget(d);
    if (!tg || tg.text) return tg;
    const b = this.blames.get(tg.key);
    if (!b) return b === null ? { text: "Loading blame…" } : null;
    return b.none ? null : this.blameText(b.info, b.lines[tg.line], tg.repo);
  }
  ensureDiffBlame(d, cx) {
    const tg = this.diffBlameTarget(d);
    if (!tg?.key || this.blames.has(tg.key)) return;
    this.blames.set(tg.key, null);
    cx.spawn(async cx => {
      const r = await exec("git", [...READ, "blame", "--porcelain", tg.rev, "--", tg.path], { cwd: tg.repo, on: this.on, timeout: 60000 }).catch(() => null);
      this.blames.set(tg.key, r?.code === 0 ? parseBlame(r.stdout) : { none: true });
      cx.notify();
    });
  }




  // The editor's font size with the Ctrl+scroll zoom applied.
  fontSize() { return Math.max(6, Math.min(48, (settings().font_size ?? 13) + this.zoom)); }

  // Ctrl+scroll (or a pinch): one step per notch, or per ~40px of trackpad travel. Returns the
  // steps to apply (+ is bigger), or 0 when the gesture isn't a zoom.
  wheelSteps(e) {
    if (!e.modifiers?.control) return 0;
    const dy = e.delta_lines ? e.delta_lines.y * 40 : e.delta.y;
    this.wheel += dy;
    const steps = Math.trunc(this.wheel / 40);
    this.wheel -= steps * 40;
    return steps;
  }

  // Whether Ctrl is held. The editor scrolls on the wheel before anything around it hears it, so
  // while Ctrl is down each zoomable area gets a layer on top that takes the wheel first.
  setCtrl(on, cx) { if (this.ctrl !== on) { this.ctrl = on; cx.notify(); } }

  zoomLayer(id, onSteps) {
    return div().id(id).absolute().inset_0()
      .on_mouse_move((e, cx) => this.setCtrl(!!e.modifiers?.control, cx))
      .on_scroll_wheel((e, cx) => { const n = this.wheelSteps(e); if (n) onSteps(n, cx); cx.stop_propagation(); });
  }

  zoomText(steps, cx) {
    if (!steps) return;
    const next = Math.max(6, Math.min(48, (settings().font_size ?? 13) + this.zoom + steps)) - (settings().font_size ?? 13);
    if (next === this.zoom) return;
    this.zoom = next;
    this.flash(`Font size ${this.fontSize()}${this.zoom ? "" : " (default)"}`, cx);
    this.persistSoon();
    cx.notify();
  }

  // Image zoom: a factor of the image's own size; null means fit to the area.
  zoomImage(d, factor, cx) {
    const fit = d.dims && d.area ? Math.min(1, (d.area.width - 32) / d.dims.w, (d.area.height - 32) / d.dims.h) : 1;
    d.imgZoom = Math.max(0.05, Math.min(16, (d.imgZoom ?? fit) * factor));
    cx.notify();
  }

  applyGoto(d, cx) {
    if (!d.goto || !d.state) return;
    const { line, col, len } = d.goto, text = d.state.value();
    let off = 0;
    for (let n = 1; n < line; n++) { const i = text.indexOf("\n", off); if (i < 0) break; off = i + 1; }
    const end = text.indexOf("\n", off), lineEnd = end < 0 ? text.length : end;
    const at = Math.min(off + Math.max(0, col - 1), lineEnd);
    d.state.set_selected_range({ start: at, end: Math.min(at + len, lineEnd) });
    d.goto = null;
    if (cx) this.cursorMoved(d, cx);
  }
  openFind(cx) {
    const d = this.doc();
    if (d?.kind !== "file" || !d.state) return;
    const r = d.state.selected_range(), picked = r.end > r.start ? d.state.value().slice(r.start, r.end) : "";
    if (picked && !picked.includes("\n")) this.findInput.set_value(picked);
    this.find.open = true;
    this.findRun(true, cx);
    this.findInput.focus();
  }

  closeFind() { this.find.open = false; this.find.matches = []; this.doc()?.state?.focus(); }

  // Finds every match in the open file; `jump` selects the first one at or after the cursor.
  findRun(jump, cx, reveal = false) {
    const d = this.doc(), q = this.findInput.value(), f = this.find;
    f.matches = []; f.index = -1; f.docId = this.active; f.error = null;
    if (!q || d?.kind !== "file" || !d.state) return;
    const text = d.state.value();
    f.textLen = text.length;
    // Each match is [start, length] in UTF-16 units, the editor's selection units.
    let rx;
    try { rx = new RegExp(f.re ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), f.cs ? "gm" : "gim"); } catch { f.error = "Invalid regex"; return; }
    for (let m; f.matches.length < 20000 && (m = rx.exec(text));) {
      if (m[0].length) f.matches.push([m.index, m[0].length]);
      else rx.lastIndex++; // an empty match (^, a*) would never move on
    }
    if (!f.matches.length) return;
    const from = d.state.selected_range().start, at = f.matches.findIndex(m => m[0] >= from);
    f.index = at < 0 ? 0 : at;
    if (jump) this.findShow(d, cx, reveal);
  }

  findStep(dir, cx, reveal = false) {
    const d = this.doc(), f = this.find;
    if (d?.kind !== "file" || !d.state) return;
    if (d.state.value().length !== f.textLen) this.findRun(false); // the file changed since
    if (!f.matches.length) return;
    f.index = f.index < 0 ? 0 : (f.index + dir + f.matches.length) % f.matches.length;
    this.findShow(d, cx, reveal);
  }

  // Selects the current match; a selection change scrolls it into view even while the find box
  // keeps the keyboard. `reveal` also focuses the editor, which is the only way it paints the
  // selection, so a match reached with the arrows / F3 stays highlighted. Taking focus on every
  // keystroke would steal typing from the find box, so plain search changes do not reveal.
  findShow(d, cx, reveal = false) {
    const m = this.find.matches[this.find.index];
    if (!m) return;
    d.state.set_selected_range({ start: m[0], end: m[0] + m[1] });
    if (reveal && cx) d.state.focus();
  }

  // The replacement for the match at `start`: the typed text, or with a regex its $1/$& expanded
  // against the whole file (so ^, $ and lookarounds see the same context the match did).
  replacementAt(text, start) {
    const f = this.find, repl = this.replaceInput.value();
    if (!f.re) return repl;
    const rx = new RegExp(this.findInput.value(), f.cs ? "my" : "imy");
    rx.lastIndex = start;
    const out = text.replace(rx, repl);
    const m = f.matches[f.index];
    return out.slice(start, start + m[1] + out.length - text.length);
  }

  // Replaces the current match (one undo step) and moves on to the next.
  replaceOne(cx) {
    const d = this.doc(), f = this.find;
    if (d?.kind !== "file" || !d.state || d.readonly) return;
    if (d.state.value().length !== f.textLen) this.findRun(false);
    const m = f.matches[f.index];
    if (!m) return;
    const text = d.state.value(), sel = d.state.selected_range();
    // The first press only selects the match, so you see what is about to change.
    if (sel.start !== m[0] || sel.end !== m[0] + m[1]) { this.findShow(d, cx, true); return; }
    d.state.replace(this.replacementAt(text, m[0]));
    this.findRun(true, cx);
  }

  // Replaces every match at once, as a single undo step.
  replaceAll(cx) {
    const d = this.doc(), f = this.find, q = this.findInput.value(), repl = this.replaceInput.value();
    if (d?.kind !== "file" || !d.state || d.readonly || !q) return;
    const text = d.state.value(), flags = f.cs ? "gm" : "gim";
    let rx;
    try { rx = new RegExp(f.re ? q : q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags); } catch { return; }
    const n = [...text.matchAll(rx)].length;
    if (!n) return;
    d.state.set_selected_range({ start: 0, end: text.length });
    // A regex replacement expands $1, $& …; plain text goes in exactly as typed.
    d.state.replace(text.replace(rx, f.re ? repl : () => repl));
    this.findRun(false);
    this.flash(`Replaced ${n} occurrence${n > 1 ? "s" : ""}`, cx);
  }

  findBox(t) {
    const f = this.find, q = this.findInput.value();
    if (f.docId !== this.active) this.findRun(false); // switched files: count this one
    const count = !q ? "" : f.error ? f.error : f.matches.length ? `${f.index + 1} of ${f.matches.length >= 20000 ? "20000+" : f.matches.length}` : "No results";
    const d = this.doc(), canReplace = !!d?.state && !d.readonly, replacing = f.replacing && canReplace;
    const findRow = h_flex().h(28).gap(2).items_center()
      .child(div().flex_1().min_w(0).h(24).px(6).flex().items_center().rounded(4).border_1().border_color(t.border).bg(t.background)
        .on_mouse_down("left", (_e, cx) => { this.findInput.focus(); cx.stop_propagation(); })
        .child(Input.new(this.findInput).flex_1().min_w(0).h_full().text_size(12.5)))
      .child(div().id("find-case").px(5).h(22).flex_none().rounded(4).flex().items_center().cursor_pointer().text_size(11.5).tooltip("Match case")
        .text_color(f.cs ? t.foreground : t.muted).when(f.cs, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { f.cs = !f.cs; this.findRun(true, cx); cx.notify(); }).child("Aa"))
      .child(div().id("find-re").px(5).h(22).flex_none().rounded(4).flex().items_center().cursor_pointer().text_size(11.5).tooltip("Use regular expression")
        .text_color(f.re ? t.foreground : t.muted).when(f.re, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { f.re = !f.re; this.findRun(true, cx); cx.notify(); }).child(".*"))
      .when(Boolean(count), el => el.child(div().w(76).flex_none().text_right().pr(4).text_size(11.5).text_color(!f.matches.length ? t.ansi1 : t.muted).truncate().child(count)))
      .child(this.iconButton("find-prev", "arrow-up", "Previous match (Shift+Enter)", cx => { this.findStep(-1, cx, true); cx.notify(); }, t, { size: 14, enabled: f.matches.length > 0 }))
      .child(this.iconButton("find-next", "arrow-down", "Next match (Enter)", cx => { this.findStep(1, cx, true); cx.notify(); }, t, { size: 14, enabled: f.matches.length > 0 }))
      .child(this.iconButton("find-close", "x", "Close (Escape)", cx => { this.closeFind(); cx.notify(); }, t, { size: 14 }));
    const btn = (id, label, tip, fn) => div().id(id).px(7).h(22).flex_none().rounded(4).flex().items_center().text_size(11.5).tooltip(tip)
      .when(f.matches.length > 0, el => el.cursor_pointer().bg(t.hover).text_color(t.foreground).hover(s => s.bg(t.selected)).on_click((_e, cx) => { fn(cx); cx.notify(); }))
      .when(!f.matches.length, el => el.text_color(t.dim)).child(label);
    const replaceRow = h_flex().h(28).gap(4).items_center()
      .child(div().flex_1().min_w(0).h(24).px(6).flex().items_center().rounded(4).border_1().border_color(t.border).bg(t.background)
        .on_mouse_down("left", (_e, cx) => { this.replaceInput.focus(); cx.stop_propagation(); })
        .child(Input.new(this.replaceInput).flex_1().min_w(0).h_full().text_size(12.5)))
      .child(btn("rep-one", "Replace", "Replace this match (Enter)", cx => this.replaceOne(cx)))
      .child(btn("rep-all", "Replace all", f.re ? "Replace every match; $1, $2… insert groups" : "Replace every match", cx => this.replaceAll(cx)))
      .child(div().w(52).flex_none());
    return h_flex().id("find-box").absolute().top(6).right(18).w(440).py(3).pl(2).pr(4).gap(2).items_start()
      .rounded(6).border_1().border_color(t.border).bg(t.popover ?? t.raised).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
      .on_key_down((e, cx) => {
        if (e.keystroke === "escape") { this.closeFind(); cx.stop_propagation(); cx.notify(); }
        else if (e.keystroke === "shift-enter") { this.findStep(-1, cx); cx.stop_propagation(); cx.notify(); }
      })
      .child(div().id("find-toggle").w(18).h(replacing ? 58 : 28).flex_none().rounded(4).flex().items_center().justify_center()
        .when(canReplace, el => el.cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(replacing ? "Hide replace" : "Replace")
          .on_click((_e, cx) => { f.replacing = !f.replacing; if (f.replacing) this.replaceInput.focus(); else this.findInput.focus(); cx.notify(); }))
        .child(svg(ICON(replacing ? "chevron-down" : "chevron-right")).size(13)))
      .child(v_flex().flex_1().min_w(0).gap(2).child(findRow).when(replacing, el => el.child(replaceRow)));
  }

  insertDoc(d) {
    const i = this.docs.findIndex(x => x.id === this.active);
    this.docs.splice(i < 0 ? this.docs.length : i + 1, 0, d);
  }

  addDiff(abs, rel, staged, fresh, cx, focus = true) {
    const id = `diff:${staged ? "s" : "w"}:${abs}`;
    let d = this.docs.find(x => x.id === id);
    if (!d) { d = { id, kind: "diff", abs, rel, staged, fresh, rows: [], error: null, scroll: VirtualListScrollHandle.new() }; this.insertDoc(d); }
    this.loadDiff(d, cx);
    if (focus) { this.activate(id, cx); this.handle.focus(); }
    this.persistSoon();
    cx.notify();
  }

  addCommit(sha, cwd, title, cx, focus = true, stash = false) {
    const id = `commit:${sha}`;
    let d = this.docs.find(x => x.id === id);
    if (!d) { d = { id, kind: "commit", abs: sha, sha, cwd, title, stash: !!stash, rows: [], error: null, scroll: VirtualListScrollHandle.new() }; this.insertDoc(d); this.loadDiff(d, cx); }
    if (focus) { this.activate(id, cx); this.handle.focus(); }
    this.persistSoon();
    cx.notify();
  }

  // One file as a commit changed it (from the graph's file list).
  openRev(repo, sha, rel, old, cx, focus = true) {
    const id = `rev:${sha}:${rel}`;
    let d = this.docs.find(x => x.id === id);
    if (!d) { d = { id, kind: "rev", abs: join(repo, rel), repo, sha, rel, old: old ?? null, rows: [], error: null, scroll: VirtualListScrollHandle.new() }; this.insertDoc(d); this.loadDiff(d, cx); }
    if (focus) { this.activate(id, cx); this.handle.focus(); }
    this.persistSoon();
    cx.notify();
  }

  loadDiff(d, cx) {
    cx.spawn(async cx => {
      let same = false;
      try {
        let out = null, lines;
        const git = async (args, cwd) => { const r = await exec("git", [...READ, ...args], { cwd, on: this.on, timeout: 60000 }); if (r.code !== 0) throw new Error(r.stderr.trim()); return r.stdout; };
        if (d.kind === "commit") {
          const text = d.stash ? await git(["stash", "show", "-p", "--stat", "--no-ext-diff", d.sha], d.cwd) : await git(["show", "--stat", "-p", "-M", "--no-ext-diff", "--no-textconv", d.sha], d.cwd);
          lines = text.replace(/\n$/, "").split("\n");
        } else if (d.kind === "rev") {
          out = await git(["show", "-m", "--first-parent", "-M", "--format=", "--no-ext-diff", "--no-textconv", d.sha, "--", d.rel, ...(d.old ? [d.old] : [])], d.repo);
        } else if (!this.git.repo) { d.error = "Not a git repository"; return; }
        else if (d.fresh) {
          const text = await readTextFile(d.abs, { on: this.on }).catch(() => null);
          if (text === null) lines = ["File no longer exists, or it is too large to show"];
          else if (text.includes("\0")) lines = ["Binary file"];
          else { const all = text.replace(/\n$/, "").split("\n"); lines = [`@@ -0,0 +1,${all.length} @@ (new file)`, ...all.map(l => "+" + l)]; }
        } else out = await git(["diff", ...(d.staged ? ["--cached"] : []), "--no-ext-diff", "--no-textconv", "--", d.rel], this.git.repo);
        if (out !== null) {
          // Keep the file header and the uncut hunks: a hunk is staged by applying exactly these lines.
          const all = out.replace(/\n$/, "").split("\n"), first = all.findIndex(l => l.startsWith("@@"));
          if (first < 0) { d.header = []; d.raw = null; lines = [out.includes("Binary") ? "Binary file changed" : "No changes"]; }
          else { d.header = all.slice(0, first); d.raw = all.slice(first); lines = d.raw; }
        }
        const key = lines.length + ":" + lines.slice(0, 8000).join("\n");
        if (key === d.key && !d.error) { same = true; return; }
        d.key = key;
        const shown = lines.slice(0, 8000);
        d.rows = diffRows(shown, capLine, untab);
        d.split = null; d.confirmHunk = null; d.error = null;
        d.sel = null;
      } catch (e) { d.error = String(e.message ?? e); }
      finally { if (!same) cx.notify(); }
    });
  }

  closeDoc(id, cx, force = false) {
    const i = this.docs.findIndex(d => d.id === id);
    if (i < 0) return;
    const d = this.docs[i];
    if (d.dirty && !force) { this.closing = id; this.active = id; cx.notify(); return; }
    d.state?.release();
    d.scroll?.release();
    this.docs.splice(i, 1);
    if (this.closing === id) this.closing = null;
    if (this.active === id) {
      const back = [...this.history].reverse().find(h => this.docs.some(x => x.id === h));
      this.active = back ?? (this.docs[i] ?? this.docs[i - 1])?.id ?? null;
    }
    this.focusEditor();
    this.persistSoon();
    cx.notify();
  }

  save(cx, overwrite = false) {
    const d = this.doc();
    if (d?.kind !== "file" || !d.state || d.saving) return;
    if (d.readonly) { this.flash("This large file is open read-only", cx); return; }
    const text = d.state.value();
    d.saving = true; d.saveSeq = (d.saveSeq ?? 0) + 1;
    cx.spawn(async cx => {
      try {
        let expected = d.saved;
        if (overwrite) expected = await readTextFile(d.abs, { on: this.on });
        await saveFile(d.abs, text, expected, this.on);
        d.saved = text; d.dirty = d.state.value() !== text; d.conflict = false;
        this.flash(`Saved ${base(d.abs)}`, cx);
        this.persistSoon();
        this.refreshGit(cx);
        this.loadBlame(d, cx);
      } catch (e) {
        const now = await readTextFile(d.abs, { on: this.on }).catch(() => undefined);
        if (now !== undefined && now !== d.saved) d.conflict = true;
        else this.flash(`Save failed: ${e.message ?? e}`, cx);
      } finally { d.saving = false; cx.notify(); }
    });
  }

  reloadFromDisk(d, cx) {
    cx.spawn(async cx => {
      const text = await readTextFile(d.abs, { on: this.on }).catch(() => null);
      if (text !== null && d.state) { d.saved = text; d.state.set_value(text); d.dirty = false; d.conflict = false; this.persistSoon(); this.loadBlame(d, cx); }
      cx.notify();
    });
  }

  // The open file follows edits made elsewhere (an agent, git checkout) while it has no unsaved
  // changes. The poll passes a checksum of it, so it's read again only when it changed.
  followDisk(d, sum, gitChanged, cx) {
    const first = d.sum === undefined, changed = !first && d.sum !== sum;
    d.sum = sum;
    if (d.kind === "diff") { if (changed || gitChanged) this.loadDiff(d, cx); return; }
    if (d.kind !== "file" || d.saving || d.checking || !(changed || (first && d.state && !d.image))) return;
    d.checking = true;
    const seq = d.saveSeq ?? 0;
    cx.spawn(async cx => {
      try {
        if (d.image) {
          const st = await statFile(d.abs, this.on);
          if (st) { const rel = await cacheCopy(d.abs, this.on, st); if (rel !== d.image) { d.image = rel; d.size = st.size; d.dims = await imageSize(rel); cx.notify(); } }
          return;
        }
        if (!d.state || d.readonly) return;
        const text = await readTextFile(d.abs, { on: this.on });
        // A save that finished while this read was on its way wins.
        if (text === null || text === d.saved || d.saving || seq !== (d.saveSeq ?? 0)) return;
        if (d.dirty) d.conflict = true;
        else { d.saved = text; d.state.set_value(text); d.dirty = false; this.loadBlame(d, cx); }
        cx.notify();
      } catch { /* unreadable now: leave it */ }
      finally { d.checking = false; }
    });
  }

  flash(text, cx) {
    this.note = text; const mine = this.noteSeq = (this.noteSeq ?? 0) + 1;
    cx.timer.after(2500, cx => { if (this.noteSeq === mine) { this.note = null; cx.notify(); } });
    cx.notify();
  }

  // ---------- quick open ----------
  justClosedQuick() { return Date.now() - (this.quickClosedAt ?? 0) < 400; }
  openQuick(cx) {
    this.quick = { results: [], index: 0 };
    this.quickInput.set_value("");
    this.quickInput.focus();
    this.filterQuick(cx);
    if (!this.files || Date.now() - this.filesAt > 20000) {
      const root = this.root;
      cx.spawn(async cx => {
        const r = await exec("sh", ["-c", LIST_FILES, "code", HEAVY_RE], { cwd: root, on: this.on, timeout: 60000 }).catch(() => null);
        if (root !== this.root) return;
        const [tracked, ignored = ""] = (r?.stdout ?? "").split("\x01\n");
        this.files = tracked.split("\n").filter(Boolean).slice(0, 100000);
        this.ignoredFiles = [...new Set(ignored.split("\n").filter(Boolean))].slice(0, 30000);
        this.filesAt = Date.now();
        if (this.quick) this.filterQuick(cx);
        cx.notify();
      });
    }
    cx.notify();
  }

  // Three modes: ":12" jumps in the current file; "/abs" or "~/x" browses any folder on the
  // tab's machine; anything else fuzzy-matches the project's files ("app.py:42" jumps too).
  filterQuick(cx) {
    if (!this.quick || this.quick.mode) return;
    const raw = this.quickInput.value().trim();
    let results;
    if (raw.startsWith(":")) {
      const [line, col] = raw.slice(1).split(":").map(Number);
      results = line ? [{ line: { line, col: col || 1 } }] : [];
    } else if (raw.startsWith("/") || raw.startsWith("~")) {
      const path = raw.startsWith("~") ? (this.on ? raw.replace(/^~/, "") : raw.replace(/^~/, home())) : raw;
      const slash = path.lastIndexOf("/"), dir = path.slice(0, slash) || "/", part = path.slice(slash + 1).toLowerCase();
      const key = `${this.on}|${dir}`, entries = this.dirCache.get(key);
      if (entries === undefined) {
        this.dirCache.set(key, null);
        cx.spawn(async cx => {
          // Remote "~": the machine's home, asked once.
          let real = dir;
          if (raw.startsWith("~") && this.on) { if (this.remoteHome === undefined) this.remoteHome = (await exec("sh", ["-c", 'printf %s "$HOME"'], { on: this.on }).catch(() => null))?.stdout ?? ""; real = this.remoteHome + dir; }
          const list = await listDir(real || "/", this.on).catch(() => []);
          this.dirCache.set(key, list.map(e => ({ ...e, abs: join(real || "/", e.name) })));
          this.filterQuick(cx);
        });
      }
      const scored = (entries ?? []).map(e => ({ e, s: part ? fuzzy(part, e.name) : 0 })).filter(x => x.s >= 0);
      if (part) scored.sort((a, b) => b.s - a.s);
      results = scored.slice(0, 80).map(({ e }) => ({ abs: e.abs, dir: e.dir, label: e.name + (e.dir ? "/" : ""), hint: dirOf(e.abs) }));
      // The typed path itself, in case it names a file the listing doesn't show yet.
      if (part && !results.some(r => base(r.abs).toLowerCase() === part)) results.push({ abs: (entries?.[0] ? dirOf(entries[0].abs) : dir) + "/" + path.slice(slash + 1), label: `Open ${path.slice(slash + 1)}`, hint: dir });
      if (entries === null || entries === undefined) results = results.filter(r => !r.dir);
    } else if (!raw) {
      const open = this.docs.filter(d => d.kind === "file").map(d => d.abs);
      const recent = [...new Set([...open, ...(this.files ?? []).slice(0, 60).map(p => join(this.root, p))])].slice(0, 60);
      results = recent.map(abs => ({ abs, label: base(abs), hint: dirOf(this.rel(abs)) }));
    } else {
      const m = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(raw.replace(/\s+/g, ""));
      const q = m[1].toLowerCase(), goto = m[2] ? { line: Number(m[2]), col: Number(m[3]) || 1 } : null;
      const scored = [], last = this.quickHits;
      if (last && last.files === this.files && q.startsWith(last.q)) {
        // Typing on: a match for the longer text matches the shorter, so only those are checked.
        for (const h of last.hits) { const s = fuzzy(q, h.path); if (s >= 0) scored.push({ path: h.path, s: h.ignored ? s - 6 : s, ignored: h.ignored }); }
      } else {
        for (const path of this.files ?? []) { const s = fuzzy(q, path); if (s >= 0) scored.push({ path, s }); }
        // Gitignored files (.env, build output) come after the project's own, marked.
        for (const path of this.ignoredFiles) { const s = fuzzy(q, path); if (s >= 0) scored.push({ path, s: s - 6, ignored: true }); }
      }
      this.quickHits = { q, files: this.files, hits: scored };
      results = scored.sort((a, b) => b.s - a.s).slice(0, 80).map(({ path, ignored }) => {
        const dir = path.endsWith("/"), p = dir ? path.slice(0, -1) : path;
        return { abs: join(this.root, p), label: base(p) + (dir ? "/" : ""), hint: dirOf(p) + (ignored ? `${dirOf(p) ? "  ·  " : ""}gitignored` : ""), goto, dir, ignored };
      });
    }
    this.quick.results = results; this.quick.index = 0;
    cx.notify();
  }

  completeQuick(cx) {
    const r = this.quick?.results[this.quick.index];
    if (!r?.abs) return;
    const shown = r.abs.startsWith(home() + "/") && !this.on ? "~" + r.abs.slice(home().length) : r.abs;
    this.quickInput.set_value(shown + (r.dir ? "/" : ""));
    const end = this.quickInput.value().length;
    this.quickInput.set_selected_range({ start: end, end });
    this.filterQuick(cx);
  }

  pickQuick(i, cx) {
    const r = this.quick?.results[i];
    if (!r) return;
    if (this.quick.mode === "wt") {
      this.quick = null;
      this.switchRoot(this.wtTarget(r.wt), cx);
      this.focusEditor(); cx.notify(); return;
    }
    if (this.quick.mode === "branch") {
      this.quick = null;
      if (r.create) this.gitRun("branch", [["switch", "-c", r.create]], cx);
      else if (!r.branch.remote) this.checkout(r.branch.name, cx);
      else {
        // A remote branch: switch to the local one, or create it tracking the remote.
        const local = r.branch.name.slice(r.branch.name.indexOf("/") + 1);
        this.gitRun("checkout", [this.branchList.some(b => !b.remote && b.name === local) ? ["switch", local] : ["switch", "--track", r.branch.name]], cx);
      }
      this.focusEditor(); cx.notify(); return;
    }
    if (r.dir) { this.quick.index = i; this.completeQuick(cx); return; }
    this.quick = null;
    if (r.line) { const d = this.doc(); if (d?.kind === "file") { d.goto = { ...r.line, len: 0 }; this.applyGoto(d, cx); d.state?.focus(); } }
    else this.addFile(r.abs, cx, r.goto ?? {});
    cx.notify();
  }

  // ---------- search ----------
  queueSearch(cx) {
    const seq = ++this.search.seq;
    this.persistSoon();
    cx.spawn(async cx => { await cx.sleep(300); if (seq === this.search.seq) this.runSearch(cx); });
  }

  runSearch(cx) {
    const q = this.searchInput.value(), seq = ++this.search.seq;
    if (!q.trim()) { this.search.results = []; this.search.count = 0; this.search.error = null; cx.notify(); return; }
    const { cs, re, ign } = this.search;
    this.search.busy = true;
    cx.spawn(async cx => {
      try {
        const repo = this.git.repo;
        const cmd = repo
          ? ["git", ...READ, "grep", "-n", "--column", "-I", "--untracked", ...(ign ? ["--no-exclude-standard"] : []), "--no-color", ...(cs ? [] : ["-i"]), re ? "-E" : "-F", "-e", q, "--", ".", ...(ign ? HEAVY.map(h => `:(exclude,glob)**/${h}/**`) : [])]
          : ["grep", "-rnI", ...(cs ? [] : ["-i"]), re ? "-E" : "-F", ...HEAVY.map(h => `--exclude-dir=${h}`), "-e", q, "."];
        const r = await exec("sh", ["-c", CAPPED, "search", String(MAX_MATCHES + 1), ...cmd], { cwd: this.root, on: this.on, timeout: 60000 });
        if (seq !== this.search.seq) return;
        // The pipe hides grep's exit code: an error shows up as stderr with no matches.
        if (!r.stdout.trim() && r.stderr.trim()) throw new Error(r.stderr.trim());
        const groups = new Map(); let count = 0;
        const pattern = repo ? /^(.*?):(\d+):(\d+):(.*)$/ : /^(.*?):(\d+):()(.*)$/;
        for (const line of r.stdout.split("\n")) {
          if (count >= MAX_MATCHES) break;
          const m = pattern.exec(line);
          if (!m) continue;
          const path = m[1].replace(/^\.\//, ""), text = m[4];
          let col = utf16Col(text, Number(m[3]) || 0);
          if (!col) { const at = cs ? text.indexOf(q) : text.toLowerCase().indexOf(q.toLowerCase()); col = at >= 0 ? at + 1 : 1; }
          if (!groups.has(path)) groups.set(path, []);
          groups.get(path).push({ line: Number(m[2]), col, text: capLine(text.trim()) });
          count++;
        }
        this.search.results = [...groups].map(([path, matches]) => ({ path, matches, open: true }));
        this.search.count = count; this.search.limited = r.stdout.split("\n").filter(Boolean).length > MAX_MATCHES; this.search.error = null;
      } catch (e) { if (seq === this.search.seq) this.search.error = String(e.message ?? e); }
      finally { if (seq === this.search.seq) { this.search.busy = false; cx.notify(); } }
    });
    cx.notify();
  }

  // ---------- git ----------
  // The poll: one call for git state, worktrees and the open file (see POLL in git.js). When the
  // output matches the last one nothing is parsed or redrawn; force (Refresh) parses anyway.
  refreshGit(cx, force = false) {
    if (this.gitLoading) { if (force) this.pollAgain = true; return; }
    this.gitLoading = true;
    const root = this.root, ad = this.doc();
    const watch = (ad?.kind === "file" || ad?.kind === "diff") && ad.abs ? ad.abs : "";
    cx.spawn(async cx => {
      let changed = false;
      try {
        const r = await exec("sh", ["-c", POLL, "code", watch], { cwd: root, on: this.on, timeout: 30000 });
        if (root !== this.root) return;
        if (r.code !== 0) throw new Error(r.stderr || "git status failed");
        if (!force && r.stdout === this.lastPoll && watch === this.lastWatch) return;
        changed = true;
        const prev = this.lastPoll == null ? null : this.lastPoll.split("\x01");
        this.lastPoll = r.stdout; this.lastWatch = watch;
        const [top = "", status = "", headOut = "", stash = "", wts = "", index = "", sum = ""] = r.stdout.split("\x01");
        if (!top) { this.git = { repo: null, staged: [], changes: [], conflicts: [], stashes: [] }; this.marks = {}; return; }
        const repo = top.trim(), on = this.on;
        if (this.remotesRepo !== repo) {
          const rr = await exec("git", ["remote"], { cwd: repo, on });
          if (root !== this.root) return;
          this.remotes = new Set(rr.stdout.split("\n").filter(Boolean)); this.remotesRepo = repo;
        }
        const git = { repo, branch: null, upstream: null, ahead: 0, behind: 0, staged: [], changes: [], conflicts: [], busy: this.git.busy, note: this.git.note };
        git.head = headOut.trim() || null;
        git.stashes = stash.split("\n").filter(Boolean).map(l => { const [sha, ref, time, msg] = l.split("\x1f"); return { sha, ref, time: Number(time), msg }; });
        const marks = {};
        for (const e of status.split("\0").filter(Boolean)) {
          if (e.startsWith("## ")) {
            const [head, info = ""] = e.slice(3).split(" [");
            const [branch, upstream] = head.replace(/^(No commits yet on|Initial commit on) /, "").split("...");
            git.branch = branch; git.upstream = upstream ?? null;
            git.ahead = Number(/ahead (\d+)/.exec(info)?.[1] ?? 0); git.behind = Number(/behind (\d+)/.exec(info)?.[1] ?? 0);
            continue;
          }
          const x = e[0], y = e[1], rel = e.slice(3), abs = join(repo, rel);
          const item = { rel, abs };
          if (x === "U" || y === "U" || e.startsWith("AA") || e.startsWith("DD")) { git.conflicts.push({ ...item, code: "!" }); marks[abs] = "!"; continue; }
          if (x === "?") { git.changes.push({ ...item, code: "U", fresh: true }); marks[abs] = "U"; continue; }
          if (x !== " ") git.staged.push({ ...item, code: x });
          if (y !== " ") git.changes.push({ ...item, code: y });
          marks[abs] = y !== " " ? y : x;
        }
        // A new commit (ours, a pull, a checkout, an agent's) changes blame and the graph.
        const headChanged = this.git.head !== git.head || this.git.branch !== git.branch, repoFound = this.git.repo !== repo;
        const statusChanged = !prev || prev[1] !== status || prev[5] !== index;
        this.git = git; this.marks = marks; this.head = git.head;
        for (const abs of Object.keys(marks)) {
          for (let dir = dirOf(abs); dir.length > this.root.length; dir = dirOf(dir)) if (!this.marks[dir]) this.marks[dir] = "•";
        }
        const d = this.doc();
        if (d?.kind === "file" && d.state && (!d.blame || headChanged)) this.loadBlame(d, cx);
        if (headChanged && this.git.head) { this.blames.clear(); if (d?.sel) this.ensureDiffBlame(d, cx); }
        if (headChanged && this.graph.open) this.loadGraph(cx);
        if (repoFound) {
          for (const x of this.docs) if (x.kind === "diff") this.loadDiff(x, cx);
          if (this.searchInput.value()) this.runSearch(cx); // again with git: .gitignore applies
        }
        if (!prev || prev[4] !== wts) this.loadWorktrees(cx);
        if (prev && statusChanged) this.reloadTree(cx);
        if (d && d.abs === watch) this.followDisk(d, sum.trim(), !!prev && (statusChanged || headChanged), cx);
      } catch (e) { if (root === this.root) { this.git.note = String(e.message ?? e); this.lastPoll = null; changed = true; } }
      finally {
        this.gitLoading = false;
        if (root !== this.root || this.pollAgain) { this.pollAgain = false; this.refreshGit(cx, true); }
        if (changed) cx.notify();
      }
    });
  }

  // Runs git steps in order, stopping at the first failure. A step is git's args, or
  // { sh, args } for a shell script (patches go through it: exec has no stdin).
  gitRun(label, argsList, cx, { timeout = 30000 } = {}) {
    const repo = this.git.repo;
    if (!repo || this.git.busy) return;
    this.git.busy = label; this.git.note = null;
    cx.spawn(async cx => {
      try {
        for (const args of argsList) {
          const r = Array.isArray(args)
            ? await exec("git", args, { cwd: repo, on: this.on, timeout })
            : await exec("sh", ["-c", args.sh, "code", ...args.args], { cwd: repo, on: this.on, timeout });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim().split("\n").slice(-4).join("\n"));
        }
        this.git.busy = false;
        if (label === "commit") { this.commitInput.set_value(""); this.amend = false; this.persistSoon(); }
        else this.flash(`${label[0].toUpperCase()}${label.slice(1)} done`, cx);
      } catch (e) { this.git.note = `${label} failed: ${e.message ?? e}`; }
      finally {
        this.git.busy = false;
        this.refreshGit(cx);
        for (const d of this.docs) if (d.kind === "diff") this.loadDiff(d, cx);
        if (this.graph.open) this.loadGraph(cx);
        const d = this.doc(); if (d?.kind === "file") this.loadBlame(d, cx);
        cx.notify();
      }
    });
    cx.notify();
  }

  stage(items, cx) { this.gitRun("stage", [["add", "--", ...items.map(i => i.rel)]], cx); }
  unstage(items, cx) { this.gitRun("unstage", [["restore", "--staged", "--", ...items.map(i => i.rel)]], cx); }

  // One hunk of a diff: stage it, unstage it, or throw it away (git apply on the index or the file).
  applyHunk(d, k, action, cx) {
    const patch = d.raw && hunkPatch(d.header ?? [], d.raw, k);
    if (!patch) return;
    const flags = action === "stage" ? ["--cached"] : action === "unstage" ? ["--cached", "-R"] : ["-R"];
    this.gitRun(`${action} hunk`, [{ sh: APPLY, args: [patch, ...flags] }], cx);
  }

  discard(item, cx) {
    if (this.discarding !== item.abs) { this.discarding = item.abs; cx.notify(); return; }
    this.discarding = null;
    this.gitRun("discard", [item.fresh ? ["clean", "-f", "--", item.rel] : ["restore", "--", item.rel]], cx);
  }
  commit(cx) {
    const msg = this.commitInput.value().trim(), g = this.git;
    if (!msg && !this.amend) { g.note = "Write a commit message first"; cx.notify(); return; }
    const all = !g.staged.length;
    if (all && !g.changes.length && !this.amend) { g.note = "Nothing to commit"; cx.notify(); return; }
    this.gitRun("commit", [...(all && g.changes.length ? [["add", "-A"]] : []), ["commit", ...(this.amend ? ["--amend"] : []), ...(msg ? ["-m", msg] : ["--no-edit"])]], cx);
  }
  push(cx) { this.gitRun("push", [this.git.upstream ? ["push"] : ["push", "-u", [...this.remotes][0] ?? "origin", "HEAD"]], cx, { timeout: 180000 }); }
  pull(cx) { this.gitRun("pull", [["pull", "--no-edit"]], cx, { timeout: 180000 }); }
  fetch(cx) { this.gitRun("fetch", [["fetch", "--all", "--prune"]], cx, { timeout: 180000 }); }
  // VS Code's Sync: pull what's new, then push ours. Without an upstream, publish the branch.
  sync(cx) {
    const g = this.git;
    if (!g.upstream) { this.push(cx); return; }
    this.gitRun("sync", [...(g.behind ? [["pull", "--no-edit"]] : []), ["push"]], cx, { timeout: 180000 });
  }
  stashAll(cx) {
    const msg = this.commitInput.value().trim();
    if (!this.git.staged.length && !this.git.changes.length) { this.git.note = "No changes to stash"; cx.notify(); return; }
    this.gitRun("stash", [["stash", "push", "-u", ...(msg ? ["-m", msg] : [])]], cx);
  }
  discardAll(cx) {
    // The second click discards what was listed at the first, not files that appeared since.
    if (this.discarding !== "*all") { this.discarding = "*all"; this.discardList = this.git.changes; cx.notify(); return; }
    this.discarding = null;
    const list = this.discardList ?? [];
    const tracked = list.filter(c => !c.fresh).map(c => c.rel), fresh = list.filter(c => c.fresh).map(c => c.rel);
    this.gitRun("discard", [...(tracked.length ? [["restore", "--", ...tracked]] : []), ...(fresh.length ? [["clean", "-f", "--", ...fresh]] : [])], cx);
  }

  // ---------- branches ----------
  // The branch picker (VS Code's status bar branch): local and remote branches, newest first.
  openBranches(cx) {
    if (!this.git.repo) return;
    this.quick = { mode: "branch", results: [], index: 0 };
    this.branchInput.set_value(""); this.branchInput.focus();
    this.branchList = this.branchList ?? [];
    this.filterBranches(cx);
    cx.spawn(async cx => {
      const r = await exec("git", [...READ, "for-each-ref", "--sort=-committerdate", "--format=%(refname)%1f%(refname:short)%1f%(committerdate:unix)%1f%(subject)", "refs/heads", "refs/remotes"], { cwd: this.git.repo, on: this.on }).catch(() => null);
      this.branchList = (r?.stdout ?? "").split("\n").filter(Boolean).map(l => l.split("\x1f")).filter(([ref]) => !ref.endsWith("/HEAD"))
        .map(([ref, name, time, subject]) => ({ name, remote: ref.startsWith("refs/remotes/"), time: Number(time), subject: subject ?? "" }));
      this.filterBranches(cx);
    });
    cx.notify();
  }
  filterBranches(cx) {
    if (this.quick?.mode !== "branch") return;
    const q = this.branchInput.value().trim(), ql = q.toLowerCase(), list = this.branchList ?? [];
    const scored = list.map(b => ({ b, s: ql ? fuzzy(ql, b.name) : 0 })).filter(x => x.s >= 0);
    if (ql) scored.sort((a, b) => b.s - a.s);
    const results = [];
    if (q && !/\s|\.\.|[~^:?*[\\]/.test(q) && !list.some(b => !b.remote && b.name === q)) results.push({ create: q, label: `Create branch "${q}"`, hint: `from ${this.git.branch ?? "HEAD"}`, icon: "plus" });
    for (const { b } of scored.slice(0, 150)) results.push({ branch: b, label: b.name, hint: `${b.name === this.git.branch ? "current  ·  " : ""}${ago(b.time)}  ·  ${b.subject}`, icon: b.remote ? "cloud" : "git-branch", current: b.name === this.git.branch });
    this.quick.results = results; this.quick.index = 0;
    cx.notify();
  }
  checkout(name, cx) { this.gitRun("checkout", [["switch", name]], cx); }

  // ---------- graph ----------
  showGraph(cx, { file } = {}) {
    const g = this.graph;
    this.view = "git"; this.sideHidden = false; g.open = true;
    if (file !== undefined && file !== g.file) { g.file = file; g.rows = []; g.expanded = null; g.details = null; }
    if (!g.rows.length || file !== undefined) this.loadGraph(cx);
    this.persistSoon();
    cx.notify();
  }

  // A file's commits, in the same graph (VS Code's Timeline).
  fileHistory(d, cx) {
    const repo = this.git.repo;
    if (repo && d.abs.startsWith(repo + "/")) this.showGraph(cx, { file: d.abs.slice(repo.length + 1) });
  }

  loadGraph(cx) {
    const g = this.graph;
    if (!this.git.repo) return;
    if (g.loading) { g.again = true; return; }
    g.loading = true;
    cx.spawn(async cx => {
      try {
        const repo = this.git.repo, t = theme();
        // Like VS Code's "Auto": the current branch and its upstream; or every branch.
        const scope = g.file ? ["--parents", "HEAD", "--", g.file] : g.all ? ["--exclude=refs/stash", "--all"] : ["HEAD", ...(this.git.upstream ? [this.git.upstream] : [])];
        const res = await exec("git", [...READ, "log", "--date-order", `-n${g.limit}`, LOG_FORMAT, ...scope], { cwd: repo, on: this.on, timeout: 60000 });
        if (res.code !== 0) throw new Error(res.stderr.trim() || "git log failed");
        const commits = parseLog(res.stdout, this.remotes), layout = layoutGraph(commits);
        // Each row's lanes are a small SVG under the app's folder (image() loads only from there),
        // named by its content, so the same shape is written once.
        const opts = { lw: 12, h: 24, colors: [t.ansi4, t.ansi2, t.ansi5, t.ansi3, t.ansi6, t.ansi1, t.ansi12, t.ansi10], ring: t.chrome };
        if (!this.graphSvgs) { await exec("mkdir", ["-p", `${appHome()}/${CACHE}/graph`]); this.graphSvgs = new Set(); }
        const svgOf = async (row, cont) => {
          const { w, svg: text } = rowSvg(row, { ...opts, cont }), rel = `${CACHE}/graph/${hash(text)}.svg`;
          if (!this.graphSvgs.has(rel)) { await writeTextFile(`${appHome()}/${rel}`, text, null).catch(() => null); this.graphSvgs.add(rel); }
          return { rel, w };
        };
        const rows = [];
        for (let i = 0; i < commits.length; i++) rows.push({ ...commits[i], ...layout[i], img: await svgOf(layout[i], false), cont: await svgOf(layout[i], true) });
        if (repo !== this.git.repo) return; // the tab moved to another worktree meanwhile
        g.rows = rows;
        g.width = Math.min(168, rows.reduce((m, r) => Math.max(m, r.img.w), 12));
        g.more = commits.length >= g.limit; g.error = null;
        if (g.expanded && !rows.some(r => r.sha === g.expanded)) { g.expanded = null; g.details = null; }
      } catch (e) { g.error = String(e.message ?? e); }
      finally {
        g.loading = false; cx.notify();
        if (g.again) { g.again = false; this.loadGraph(cx); }
      }
    });
  }

  toggleCommit(sha, cx) {
    const g = this.graph;
    if (g.expanded === sha) { g.expanded = null; cx.notify(); return; }
    g.expanded = sha; g.details = null; g.detailsError = null; g.confirm = null; g.branching = false;
    const seq = g.seq = (g.seq ?? 0) + 1;
    cx.spawn(async cx => {
      try {
        const r = await exec("git", [...READ, "show", "-m", "--first-parent", "--name-status", "-M", DETAILS_FORMAT, sha], { cwd: this.git.repo, on: this.on });
        if (seq !== g.seq) return;
        if (r.code !== 0) throw new Error(r.stderr.trim());
        g.details = parseDetails(r.stdout, this.remotes);
      } catch (e) { if (seq === g.seq) g.detailsError = String(e.message ?? e); }
      finally { cx.notify(); }
    });
    cx.notify();
  }

  // From blame: show the commit in the graph, or its full diff if the graph doesn't reach it.
  revealCommit(sha, title, cx, cwd = this.git.repo) {
    const i = cwd === this.git.repo ? this.graph.rows.findIndex(r => r.sha === sha) : -1;
    if (i < 0) { this.addCommit(sha, cwd, title, cx); return; }
    this.showGraph(cx);
    if (this.graph.expanded !== sha) this.toggleCommit(sha, cx);
    this.graphScroll.scroll_to_item(i);
  }

  branchAt(cx) {
    const g = this.graph, name = this.graphBranchInput.value().trim();
    if (!name || !g.menu) return;
    const sha = g.menu.sha;
    g.menu = null;
    this.gitRun("branch", [["switch", "-c", name, sha]], cx);
  }

  // The right-click menu of a graph commit, VS Code's actions, drawn where the click was.
  // A right-click menu: items are [id, label, fn, opts] (opts: danger, enabled, keep open, or
  // confirm: a question that a second click must answer), "-" a separator.
  popupMenu(id, state, title, entries, t, w = 240) {
    const done = cx => { state.menu = null; state.confirm = null; cx.notify(); };
    const row = (key, label, fn, { danger = false, enabled = true, keep = false } = {}) => h_flex().id(`${id}-${key}`).h(26).flex_none().px(10).gap(8).items_center().rounded(4).text_size(12.5)
      .text_color(!enabled ? t.dim : danger ? t.ansi1 : t.foreground)
      .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); if (!keep) done(cx); fn(cx); }))
      .child(label);
    const items = entries.filter(Boolean).map(e => {
      if (e === "-") return div().h(1).my(4).mx(6).bg(t.border);
      if (!Array.isArray(e)) return e; // an element as is (an inline input)
      const [key, label, fn, o = {}] = e;
      if (!o.confirm) return row(key, label, fn, o);
      // A step that can't be undone asks once more in place.
      return state.confirm === key ? row(key, o.confirm, fn, { danger: true })
        : row(key, label, cx => { state.confirm = key; cx.notify(); }, { enabled: o.enabled !== false, keep: true });
    });
    const h = items.length * 26 + 30, area = state.size ?? { width: 290, height: 400 };
    const x = Math.max(4, Math.min(state.menu.x, area.width - w - 4)), y = Math.max(4, Math.min(state.menu.y, area.height - h - 4));
    return v_flex().id(id).absolute().left(x).top(y).w(w).p(4).rounded(6).border_1().border_color(t.border).bg(t.popover ?? t.background).shadow_lg()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_down_out((_e, cx) => done(cx))
      .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
      .child(div().px(10).pt(4).pb(2).text_size(11).text_color(t.dim).truncate().child(title))
      .children(items);
  }

  graphMenu(t) {
    const g = this.graph, r = g.rows.find(x => x.sha === g.menu.sha);
    if (!r) return div();
    const isHead = r.sha === this.head, merge = r.parents.length > 1, ok = !this.git.busy;
    const local = r.refs.filter(f => f.kind === "branch" || (f.kind === "head" && f.name !== "HEAD")).map(f => f.name);
    return this.popupMenu("graph-menu", g, `${r.sha.slice(0, 7)} · ${r.author} · ${ago(r.time)}`, [
      // Branches checked out in another worktree can't be checked out here too.
      ...local.filter(n => n !== this.git.branch && !this.wt.list.some(w => w.branch === n)).map(n => [`co-${n}`, `Checkout ${n}`, cx => this.checkout(n, cx), { enabled: ok }]),
      ["detach", "Checkout (detached)", cx => this.gitRun("checkout", [["switch", "--detach", r.sha]], cx), { enabled: ok }],
      g.branching
        ? div().px(6).py(2).child(Input.new(this.graphBranchInput).w_full().h(24).px(6).rounded(4).border_1().border_color(t.accent).bg(t.background).text_size(12))
        : ["branch", "Create branch here…", cx => { g.branching = true; this.graphBranchInput.set_value(""); this.graphBranchInput.focus(); cx.notify(); }, { enabled: ok, keep: true }],
      "-",
      !isHead && ["pick", "Cherry-pick", cx => this.gitRun("cherry-pick", [["cherry-pick", ...(merge ? ["-m", "1"] : []), r.sha]], cx), { confirm: "Cherry-pick onto current? Click", enabled: ok }],
      ["revert", "Revert", cx => this.gitRun("revert", [["revert", "--no-edit", ...(merge ? ["-m", "1"] : []), r.sha]], cx), { confirm: "Make a revert commit? Click", enabled: ok }],
      isHead && r.parents.length === 1 && ["undo", "Undo last commit", cx => this.gitRun("undo commit", [{ sh: '[ "$(git rev-parse HEAD)" = "$1" ] || { echo "A new commit arrived; nothing was undone" >&2; exit 1; }; git reset --soft "$1^"', args: [r.sha] }], cx), { confirm: "Undo? Changes stay staged. Click", enabled: ok }],
      "-",
      ["diff", "Open changes", cx => this.addCommit(r.sha, this.git.repo, r.subject, cx)],
      ["copy", "Copy commit hash", cx => { cx.write_to_clipboard(r.sha); this.flash("Copied commit hash", cx); }],
      ["copymsg", "Copy commit message", cx => { cx.write_to_clipboard(r.subject); this.flash("Copied commit message", cx); }],
    ], t, 236);
  }

  // Binary files: open locally in the default app, or bring a remote one to ~/Downloads.
  openExternally(d, cx) {
    cx.spawn(async cx => {
      try {
        if (!this.on) { await exec("open", [d.abs]); return; }
        const dst = `${home()}/Downloads/${base(d.abs)}`;
        const r = await exec("sh", ["-c", 'hc exec --on "$1" --timeout 300 cat "$2" > "$3"', "code", this.on, d.abs, dst], { timeout: 310000 });
        if (r.code !== 0) throw new Error(r.stderr);
        await exec("open", ["-R", dst]);
        this.flash(`Saved to ~/Downloads/${base(d.abs)}`, cx);
      } catch (e) { this.flash(`Could not open: ${e.message ?? e}`, cx); }
    });
  }

  // ---------- worktrees ----------
  // Agents make worktrees beside the repo (~/code-wt-*) and delete them again; the list is
  // re-read every few seconds, and the tab can step into any of them and back.
  loadWorktrees(cx) {
    if (this.wt.loading) return;
    this.wt.loading = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("sh", ["-c", LIST_WORKTREES], { cwd: this.base, on: this.on, timeout: 30000 });
        if (r.code !== 0) {
          this.wt.list = []; this.wt.error = null; this.wt.loaded = true;
          if (this.root !== this.base) this.switchRoot(this.base, cx, `${base(this.root)} is not available; back in ${base(this.base)}`);
          return;
        }
        const list = parseWorktrees(r.stdout);
        const [main, ...rest] = list;
        rest.sort((a, b) => b.made - a.made);
        const next = main ? [main, ...rest] : [];
        if (this.wt.loaded) {
          const was = new Set(this.wt.list.map(w => w.path)), now = new Set(next.map(w => w.path));
          const added = next.filter(w => !was.has(w.path)), gone = this.wt.list.filter(w => !now.has(w.path));
          if (added.length) this.flash(added.length === 1 ? `New worktree: ${this.wtName(added[0], next)}` : `${added.length} new worktrees`, cx);
          else if (gone.length) this.flash(gone.length === 1 ? `Worktree removed: ${this.wtName(gone[0], this.wt.list)}` : `${gone.length} worktrees removed`, cx);
        }
        this.wt.list = next; this.wt.error = null; this.wt.loaded = true;
        // The worktree this tab is in was deleted (often by the agent that made it): go home.
        if (this.root !== this.base && next.length) {
          const here = this.wtFor(this.root);
          if (!here || here.missing) this.switchRoot(this.base, cx, `${base(this.root)} is gone; back in ${base(this.base)}`);
        }
      } catch (e) { this.wt.error = String(e.message ?? e); }
      finally { this.wt.loading = false; cx.notify(); }
    });
  }

  // The worktree a path is in: the longest one containing it.
  wtFor(path) {
    let best = null;
    for (const w of this.wt.list) if ((path === w.path || path.startsWith(w.path + "/")) && (!best || w.path.length > best.path.length)) best = w;
    return best;
  }
  // Where opening a worktree takes the tab: the folder it was opened on, if that is inside it.
  wtTarget(w) { return this.base === w.path || this.base.startsWith(w.path + "/") ? this.base : w.path; }
  // code-wt-sec-deploy-gate → sec-deploy-gate; the main one keeps its name.
  wtName(w, list = this.wt.list) {
    const name = base(w.path);
    if (w.main) return name;
    const repo = base(list[0]?.path ?? "");
    for (const pre of [`${repo}-wt-`, `${repo}-`, "wt-"]) if (repo && name.startsWith(pre) && name.length > pre.length) return name.slice(pre.length);
    return name;
  }
  switchRoot(path, cx, note) {
    path = path.replace(/\/+$/, "") || "/";
    if (path === this.root) return;
    if (this.git.busy) { this.flash(`Wait for ${this.git.busy} to finish`, cx); return; }
    // Working-tree diffs belong to the worktree being left; commits and revisions keep their repo.
    for (const d of this.docs.filter(d => d.kind === "diff")) this.closeDoc(d.id, cx, true);
    this.amend = false;
    this.root = path;
    this.entries = new Map(); this.files = null; this.filesAt = 0; this.ignoredFiles = []; this.dirCache = new Map();
    this.ignored = new Set(); this.marks = {}; this.treeError = null;
    this.git = { repo: null, staged: [], changes: [], conflicts: [], stashes: [] }; this.head = null; this.discarding = null;
    Object.assign(this.graph, { rows: [], expanded: null, details: null, file: null, menu: null });
    this.search.results = []; this.search.count = 0;
    if (this.searchInput.value()) this.runSearch(cx);
    this.reloadTree(cx); this.refreshGit(cx); this.persistSoon();
    const w = this.wtFor(path);
    this.flash(note ?? `Now in ${w ? this.wtName(w) : base(path)}`, cx);
  }

  openWorktreePick(cx) {
    this.quick = { mode: "wt", results: [], index: 0 };
    this.wtInput.set_value(""); this.wtInput.focus();
    this.filterWorktrees(cx);
    this.loadWorktrees(cx);
    cx.notify();
  }
  filterWorktrees(cx) {
    if (this.quick?.mode !== "wt") return;
    const q = this.wtInput.value().trim().toLowerCase(), cur = this.wtFor(this.root)?.path;
    const scored = this.wt.list.filter(w => !w.missing).map(w => ({ w, s: q ? Math.max(fuzzy(q, this.wtName(w)), fuzzy(q, w.branch ?? "")) : 0 })).filter(x => x.s >= 0);
    if (q) scored.sort((a, b) => b.s - a.s);
    this.quick.results = scored.map(({ w }) => {
      const bits = [w.branch ?? "detached", w.dirty ? `${w.dirty} changed` : "", w.main ? "main" : w.made ? ago(w.made) : ""];
      return { wt: w, label: this.wtName(w), hint: bits.filter(Boolean).join("  ·  "), icon: w.main ? "folder" : "worktree", current: w.path === cur };
    });
    // Typing: the best match. Not typing: the first one that isn't where the tab already is.
    this.quick.index = q ? 0 : Math.max(0, this.quick.results.findIndex(r => !r.current));
    cx.notify();
  }

  removeWorktree(w, withBranch, cx) {
    if (w.main || this.wt.busy) return;
    if (this.wtFor(this.root)?.path === w.path) this.switchRoot(this.base, cx);
    const name = this.wtName(w);
    this.wt.busy = name; cx.notify();
    cx.spawn(async cx => {
      try {
        const rm = await exec("git", ["worktree", "remove", ...(w.dirty || w.missing ? ["--force"] : []), w.path], { cwd: this.base, on: this.on, timeout: 120000 });
        if (rm.code !== 0) throw new Error(rm.stderr.trim() || "git worktree remove failed");
        let note = `Removed worktree ${name}`;
        if (withBranch && w.branch) {
          const br = await exec("git", ["branch", "-D", w.branch], { cwd: this.base, on: this.on });
          note = br.code === 0 ? `Removed worktree ${name} and branch ${w.branch}` : `Removed worktree ${name}; branch kept: ${br.stderr.trim()}`;
        }
        this.wt.list = this.wt.list.filter(x => x.path !== w.path);
        this.flash(note, cx);
      } catch (e) { this.flash(String(e.message ?? e), cx); }
      finally { this.wt.busy = null; this.loadWorktrees(cx); cx.notify(); }
    });
  }
  pruneWorktrees(cx) {
    cx.spawn(async cx => {
      const r = await exec("git", ["worktree", "prune"], { cwd: this.base, on: this.on }).catch(e => ({ code: 1, stderr: String(e) }));
      this.flash(r.code === 0 ? "Cleaned up stale worktrees" : r.stderr.trim(), cx);
      this.loadWorktrees(cx);
    });
  }

  wtPill(t) {
    const w = this.wtFor(this.root), away = this.root !== this.base;
    return h_flex().id("top-wt").ml(4).h(24).max_w(220).px(8).gap(5).items_center().rounded(12).cursor_pointer().flex_shrink(1).min_w(0)
      .border_1().border_color(away ? t.accent : t.border).text_color(away ? t.accent : t.muted).hover(s => s.bg(t.hover))
      .tooltip("Worktrees: open another in this tab")
      .on_click((_e, cx) => { if (!this.justClosedQuick()) this.command("switch_worktree", cx); })
      .child(svg(ICON(w && !w.main ? "worktree" : "folder")).size(12).flex_none())
      .child(div().min_w(0).truncate().text_size(11.5).child(w ? this.wtName(w) : base(this.root)))
      .child(div().flex_none().text_size(10.5).text_color(t.dim).child(String(this.wt.list.length)))
      .child(svg(ICON("chevron-down")).size(10).flex_none().text_color(t.dim));
  }

  worktreeView(t) {
    const W = this.wt, cur = this.wtFor(this.root)?.path;
    const stale = W.list.some(w => w.prunable || w.missing);
    const rows = W.list.map((w, i) => this.wtRow(w, i, w.path === cur, t));
    return v_flex().size_full().min_h(0)
      .child(this.sideHeader(`Worktrees  ${W.list.length}`, t,
        ...(stale ? [this.miniBtn("wt-prune", "Clean up", cx => this.pruneWorktrees(cx), t, { tip: "Forget worktrees whose folder was deleted (git worktree prune)" })] : []),
        this.iconButton("wt-refresh", "refresh", "Refresh", cx => this.loadWorktrees(cx), t, { size: 13 })))
      .when(!!W.busy, el => el.child(h_flex().mx(10).mb(6).gap(6).items_center().text_size(11.5).text_color(t.muted)
        .child(svg(ICON("spinner")).size(11).spin(900)).child(`Removing ${W.busy}…`)))
      .child(div().id("wt-area").flex_1().min_h(0).relative()
        .on_size_change((size) => { W.size = size; })
        .on_mouse_down("right", (e, cx) => {
          if (!W.menuFor) return;
          const z = settings().zoom ?? 1, p = e.local_position ?? { x: 0, y: 0 };
          W.menu = { path: W.menuFor, x: p.x / z, y: p.y / z }; W.menuFor = null; W.confirm = null;
          cx.notify();
        })
        .on_mouse_down("left", (_e, cx) => { if (W.menu) { W.menu = null; W.confirm = null; cx.notify(); } })
        .child(v_flex().id("wt-list").absolute().inset_0().overflow_y_scroll().pb(10).children(rows)
          .child(div().px(14).pt(10).text_size(11).text_color(t.dim).child("Click to open one in this tab · right-click for more")))
        .child(Scrollbar.vertical("wt-list").absolute().inset_0())
        .when(!!W.menu, el => el.child(this.wtMenu(t))));
  }

  wtRow(w, i, current, t) {
    return v_flex().id(`wt-${i}`).flex_none().pl(current ? 8 : 10).pr(10).py(6).gap(2).cursor_pointer()
      .when(current, el => el.bg(t.selected).border_l_2().border_color(t.accent)).when(!current, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { if (!w.missing) this.switchRoot(this.wtTarget(w), cx); })
      .on_mouse_down("right", () => { this.wt.menuFor = w.path; })
      .child(h_flex().gap(6).items_center()
        .child(svg(ICON(w.main ? "folder" : "worktree")).size(13).flex_none().text_color(current ? t.accent : w.missing ? t.dim : t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(w.missing ? t.dim : t.foreground).when(current, el => el.font_semibold()).child(this.wtName(w)))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(w.main ? "main" : w.made ? ago(w.made) : "")))
      .child(h_flex().pl(19).gap(6).items_center().text_size(11).text_color(t.dim)
        .child(div().min_w(0).truncate().child(w.missing ? "folder deleted" : w.branch ?? (w.detached ? `detached ${w.head?.slice(0, 7) ?? ""}` : "")))
        .when(w.dirty > 0, el => el.child(div().flex_none().text_color(t.ansi3).child(`${w.dirty} changed`)))
        .when(w.ahead > 0 && !w.main, el => el.child(div().flex_none().child(`${w.ahead} ahead`)))
        .when(w.locked, el => el.child(div().flex_none().child("locked"))));
  }

  wtMenu(t) {
    const W = this.wt, w = W.list.find(x => x.path === W.menu.path);
    if (!w) return div();
    const name = this.wtName(w), here = this.wtFor(this.root)?.path === w.path, ok = !W.busy;
    const changes = w.dirty ? `${w.dirty} uncommitted change${w.dirty > 1 ? "s" : ""} will be lost. Click` : "Click to confirm";
    const commits = w.ahead ? ` and its ${w.ahead} commit${w.ahead > 1 ? "s" : ""} not in ${W.list[0]?.branch ?? "main"}` : "";
    return this.popupMenu("wt-menu", W, w.path, [
      !here && !w.missing && ["open", "Open in this tab", cx => this.switchRoot(this.wtTarget(w), cx)],
      !w.missing && ["term", "New terminal here", () => run("terminal.open", { folder: w.path, place: "tab" })],
      !w.missing && ["tab", "Open in a new Code tab", () => run("tab.new", { name: `⌥ ${name}`, mod: "code", props: { folder: w.path, on: this.on, id: `wt-${Date.now()}` } })],
      ["copy", "Copy path", cx => { cx.write_to_clipboard(w.path); this.flash("Copied path", cx); }],
      // Not the main worktree, nor the one this tab was opened on.
      ...(w.main || this.wtFor(this.base)?.path === w.path ? [] : [
        "-",
        ["rm", "Remove worktree", cx => this.removeWorktree(w, false, cx), { confirm: `Remove ${name}? ${changes}`, enabled: ok }],
        w.branch && ["rmb", "Remove worktree and its branch", cx => this.removeWorktree(w, true, cx), { confirm: `Delete branch ${w.branch}${commits}? ${changes}`, enabled: ok }],
      ]),
    ], t, 264);
  }


  // ---------- rendering ----------
  iconButton(id, icon, tip, onClick, t, { active = false, size = 15, enabled = true } = {}) {
    return div().id(id).w(26).h(26).flex_none().rounded(6).flex().items_center().justify_center()
      .text_color(!enabled ? t.dim : active ? t.foreground : t.muted).tooltip(tip)
      .when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => { onClick(cx); cx.stop_propagation(); }))
      .when(active, el => el.bg(t.hover))
      .child(svg(ICON(icon)).size(size));
  }

  markColor(m, t) { return m === "A" || m === "U" ? t.ansi2 : m === "D" || m === "!" ? t.ansi1 : m === "•" ? t.dim : t.blocked; }

  topBar(t) {
    const d = this.doc();
    return h_flex().h(38).flex_none().px(8).gap(4).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .child(h_flex().flex_1().min_w(0).gap(2).items_center()
        .child(this.iconButton("top-side", "panel-left", this.sideHidden ? "Show sidebar" : "Hide sidebar", cx => this.command("toggle_sidebar", cx), t, { active: !this.sideHidden }))
        .child(this.iconButton("top-back", "arrow-left", "Go back", cx => this.goBack(cx), t, { enabled: this.history.length > 0 }))
        .child(this.iconButton("top-fwd", "arrow-right", "Go forward", cx => this.goForward(cx), t, { enabled: this.ahead.length > 0 }))
        .child(this.iconButton("top-open-folder", "folder", "Open a folder in a new Code tab", () => openOverlay({
          mod: "code-new", kind: "dialog", width: 560, props: { folder: this.root },
        }), t))
        .when(this.wt.list.length > 1, el => el.child(this.wtPill(t))))
      .child(h_flex().id("top-search").w(520).max_w_full().flex_shrink(1).h(26).px(10).gap(8).items_center().rounded(6).cursor_pointer()
        .bg(t.background).border_1().border_color(this.quick ? t.accent : t.border).hover(s => s.border_color(t.accent))
        .on_click((_e, cx) => { if (!this.justClosedQuick()) this.openQuick(cx); })
        .child(svg(ICON("search")).size(13).text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(`${base(this.root) || this.root}${this.on ? `  ·  ${this.on}` : ""}`))
        .child(div().text_size(11).text_color(t.dim).child("⌘P")))
      .child(h_flex().flex_1().min_w(0).gap(2).items_center().justify_end()
        .when(!!d?.canPreview, el => el.child(this.iconButton("top-preview", "eye", "Toggle preview", cx => this.command("preview", cx), t, { active: !!d?.preview })))
        .when(!!this.git.repo, el => el.child(this.iconButton("top-graph", "git-graph", "Source control graph", cx => this.showGraph(cx), t)))
        .child(this.iconButton("top-term", "terminal", "Terminal in this folder", () => run("terminal.open", { folder: this.root, place: "down" }), t)));
  }

  activityBar(t) {
    const count = this.git.staged.length + this.git.changes.length + this.git.conflicts.length;
    const item = (view, icon, tip) => div().id(`act-${view}`).w(44).h(44).flex().items_center().justify_center().cursor_pointer().relative()
      .text_color(this.view === view && !this.sideHidden ? t.foreground : t.dim).hover(s => s.text_color(t.foreground))
      .when(this.view === view && !this.sideHidden, el => el.border_l_2().border_color(t.accent))
      .tooltip(tip)
      .on_click((_e, cx) => {
        if (this.view === view && !this.sideHidden) this.sideHidden = true;
        else { this.view = view; this.sideHidden = false; if (view === "search") this.searchInput.focus(); if (view === "git") this.refreshGit(cx); if (view === "wt") this.loadWorktrees(cx); }
        this.persistSoon(); cx.notify();
      })
      .child(svg(ICON(icon)).size(20))
      .when(view === "git" && count > 0, el => el.child(div().absolute().top(6).right(5).min_w(16).h(16).px(4).rounded(8).bg(t.accent).text_color(t.accent_foreground).text_size(10).flex().items_center().justify_center().child(String(count))));
    return v_flex().w(44).flex_none().h_full().bg(t.chrome).border_r(1).border_color(t.border)
      .child(item("files", "files", "Explorer (⌘⇧E)"))
      .child(item("search", "search", "Search (⌘⇧F)"))
      .child(item("git", "git-branch", "Source control (⌘⇧G)"))
      .when(this.wt.list.length > 1, el => el.child(item("wt", "worktree", "Worktrees")));
  }

  sideHeader(title, t, ...buttons) {
    return h_flex().h(34).flex_none().pl(14).pr(6).gap(2).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(11).font_semibold().text_color(t.muted).child(title.toUpperCase()))
      .children(buttons);
  }

  // The tree as a flat list of what's visible; only the rows on screen are built (virtual list).
  treeItems(prefix, depth, out) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const e of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${e.name}` : e.name, open = e.dir && this.folders.has(path);
      out.push({ path, depth, e, open });
      if (open) this.treeItems(path, depth + 1, out);
    }
    return out;
  }

  treeRow({ path, depth, e, open }, activeAbs, t) {
    const abs = join(this.root, path), mark = this.marks[abs], ign = !mark && this.isIgnored(abs);
    return h_flex().id(`tree-${path}`).w_full().h(24).pl(8 + depth * 14).pr(10).gap(6).items_center().cursor_pointer()
      .when(!e.dir && abs === activeAbs, el => el.bg(t.selected))
      .when(abs !== activeAbs, el => el.hover(s => s.bg(t.hover)))
      .child(e.dir ? svg(ICON(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
      .child(e.dir ? svg(ICON("folder")).size(14).flex_none().text_color(ign ? t.dim : t.ansi4) : fileIconEl(e.name, 14, t, ign))
      .child(div().flex_1().min_w(0).truncate().text_color(mark && mark !== "•" ? this.markColor(mark, t) : ign ? t.dim : t.foreground).child(e.name))
      .when(Boolean(mark), el => el.child(div().text_size(10).text_color(this.markColor(mark, t)).child(mark)));
  }

  explorer(t) {
    const items = this.treeItems("", 0, []), activeAbs = this.doc()?.abs;
    return v_flex().size_full().min_h(0)
      .child(this.sideHeader(base(this.root) || this.root, t,
        this.iconButton("new-entry", "plus", "New file or folder", cx => { this.creating = !this.creating; if (this.creating) this.newInput.focus(); cx.notify(); }, t),
        this.iconButton("tree-refresh", "refresh", "Refresh", cx => this.reloadTree(cx), t, { size: 13 }),
        this.iconButton("tree-collapse", "collapse", "Collapse folders", cx => { this.folders.clear(); for (const k of [...this.entries.keys()]) if (k) this.entries.delete(k); this.persistSoon(); cx.notify(); }, t, { size: 13 })))
      .when(this.creating, el => el.child(div().px(10).pb(6).child(Input.new(this.newInput).w_full().h(28).px(8).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(12))))
      .child(div().flex_1().min_h(0).relative()
        .when(items.length > 0, el => el
          .child(v_virtual_list("tree", items.length, 24, i => items[i].path, range => items.slice(range.start, range.end).map(x => this.treeRow(x, activeAbs, t)))
            .on_item_click((key, cx) => {
              const x = items.find(i => i.path === key);
              if (x) x.e.dir ? this.toggleFolder(x.path, cx) : this.addFile(join(this.root, x.path), cx);
            })
            .size_full())
          .child(Scrollbar.vertical("tree").absolute().inset_0()))
        .when(!items.length || Boolean(this.treeError), el => el.child(div().p(12).text_size(12).text_color(t.dim).child(this.treeError || (this.treeLoading ? "Loading…" : "Empty folder")))));
  }

  searchView(t) {
    const toggle = (id, label, on, tip, flip) => div().id(id).px(5).h(22).rounded(4).flex().items_center().cursor_pointer().text_size(11).font_semibold()
      .tooltip(tip).when(on, el => el.bg(t.accent).text_color(t.accent_foreground)).when(!on, el => el.text_color(t.muted).hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { flip(); this.persistSoon(); this.runSearch(cx); }).child(label);
    const rows = [];
    for (const g of this.search.results) {
      if (rows.length >= MAX_ROWS) break;
      const abs = join(this.root, g.path);
      rows.push(h_flex().id(`sr-${g.path}`).h(24).flex_none().px(8).gap(6).items_center().cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => { g.open = !g.open; cx.notify(); })
        .child(svg(ICON(g.open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim))
        .child(fileIconEl(g.path, 13, t))
        .child(div().flex_none().max_w(170).truncate().child(base(g.path)))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dirOf(g.path)))
        .child(div().px(5).rounded(8).bg(t.raised).text_size(10).text_color(t.muted).child(String(g.matches.length))));
      if (!g.open) continue;
      for (const m of g.matches) {
        if (rows.length >= MAX_ROWS) break;
        rows.push(h_flex().id(`sm-${g.path}:${m.line}:${m.col}`).h(22).flex_none().pl(30).pr(8).gap(8).items_center().cursor_pointer().hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.addFile(abs, cx, { line: m.line, col: m.col, len: this.search.re ? 0 : this.searchInput.value().length }))
          .child(div().flex_none().text_size(10).text_color(t.dim).child(String(m.line)))
          .child(div().flex_1().min_w(0).truncate().text_size(12).child(m.text)));
      }
    }
    const summary = this.search.error ? this.search.error
      : this.search.busy ? "Searching…"
      : this.searchInput.value().trim() ? `${this.search.count}${this.search.limited ? "+" : ""} results in ${this.search.results.length} files` : "";
    return v_flex().size_full().min_h(0)
      .child(this.sideHeader("Search", t,
        this.iconButton("sr-collapse", "collapse", "Collapse all", cx => { for (const g of this.search.results) g.open = false; cx.notify(); }, t, { size: 13 })))
      .child(h_flex().mx(10).mb(4).h(30).pl(8).pr(4).gap(2).items_center().rounded(5).border_1().border_color(t.border).bg(t.background)
        .child(Input.new(this.searchInput).flex_1().min_w(0).text_size(12.5))
        .child(toggle("sr-case", "Aa", this.search.cs, "Match case", () => { this.search.cs = !this.search.cs; }))
        .child(toggle("sr-regex", ".*", this.search.re, "Regular expression", () => { this.search.re = !this.search.re; }))
        .child(toggle("sr-ign", svg(ICON(this.search.ign ? "eye" : "eye-off")).size(13), this.search.ign, "Include gitignored files", () => { this.search.ign = !this.search.ign; })))
      .child(div().px(14).pb(6).text_size(11).text_color(this.search.error ? t.ansi1 : t.dim).child(summary))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("search-results").absolute().inset_0().overflow_y_scroll().pb(10).children(rows))
        .child(Scrollbar.vertical("search-results").absolute().inset_0()));
  }

  gitRow(item, staged, t) {
    const name = base(item.rel), dir = dirOf(item.rel), confirming = this.discarding === item.abs;
    const open = this.docs.find(d => d.id === `diff:${staged ? "s" : "w"}:${item.abs}`);
    return h_flex().id(`g-${staged ? "s" : "w"}-${item.rel}`).h(24).flex_none().pl(18).pr(6).gap(6).items_center().cursor_pointer()
      .when(open && this.active === open.id, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => this.addDiff(item.abs, item.rel, staged, !!item.fresh, cx))
      .child(fileIconEl(item.rel, 13, t))
      .child(div().flex_none().max_w(150).truncate().text_color(item.code === "D" ? t.dim : t.foreground).when(item.code === "D", el => el.line_through()).child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(dir))
      .when(confirming, el => el.child(div().id(`g-confirm-${item.rel}`).px(6).h(20).rounded(4).bg(t.ansi1).text_color(t.background).text_size(11).flex().items_center()
        .on_click((_e, cx) => { this.discard(item, cx); cx.stop_propagation(); }).child(item.fresh ? "Delete?" : "Discard?")))
      .child(this.iconButton(`g-open-${staged}-${item.rel}`, "file-text", "Open file", cx => this.addFile(item.abs, cx), t, { size: 13 }))
      .when(!staged && !confirming, el => el.child(this.iconButton(`g-discard-${item.rel}`, "undo", item.fresh ? "Delete untracked file" : "Discard changes", cx => this.discard(item, cx), t, { size: 13 })))
      .child(staged
        ? this.iconButton(`g-unstage-${item.rel}`, "minus", "Unstage", cx => this.unstage([item], cx), t, { size: 14 })
        : this.iconButton(`g-stage-${item.rel}`, "plus", "Stage", cx => this.stage([item], cx), t, { size: 14 }))
      .child(div().w(14).flex_none().text_right().text_size(11).text_color(this.markColor(item.code, t)).child(item.code));
  }

  gitSection(title, items, staged, t, actions) {
    if (!items.length) return [];
    return [h_flex().h(26).flex_none().pl(8).pr(6).gap(4).items_center()
      .child(div().flex_1().text_size(11).font_semibold().text_color(t.muted).child(title))
      .children(actions)
      .child(div().px(6).rounded(8).bg(t.raised).text_size(10).text_color(t.muted).child(String(items.length))),
      ...items.slice(0, 400).map(i => this.gitRow(i, staged, t))];
  }

  // A small text button; `danger` for the second click of a destructive one.
  miniBtn(id, label, fn, t, { primary = false, danger = false, tip = null } = {}) {
    return div().id(id).px(8).h(20).flex_none().rounded(4).flex().items_center().cursor_pointer().text_size(11)
      .bg(danger ? t.ansi1 : primary ? t.accent : t.hover).text_color(danger ? t.background : primary ? t.accent_foreground : t.foreground)
      .hover(s => s.opacity(0.85)).when(!!tip, el => el.tooltip(tip))
      .on_click((_e, cx) => { fn(cx); cx.stop_propagation(); }).child(label);
  }

  stashSection(t) {
    const st = this.git.stashes ?? [];
    if (!st.length) return [];
    const head = h_flex().id("st-head").h(26).flex_none().pl(8).pr(6).gap(4).items_center().cursor_pointer()
      .on_click((_e, cx) => { this.stashOpen = !this.stashOpen; cx.notify(); })
      .child(svg(ICON(this.stashOpen ? "chevron-down" : "chevron-right")).size(11).text_color(t.dim))
      .child(div().flex_1().text_size(11).font_semibold().text_color(t.muted).child("Stashes"))
      .child(div().px(6).rounded(8).bg(t.raised).text_size(10).text_color(t.muted).child(String(st.length)));
    if (!this.stashOpen) return [head];
    return [head, ...st.slice(0, 100).map(x => {
      const dropping = this.discarding === `stash:${x.sha}`;
      return h_flex().id(`st-${x.sha}`).h(24).flex_none().pl(18).pr(6).gap(6).items_center().cursor_pointer().hover(s => s.bg(t.hover))
        .tooltip("Show what this stash holds")
        .on_click((_e, cx) => this.addCommit(x.sha, this.git.repo, x.msg, cx, true, true))
        .child(svg(ICON("archive")).size(13).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12).child(x.msg))
        .child(div().flex_none().text_size(10).text_color(t.dim).child(ago(x.time)))
        .child(this.miniBtn(`st-apply-${x.sha}`, "Apply", cx => this.gitRun("stash apply", [["stash", "apply", x.ref]], cx), t, { tip: "Apply and keep the stash" }))
        .child(this.miniBtn(`st-pop-${x.sha}`, "Pop", cx => this.gitRun("stash pop", [{ sh: STASH_SAFE, args: [x.sha, x.ref, "pop"] }], cx), t, { tip: "Apply and remove the stash" }))
        .child(dropping
          ? this.miniBtn(`st-drop-y-${x.sha}`, "Drop?", cx => { this.discarding = null; this.gitRun("stash drop", [{ sh: STASH_SAFE, args: [x.sha, x.ref, "drop"] }], cx); }, t, { danger: true })
          : this.iconButton(`st-drop-${x.sha}`, "x", "Drop this stash", cx => { this.discarding = `stash:${x.sha}`; cx.notify(); }, t, { size: 12 }));
    })];
  }

  gitView(t) {
    const g = this.git;
    if (!g.repo) return v_flex().size_full().child(this.sideHeader("Source control", t)).child(div().p(14).text_size(12).text_color(t.dim).child("This folder is not in a git repository."));
    const hasStaged = g.staged.length > 0, dirty = hasStaged || g.changes.length > 0 || g.conflicts.length > 0;
    const sync = (g.behind ? `${g.behind}↓ ` : "") + (g.ahead ? `${g.ahead}↑` : "");
    // With nothing to commit, the button syncs (VS Code's "Sync Changes") or publishes the branch.
    const syncOnly = !dirty && !this.amend && (g.upstream ? Boolean(g.ahead || g.behind) : this.remotes.size > 0 && Boolean(g.head));
    const label = g.busy ? `${g.busy[0].toUpperCase()}${g.busy.slice(1)}…`
      : syncOnly ? (g.upstream ? `Sync changes  ${sync}` : "Publish branch")
      : this.amend ? (hasStaged || g.changes.length ? "Commit (amend)" : "Amend message") : hasStaged ? "Commit" : "Commit all";
    const allDiscard = this.discarding === "*all";
    return v_flex().size_full().min_h(0)
      .child(this.sideHeader("Source control", t,
        this.iconButton("git-fetch", "cloud-download", "Fetch from all remotes", cx => this.fetch(cx), t, { size: 14 }),
        this.iconButton("git-pull", "arrow-down", "Pull", cx => this.pull(cx), t, { size: 14 }),
        this.iconButton("git-push", "arrow-up", g.upstream ? "Push" : "Publish branch", cx => this.push(cx), t, { size: 14 }),
        this.iconButton("git-stash", "archive", "Stash all changes (the message box names it)", cx => this.stashAll(cx), t, { size: 14 }),
        this.iconButton("git-refresh", "refresh", "Refresh", cx => this.refreshGit(cx, true), t, { size: 13 })))
      .child(h_flex().id("git-branch").mx(10).mb(6).h(26).px(8).gap(6).items_center().rounded(5).cursor_pointer().hover(s => s.bg(t.hover))
        .tooltip("Switch or create a branch")
        .on_click((_e, cx) => { if (!this.justClosedQuick()) this.openBranches(cx); })
        .child(svg(ICON("git-branch")).size(13).text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12).child(g.branch ?? "detached"))
        .child(div().text_size(11).text_color(t.dim).child(sync || (g.upstream ? "" : "no upstream")))
        .child(svg(ICON("chevron-down")).size(11).text_color(t.dim)))
      .child(div().mx(10).child(Input.new(this.commitInput).w_full().h(30).px(8).rounded(5).border_1().border_color(t.border).bg(t.background).text_size(12.5)))
      .child(h_flex().mx(10).mt(6).mb(8).gap(6)
        .child(div().id("git-commit").flex_1().h(28).rounded(5).flex().items_center().justify_center().gap(6).cursor_pointer()
          .bg(t.accent).text_color(t.accent_foreground).text_size(12.5).font_medium().hover(s => s.opacity(0.9))
          .on_click((_e, cx) => syncOnly ? this.sync(cx) : this.commit(cx))
          .when(Boolean(g.busy), el => el.child(svg(ICON("spinner")).size(12).spin(900)))
          .when(!g.busy && syncOnly, el => el.child(svg(ICON(g.upstream ? "refresh" : "cloud-upload")).size(12)))
          .child(label))
        .child(div().id("git-amend").px(8).h(28).rounded(5).flex().items_center().cursor_pointer().text_size(11.5).border_1()
          .border_color(this.amend ? t.accent : t.border).text_color(this.amend ? t.accent : t.muted).tooltip("Amend the last commit instead of making a new one")
          .on_click((_e, cx) => { this.amend = !this.amend; cx.notify(); }).child("Amend")))
      .when(Boolean(g.note), el => el.child(div().mx(10).mb(6).p(6).rounded(5).bg(t.raised).text_size(11).text_color(t.ansi1).child(g.note)))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("git-list").absolute().inset_0().overflow_y_scroll().pb(10)
          .children(this.gitSection("Merge conflicts", g.conflicts, false, t, []))
          .children(this.gitSection("Staged changes", g.staged, true, t, [this.iconButton("g-unstage-all", "minus", "Unstage all", cx => this.unstage(g.staged, cx), t, { size: 14 })]))
          .children(this.gitSection("Changes", g.changes, false, t, [
            allDiscard ? this.miniBtn("g-discard-all-y", "Discard all?", cx => this.discardAll(cx), t, { danger: true })
              : this.iconButton("g-discard-all", "undo", "Discard all changes", cx => this.discardAll(cx), t, { size: 13 }),
            this.iconButton("g-stage-all", "plus", "Stage all", cx => this.gitRun("stage", [["add", "-A"]], cx), t, { size: 14 })]))
          .when(!dirty, el => el.child(div().p(14).text_size(12).text_color(t.dim).child("No changes.")))
          .children(this.stashSection(t)))
        .child(Scrollbar.vertical("git-list").absolute().inset_0()))
      .child(this.graphSection(t));
  }

  graphSection(t) {
    const g = this.graph;
    const head = h_flex().id("gr-head").h(26).flex_none().pl(8).pr(4).gap(3).items_center().cursor_pointer().border_t(1).border_color(t.border)
      .on_click((_e, cx) => { g.open = !g.open; if (g.open && !g.rows.length) this.loadGraph(cx); this.persistSoon(); cx.notify(); })
      .child(svg(ICON(g.open ? "chevron-down" : "chevron-right")).size(11).text_color(t.dim))
      .child(div().flex_none().text_size(11).font_semibold().text_color(t.muted).child("GRAPH"))
      .when(!!g.file, el => el.child(h_flex().id("gr-file").min_w(0).h(18).pl(6).pr(2).gap(3).items_center().rounded(9).bg(t.hover).text_size(10.5)
        .child(svg(ICON("history")).size(10)).child(div().min_w(0).truncate().child(base(g.file)))
        .child(this.iconButton("gr-file-x", "x", "Show all commits again", cx => this.showGraph(cx, { file: null }), t, { size: 10 }))))
      .child(div().flex_1())
      .when(!!g.loading, el => el.child(svg(ICON("spinner")).size(11).text_color(t.dim).spin(900)))
      .when(g.open && !g.file, el => el.child(this.iconButton("gr-all", "git-branch", g.all ? "All branches (click for the current branch)" : "Current branch and its upstream (click for all branches)",
        cx => { g.all = !g.all; this.persistSoon(); this.loadGraph(cx); }, t, { size: 13, active: g.all })))
      .when(g.open, el => el
        .child(this.iconButton("gr-fetch", "cloud-download", "Fetch from all remotes", cx => this.fetch(cx), t, { size: 13 }))
        .child(this.iconButton("gr-refresh", "refresh", "Refresh", cx => this.loadGraph(cx), t, { size: 12 })));
    if (!g.open) return head;
    const items = [];
    for (const r of g.rows) {
      items.push(this.graphRow(r, t));
      if (r.sha === g.expanded) items.push(...this.graphDetails(r, t));
    }
    if (g.more) items.push(div().id("gr-more").h(24).flex_none().pl(12).flex().items_center().cursor_pointer().text_size(12).text_color(t.accent).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { g.limit += 300; this.loadGraph(cx); }).child("Load more commits"));
    if (!g.rows.length) items.push(div().p(12).text_size(12).text_color(g.error ? t.ansi1 : t.dim).child(g.error ?? (g.loading ? "Loading…" : "No commits yet.")));
    return v_flex().flex_1().min_h(0).child(head)
      .child(div().id("graph-area").flex_1().min_h(0).relative()
        .on_size_change((size, cx) => { g.size = size; })
        .on_mouse_down("right", (e, cx) => {
          if (!g.menuFor) return;
          const z = settings().zoom ?? 1, p = e.local_position ?? { x: 0, y: 0 };
          g.menu = { sha: g.menuFor, x: p.x / z, y: p.y / z }; g.menuFor = null; g.confirm = null; g.branching = false;
          cx.notify();
        })
        .on_mouse_down("left", (_e, cx) => { if (g.menu) { g.menu = null; cx.notify(); } })
        .child(v_flex().id("graph-list").absolute().inset_0().overflow_y_scroll().pb(8).track_scroll(this.graphScroll).children(items))
        .child(Scrollbar.vertical("graph-list").absolute().inset_0())
        .when(!!g.menu, el => el.child(this.graphMenu(t))));
  }

  graphRow(r, t) {
    const g = this.graph, open = g.expanded === r.sha, refs = r.refs.filter(f => f.kind !== "tag"); // branches only, no tags
    return h_flex().id(`gc-${r.sha}`).h(24).flex_none().pl(4).pr(8).gap(6).items_center().cursor_pointer()
      .when(open, el => el.bg(t.selected)).when(!open, el => el.hover(s => s.bg(t.hover)))
      .tooltip(`${r.subject}\n${r.author} · ${ago(r.time)} · ${r.sha.slice(0, 7)}`)
      .on_click((_e, cx) => { g.menu = null; this.toggleCommit(r.sha, cx); })
      .on_mouse_down("right", () => { g.menuFor = r.sha; })
      .when(g.menu?.sha === r.sha, el => el.bg(t.hover))
      .child(div().w(g.width).h_full().flex_none().overflow_hidden().child(image(r.img.rel).w(r.img.w).h(24)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).when(r.sha === this.head, el => el.font_semibold()).child(r.subject))
      .when(refs.length > 0, el => el.child(this.refPill(refs[0], t, 96)))
      .when(refs.length > 1, el => el.child(div().flex_none().text_size(10).text_color(t.dim).tooltip(refs.slice(1).map(f => f.name).join(", ")).child(`+${refs.length - 1}`)));
  }

  // An expanded commit: its files (click: that file's diff).
  // The lanes keep running down the left so the chain stays unbroken.
  graphDetails(r, t) {
    const g = this.graph, c = g.details;
    const line = (id, h, ...kids) => h_flex().id(id).h(h).flex_none().pl(4).pr(8).gap(6).items_center().bg(t.selected)
      .child(div().w(g.width).h_full().flex_none().overflow_hidden().child(image(r.cont.rel).w(r.cont.w).h(h)))
      .children(kids);
    if (!c) return [line("gd-load", 22, div().text_size(11).text_color(g.detailsError ? t.ansi1 : t.dim).child(g.detailsError ?? "Loading…"))];
    const rows = [];
    c.files.slice(0, 150).forEach((f, i) => rows.push(line(`gdf-${i}`, 22,
      h_flex().id(`gdf-in-${i}`).flex_1().min_w(0).h_full().pl(4).gap(5).items_center().cursor_pointer().rounded(4).hover(s => s.bg(t.hover))
        .tooltip(`${f.old ? `${f.old} → ` : ""}${f.rel}`)
        .on_click((_e, cx) => this.openRev(this.git.repo, c.sha, f.rel, f.old, cx))
        .child(fileIconEl(f.rel, 12, t))
        .child(div().flex_none().max_w(150).truncate().text_size(12).text_color(f.code === "D" ? t.dim : t.foreground).when(f.code === "D", el => el.line_through()).child(base(f.rel)))
        .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(dirOf(f.rel)))
        .child(div().w(12).flex_none().text_size(10.5).text_color(this.markColor(f.code, t)).child(f.code)))));
    if (c.files.length > 150) rows.push(line("gdf-more", 22, div().text_size(11).text_color(t.dim).child(`${c.files.length - 150} more files (right-click: Open changes)`)));
    if (!c.files.length) rows.push(line("gdf-none", 22, div().text_size(11).text_color(t.dim).child("No file changes")));
    return rows;
  }

  docName(d) {
    if (d.kind === "rev") return `${base(d.rel)} (${d.sha.slice(0, 7)})`;
    if (d.kind === "commit") return d.stash ? `Stash: ${d.title ?? ""}` : `${d.sha.slice(0, 7)} ${d.title ?? ""}`.trim();
    return base(d.abs) + (d.kind === "diff" ? (d.staged ? " (Index)" : " (Working Tree)") : "");
  }

  tabBar(t) {
    return h_flex().id("doc-tabs").h(34).flex_none().bg(t.chrome).border_b(1).border_color(t.border).overflow_x_scroll()
      .children(this.docs.map(d => {
        const on = d.id === this.active, icon = d.kind === "diff" || d.kind === "rev" ? "git-compare" : d.kind === "commit" ? (d.stash ? "archive" : "git-commit") : d.image ? "image" : "file";
        return h_flex().id(`tab-${d.id}`).h_full().flex_none().pl(12).pr(6).gap(6).items_center().cursor_pointer().border_r(1).border_color(t.border)
          .when(on, el => el.bg(t.background).border_t_2().border_color(t.accent))
          .hover(s => s.bg(on ? t.background : t.hover))
          .on_click((_e, cx) => { this.activate(d.id, cx); this.closing = null; this.focusEditor(); cx.notify(); })
          .on_mouse_down("middle", (_e, cx) => this.closeDoc(d.id, cx))
          .child(d.kind === "file" ? fileIconEl(d.abs, 13, t) : svg(ICON(icon)).size(13).text_color(t.blocked))
          .child(div().max_w(240).truncate().text_size(12.5).text_color(on ? t.foreground : t.muted).when(d.kind !== "file", el => el.italic()).child(this.docName(d)))
          .child(div().id(`tab-x-${d.id}`).w(18).h(18).rounded(4).flex().items_center().justify_center().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.closeDoc(d.id, cx); cx.stop_propagation(); })
            .child(d.dirty ? div().w(8).h(8).rounded(4).bg(t.foreground) : svg(ICON("x")).size(12)));
      }));
  }

  // VS Code's breadcrumbs: where the file is, then the file's own actions.
  crumbs(d, t) {
    const inside = d.abs.startsWith(this.root + "/");
    const parts = inside ? [base(this.root), ...this.rel(d.abs).split("/")] : d.abs.split("/").filter(Boolean);
    const repo = this.git.repo, inRepo = !!repo && d.abs.startsWith(repo + "/"), mark = this.marks[d.abs];
    const btn = (id, icon, label, tip, fn, active = false) => div().id(id).px(7).h(20).flex_none().rounded(4).flex().items_center().gap(4).cursor_pointer().tooltip(tip)
      .when(active, el => el.bg(t.hover).text_color(t.foreground)).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => fn(cx)).child(svg(ICON(icon)).size(12)).when(!!label, el => el.child(label));
    const n = d.changes?.length ?? 0;
    return h_flex().h(26).flex_none().px(12).gap(4).items_center().text_size(12).text_color(t.muted).border_b(1).border_color(t.border)
      .child(h_flex().flex_1().min_w(0).gap(4).items_center().overflow_hidden()
        .children(parts.flatMap((p, i) => [...(i ? [div().text_color(t.dim).child("›")] : []), div().flex_none().when(i === parts.length - 1, el => el.text_color(t.foreground)).child(p)])))
      .when(n > 0 && !!d.state, el => el
        .child(div().flex_none().text_color(t.dim).child(`${n} change${n > 1 ? "s" : ""}`))
        .child(btn("crumb-prev", "chevron-up", "", "Previous change", cx => this.jumpChange(d, -1, cx)))
        .child(btn("crumb-next", "chevron-down", "", "Next change", cx => this.jumpChange(d, 1, cx))))
      .when(inRepo && !!mark && mark !== "U", el => el.child(btn("crumb-diff", "git-compare", "Changes", "Open the working tree diff", cx => this.addDiff(d.abs, d.abs.slice(repo.length + 1), false, false, cx))))
      .when(inRepo && mark !== "U", el => el.child(btn("crumb-history", "history", "History", "This file's commits, in the Source Control graph", cx => this.fileHistory(d, cx))))
      .when(!!d.canPreview, el => el.child(btn("crumb-preview", "eye", "Preview", "Toggle preview (⌘⇧V)", cx => this.command("preview", cx), d.preview)))
      .when(!!d.readonly, el => el.child(div().text_color(t.blocked).child("read-only")));
  }

  banner(text, t, buttons) {
    return h_flex().h(32).flex_none().px(12).gap(8).items_center().bg(t.raised).border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(12).child(text))
      .children(buttons.map(([label, fn], i) => div().id(`banner-${i}`).px(10).h(22).rounded(4).flex().items_center().cursor_pointer().text_size(12)
        .bg(i === 0 ? t.accent : t.hover).text_color(i === 0 ? t.accent_foreground : t.foreground).on_click((_e, cx) => fn(cx)).child(label)));
  }

  // Selects the next/previous hunk and scrolls it to the top.
  jumpHunk(d, starts, rows, dir, cx) {
    if (!starts.length) return;
    const at = starts.findIndex(i => rows[i].hunk === d.selHunk);
    const i = at < 0 ? (dir > 0 ? 0 : starts.length - 1) : (at + dir + starts.length) % starts.length;
    d.selHunk = rows[starts[i]].hunk; d.selLine = null; d.confirmHunk = null;
    d.scroll?.scroll_to_item(starts[i], "top");
    cx.notify();
  }

  // Actions on the selected hunk, in the diff's header (rows of a virtual list can't hold buttons).
  hunkButtons(d, t) {
    const k = d.selHunk;
    if (k == null || this.git.busy) return [];
    if (d.staged) return [this.miniBtn("hk-u", "Unstage hunk", cx => this.applyHunk(d, k, "unstage", cx), t)];
    return [
      d.confirmHunk === k
        ? this.miniBtn("hk-dy", "Discard hunk? Click again", cx => { d.confirmHunk = null; this.applyHunk(d, k, "discard", cx); }, t, { danger: true })
        : this.miniBtn("hk-d", "Discard hunk", cx => { d.confirmHunk = k; cx.notify(); }, t, { tip: "Throw away this hunk's changes" }),
      this.miniBtn("hk-s", "Stage hunk", cx => this.applyHunk(d, k, "stage", cx), t),
    ];
  }

  diffView(d, t) {
    const s = settings(), size = this.fontSize(), h = Math.ceil(size * 1.6);
    const split = this.diffSplit;
    if (split && !d.split) d.split = splitRows(d.rows);
    const rows = split ? d.split : d.rows;
    const starts = []; rows.forEach((r, i) => { if (r.kind === "@") starts.push(i); });
    const hunkable = d.kind === "diff" && !d.fresh && !!d.raw;
    const opens = d.kind === "diff" || d.kind === "rev";
    if (d.selHunk != null && d.selHunk > starts.length - 1) d.selHunk = null;
    const title = d.kind === "commit" ? (d.stash ? `Stash · ${d.title ?? ""}` : `Commit ${d.sha.slice(0, 10)} · ${d.title ?? ""}`)
      : d.kind === "rev" ? `${d.rel} · as changed in ${d.sha.slice(0, 7)}`
      : `${d.rel} · ${d.staged ? "Staged (HEAD ↔ Index)" : d.fresh ? "Untracked" : "Working tree (Index ↔ File)"}`;
    const head = h_flex().h(32).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border).text_size(12)
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(title))
      .when(hunkable, el => el.children(this.hunkButtons(d, t)))
      .when(starts.length > 0, el => el
        .child(div().flex_none().text_color(t.dim).child(d.selHunk != null ? `Hunk ${d.selHunk + 1} of ${starts.length}` : `${starts.length} hunk${starts.length > 1 ? "s" : ""}`))
        .child(this.iconButton("diff-prev", "chevron-up", "Previous change", cx => this.jumpHunk(d, starts, rows, -1, cx), t, { size: 14 }))
        .child(this.iconButton("diff-next", "chevron-down", "Next change", cx => this.jumpHunk(d, starts, rows, 1, cx), t, { size: 14 })))
      .child(this.iconButton("diff-split", split ? "rows" : "columns", split ? "Show inline" : "Show side by side", cx => { this.diffSplit = !this.diffSplit; cx.notify(); }, t, { size: 14, active: split }))
      .when(opens, el => el.child(this.miniBtn("diff-open", d.selLine ? `Open at line ${d.selLine}` : "Open file", cx => this.addFile(d.abs, cx, d.selLine ? { line: d.selLine } : {}), t)))
      .when(d.kind === "diff", el => el.child(this.miniBtn("diff-stage", d.staged ? "Unstage file" : "Stage file", cx => d.staged ? this.unstage([d], cx) : this.stage([d], cx), t, { primary: true })));
    // Rows are plain: no handlers inside a virtual list's renderer. The list's one click handler
    // selects the clicked line's hunk (and line, for Open at line).
    const sel = r => hunkable && r.hunk === d.selHunk && d.selHunk != null;
    const num = n => div().w(44).flex_none().text_right().pr(8).text_color(t.dim).child(n === undefined ? "" : String(n));
    const sign = (kind, shown) => div().w(16).flex_none().text_color(kind === "+" ? t.ansi2 : t.ansi1).child(shown ? kind : "");
    const other = r => r.kind === "@"
      ? h_flex().w_full().h(h).pl(12).pr(6).items_center().bg(sel(r) ? t.selected : t.raised).when(sel(r), el => el.border_l_2().border_color(t.accent))
        .child(div().flex_1().min_w(0).truncate().text_color(sel(r) ? t.foreground : t.dim).child(r.text))
      : div().w_full().h(h).px(12).flex().items_center().text_color(r.kind === "h" ? t.ansi4 : t.muted).truncate().whitespace_nowrap().child(r.text);
    const unified = r => r.kind === "@" || r.kind === "h" || r.kind === "" ? other(r)
      : h_flex().w_full().h(h).items_center()
        .when(r.kind === "+", el => el.bg(t.ansi2 + "22")).when(r.kind === "-", el => el.bg(t.ansi1 + "22"))
        .when(sel(r), el => el.border_l_2().border_color(t.accent))
        .child(num(r.old)).child(num(r.num)).child(sign(r.kind, r.kind !== " "))
        .child(div().flex_1().min_w(0).truncate().whitespace_nowrap().child(r.text));
    const half = (x, side) => {
      const changed = !!x && x.kind === (side === "l" ? "-" : "+");
      return h_flex().flex_1().min_w(0).h_full().items_center()
        .when(!x, el => el.bg(t.raised)).when(changed, el => el.bg((side === "l" ? t.ansi1 : t.ansi2) + "22"))
        .child(num(side === "l" ? x?.old : x?.num)).child(sign(side === "l" ? "-" : "+", changed))
        .child(div().flex_1().min_w(0).truncate().whitespace_nowrap().child(x ? x.text : ""));
    };
    const paired = r => r.kind !== "pair" ? other(r)
      : h_flex().w_full().h(h).items_center().when(sel(r), el => el.border_l_2().border_color(t.accent))
        .child(half(r.l, "l")).child(div().w(1).h_full().flex_none().bg(t.border)).child(half(r.r, "r"));
    const listId = `diff-rows-${d.id}-${split ? "s" : "u"}`;
    return v_flex().flex_1().min_h(0)
      .child(head)
      .child(d.error ? div().p(14).text_color(t.dim).child(d.error)
        : div().flex_1().min_h(0).relative().font_family(s.font_family ?? "JetBrains Mono").text_size(size)
          .child(v_virtual_list(listId, rows.length, h, i => String(i), range => rows.slice(range.start, range.end).map(split ? paired : unified))
            .on_item_click((key, cx) => {
              const r = rows[Number(key)];
              if (!r) return;
              d.selHunk = r.hunk >= 0 ? r.hunk : null; d.confirmHunk = null;
              d.selLine = r.kind === "pair" ? (r.r?.num ?? null) : (r.num ?? null);
              d.sel = r.kind === "pair" ? (r.r ? { side: "r", x: r.r } : { side: "l", x: r.l }) : { side: r.kind === "-" ? "l" : "r", x: r };
              this.ensureDiffBlame(d, cx);
              cx.notify();
            })
            .when(!!d.scroll, el => el.track_scroll(d.scroll)).size_full())
          .child(Scrollbar.vertical(listId).absolute().inset_0())
          .when(!!this.ctrl, el => el.child(this.zoomLayer("zoom-diff", (n, cx) => this.zoomText(n, cx)))));
  }

  refPill(f, t, max = 0) {
    const c = f.kind === "head" ? t.accent : f.kind === "tag" ? t.ansi3 : f.kind === "remote" ? t.ansi4 : t.ansi2;
    return h_flex().flex_none().h(18).px(6).gap(3).items_center().rounded(9).border_1().border_color(c).text_size(10.5)
      .when(f.kind === "head", el => el.bg(c).text_color(t.accent_foreground)).when(f.kind !== "head", el => el.text_color(c))
      .child(svg(ICON(f.kind === "tag" ? "tag" : f.kind === "remote" ? "cloud" : "git-branch")).size(10))
      .child(div().min_w(0).truncate().when(max > 0, el => el.max_w(max)).child(f.name));
  }

  imageView(d, t) {
    const z = d.imgZoom, sized = !!d.dims && z != null;
    const pic = !d.dims ? image(d.image).size_full()
      : sized ? image(d.image).w(Math.round(d.dims.w * z)).h(Math.round(d.dims.h * z)).flex_none()
      : image(d.image).w(d.dims.w).h(d.dims.h).max_w_full().max_h_full();
    return v_flex().flex_1().min_h(0)
      .child(this.crumbs(d, t))
      // Ctrl+scroll or a pinch zooms; zoomed in, the image scrolls in both directions.
      .child(div().flex_1().min_h(0).relative()
        .on_pinch((e, cx) => this.zoomImage(d, 1 + e.delta, cx))
        .child(div().id(`img-${d.id}`).absolute().inset_0().bg(t.canvas ?? t.background).when(sized, el => el.overflow_scroll())
          .on_size_change((size) => { d.area = size; })
          .child(div().p(16).flex().items_center().justify_center().when(sized, el => el.min_w_full().min_h_full()).when(!sized, el => el.size_full()).child(pic)))
        .when(!!this.ctrl, el => el.child(this.zoomLayer("zoom-img", (n, cx) => this.zoomImage(d, Math.pow(1.1, n), cx)))))
      .child(h_flex().h(28).flex_none().px(12).gap(10).items_center().border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
        .child(div().flex_1().child(`${extOf(d.abs).toUpperCase()} image${d.dims ? ` · ${d.dims.w} × ${d.dims.h}` : ""} · ${bytes(d.size ?? 0)}`))
        .when(!!d.dims, el => el
          .child(div().text_color(t.dim).child(sized ? `${Math.round(z * 100)}%` : "Fit · Ctrl+scroll to zoom"))
          .when(sized, el => el.child(div().id("img-fit").px(8).h(20).rounded(4).flex().items_center().cursor_pointer().bg(t.hover)
            .on_click((_e, cx) => { d.imgZoom = null; cx.notify(); }).child("Fit")))
          .child(div().id("img-100").px(8).h(20).rounded(4).flex().items_center().cursor_pointer().bg(t.hover)
            .on_click((_e, cx) => { d.imgZoom = 1; cx.notify(); }).child("100%")))
        .child(div().id("img-open").px(8).h(20).rounded(4).flex().items_center().cursor_pointer().bg(t.hover).on_click((_e, cx) => this.openExternally(d, cx))
          .child(this.on ? "Download" : "Open in default app")));
  }

  binaryView(d, t) {
    return v_flex().flex_1().min_h(0).child(this.crumbs(d, t))
      .child(v_flex().flex_1().items_center().justify_center().gap(10).text_color(t.muted)
        .child(div().text_size(13).child(`${base(d.abs)} is a binary file (${bytes(d.size ?? 0)}) and can't be shown as text.`))
        .child(div().id("bin-open").px(12).h(28).rounded(6).flex().items_center().cursor_pointer().bg(t.accent).text_color(t.accent_foreground)
          .on_click((_e, cx) => this.openExternally(d, cx)).child(this.on ? "Download to ~/Downloads" : "Open in default app")));
  }

  previewPane(d, t) {
    const body = extOf(d.abs) === "svg"
      ? div().size_full().p(16).flex().items_center().justify_center().child(d.previewImage ? image(d.previewImage).size_full() : div().text_color(t.dim).child("Rendering…"))
      : TextView.markdown(`md-${d.id}`, d.previewText ?? "").selectable(true).scrollable(true).size_full().text_size(Math.max(9, 14 + this.zoom))
        .on_link_click((url, cx) => {
          if (/^https?:/.test(url)) exec("open", [url]);
          else this.addFile(url.startsWith("/") ? url : join(dirOf(d.abs), url.replace(/^\.\//, "").replace(/#.*$/, "")), cx);
        });
    // Full width in place of the editor; Ctrl+scroll zooms the text like the editor's.
    return div().flex_1().min_w(0).h_full().min_h(0).relative().bg(t.background)
      .child(extOf(d.abs) === "svg" ? body : div().size_full().min_h(0).px(28).py(18).child(body))
      .when(!!this.ctrl, el => el.child(this.zoomLayer("zoom-md", (n, cx) => this.zoomText(n, cx))));
  }

  editorArea(t) {
    const d = this.doc(), s = settings();
    if (!d) return v_flex().flex_1().items_center().justify_center().gap(10).text_color(t.dim)
      .child(div().text_size(15).text_color(t.muted).child(base(this.root) || this.root))
      .child(div().text_size(12).child("Go to file  ⌘P   (paths too: /tmp/a.png)"))
      .child(div().text_size(12).child("Search in files  ⌘⇧F"))
      .child(div().text_size(12).child("Source control  ⌘⇧G"))
      .child(div().text_size(12).child("Save  ⌘S   ·   Close file  ⌘W"));
    if (d.kind !== "file") return this.diffView(d, t);
    if (d.image) return this.imageView(d, t);
    if (d.binary) return this.binaryView(d, t);
    const editor = d.state
      ? v_flex().flex_1().min_w(0).h_full().min_h(0)
        .on_key_up((_e, cx) => this.cursorMoved(d, cx))
        .on_mouse_up("left", (_e, cx) => this.cursorMoved(d, cx))
        .relative()
        .on_pinch((e, cx) => { this.wheel += e.delta * 200; const n = Math.trunc(this.wheel / 40); this.wheel -= n * 40; this.zoomText(n, cx); })
        .child(Editor.new(d.state).font_family(s.font_family).text_size(this.fontSize()).flex_1().min_h(0))
        .when(!!this.ctrl, el => el.child(this.zoomLayer("zoom-editor", (n, cx) => this.zoomText(n, cx))))
      : div().flex_1().p(14).text_color(t.dim).child(d.error || "Loading…");
    return v_flex().flex_1().min_h(0)
      .child(this.crumbs(d, t))
      .when(this.closing === d.id, el => el.child(this.banner(`${base(d.abs)} has unsaved changes.`, t, [
        ["Save", cx => { this.save(cx); this.closing = null; cx.notify(); }],
        ["Don't save", cx => this.closeDoc(d.id, cx, true)],
        ["Cancel", cx => { this.closing = null; cx.notify(); }]])))
      .when(!!d.conflict, el => el.child(this.banner(`${base(d.abs)} changed on disk.`, t, [
        ["Reload from disk", cx => this.reloadFromDisk(d, cx)],
        ["Keep mine & overwrite", cx => this.save(cx, true)]])))
      .child(h_flex().flex_1().min_h(0).relative()
        .child(d.preview && d.state ? this.previewPane(d, t) : editor)
        .when(this.find.open && !!d.state && !d.preview, el => el.child(this.findBox(t))));
  }

  statusBar(t) {
    const d = this.doc(), g = this.git, blame = d?.kind === "file" ? this.blameFor(d) : d?.rows ? this.diffBlame(d) : null;
    const right = d?.kind === "file" && d.state ? [d.cursor ? `Ln ${d.cursor.line}, Col ${d.cursor.col}` : "", d.saving ? "Saving…" : d.dirty ? "Modified" : "Saved", langOf(d.abs)] : [];
    const item = id => h_flex().id(id).flex_none().gap(4).items_center().cursor_pointer().hover(s => s.text_color(t.foreground));
    return h_flex().h(24).flex_none().px(10).gap(14).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
      .when(Boolean(g.repo), el => el
        .child(item("sb-branch").tooltip("Switch branch").on_click((_e, cx) => { if (!this.justClosedQuick()) this.openBranches(cx); })
          .child(svg(ICON("git-branch")).size(12)).child(g.branch ?? "detached"))
        .child(item("sb-sync").tooltip(g.upstream ? "Sync changes: pull, then push" : "Publish branch").on_click((_e, cx) => this.sync(cx))
          .child(svg(ICON(g.busy ? "spinner" : g.upstream ? "refresh" : "cloud-upload")).size(12).when(Boolean(g.busy), el => el.spin(900)))
          .when(Boolean(g.ahead || g.behind), el => el.child(`${g.behind ? `${g.behind}↓ ` : ""}${g.ahead ? `${g.ahead}↑` : ""}`.trim()))))
      .child(div().flex_1().min_w(0).truncate().child(this.note ?? (d ? (d.kind === "file" ? this.rel(d.abs) : "") : "")))
      .when(Boolean(blame), el => el.child(h_flex().id("sb-blame").max_w(520).min_w(0).gap(5).items_center().text_color(t.foreground)
        .when(!!blame?.sha, el => el.cursor_pointer().hover(s => s.text_color(t.accent)).tooltip("Show this commit")
          .on_click((_e, cx) => this.revealCommit(blame.sha, blame.summary, cx, blame.cwd)))
        .child(svg(ICON("git-commit")).size(12).flex_none()).child(div().min_w(0).truncate().child(blame?.text ?? ""))))
      .children(right.filter(Boolean).map(x => div().flex_none().child(x)));
  }

  quickOpen(t) {
    const q = this.quick, branch = q.mode === "branch", wt = q.mode === "wt";
    const empty = wt ? (this.wt.loaded ? "No matching worktrees" : "Loading worktrees…") : branch ? (this.branchList?.length ? "No matching branches" : "Loading branches…") : this.files ? "No matching files" : "Listing files…";
    return div().absolute().top(38).left(0).right(0).flex().justify_center()
      .child(v_flex().id("quick").w(640).max_h(460).rounded_b(8).border_1().border_color(t.border).bg(t.popover ?? t.background).shadow_lg().overflow_hidden()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_mouse_down_out((_e, cx) => { this.quick = null; this.quickClosedAt = Date.now(); cx.notify(); })
        .child(div().p(6).child(Input.new(wt ? this.wtInput : branch ? this.branchInput : this.quickInput).w_full().h(30).px(8).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(13)))
        .child(v_flex().id("quick-list").overflow_y_scroll().max_h(400).pb(4).children(q.results.map((r, i) => {
          const label = r.line ? `Go to line ${r.line.line}${r.line.col > 1 ? `, column ${r.line.col}` : ""}` : r.label;
          const typed = !r.icon && !r.dir && !r.line;
          const icon = r.icon ?? (r.dir ? "folder" : r.line ? "arrow-right" : "file");
          return h_flex().id(`q-${i}`).h(26).flex_none().px(10).gap(8).items_center().cursor_pointer()
            .when(i === q.index, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
            .on_click((_e, cx) => this.pickQuick(i, cx))
            .child(typed ? fileIconEl(r.abs ?? r.label ?? "", 13, t, !!r.ignored)
              : svg(ICON(icon)).size(13).flex_none().text_color(r.dir ? t.ansi4 : r.current ? t.accent : r.ignored ? t.dim : t.muted))
            .child(div().flex_none().max_w(300).truncate().text_size(13).text_color(r.ignored ? t.muted : t.foreground).when(!!r.current, el => el.font_semibold()).child(label))
            .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(r.hint ?? ""));
        }))
          .when(!q.results.length, el => el.child(div().p(10).text_size(12).text_color(t.dim).child(empty))))
        .child(div().px(10).py(5).border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
          .child(wt ? "↑↓ choose · Enter open it in this tab · Esc close" : branch ? "↑↓ choose · Enter switch · type a new name to create it · Esc close" : "↑↓ choose · Enter open · Tab complete a path · gitignored files included · Esc close")));
  }

  onKey(e, cx) {
    const k = e.keystroke;
    if (this.quick) {
      if (k === "escape") { this.quick = null; this.focusEditor(); }
      else if (k === "down" || k === "ctrl-n") this.quick.index = Math.min(this.quick.index + 1, this.quick.results.length - 1);
      else if (k === "up" || k === "ctrl-p") this.quick.index = Math.max(this.quick.index - 1, 0);
      else if (k === "tab" && !this.quick.mode) this.completeQuick(cx);
      else return;
      cx.stop_propagation(); cx.notify(); return;
    }
    const d = this.doc();
    // After the arrows / F3 the editor holds the keyboard, so the find box's own Escape handler
    // no longer sees the key; close it from here in that state.
    if (k === "escape" && this.find.open) {
      this.closeFind(); cx.stop_propagation(); cx.notify(); return;
    }
    if (k === "escape" && (this.creating || this.closing || this.discarding || this.graph.menu || d?.confirmHunk != null)) {
      this.creating = false; this.closing = null; this.discarding = null; this.graph.menu = null; this.graph.confirm = null; this.graph.branching = false;
      if (d) d.confirmHunk = null;
      cx.stop_propagation(); cx.notify();
    }
  }

  render(cx) {
    const t = theme();
    const side = this.view === "search" ? this.searchView(t) : this.view === "git" ? this.gitView(t) : this.view === "wt" && this.wt.list.length ? this.worktreeView(t) : this.explorer(t);
    return v_flex().id("code").size_full().min_h(0).relative().overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13)
      .track_focus(this.handle).on_key_down((e, cx) => this.onKey(e, cx))
      .on_modifiers_changed((e, cx) => this.setCtrl(!!e.modifiers?.control, cx))
      .on_mouse_move((e, cx) => this.setCtrl(!!e.modifiers?.control, cx))
      .child(this.topBar(t))
      .child(h_flex().flex_1().min_h(0)
        .child(this.activityBar(t))
        .when(!this.sideHidden, el => el.child(v_flex().w(290).flex_none().h_full().min_h(0).bg(t.chrome).border_r(1).border_color(t.border).child(side)))
        .child(v_flex().flex_1().min_w(0).h_full().min_h(0)
          .when(this.docs.length > 0, el => el.child(this.tabBar(t)))
          .child(this.editorArea(t))
          .child(this.statusBar(t))))
      .when(Boolean(this.quick), el => el.child(this.quickOpen(t)));
  }
}
