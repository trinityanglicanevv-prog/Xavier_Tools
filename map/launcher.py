"""Time Layers launcher — double-click friendly.

Serves the bundled Time Layers web app on http://localhost:8077 and opens
it in the default browser. A small window stays up while the map runs;
closing it (or pressing Stop) shuts the server down.
"""
import http.server
import os
import sys
import threading
import webbrowser
from functools import partial

PORTS = (8077, 8078, 8079)


def app_dir():
    if getattr(sys, "frozen", False):
        return os.path.join(sys._MEIPASS, "mapapp")
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "app")


def start_server(directory):
    handler = partial(http.server.SimpleHTTPRequestHandler, directory=directory)
    last_err = None
    for port in PORTS:
        try:
            server = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
            return server, port
        except OSError as e:
            last_err = e
    raise RuntimeError(f"Could not find a free port: {last_err}")


def main():
    import tkinter as tk

    directory = app_dir()
    server, port = start_server(directory)
    url = f"http://localhost:{port}/"
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    threading.Timer(0.8, lambda: webbrowser.open(url)).start()

    root = tk.Tk()
    root.title("Time Layers")
    root.geometry("380x170")
    root.resizable(False, False)
    tk.Label(root, text="Time Layers is running.",
             font=("Segoe UI", 12, "bold")).pack(pady=(16, 2))
    tk.Label(root, text="Your browser should open to the map.\n"
                        "Keep this window open while you use it —\n"
                        "close it when you're done.",
             font=("Segoe UI", 10)).pack(pady=(0, 10))
    btns = tk.Frame(root)
    btns.pack()
    tk.Button(btns, text="Open the map", width=14,
              command=lambda: webbrowser.open(url)).pack(side="left", padx=4)

    def stop():
        server.shutdown()
        root.destroy()

    tk.Button(btns, text="Stop", width=14, command=stop).pack(side="left", padx=4)
    root.protocol("WM_DELETE_WINDOW", stop)
    root.mainloop()


if __name__ == "__main__":
    main()
