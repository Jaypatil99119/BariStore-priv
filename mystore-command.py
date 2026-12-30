#!/usr/bin/env python3
"""The `baristore` command. install.sh copies this file to
~/Documents/bin/baristore (a-Shell looks for commands in ~/Documents/bin and
runs a file with `#!` through the interpreter it names); it runs the store
installed in ~/Documents/.baristore/app."""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), ".mystore", "app"))

from baristore import launcher  # noqa: E402

print("mystore: private copy (shares data with baristore)")

# widget export
import json, threading, time

def write_widget():
    try:
        from baristore import install
        apps = sorted(({"name": e.name, "expires": e.expires} for e in install.installed() if e.expires),
                      key=lambda a: a["expires"])
        out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "mystore-widget.json")
        with open(out, "w", encoding="utf-8") as f:
            json.dump(apps, f)
    except Exception:
        pass

def keep_writing():
    while True:
        time.sleep(20)
        write_widget()

threading.Thread(target=keep_writing, daemon=True).start()
try:
    code = launcher.run(sys.argv[1:])
finally:
    write_widget()
sys.exit(code)
