"""Serve the streaming viewer (or an existing legacy build) on localhost."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class ViewerHandler(SimpleHTTPRequestHandler):
    # Windows file associations may register .mjs as text/plain, which browsers
    # correctly reject for module imports and module workers.
    extensions_map = SimpleHTTPRequestHandler.extensions_map | {
        '.js': 'text/javascript', '.mjs': 'text/javascript',
    }

    def send_error(self, code, message=None, explain=None):
        self._error_response = True
        try:
            super().send_error(code, message, explain)
        finally:
            self._error_response = False

    def end_headers(self):
        # Rebuilding can temporarily remove generated files. A cached 404
        # must not keep those files unavailable once packaging has finished.
        if getattr(self, '_error_response', False):
            self.send_header('Cache-Control', 'no-store')
        super().end_headers()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument("--directory", type=Path, help="Explicit static site directory")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    directory = args.directory or (root / 'dist-runtime' if (root / 'dist-runtime' / '.runtime-output').exists() else root / 'dist')
    if not (directory / 'index.html').exists():
        parser.error("Package the streaming viewer first with: python tools/package_runtime.py")
    server = ThreadingHTTPServer(("127.0.0.1", args.port), partial(ViewerHandler, directory=str(directory)))
    print(f"Struct viewer: http://127.0.0.1:{args.port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
