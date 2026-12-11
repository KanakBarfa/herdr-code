# Herdr Code tab

A VS Code-style "Code" tab for Herdr: file explorer, Go to file, search in files, find and replace,
editor tabs, image viewer, Markdown preview, Ctrl+scroll zoom, and a Source Control panel
(stage/commit/push/pull, branches, stashes, commit graph, side-by-side diffs, hunk staging, blame).

Install: copy this folder to `~/.config/herdr-app/mods/code` (or run the repository's `install.sh`),
then run `herdr-app check ~/.config/herdr-app/mods/code`.

Files:
- `main.js`: the Code tab view.
- `git.js`: git helpers (file listing, diff/hunk patches, graph layout).
- `mod.json`: command palette entries.
- `icons/`: UI icons; `icons/lang/`: language logos from Material Icon Theme (MIT, see `icons/lang/LICENSE`).

Related, kept outside this folder: the `mod:code` key bindings in `~/.config/herdr-app/keys.json`,
and the `code-new` folder picker plus the optional `new-menu-code` and `sheet-tabs-code` mods
(the **Code** row in the + menu).
