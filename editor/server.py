"""TurboMapEditor's local server: the editor page, the map data, the projects, and the mod build.

    python -I editor/server.py [port]        # then http://127.0.0.1:8765

Listens on 127.0.0.1 only. Standard library only.
"""
import json
import math
import os
import re
import struct
import sys
import threading
import time
import traceback
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import project as P  # noqa: E402  # pyright: ignore[reportMissingImports]
import preview_map  # noqa: E402  # pyright: ignore[reportMissingImports]

WEB = os.path.join(HERE, "web")
PROJECTS = os.path.join(ROOT, "projects")
EDITOR_DATA = os.path.join(ROOT, "data", "editor")
GAME = os.path.join(ROOT, "data", "game")
REDVIEW = os.path.join(WEB, "redview")
PREVIEW_MAP = os.path.abspath(os.getenv("TME_PREVIEW_MAP") or os.path.join(GAME, "preview.redview"))
REDVIEW_FILES = {
    "world.html": "text/html; charset=utf-8",
    "workshop.css": "text/css; charset=utf-8",
    "world-daylight.js": "text/javascript; charset=utf-8",
    "world-scenery.js": "text/javascript; charset=utf-8",
    "world-map.js": "text/javascript; charset=utf-8",
}
TERRAIN_2M = os.path.join(GAME, "terrain_2m.u16")       # scripts/terrain.py: 8192 x 8192 u16, metres x 32


def heights(points):
    """The terrain's height at each (x, z), bilinear on the 2 m grid; None where there is no terrain."""
    out = []
    with open(TERRAIN_2M, "rb") as f:
        for x, z in points[:4000]:
            fx, fz = (float(x) + 8192) / 2, (float(z) + 8192) / 2
            c, r = math.floor(fx), math.floor(fz)
            if not (0 <= c < 8191 and 0 <= r < 8191):
                out.append(None)
                continue
            v = []
            for rr in (r, r + 1):
                f.seek((rr * 8192 + c) * 2)
                v += struct.unpack("<HH", f.read(4))
            if 0 in v:
                out.append(None)
                continue
            tx, tz = fx - c, fz - r
            h = (v[0] * (1 - tx) + v[1] * tx) * (1 - tz) + (v[2] * (1 - tx) + v[3] * tx) * tz
            out.append(round(h / 32, 3))
    return out
NAME = re.compile(r"^[a-z0-9_]{1,60}$")

build_state = {"running": False, "log": [], "result": None, "error": None, "project": None, "started": 0}
build_lock = threading.Lock()


def project_path(name):
    if not NAME.match(name):
        raise ValueError("bad project name")
    return os.path.join(PROJECTS, name + ".json")


