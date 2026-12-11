# Herdr Code

A VS Code-style **Code** tab for [Herdr](https://github.com/herdrdev/herdr-app): file explorer,
fuzzy Go to file, search in files, editor tabs, find and replace, image viewer, Markdown/SVG
preview, and a Source Control panel (stage/commit/push/pull, branches, stashes, commit graph,
side-by-side diffs, hunk staging, blame).

This repository contains Herdr mods, not a patched Herdr build. Herdr loads them from its config
directory and runs them in its mod runtime.

## Requirements

- [Herdr](https://github.com/herdrdev/herdr-app) 0.1.21 or newer (tested with 0.1.21).
- Linux or macOS. The UI follows Herdr's theme; key hints show `⌘` on macOS.
- `git` on `PATH` for the Source Control panel. `find` (standard on Linux/macOS) for the non-git
  file list.

## Install

```sh
git clone <this-repo-url> ~/herdr-code
cd ~/herdr-code
./install.sh                 # copy the mods into ~/.config/herdr-app/mods
# or: ./install.sh --link    # symlink them, so `git pull` updates the live mods
```

If your Herdr config is not under `~/.config/herdr-app`, set `HERDR_CONFIG` when running the
installer (for example `HERDR_CONFIG="$HOME/.config/herdr-app" ./install.sh`).

The installer installs four mods:

| Mod | Needed? | What it does |
| --- | --- | --- |
| `code` | yes | the Code tab itself |
| `code-new` | yes | folder picker: opens a Code tab on any folder |
| `new-menu-code` | optional | Herdr's new-tab menu with a **Code** row |
| `sheet-tabs-code` | optional | Herdr's tab bar, with the **+** button opening `new-menu-code` |

Then merge [`examples/keys.json`](examples/keys.json) into your
`~/.config/herdr-app/keys.json`. At minimum, add the global binding:

```json
"global": {
  "ctrl-alt-c": "mod.open:code-new"
}
```

Restart or reload Herdr after installing. Check the main mod with:

```sh
herdr-app check ~/.config/herdr-app/mods/code
```

### Adding Code to the **+** menu (optional)

`new-menu-code` adds the Code row, but the tab bar has to open it. Point the `tabs` block's
`content.mod` at `sheet-tabs-code` in `~/.config/herdr-app/layouts/main.json`:

```json
{
  "id": "tabs",
  "type": "block",
  "size": { "px": 46 },
  "window_drag": true,
  "content": { "mod": "sheet-tabs-code" }
}
```

See [`examples/layout-tabs.json`](examples/layout-tabs.json). Without this, open Code from the
command palette (**Code: New code tab**) or with `Ctrl+Alt+C`.

### Choosing a folder

`Ctrl+Alt+C`, the **+** menu's **Code** row, and the palette all open the same small dialog:

- The path box starts at the focused pane's folder (or the active space's folder). Edit it and
  press `Enter` or click **Open**.
- **Browse…** opens the system folder picker.
- Recently opened folders are listed below the path box. They are kept per machine in Herdr's
  `localStorage` (`code-new.recent.v1`) and never leave the machine.
- Inside a Code tab, the folder button in the top bar (next to back/forward) opens the same
  picker, starting at that tab's current folder. It opens a new tab; the current one is untouched.
- `Esc` cancels.

The new tab is named **Code** and opens on the chosen folder. In a remote space the path is read
on that machine; the system picker is local-only, so type an absolute path there.

## Keys

The defaults in [`examples/keys.json`](examples/keys.json):

| Key | Action |
| --- | --- |
| `Ctrl+Alt+C` | new Code tab (global; opens the folder picker) |
| `Ctrl+P` / `Ctrl+Shift+P` | Go to file |
| `Ctrl+Shift+F` | search in files |
| `Ctrl+Shift+G` | Source Control |
| `Ctrl+Shift+E` | file explorer |
| `Ctrl+S` | save file |
| `Ctrl+W` | close file |
| `Ctrl+Shift+V` | toggle Markdown/SVG preview |
| `Ctrl+B` | toggle sidebar |
| `Alt+Left` / `Alt+Right` | back / forward |
| `Alt+F` | find in file |
| `F3` / `Shift+F3` | next / previous match (keeps the match highlighted) |
| `Enter` | next match while the find box is focused |
| `Esc` | close find |

On macOS, Herdr labels the platform modifier `⌘`; `Ctrl` bindings can be changed to `cmd` in
`keys.json` if that is what you prefer.

### A note on Ctrl+F

The editor widget (from `gpui-base`) binds `Ctrl+F` for its built-in search. Herdr does not render
that built-in search panel, so the key is swallowed before `mod:code` sees it. `Ctrl+F` still works
when the editor does not own the keyboard; `Alt+F` is the reliable binding while editing. `F3` /
`Shift+F3` step through matches and keep the current one highlighted.

## How it is put together

```
mods/
  code/              the Code tab: main.js, git.js, mod.json, icons/
  code-new/          folder picker (path, Browse…, recents) that opens a Code tab
  new-menu-code/     derived from Herdr's new-menu (Apache-2.0)
  sheet-tabs-code/   derived from Herdr's sheet-tabs (Apache-2.0)
examples/
  keys.json          key-binding fragment to merge into keys.json
  layout-tabs.json   tab-bar block for layouts/main.json
licenses/            full texts for Lucide and Material Icon Theme
```

- `mods/code/main.js` is the view and editor state; `mods/code/git.js` holds the git shell
  scripts and parsers.
- The top bar's folder button opens `code-new` with the tab's current folder as the
  `folder` prop; `code-new` falls back to the focused pane's folder when it has no prop.
- A Code tab opens on the focused pane's working directory by default; the `code-new` picker
  starts there too. It can also be opened with a `folder` prop (`tab.new` with `mod: "code"`) if
  you want to point it at another directory.
- Open files, unsaved drafts, expanded folders and the active view are saved in Herdr's
  `localStorage` under `session.v1`, so a tab comes back after a restart.

## Adapting it

- The folder name `code` appears in the icon path `mods/code/icons/...` (the `ICON` constant in
  `mods/code/main.js`), in the `code.svg` path used by `new-menu-code`, and in the `mod` names in
  `mods/code/mod.json` and `mods/code-new/main.js`. Update all of them together if you rename it.
- The optional tab-bar clone loads `mods/sheet-tabs-code/foot-*.svg`; keep the folder name or
  update that path.
- Colors come from Herdr's `theme()` tokens, so light/dark themes and theme changes work without
  edits.
- The Source Control commands are plain `git` invocations in `mods/code/git.js`; that is the place
  to adjust flags, timeouts or behavior.

## Privacy and security

- No telemetry and no credentials in this repository. The mods do not make network requests of
  their own.
- They run local `git`, `find` and `sh` commands through Herdr's `exec` API. `git fetch`, `pull`,
  and `push` contact your configured remotes only when you invoke those actions.
- Files you open are read/written through Herdr's file APIs. Unsaved drafts and session state are
  kept in Herdr's `localStorage` (`session.v1`); do not open files whose contents you would not want
  persisted there.
- The folder picker remembers recent folder paths in Herdr's `localStorage`
  (`code-new.recent.v1`). They stay on the machine.
- There are no absolute paths, usernames, hostnames, tokens or private keys in the source. The
  active pane's cwd, `home()` and Herdr's config location are used at runtime.
- The mods install into Herdr's config directory only. The installer does not use `sudo` and does
  not edit `keys.json` or layouts for you.

## License

Apache-2.0; see [LICENSE](LICENSE), [NOTICE](NOTICE) and
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

Third-party material:

- UI icons are from [Lucide](https://lucide.dev) (ISC; some Feather-derived icons are MIT).
- Language logos in `mods/code/icons/lang/` are from
  [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT).
- `new-menu-code` and `sheet-tabs-code` are derived from Herdr's shipped `new-menu` and
  `sheet-tabs` mods (Apache-2.0); their `mod.json` files keep the `cloned_from` metadata and the
  changes are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
