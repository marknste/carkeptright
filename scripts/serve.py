#!/usr/bin/env python3
"""Local test server that never lets the browser keep old copies of files.
Usage: python3 scripts/serve.py   then open http://localhost:8000"""
import http.server, os

os.chdir(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


http.server.ThreadingHTTPServer(("127.0.0.1", 8000), NoCache).serve_forever()
