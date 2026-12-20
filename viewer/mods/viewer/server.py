# The page server pages.js starts (here or on another machine):
# python3 -u server.py <allowed-folders file> <idle seconds> <first allowed folder>.
# Read pages.js for what it serves and why.
import fcntl, http.server, os, sys
ROOTS = os.path.expanduser(sys.argv[1])
IDLE = float(sys.argv[2])
os.makedirs(os.path.dirname(ROOTS), exist_ok=True)
# Hold an exclusive POSIX lock on server.lock (non-blocking, before touching ROOTS) with
# our port so tunnels can block on LOCK_SH and exit when this process exits, without polling
# or connecting to the server socket.
lock = open(os.path.join(os.path.dirname(ROOTS), "server.lock"), "a+")
try:
    fcntl.lockf(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except (BlockingIOError, PermissionError):
    sys.exit("Another page server is already running for this home")
with open(ROOTS, "w") as f: f.write(sys.argv[3] + "\n")  # a new server allows only the page that started it
WEB = {".html",".htm",".css",".js",".mjs",".map",".json",".svg",".png",".jpg",".jpeg",".gif",".webp",".avif",".ico",
       ".woff",".woff2",".ttf",".otf",".mp4",".webm",".mp3",".wav",".wasm",".txt",".csv"}
NEVER = {"/", os.path.realpath(os.path.expanduser("~"))}  # a whole home or disk: never a root
def allowed(path):
    real = os.path.realpath(path)
    with open(ROOTS) as f: roots = [r for r in (os.path.realpath(r) for r in f.read().split("\n") if r) if r not in NEVER]
    for root in roots:
        if real == root or real.startswith(root.rstrip("/") + "/"):
            rel = os.path.relpath(real, root).split("/")
            return not any(s.startswith(".") and s not in (".", ".context") for s in rel)
    return False
class Pages(http.server.SimpleHTTPRequestHandler):
    def send_head(self):
        if (self.headers.get("Host") or "").split(":")[0] not in ("localhost", "127.0.0.1"):
            self.send_error(403, "Only localhost"); return None
        path = self.translate_path(self.path)
        if not allowed(path):
            self.send_error(403, "Not under a folder you opened a page from"); return None
        if os.path.isdir(path):
            # The handler opens index.html itself: check that file, not only its folder, or a
            # linked index would hand out a file outside the allowed folders.
            index = os.path.join(path, "index.html")
            if not os.path.isfile(index) or not allowed(index):
                self.send_error(403, "No folder listings"); return None
        elif os.path.splitext(path)[1].lower() not in WEB:
            self.send_error(403, "Only web files are served"); return None
        return super().send_head()
    def log_message(self, *args): pass
class Server(http.server.ThreadingHTTPServer):
    timeout = IDLE  # handle_request waits this long for a connection, asleep in select
    idle = False
    def handle_timeout(self): self.idle = True
server = Server(("127.0.0.1", 0), lambda *a, **k: Pages(*a, directory="/", **k))
lock.seek(0); lock.truncate(0); lock.write(f"{server.server_address[1]}\n"); lock.flush()
print("port", server.server_address[1], flush=True)
while not server.idle:
    server.handle_request()
