#!/usr/bin/env python3
"""Dumpling brain bridge: phone -> (Cloudflare tunnel) -> this -> `agy -p` (your Google AI Pro login).
Zero dependencies. Config lives in ~/.dumpling/config.json (written by brain.sh)."""
import base64, hashlib, json, os, pty, re, select, shutil, signal, subprocess, sys, tempfile, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOME = os.path.expanduser("~/.dumpling")
CFG = json.load(open(os.path.join(HOME, "config.json")))
TOKEN, PORT, APP = CFG["token"], int(CFG.get("port", 8787)), CFG.get("app", "")
AGY = shutil.which("agy") or os.path.expanduser("~/.local/bin/agy")
WORK = os.path.join(HOME, "work"); os.makedirs(WORK, exist_ok=True)
SLOTS = threading.Semaphore(int(CFG.get("parallel", 2)))
ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][A-Z0-9]|\r")
STATE = {"tunnel": None, "calls": 0, "last_ms": None, "started": time.time()}

# Per-call agy permissions, overriding whatever the user's global agy settings allow:
# prompts come from the phone (and imported chats), so agy may only read the photos in WORK.
LOCKDOWN = json.dumps({"allowNonWorkspaceAccess": False, "permissions": {
    "allow": [f"read_file({WORK}/**)"], "deny": ["command(*)", "write_file(*)", "mcp(*)"]}})

PREAMBLE = ("You are running as a pure text backend for the user's private note app. "
            "Do NOT run commands, do NOT create or edit files, do NOT browse. "
            "Just read the instructions and the input, then write the answer as your final message.\n")

def log(*a): print(time.strftime("%H:%M:%S"), *a, flush=True)

def _run_plain(argv, cwd, timeout):
    p = subprocess.run(argv, cwd=cwd, capture_output=True, text=True, timeout=timeout, stdin=subprocess.DEVNULL)
    return p.returncode, p.stdout, p.stderr

def _run_pty(argv, cwd, timeout):
    """agy -p sometimes prints nothing when stdout isn't a terminal; give it one."""
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(cwd); os.environ["TERM"] = "dumb"; os.environ["COLUMNS"] = "400"
        os.execv(argv[0], argv)
    out, end = b"", time.time() + timeout
    try:
        while time.time() < end:
            r, _, _ = select.select([fd], [], [], 1)
            if r:
                try: chunk = os.read(fd, 65536)
                except OSError: break
                if not chunk: break
                out += chunk
            else:
                done, _ = os.waitpid(pid, os.WNOHANG)
                if done: break
        else:
            os.kill(pid, signal.SIGKILL)
    finally:
        try: os.close(fd)
        except OSError: pass
    try: _, status = os.waitpid(pid, 0); rc = os.waitstatus_to_exitcode(status)
    except ChildProcessError: rc = 0
    return rc, ANSI.sub("", out.decode("utf-8", "replace")), ""

def _envelope(text):
    """Find agy's --output-format json envelope in (possibly noisy) output."""
    dec, best, i = json.JSONDecoder(), None, text.find("{")
    while i != -1:
        try:
            obj, j = dec.raw_decode(text, i)
            if isinstance(obj, dict) and ("response" in obj or "status" in obj): best = obj
            i = text.find("{", j)
        except ValueError:
            i = text.find("{", i + 1)
    return best

def agy(prompt, images=(), model=None, effort=None, timeout=240):
    with SLOTS, tempfile.TemporaryDirectory(dir=WORK) as d:
        names = []
        for n, im in enumerate(images or []):
            ext = {"image/png": "png", "image/webp": "webp", "image/gif": "gif"}.get(im.get("mime", ""), "jpg")
            name = f"photo{n + 1}.{ext}"; names.append(name)
            open(os.path.join(d, name), "wb").write(base64.b64decode(im["data"]))
        if names:
            prompt = (f"The user attached {len(names)} photo(s) in the current folder: {', '.join(names)}. "
                      "Open and look at them carefully (receipts, food, screenshots, text) before answering.\n\n" + prompt)
        flags = ["--output-format", "json", "--sandbox", "--settings", LOCKDOWN]
        extra = (["--model", model] if model else []) + (["--effort", effort] if effort else [])
        t0 = time.time()
        for attempt, xs in enumerate((extra, []) if extra else ([],)):
            argv = [AGY, "-p", PREAMBLE + prompt, *flags, *xs]
            rc, out, err = _run_plain(argv, d, timeout)
            if not out.strip() and rc == 0:
                rc, out, err = _run_pty(argv, d, timeout)
            env = _envelope(out)
            if env and env.get("status", "SUCCESS") == "SUCCESS" and env.get("response") is not None:
                STATE["calls"] += 1; STATE["last_ms"] = int((time.time() - t0) * 1000)
                return {"text": env["response"], "usage": env.get("usage"), "ms": STATE["last_ms"]}
            if not env and rc == 0 and out.strip():
                return {"text": out.strip(), "ms": int((time.time() - t0) * 1000)}
            msg = (env or {}).get("error") or err.strip()[-600:] or out.strip()[-600:] or f"agy exited {rc}"
            if re.search(r"auth", str(msg), re.I):
                raise RuntimeError("agy is not signed in on the server. SSH in and run: agy   (sign in, then /quit)")
            log("agy failed", attempt, msg)
        raise RuntimeError(str(msg)[:500])

