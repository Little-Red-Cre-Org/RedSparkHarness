"""Two private X11 windows with independently recorded GTK input effects."""

import json
import sys
from pathlib import Path

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk

root = Path(sys.argv[1])
state = {"clicks": 0, "replacement_clicks": 0, "text": "前后", "phase": "ready"}
fixture_state = root / "state.json"


def publish():
    pending = fixture_state.with_suffix(".tmp")
    pending.write_text(json.dumps(state))
    pending.replace(fixture_state)


def increment(key):
    state[key] += 1
    publish()


def button(counter, label):
    control = Gtk.Button(label=label)
    control.set_size_request(220, 60)
    control.connect("clicked", lambda _control: increment(counter))
    return control


def window(title, x):
    top = Gtk.Window(title=title)
    top.set_default_size(400, 270)
    top.move(x, 90)
    content = Gtk.Fixed()
    top.add(content)
    return top, content


def text_changed(control):
    state["text"] = control.get_text()
    publish()


approved, primary = window("Approved fixture", 45)
sibling, secondary = window("Sibling fixture", 550)
activation = button("clicks", "Apply fixture selection")
entry = Gtk.Entry()
entry.set_width_chars(22)
entry.set_text(state["text"])
entry.set_position(1)
entry.get_accessible().set_name("Approved fixture entry")
entry.connect("changed", text_changed)
primary.put(activation, 55, 52)
primary.put(entry, 55, 130)
secondary.put(Gtk.Label(label="Separate sibling window"), 15, 18)
approved.show_all()
sibling.show_all()
publish()


def apply_fixture_change():
    if (root / "rename").exists() and state["phase"] == "ready":
        activation.set_label("Changed fixture action")
        state["phase"] = "renamed"
        publish()
    if (root / "move").exists() and state["phase"] == "renamed":
        primary.remove(activation)
        primary.remove(entry)
        secondary.put(activation, 50, 60)
        secondary.put(entry, 50, 130)
        primary.put(button("replacement_clicks", "Changed fixture action"), 55, 52)
        approved.show_all()
        sibling.show_all()
        state["phase"] = "moved"
        publish()
    if (root / "overlap").exists() and state["phase"] == "moved":
        sibling.move(45, 90)
        sibling.get_display().sync()
        state["phase"] = "overlapping"
        publish()
    if (root / "destroy").exists() and state["phase"] == "overlapping":
        approved.destroy()
        state["phase"] = "destroyed"
        publish()
        return False
    return True


GLib.timeout_add(20, apply_fixture_change)
Gtk.main()
