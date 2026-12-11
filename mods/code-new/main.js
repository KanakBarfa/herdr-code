// Opens a Code tab on a folder. The path box starts at the focused pane's cwd, so Enter keeps
// the old one-key behavior; Browse… uses the system folder picker. Recent folders are kept per
// machine in localStorage. Opened from Ctrl+Alt+C, the palette, or the + menu.
import { View, div, svg } from "gpui-kit";
import { Input, InputState, h_flex, v_flex } from "gpui-base";
import { run, props, closeOverlay, spaces, panes, checking, pickFolder, home, theme } from "herdr";

const RECENT = "code-new.recent.v1";

function readRecent(machine) {
  try {
    const all = JSON.parse(localStorage.getItem(RECENT) || "{}");
    const list = all?.[machine ?? "local"];
    return Array.isArray(list) ? list.filter(p => typeof p === "string").slice(0, 6) : [];
  } catch { return []; }
}

function remember(folder, machine) {
  try {
    const all = JSON.parse(localStorage.getItem(RECENT) || "{}");
    const list = readRecent(machine).filter(p => p !== folder);
    all[machine ?? "local"] = [folder, ...list].slice(0, 6);
    localStorage.setItem(RECENT, JSON.stringify(all));
  } catch { /* storage full: the next visit just doesn't remember it */ }
}

export default class CodeNew extends View {
  init(_props, cx) {
    if (checking()) return;
    this.overlay = props()?.overlay;
    this.space = spaces().find(s => s.active);
    this.machine = this.space?.machine ?? null;
    const pane = panes().find(p => p.focused);
    const start = props()?.folder;
    this.current = (start ?? pane?.cwd ?? this.space?.folder ?? home()).replace(/\/+$/, "") || "/";
    this.recent = readRecent(this.machine).filter(p => p !== this.current);
    this.handle = cx.focus_handle();
    this.path = InputState.new({ value: this.current, placeholder: "Folder path" });
    this.path.on("submit", (_e, cx) => { this.open(cx); });
    this.handle.focus();
    this.path.focus();
  }

  close() {
    if (this.overlay) closeOverlay(this.overlay);
  }

  // Opens the folder in a new Code tab, on the active space's machine.
  open(cx) {
    let folder = (this.path?.value() ?? "").trim();
    if (!folder) folder = this.current;
    if (!this.machine && (folder === "~" || folder.startsWith("~/"))) folder = home() + folder.slice(1);
    folder = folder.replace(/\/+$/, "") || "/";
    remember(folder, this.machine);
    run("tab.new", {
      space: this.space?.id,
      name: "Code",
      mod: "code",
      props: { folder, on: this.machine, id: `code-${Date.now()}` },
    });
    this.close();
    if (cx) cx.notify();
  }

  browse(cx) {
    cx.spawn(async (cx) => {
      try {
        const picked = await pickFolder({ prompt: "Open in Code" });
        if (!picked) return;
        this.path.set_value(picked);
        this.open(cx);
      } catch { /* no folder picker on this display; the path box still works */ }
    });
  }

  button(id, label, primary, fn) {
    const t = theme();
    return div().id(id).px(10).h(28).flex_none().rounded(5).flex().items_center().cursor_pointer().text_size(12)
      .bg(primary ? t.accent : t.raised).text_color(primary ? t.background : t.foreground)
      .hover(s => s.bg(primary ? t.accent : t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); })
      .child(label);
  }

  render() {
    if (checking() || !this.path) return div();
    const t = theme();
    const recentList = v_flex().gap(1).min_h(0)
      .child(div().px(2).pt(2).text_size(11).text_color(t.dim).child("Recent"))
      .children(this.recent.map((p, i) => h_flex().id(`code-new-recent-${i}`).h(26).flex_none().px(6).gap(8).items_center().rounded(4).cursor_pointer()
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { this.path.set_value(p); this.open(cx); })
        .child(svg("mods/code/icons/folder.svg").size(13).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(p))));
    return v_flex().id("code-new").w_full().min_h(0).p(14).gap(10).bg(t.popover).text_size(12.8)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.keystroke !== "escape") return;
        cx.stop_propagation();
        this.close();
        cx.notify();
      })
      .on_action("overlay.close", (_e, cx) => { this.close(); cx.stop_propagation(); })
      .child(div().text_size(14).font_semibold().child("Open folder in Code"))
      .child(h_flex().gap(6).items_center()
        .child(div().flex_1().min_w(0).h(32).px(8).flex().items_center().rounded(5).border_1().border_color(t.accent).bg(t.background)
          .on_mouse_down("left", (_e, cx) => { this.path.focus(); cx.stop_propagation(); })
          .child(Input.new(this.path).w_full().h_full().text_size(13)))
        .child(this.button("code-new-browse", "Browse…", false, cx => this.browse(cx)))
        .child(this.button("code-new-open", "Open", true, cx => this.open(cx))))
      .child(div().text_size(11).text_color(t.dim)
        .child(this.machine ? `Machine: ${this.machine} · type an absolute path there` : "Enter opens the path above; Browse… uses the system folder picker"))
      .when(this.recent.length > 0, el => el.child(recentList))
      .child(div().text_size(11).text_color(t.dim).child("Esc cancels"));
  }
}