def agy_models():
    rc, out, err = _run_plain([AGY, "models"], WORK, 60)
    if not out.strip(): rc, out, err = _run_pty([AGY, "models"], WORK, 60)
    rows = [l.strip(" *•-\t") for l in out.splitlines() if l.strip()]
    return [r for r in rows if re.search(r"[a-z0-9]", r, re.I) and len(r) < 120][:60]

class H(BaseHTTPRequestHandler):
    server_version = "dumpling-brain/1"
    def log_message(self, f, *a): pass
    def _send(self, code, obj):
        b = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("access-control-allow-origin", "*")
        self.send_header("access-control-allow-headers", "authorization, content-type")
        self.send_header("access-control-allow-methods", "GET, POST, OPTIONS")
        self.send_header("content-length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_OPTIONS(self): self._send(204, {})
    def _authed(self):
        ok = self.headers.get("authorization", "") == "Bearer " + TOKEN
        if not ok: self._send(401, {"error": "bad token"})
        return ok
    def do_GET(self):
        if not self._authed(): return
        if self.path.startswith("/health"):
            return self._send(200, {"ok": True, "calls": STATE["calls"], "last_ms": STATE["last_ms"], "up_s": int(time.time() - STATE["started"])})
        if self.path.startswith("/v1/models"):
            try: return self._send(200, {"models": agy_models()})
            except Exception as e: return self._send(500, {"error": str(e)})
        self._send(404, {"error": "nope"})
    def do_POST(self):
        if not self._authed(): return
        n = int(self.headers.get("content-length", 0))
        if n > 25_000_000: return self._send(413, {"error": "too big"})
        try: body = json.loads(self.rfile.read(n) or b"{}")
        except ValueError: return self._send(400, {"error": "bad json"})
        if self.path.startswith("/v1/generate"):
            prompt = f"<instructions>\n{body.get('system', '')}\n</instructions>\n\n<input>\n{body.get('prompt', '')}\n</input>"
            if len(prompt.encode()) > 120_000: prompt = prompt[:110_000] + "\n…(trimmed)\n</input>"
            try:
                r = agy(prompt, body.get("images") or [], body.get("model") or CFG.get("model"), body.get("effort") or CFG.get("effort"))
                log(f"ok {r.get('ms')}ms"); return self._send(200, r)
            except subprocess.TimeoutExpired: return self._send(504, {"error": "agy took too long"})
            except Exception as e: log("err", e); return self._send(502, {"error": str(e)})
        self._send(404, {"error": "nope"})

def beacon_loop():
    """Tell the app where this brain lives whenever the quick-tunnel URL changes."""
    if not (APP and CFG.get("beacon_id")): return
    while True:
        try:
            host = json.load(urllib.request.urlopen("http://127.0.0.1:47811/quicktunnel", timeout=5)).get("hostname")
            url = f"https://{host}" if host else None
            if url and url != STATE["tunnel"]:
                req = urllib.request.Request(APP + "/api/beacon", method="POST", headers={"content-type": "application/json"},
                    data=json.dumps({"id": CFG["beacon_id"], "secret": CFG["beacon_secret"], "url": url}).encode())
                urllib.request.urlopen(req, timeout=10).read()
                STATE["tunnel"] = url; open(os.path.join(HOME, "tunnel_url"), "w").write(url); log("tunnel ->", url)
        except Exception as e:
            log("beacon:", e)
        time.sleep(20)

if __name__ == "__main__":
    if not os.path.exists(AGY): sys.exit("agy not found — run brain.sh again")
    threading.Thread(target=beacon_loop, daemon=True).start()
    log(f"dumpling brain on 127.0.0.1:{PORT} using {AGY}")
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
