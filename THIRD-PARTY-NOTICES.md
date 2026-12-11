# Third-party notices

This project is licensed under the Apache License, Version 2.0 (see `LICENSE`). It also contains
or is derived from the following third-party material.

## Lucide icons

- **Where:** `mods/code/icons/*.svg` (UI glyphs such as arrows, chevrons, search, git, files,
  folders, terminals, and the Code icon)
- **Project:** https://lucide.dev / https://github.com/lucide-icons/lucide
- **License:** ISC. A subset of Lucide icons is derived from Feather and is MIT-licensed.
- **Full text:** [`licenses/Lucide.txt`](licenses/Lucide.txt) (ISC and the Feather-derived MIT
  notice)

## Material Icon Theme language logos

- **Where:** `mods/code/icons/lang/*.svg`
- **Project:** https://github.com/material-extensions/vscode-material-icon-theme
- **License:** MIT, Copyright (c) 2025 Material Extensions
- **Full text:** [`licenses/Material-Icon-Theme.txt`](licenses/Material-Icon-Theme.txt) and
  [`mods/code/icons/lang/LICENSE`](mods/code/icons/lang/LICENSE)

Brand logos (for example the Python, Docker, Git and React marks) are trademarks of their
respective owners. The MIT license covers the icon files, not trademark rights.

## Herdr

- **Project:** https://github.com/herdrdev/herdr-app
- **License:** Apache License, Version 2.0
- **Used by:** the mods are written against Herdr's `gpui-kit`, `gpui-base` and `herdr` APIs. The
  optional menu/tab-bar mods below are derived from Herdr's shipped mods.

### `mods/new-menu-code`

Derived from Herdr's `defaults/mods/new-menu` (Herdr 0.1.21). Copyright the Herdr contributors,
Apache-2.0. Changes:

- adds a **Code** row that opens the `code-new` launcher on the focused pane's folder;
- renames the root id to `new-menu-code` and increases the menu height for the extra row;
- adds `cloned_from` metadata to `mod.json`.

### `mods/sheet-tabs-code`

Derived from Herdr's `defaults/mods/sheet-tabs` (Herdr 0.1.21). Copyright the Herdr contributors,
Apache-2.0. Changes:

- loads the local `mods/sheet-tabs-code/foot-*.svg` assets;
- opens `sheet-tabs-code` for the "more tabs" popup and `new-menu-code` for the **+** button;
- adds `cloned_from` metadata to `mod.json`.

`mods/sheet-tabs-code/sidebar.js` and `preview.svg`, `foot-left.svg`, `foot-right.svg` are
unchanged copies from the same Herdr mod.

### Generated files

`mods/code/jsconfig.json` is a small editor-config file written by Herdr for a mod folder. It is
included so that editors can type-check the source; it is not required at runtime. Herdr's generated
`gpui-kit.d.ts` is intentionally not committed because it is large and version-specific.

## What is original

The Code tab (`mods/code/main.js`, `mods/code/git.js`, `mods/code/mod.json`), the `code-new`
launcher, and this repository's documentation and installer are original work by the Herdr Code
contributors, except for the third-party material listed above.
