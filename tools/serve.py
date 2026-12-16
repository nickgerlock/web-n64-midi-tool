"""Serves web/ on localhost, like `python3 -m http.server`, but sends
Cache-Control: no-cache. The browser keeps its cached files but checks
with the server on each load: unchanged files come back as
304 Not Modified, changed ones are downloaded again. Without this,
browsers may keep using an old build of the worker's files.

Usage: python3 tools/serve.py [port] [directory]
"""
import functools
import http.server
import sys


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8064
directory = sys.argv[2] if len(sys.argv) > 2 else "web"
server = http.server.ThreadingHTTPServer(
    ("127.0.0.1", port), functools.partial(Handler, directory=directory))
print(f"Serving {directory}/ at http://localhost:{port}/", flush=True)
server.serve_forever()
