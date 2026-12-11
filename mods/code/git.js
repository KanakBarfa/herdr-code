// Git helpers for the Code tab: shell scripts and parsers, with no UI.

// Reads write nothing under .git, so polling doesn't trigger itself.
export const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "color.ui=false"];

// Folders too big to list file by file, even when gitignored: they show as one entry.
export const HEAVY = ["node_modules", ".venv", "venv", "__pycache__", ".mypy_cache", ".pytest_cache", ".tox", ".next", ".nuxt", ".cache", ".gradle", ".terraform", "target", ".git"];
export const HEAVY_RE = `(^|/)(${HEAVY.map(h => h.replace(/\./g, "\\.")).join("|")})/`;

// Every file for Go to file: tracked and untracked first, then (after a \x01 line) the gitignored
// ones, with heavy ignored folders as single "dir/" entries. Outside a repo: find, minus heavy folders.
export const LIST_FILES = `if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git --no-optional-locks ls-files -co --exclude-standard | head -100000
  printf '\\001\\n'
  ign=$(git --no-optional-locks ls-files -oi --exclude-standard --directory | head -5000)
  printf '%s\\n' "$ign" | grep -E "$1"'$'
  printf '%s\\n' "$ign" | grep -vE "$1" | grep -v '/$'
  dirs=$(printf '%s\\n' "$ign" | grep -vE "$1" | grep '/$')
  if [ -n "$dirs" ]; then printf '%s\\n' "$dirs" | tr '\\n' '\\0' | xargs -0 git --no-optional-locks ls-files -oi --exclude-standard -- | grep -vE "$1" | head -30000; fi
else
  find . -name .git -prune -o -type f -print | sed 's|^\\./||' | grep -vE "$1" | head -100000
fi`;

// Applies a patch given as $1 (git apply reads it from stdin), with the remaining args as flags.
export const APPLY = 'p=$1; shift; printf "%s" "$p" | git apply "$@" -';

// Unified diff lines -> rows. Each row knows its hunk, so a hunk can be staged on its own.
export function diffRows(lines, cap, untab) {
  let old = 0, next = 0, hunk = -1, file, oldFile, inHunk = false;
  return lines.map(line => {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (m) { old = +m[1]; next = +m[2]; hunk++; inHunk = true; return { kind: "@", text: cap(line), hunk }; }
    // A hunk's lines all start with " ", "+", "-" or "\\"; anything else ends it. Outside hunks
    // (headers, a commit's message and stat) a "--- " or "+++ " is a header, never a numbered line.
    if (inHunk && !/^[ +\-\\]/.test(line)) inHunk = false;
    if (!inHunk) {
      const f = /^diff --git a\/(.*) b\/(.*)$/.exec(line);
      if (f) { oldFile = f[1]; file = f[2]; }
      if (/^(diff --git|commit |Author:|Date:|Merge:|---|\+\+\+|index |new file|deleted file|similarity|rename |old mode|new mode|Binary)/.test(line)) return { kind: "h", text: cap(line), hunk };
      return { kind: "", text: untab(cap(line)) || " ", hunk };
    }
    const kind = line[0], text = untab(cap(line.slice(1))) || " ";
    if (kind === "-") return { kind, old: old++, text, hunk, file, oldFile };
    if (kind === "+") return { kind, num: next++, text, hunk, file, oldFile };
    if (kind === " ") return { kind, old: old++, num: next++, text, hunk, file, oldFile };
    return { kind: "", text: untab(cap(line)) || " ", hunk };
  });
}

// `git blame --porcelain` -> the commit of each line (1-based), and each commit's author, time and summary.
export function parseBlame(out) {
  const lines = [], info = {};
  let sha = null, final = 0;
  for (const l of out.split("\n")) {
    if (l.startsWith("\t")) { lines[final] = sha; continue; }
    const m = /^([0-9a-f]{40}) \d+ (\d+)/.exec(l);
    if (m) { sha = m[1]; final = Number(m[2]); if (!info[sha]) info[sha] = {}; continue; }
    const sp = l.indexOf(" ");
    if (sha && sp > 0) { const k = l.slice(0, sp); if (k === "author" || k === "author-time" || k === "summary") info[sha][k] = l.slice(sp + 1); }
  }
  return { lines, info };
}

