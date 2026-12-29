"""Local static assets. Host and origin are checked by the HTTP handler before entry."""
from pathlib import Path

WEB = Path(__file__).with_name("web")
TYPES = {".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml"}


def serve(handler, path):
    name = path.lstrip("/") or "index.html"
    if name not in ("index.html", "app.css", "app.js", "favicon.svg"):
        return handler.refuse(404, "Page not found.")
    file = WEB / name
    body = file.read_bytes()
    handler.send_response(200)
    handler.send_header("Content-Type", TYPES[file.suffix] + "; charset=utf-8")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.send_header("Referrer-Policy", "no-referrer")
    handler.send_header("Content-Security-Policy",
                        "default-src 'none'; script-src 'self'; style-src 'self'; "
                        "connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; "
                        "base-uri 'none'; form-action 'none'")
    handler.end_headers()
    handler.wfile.write(body)
    return True
