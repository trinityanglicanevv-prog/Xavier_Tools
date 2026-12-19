"""Time Layers launcher.

Starts a tiny local web server for the bundled Time Layers app and opens it
in the default browser. A small window stays open while the map is running;
closing it (or pressing Stop) shuts the server down.

Note: a windowed (no-console) frozen build has sys.stdout/sys.stderr set to
None, and http.server logs every request to sys.stderr — which used to kill
each request before any bytes were sent (browsers showed ERR_EMPTY_RESPONSE).
So: streams are redirected to a log file first, and the request handler logs
to that file instead of stderr.
"""

import functools
import http.server
import os
import sys
import threading
import urllib.request
import webbrowser

import tkinter as tk

PORTS = (8077, 8078, 8079)


def base_dir():
    if getattr(sys, "frozen", False):
        return os.path.dirname(sys.executable)
    return os.path.dirname(os.path.abspath(__file__))


def app_dir():
    if getattr(sys, "frozen", False):
        return os.path.join(sys._MEIPASS, "mapapp")
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "app")


LOG_PATH = os.path.join(base_dir(), "TimeLayers.log")
_log_file = None


def open_log():
    global _log_file
    if _log_file is None:
        try:
            _log_file = open(LOG_PATH, "a", buffering=1, encoding="utf-8")
        except OSError:
            _log_file = open(os.devnull, "w", buffering=1)
    return _log_file


def fix_streams():
    log = open_log()
    if sys.stdout is None:
        sys.stdout = log
    if sys.stderr is None:
        sys.stderr = log


class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        try:
            open_log().write("%s - %s\n" % (self.address_string(), format % args))
        except Exception:
            pass


def start_server(directory):
    handler = functools.partial(Handler, directory=directory)
    last_error = None
    for port in PORTS:
        try:
            server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
            return server, port
        except OSError as exc:
            last_error = exc
    raise RuntimeError(f"Could not start the map server: {last_error}")


def self_check(port, root, status):
    """Fetch the page from our own server and report the result in the window,
    so a serving problem is visible in plain words instead of a blank tab."""
    url = f"http://127.0.0.1:{port}/"
    try:
        with urllib.request.urlopen(url, timeout=10) as response:
            body = response.read().decode("utf-8", "replace")
        if response.status == 200 and "Time Layers" in body:
            message = f"Map is running — {url}\n(also in the browser tab that opened)"
        else:
            message = "The server answered but the page looks wrong.\nDetails are in TimeLayers.log, next to the program."
            open_log().write(f"self-check: status={response.status} bytes={len(body)}\n")
    except Exception as exc:
        message = f"The map server is not answering.\n{exc}\nDetails are in TimeLayers.log, next to the program."
        open_log().write(f"self-check failed: {exc!r}\n")

    def apply():
        status.config(text=message)

    root.after(0, apply)


def main():
    fix_streams()
    open_log().write("--- Time Layers starting ---\n")
    directory = app_dir()
    server, port = start_server(directory)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    url = f"http://127.0.0.1:{port}/"
    open_log().write(f"serving {directory} at {url}\n")

    root = tk.Tk()
    root.title("Time Layers")
    root.geometry("380x190")
    root.resizable(False, False)

    tk.Label(root, text="Time Layers", font=("Segoe UI", 16, "bold")).pack(pady=(16, 2))
    status = tk.Label(
        root,
        text="Starting the map server…",
        font=("Segoe UI", 10),
        wraplength=340,
        justify="center",
    )
    status.pack(pady=(0, 6))
    tk.Label(
        root,
        text="Keep this window open while using the map.\nClosing it stops the map.",
        font=("Segoe UI", 9),
        fg="#555555",
    ).pack()

    def reopen():
        webbrowser.open(url)

    def stop():
        server.shutdown()
        root.destroy()

    buttons = tk.Frame(root)
    buttons.pack(pady=10)
    tk.Button(buttons, text="Open the map", width=14, command=reopen).pack(side="left", padx=6)
    tk.Button(buttons, text="Stop", width=10, command=stop).pack(side="left", padx=6)

    root.protocol("WM_DELETE_WINDOW", stop)
    threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    threading.Thread(target=self_check, args=(port, root, status), daemon=True).start()
    root.mainloop()


if __name__ == "__main__":
    main()