// Side by side: removed and added runs are paired line by line; context shows on both sides.
export function splitRows(rows) {
  const out = [];
  for (let i = 0; i < rows.length;) {
    const r = rows[i];
    if (r.kind === "-" || r.kind === "+") {
      const del = [], add = [];
      while (i < rows.length && rows[i].kind === "-") del.push(rows[i++]);
      while (i < rows.length && rows[i].kind === "+") add.push(rows[i++]);
      for (let j = 0; j < Math.max(del.length, add.length); j++) out.push({ kind: "pair", l: del[j], r: add[j], hunk: r.hunk });
      continue;
    }
    out.push(r.kind === " " ? { kind: "pair", l: r, r, hunk: r.hunk } : r);
    i++;
  }
  return out;
}

// The patch for one hunk: the file header and that hunk's lines, uncut.
export function hunkPatch(header, raw, hunk) {
  let start = -1, end = raw.length, k = -1;
  for (let i = 0; i < raw.length; i++) {
    if (!raw[i].startsWith("@@")) continue;
    k++;
    if (k === hunk) start = i;
    else if (k === hunk + 1) { end = i; break; }
  }
  return start < 0 ? null : [...header, ...raw.slice(start, end)].join("\n") + "\n";
}

// `%D`: "HEAD -> main, origin/main, tag: v1" -> typed refs.
export function parseRefs(s, remotes) {
  if (!s) return [];
  return s.split(", ").filter(Boolean).flatMap(r => {
    if (r.startsWith("HEAD -> ")) return [{ kind: "head", name: r.slice(8) }];
    if (r === "HEAD") return [{ kind: "head", name: "HEAD" }];
    if (r.startsWith("tag: ")) return [{ kind: "tag", name: r.slice(5) }];
    if (r.endsWith("/HEAD")) return [];
    return [{ kind: remotes.has(r.split("/")[0]) ? "remote" : "branch", name: r }];
  });
}

export const DETAILS_FORMAT = "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ct%x1f%D%x1f%B%x1e";

// `git show --name-status` with DETAILS_FORMAT -> the commit and the files it changed.
export function parseDetails(out, remotes) {
  const cut = out.indexOf("\x1e");
  const [sha, parents, author, email, time, committer, ctime, refs, body] = out.slice(0, cut).split("\x1f");
  const files = out.slice(cut + 1).split("\n").filter(l => /^[A-Z]\d*\t/.test(l)).map(l => {
    const parts = l.split("\t");
    return { code: parts[0][0], rel: parts[parts.length - 1], old: parts.length > 2 ? parts[1] : null };
  });
  const message = (body ?? "").trim();
  return { sha, parents: parents ? parents.split(" ") : [], author, email, time: Number(time), committer, ctime: Number(ctime), refs: parseRefs(refs, remotes), subject: message.split("\n")[0], body: message.split("\n").slice(1).join("\n").trim(), files };
}

// `git diff -U0` -> where each change starts in the new file, and what kind it is.
export function parseChanges(out) {
  const changes = [];
  for (const line of out.split("\n")) {
    const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m) continue;
    const removed = m[1] === undefined ? 1 : Number(m[1]), added = m[3] === undefined ? 1 : Number(m[3]);
    changes.push({ line: Math.max(1, Number(m[2]) + (added ? 0 : 1)), kind: !removed ? "added" : !added ? "deleted" : "modified", count: added });
  }
  return changes;
}

export const LOG_FORMAT = "--format=%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s";

// `git log` with LOG_FORMAT -> commits, newest first.
export function parseLog(out, remotes) {
  return out.split("\n").filter(Boolean).map(line => {
    const [sha, parents, author, time, refs, subject] = line.split("\x1f");
    return { sha, parents: parents ? parents.split(" ") : [], author, time: Number(time), refs: parseRefs(refs, remotes), subject: subject ?? "" };
  });
}