def run_build(name):
    def log(line):
        build_state["log"].append(line)
    try:
        path = project_path(name)
        proj = P.load(path)
        log(f"building {P.mod_file(proj)}")
        out = P.build(proj, log)
        built = proj.get("version", "0.1")
        # the next build gets a new version: Frosty applies a mod again only under a new name or version
        proj["version"] = P.bump(built)
        proj["lastBuild"] = {"version": built, "file": os.path.basename(out), "at": time.strftime("%Y-%m-%d %H:%M")}
        P.save(path, proj)
        build_state["result"] = {"file": out, "version": built, "next": proj["version"]}
        log(f"done: {out}")
    except Exception as e:  # the log shows it; the page asks for the state
        build_state["error"] = str(e)
        log("FAILED: " + str(e))
        log(traceback.format_exc())
    finally:
        build_state["running"] = False


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):  # quiet: the console shows only the address
        del format, args

    def send_json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_file(self, path, ctype):
        if not os.path.isfile(path):
            self.send_error(404)
            return
        with open(path, "rb") as f:
            body = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(body)

    def send_preview_entry(self, name):
        if not preview_map.ENTRY.fullmatch(name):
            return self.send_error(404)
        try:
            with open(PREVIEW_MAP, "rb") as package:
                info = os.fstat(package.fileno())
                files = preview_map.index(PREVIEW_MAP, info.st_size, info.st_mtime_ns)
                if name not in files:
                    return self.send_error(404)
                offset, length = files[name]
                package.seek(offset)
                self.send_response(200)
                self.send_header("Content-Type", "image/png" if name.endswith(".png") else "application/octet-stream")
                self.send_header("Content-Length", str(length))
                self.send_header("Cache-Control", "private, no-cache")
                self.send_header("Cross-Origin-Resource-Policy", "same-origin")
                self.end_headers()
                while length:
                    chunk = package.read(min(length, 65536))
                    if not chunk:
                        self.close_connection = True
                        break
                    self.wfile.write(chunk)
                    length -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            # The viewer can cancel a tile request when the camera moves away.
            pass

    def body_json(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n > 20 * 1024 * 1024:
            raise ValueError("too big")
        return json.loads(self.rfile.read(n).decode("utf-8"))

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        try:
            if path in ("/", "/index.html"):
                return self.send_file(os.path.join(WEB, "index.html"), "text/html; charset=utf-8")
            if path.startswith("/redview/data/"):
                return self.send_preview_entry(path[len("/redview/data/"):])
            if path.startswith("/redview/"):
                name = path[len("/redview/"):]
                if name not in REDVIEW_FILES:
                    return self.send_error(404)
                return self.send_file(os.path.join(REDVIEW, name), REDVIEW_FILES[name])
            if path.startswith("/web/"):
                # the page's files, fonts/ and img/ included - never a path that leaves the folder
                root = os.path.realpath(WEB)
                full = os.path.realpath(os.path.join(root, path[len("/web/"):]))
                if not full.startswith(root + os.sep):
                    return self.send_error(404)
                types = {".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml",
                         ".png": "image/png", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"}
                return self.send_file(full, types.get(os.path.splitext(full)[1], "application/octet-stream"))
            if path.startswith("/data/"):
                name = os.path.basename(path)
                if not name.endswith(".json"):
                    return self.send_error(404)
                return self.send_file(os.path.join(EDITOR_DATA, name), "application/json; charset=utf-8")
            if path == "/api/projects":
                items = []
                for fn in sorted(os.listdir(PROJECTS)):
                    if fn.endswith(".json"):
                        try:
                            p = P.load(os.path.join(PROJECTS, fn))
                            items.append({"id": fn[:-5], "name": p.get("name"), "version": p.get("version"),
                                          "objects": len(p.get("objects", []))})
                        except Exception:
                            pass
                return self.send_json(items)
            if path.startswith("/api/project/"):
                return self.send_json(P.load(project_path(path.rsplit("/", 1)[1])))
            if path.startswith("/api/plan/"):
                lines = P.plan_lines(P.load(project_path(path.rsplit("/", 1)[1])))
                return self.send_json({"lines": lines})
            if path == "/api/build":
                return self.send_json({k: build_state[k] for k in ("running", "log", "result", "error", "project")})
            if path == "/api/terrain8":                      # the 8 m grid, for the page's quick heights
                return self.send_file(os.path.join(GAME, "terrain_8m.u16"), "application/octet-stream")
            if path == "/api/relief":
                return self.send_file(os.path.join(GAME, "relief.png"), "image/png")
            if path == "/api/status":
                return self.send_json({"tool": os.path.exists(P.TOOL), "toolPath": P.TOOL, "downloads": P.DOWNLOADS,
                                       "terrain": os.path.exists(TERRAIN_2M),
                                       "previewMap": os.path.isfile(PREVIEW_MAP)})
            self.send_error(404)
        except FileNotFoundError:
            self.send_json({"error": "not found"}, 404)
        except Exception as e:
            self.send_json({"error": "Could not read the local preview package." if path.startswith("/redview/data/") else str(e)}, 400)

    def do_PUT(self):
        path = unquote(urlparse(self.path).path)
        try:
            if path.startswith("/api/project/"):
                data = self.body_json()
                if not isinstance(data, dict) or not isinstance(data.get("objects", []), list):
                    raise ValueError("not a project")
                P.save(project_path(path.rsplit("/", 1)[1]), data)
                return self.send_json({"ok": True})
            self.send_error(404)
        except Exception as e:
            self.send_json({"error": str(e)}, 400)

    def do_POST(self):
        path = unquote(urlparse(self.path).path)
        try:
            if path == "/api/heights":
                pts = self.body_json()
                if not os.path.exists(TERRAIN_2M):
                    return self.send_json({"error": r"No terrain heights. Run .\scripts\extract.ps1 -TerrainOnly, then reload the editor."}, 404)
                return self.send_json({"h": heights(pts)})
            if path.startswith("/api/build/"):
                name = path.rsplit("/", 1)[1]
                project_path(name)
                with build_lock:
                    if build_state["running"]:
                        return self.send_json({"error": "a build is running"}, 409)
                    build_state.update(running=True, log=[], result=None, error=None, project=name, started=time.time())
                threading.Thread(target=run_build, args=(name,), daemon=True).start()
                return self.send_json({"ok": True})
            self.send_error(404)
        except Exception as e:
            self.send_json({"error": str(e)}, 400)


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    os.makedirs(PROJECTS, exist_ok=True)
    # (02.12) on Windows SO_REUSEADDR lets a second server take the same port, and the browser gets
    # whichever answers - an old one: no reuse, a second start fails with "address in use"
    ThreadingHTTPServer.allow_reuse_address = False
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"TurboMapEditor: http://127.0.0.1:{port}")
    server.serve_forever()


if __name__ == "__main__":
    main()
