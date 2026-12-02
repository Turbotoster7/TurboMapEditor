"""TurboMapEditor's local server: the editor page, the map data, the projects, and the mod build.

    python -I editor/server.py [port]        # then http://127.0.0.1:8765

Listens on 127.0.0.1 only. Standard library only.
"""
import json
import os
import re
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

WEB = os.path.join(HERE, "web")
PROJECTS = os.path.join(ROOT, "projects")
EDITOR_DATA = os.path.join(ROOT, "data", "editor")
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
            if path == "/api/status":
                return self.send_json({"tool": os.path.exists(P.TOOL), "toolPath": P.TOOL, "downloads": P.DOWNLOADS})
            self.send_error(404)
        except FileNotFoundError:
            self.send_json({"error": "not found"}, 404)
        except Exception as e:
            self.send_json({"error": str(e)}, 400)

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