// Lanes for the Source Control graph, like VS Code's: each lane waits for one commit. A commit
// takes the lane that waited for it (others waiting for it curve in), hands that lane to its
// first parent, and opens or joins a lane for each other parent (curving out). Lanes keep their
// places, so lines only bend at merges and forks.
export function layoutGraph(commits) {
  let lanes = [];
  return commits.map(c => {
    const before = lanes.slice();
    let idx = before.indexOf(c.sha);
    const joins = [];
    before.forEach((s, i) => { if (s === c.sha && i !== idx) joins.push(i); });
    if (idx < 0) { idx = before.indexOf(null); if (idx < 0) idx = before.length; }
    const after = before.slice();
    for (const j of joins) after[j] = null;
    after[idx] = c.parents[0] ?? null;
    const forks = [];
    for (const p of c.parents.slice(1)) {
      let j = after.indexOf(p);
      if (j < 0) { j = after.indexOf(null); if (j < 0) j = after.length; after[j] = p; }
      forks.push(j);
    }
    while (after.length && after[after.length - 1] === null) after.pop();
    lanes = after;
    return { idx, before, after, joins, forks, top: before[idx] === c.sha, bottom: c.parents.length > 0, merge: c.parents.length > 1 };
  });
}

// One row of the graph as an SVG: straight lanes passing by, curves in (joins) and out (forks),
// and the commit's dot (a ring for merges). `cont` draws only the lanes going on below, for the
// rows of an expanded commit, stretched to any height.
export function rowSvg(r, { lw, h, colors, ring, cont = false }) {
  const n = Math.max(r.before.length, r.after.length, r.idx + 1, ...r.forks.map(f => f + 1), 1);
  const w = n * lw, x = i => lw / 2 + i * lw, m = h / 2, col = i => colors[i % colors.length], parts = [];
  const line = (i, y1, y2) => parts.push(`<path d="M${x(i)} ${y1}V${y2}" stroke="${col(i)}"/>`);
  if (cont) r.after.forEach((s, i) => { if (s) line(i, 0, h); });
  else {
    r.before.forEach((s, i) => { if (s && i !== r.idx && !r.joins.includes(i) && r.after[i] === s) line(i, 0, h); });
    for (const j of r.joins) parts.push(`<path d="M${x(j)} 0C${x(j)} ${m} ${x(r.idx)} ${m * 0.3} ${x(r.idx)} ${m}" stroke="${col(j)}"/>`);
    if (r.top) line(r.idx, 0, m);
    if (r.bottom) line(r.idx, m, h);
    for (const f of r.forks) parts.push(`<path d="M${x(r.idx)} ${m}C${x(r.idx)} ${h - m * 0.3} ${x(f)} ${m} ${x(f)} ${h}" stroke="${col(f)}"/>`);
    parts.push(r.merge
      ? `<circle cx="${x(r.idx)}" cy="${m}" r="3.6" fill="${ring}" stroke="${col(r.idx)}" stroke-width="2"/>`
      : `<circle cx="${x(r.idx)}" cy="${m}" r="4" fill="${col(r.idx)}" stroke="none"/>`);
  }
  const aspect = cont ? ' preserveAspectRatio="none"' : "";
  return { w, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"${aspect}><g fill="none" stroke-width="1.6" stroke-linecap="round">${parts.join("")}</g></svg>` };
}

// Runs a search command and keeps only the first $1 lines, each cut to 600 bytes, so a common
// word or a minified file can't send megabytes back (head stops the search once it has enough).
export const CAPPED = 'n=$1; shift; "$@" | head -n "$n" | cut -c1-600';

// Worktrees of the repo at cwd: git's porcelain list, \x01, then per worktree
// "path\tchanged\tahead\tmade" (ahead: commits not in the main worktree's HEAD; made: when
// its .git file was written, i.e. when it was created). "-" for changed: the folder is gone.
export const LIST_WORKTREES = `
l=$(git worktree list --porcelain) || exit 1
printf '%s\n\n\\001\n' "$l"
main=$(printf '%s\n' "$l" | sed -n '1s/^worktree //p')
mh=$(git -C "$main" rev-parse -q --verify HEAD 2>/dev/null)
printf '%s\n' "$l" | sed -n 's/^worktree //p' | while IFS= read -r p; do
  if [ ! -d "$p" ]; then printf '%s\t-\t\t\n' "$p"; continue; fi
  n=$(git -C "$p" --no-optional-locks status --porcelain 2>/dev/null | wc -l | tr -d ' ')
  a=""; [ -n "$mh" ] && a=$(git -C "$p" rev-list --count "$mh..HEAD" 2>/dev/null)
  c=$(stat -c %Y "$p/.git" 2>/dev/null || stat -f %m "$p/.git" 2>/dev/null)
  printf '%s\t%s\t%s\t%s\n' "$p" "$n" "$a" "$c"
done`;

// Everything the tab polls, in one call (one round trip to a remote machine). Sections end
// with \x01: toplevel (empty: not a repo, and nothing follows), status, HEAD, stash list,
// worktree list, the index's mtime and size, and a checksum of $1 (the open file, if any).
// The caller compares the whole output with the last one and does nothing when it matches.
export const POLL = `
g() { git --no-optional-locks -c core.fsmonitor=false -c color.ui=false "$@"; }
top=$(git rev-parse --show-toplevel 2>/dev/null) || { printf '\\001'; exit 0; }
printf '%s\\001' "$top"
g status --porcelain=v1 -z -b --no-renames --untracked-files=all; printf '\\001'
g rev-parse -q --verify HEAD; printf '\\001'
g stash list --format=%H%x1f%gd%x1f%ct%x1f%s; printf '\\001'
g worktree list --porcelain; printf '\\001'
i=$(git rev-parse --git-path index); stat -c '%Y %s' "$i" 2>/dev/null || stat -f '%m %z' "$i" 2>/dev/null; printf '\\001'
[ -n "$1" ] && [ -f "$1" ] && cksum < "$1" 2>/dev/null
:`;

// Several folders in one call: per folder \x02 path \x01, then kind\\0name\\0 pairs (or "!" when
// it's gone); then \x03 and git's ignored entries (collapsed to folders) under the cwd.
export const LIST_DIRS = `
for d in "$@"; do
  printf '\\002%s\\001' "$d"
  [ -d "$d" ] || { printf '!'; continue; }
  n=0
  for p in "$d"/* "$d"/.[!.]* "$d"/..?*; do
    [ -e "$p" ] || [ -L "$p" ] || continue
    name=\${p##*/}; [ "$name" = .git ] && continue
    if [ -d "$p" ]; then k=d; else k=f; fi
    printf '%s\\0%s\\0' "$k" "$name"
    n=$((n+1)); [ "$n" -gt 500 ] && break
  done
done
printf '\\003'
git --no-optional-locks ls-files -oi --exclude-standard --directory 2>/dev/null | head -n 20000
:`;

export function parseWorktrees(out) {
  const [list, stats = ""] = out.split("\x01\n");
  const info = new Map(stats.split("\n").filter(Boolean).map(l => { const [p, n, a, c] = l.split("\t"); return [p, { n, a, c }]; }));
  return list.split("\n\n").map(b => b.split("\n").filter(Boolean)).filter(ls => ls[0]?.startsWith("worktree ")).map((ls, i) => {
    const get = k => ls.find(l => l === k || l.startsWith(k + " "));
    const path = ls[0].slice(9), s = info.get(path) ?? {};
    return {
      path, main: i === 0, head: get("HEAD")?.slice(5) ?? null,
      branch: get("branch")?.slice(7).replace(/^refs\/heads\//, "") ?? null,
      detached: !!get("detached"), bare: !!get("bare"), locked: !!get("locked"), prunable: !!get("prunable"),
      missing: s.n === "-", dirty: Number(s.n) || 0, ahead: Number(s.a) || 0, made: Number(s.c) || 0,
    };
  }).filter(w => !w.bare);
}
