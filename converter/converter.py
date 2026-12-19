#!/usr/bin/env python3
"""Universal Image Converter - a simple bulk image/PDF converter.

Convert between PNG, JPEG, TIFF, BMP, GIF, WEBP and PDF.
- Pick individual files, pick many at once, or point it at a whole folder.
- Split multi-page TIFFs/PDFs into one file per page.
- Keep each file's pages together (TIFF/PDF output).
- Or combine everything into a single PDF or TIFF.

Needs: Pillow and PyMuPDF  (pip install pillow pymupdf)
Run:   python converter.py
"""

import os
import queue
import shutil
import sys
import threading
import traceback
from io import BytesIO

from PIL import Image, ImageSequence

try:
    import pymupdf  # PyMuPDF, for reading/rendering PDFs
except ImportError:  # older installs expose it as "fitz"
    import fitz as pymupdf

# --------------------------------------------------------------------------
# Conversion engine (no GUI in here, so it can be tested on its own)
# --------------------------------------------------------------------------

IMAGE_INPUT_EXTS = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp",
                    ".gif", ".webp", ".ico", ".ppm", ".pgm", ".tga"}
INPUT_EXTS = IMAGE_INPUT_EXTS | {".pdf"}

OUTPUT_FORMATS = {  # label -> (extension, PIL format name)
    "PNG": (".png", "PNG"),
    "JPEG": (".jpg", "JPEG"),
    "TIFF": (".tif", "TIFF"),
    "BMP": (".bmp", "BMP"),
    "GIF": (".gif", "GIF"),
    "WEBP": (".webp", "WEBP"),
    "PDF": (".pdf", "PDF"),
}
MULTIPAGE_FORMATS = {"TIFF", "PDF"}  # formats that can hold many pages


def is_supported(path):
    return os.path.splitext(path)[1].lower() in INPUT_EXTS


def collect_from_folder(folder, recursive=False):
    """All supported files in a folder (optionally including subfolders)."""
    found = []
    if recursive:
        for root, _dirs, files in os.walk(folder):
            for name in sorted(files):
                p = os.path.join(root, name)
                if is_supported(p):
                    found.append(p)
    else:
        for name in sorted(os.listdir(folder)):
            p = os.path.join(folder, name)
            if os.path.isfile(p) and is_supported(p):
                found.append(p)
    return found


def load_pages(path, pdf_dpi=200):
    """Return a list of PIL Images, one per page/frame of the input file."""
    ext = os.path.splitext(path)[1].lower()
    if ext == ".pdf":
        pages = []
        doc = pymupdf.open(path)
        try:
            for page in doc:
                pix = page.get_pixmap(dpi=pdf_dpi)
                pages.append(Image.open(BytesIO(pix.tobytes("png"))).copy())
        finally:
            doc.close()
        return pages
    im = Image.open(path)
    pages = []
    try:
        for frame in ImageSequence.Iterator(im):
            pages.append(frame.copy())
    finally:
        im.close()
    return pages


def _flatten(img, bg=(255, 255, 255)):
    """Put a transparent image onto a solid background (for JPEG/BMP)."""
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        base = Image.new("RGBA", rgba.size, bg + (255,))
        return Image.alpha_composite(base, rgba).convert("RGB")
    if img.mode != "RGB":
        return img.convert("RGB")
    return img


def _prepare(img, pil_format):
    if pil_format in ("JPEG", "BMP"):
        return _flatten(img)
    if pil_format == "PDF":
        return _flatten(img) if img.mode not in ("RGB", "L") else img
    return img


def _unique_path(path):
    """If path exists, add _1, _2, ... until it doesn't."""
    if not os.path.exists(path):
        return path
    stem, ext = os.path.splitext(path)
    n = 1
    while os.path.exists(f"{stem}_{n}{ext}"):
        n += 1
    return f"{stem}_{n}{ext}"


def _save_pages(pages, out_path, pil_format, quality):
    """Save a list of pages as one (possibly multi-page) file."""
    pages = [_prepare(p, pil_format) for p in pages]
    kwargs = {}
    if pil_format == "JPEG":
        kwargs["quality"] = quality
    if pil_format == "WEBP":
        kwargs["quality"] = quality
    if pil_format in MULTIPAGE_FORMATS and len(pages) > 1:
        kwargs["save_all"] = True
        kwargs["append_images"] = pages[1:]
    pages[0].save(out_path, pil_format, **kwargs)


def convert_one(src, out_dir, out_label, mode, quality=90, pdf_dpi=200):
    """Convert one input file. Returns a list of output paths created.

    mode: "together" - one output per input (pages stay together when the
                       output format allows; otherwise pages split)
          "split"    - one output per page
    """
    ext, pil_format = OUTPUT_FORMATS[out_label]
    stem = os.path.splitext(os.path.basename(src))[0]
    os.makedirs(out_dir, exist_ok=True)

    # PDF -> PDF with pages kept together: a straight copy is lossless.
    if (mode == "together" and out_label == "PDF"
            and os.path.splitext(src)[1].lower() == ".pdf"):
        dst = _unique_path(os.path.join(out_dir, stem + ext))
        shutil.copyfile(src, dst)
        return [dst]

    pages = load_pages(src, pdf_dpi=pdf_dpi)
    if not pages:
        raise ValueError("no pages found")

    created = []
    if mode == "together" and out_label in MULTIPAGE_FORMATS:
        dst = _unique_path(os.path.join(out_dir, stem + ext))
        _save_pages(pages, dst, pil_format, quality)
        created.append(dst)
    elif mode == "together" and len(pages) == 1:
        dst = _unique_path(os.path.join(out_dir, stem + ext))
        _save_pages(pages, dst, pil_format, quality)
        created.append(dst)
    else:  # split, or pages that can't live in one file of this format
        for i, page in enumerate(pages, start=1):
            suffix = f"_p{i}" if len(pages) > 1 else ""
            dst = _unique_path(os.path.join(out_dir, stem + suffix + ext))
            _save_pages([page], dst, pil_format, quality)
            created.append(dst)
    return created


def convert_combine(sources, out_dir, out_label, out_name, quality=90,
                    pdf_dpi=200, progress=None):
    """Combine every page of every input into ONE multi-page PDF/TIFF."""
    ext, pil_format = OUTPUT_FORMATS[out_label]
    all_pages = []
    for src in sources:
        all_pages.extend(load_pages(src, pdf_dpi=pdf_dpi))
        if progress:
            progress(src)
    if not all_pages:
        raise ValueError("nothing to combine")
    os.makedirs(out_dir, exist_ok=True)
    dst = _unique_path(os.path.join(out_dir, out_name + ext))
    _save_pages(all_pages, dst, pil_format, quality)
    return [dst]


# --------------------------------------------------------------------------
# GUI
# --------------------------------------------------------------------------

import tkinter as tk
from tkinter import filedialog, messagebox, ttk

FILE_TYPES = [
    ("All supported", "*.png *.jpg *.jpeg *.tif *.tiff *.bmp *.gif "
                      "*.webp *.ico *.ppm *.pgm *.tga *.pdf"),
    ("Images", "*.png *.jpg *.jpeg *.tif *.tiff *.bmp *.gif *.webp *.ico"),
    ("PDF", "*.pdf"),
    ("All files", "*.*"),
]


class ConverterApp(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Universal Image Converter")
        self.geometry("720x620")
        self.minsize(640, 540)
        self.files = []          # queued input paths
        self.events = queue.Queue()
        self.converting = False
        self._build()
        self.after(100, self._poll)

    # -- layout ------------------------------------------------------------
    def _build(self):
        pad = {"padx": 10, "pady": 4}

        top = ttk.LabelFrame(self, text="1.  Choose files to convert")
        top.pack(fill="x", **pad)
        btns = ttk.Frame(top)
        btns.pack(fill="x", padx=8, pady=6)
        ttk.Button(btns, text="Add Files...", command=self.add_files).pack(side="left")
        ttk.Button(btns, text="Add Folder...", command=self.add_folder).pack(side="left", padx=6)
        ttk.Button(btns, text="Remove Selected", command=self.remove_selected).pack(side="left")
        ttk.Button(btns, text="Clear All", command=self.clear_all).pack(side="left", padx=6)
        self.recursive_var = tk.BooleanVar(value=False)
        ttk.Checkbutton(btns, text="Include subfolders",
                        variable=self.recursive_var).pack(side="left", padx=4)

        list_frame = ttk.Frame(top)
        list_frame.pack(fill="both", expand=True, padx=8, pady=(0, 8))
        self.listbox = tk.Listbox(list_frame, selectmode=tk.EXTENDED, height=9)
        scroll = ttk.Scrollbar(list_frame, orient="vertical",
                               command=self.listbox.yview)
        self.listbox.configure(yscrollcommand=scroll.set)
        self.listbox.pack(side="left", fill="both", expand=True)
        scroll.pack(side="right", fill="y")
        self.count_label = ttk.Label(top, text="No files queued")
        self.count_label.pack(anchor="w", padx=8, pady=(0, 6))

        mid = ttk.LabelFrame(self, text="2.  Choose what to make")
        mid.pack(fill="x", **pad)
        row = ttk.Frame(mid)
        row.pack(fill="x", padx=8, pady=6)
        ttk.Label(row, text="Convert to:").pack(side="left")
        self.format_var = tk.StringVar(value="PNG")
        fmt = ttk.Combobox(row, textvariable=self.format_var, state="readonly",
                           width=10, values=list(OUTPUT_FORMATS))
        fmt.pack(side="left", padx=6)
        fmt.bind("<<ComboboxSelected>>", lambda _e: self._sync_options())
        ttk.Label(row, text="Quality (JPEG/WEBP):").pack(side="left", padx=(14, 0))
        self.quality_var = tk.IntVar(value=90)
        ttk.Spinbox(row, from_=10, to=100, textvariable=self.quality_var,
                    width=5).pack(side="left", padx=4)
        ttk.Label(row, text="PDF pages at DPI:").pack(side="left", padx=(14, 0))
        self.dpi_var = tk.IntVar(value=200)
        ttk.Spinbox(row, from_=72, to=600, increment=50,
                    textvariable=self.dpi_var, width=5).pack(side="left", padx=4)

        pages_box = ttk.Frame(mid)
        pages_box.pack(fill="x", padx=8, pady=(0, 4))
        ttk.Label(pages_box, text="Pages:").pack(side="left")
        self.mode_var = tk.StringVar(value="together")
        ttk.Radiobutton(pages_box, text="Keep each file together",
                        variable=self.mode_var, value="together",
                        command=self._sync_options).pack(side="left", padx=6)
        ttk.Radiobutton(pages_box, text="Separate every page",
                        variable=self.mode_var, value="split",
                        command=self._sync_options).pack(side="left")
        ttk.Radiobutton(pages_box, text="Combine ALL into one file",
                        variable=self.mode_var, value="combine",
                        command=self._sync_options).pack(side="left", padx=6)
        name_row = ttk.Frame(mid)
        name_row.pack(fill="x", padx=8, pady=(0, 8))
        self.name_label = ttk.Label(name_row, text="Combined file name:")
        self.name_label.pack(side="left")
        self.combine_name_var = tk.StringVar(value="combined")
        self.name_entry = ttk.Entry(name_row, textvariable=self.combine_name_var,
                                    width=24)
        self.name_entry.pack(side="left", padx=6)

        out = ttk.LabelFrame(self, text="3.  Choose where results go")
        out.pack(fill="x", **pad)
        orow = ttk.Frame(out)
        orow.pack(fill="x", padx=8, pady=6)
        self.out_mode_var = tk.StringVar(value="converted")
        ttk.Radiobutton(orow, text='A "Converted" folder next to the originals',
                        variable=self.out_mode_var, value="converted").pack(side="left")
        ttk.Radiobutton(orow, text="This folder:",
                        variable=self.out_mode_var, value="chosen").pack(side="left", padx=8)
        self.out_dir_var = tk.StringVar()
        ttk.Entry(orow, textvariable=self.out_dir_var, width=30).pack(side="left")
        ttk.Button(orow, text="Browse...", command=self.pick_out_dir).pack(side="left", padx=6)

        bottom = ttk.Frame(self)
        bottom.pack(fill="x", **pad)
        self.convert_btn = ttk.Button(bottom, text="Convert",
                                      command=self.start_convert)
        self.convert_btn.pack(side="left")
        self.progress = ttk.Progressbar(bottom, mode="determinate")
        self.progress.pack(side="left", fill="x", expand=True, padx=10)
        self.open_btn = ttk.Button(bottom, text="Open Output Folder",
                                   command=self.open_output, state="disabled")
        self.open_btn.pack(side="right")

        log_frame = ttk.LabelFrame(self, text="Results")
        log_frame.pack(fill="both", expand=True, **pad)
        self.log = tk.Text(log_frame, height=8, state="disabled", wrap="word")
        lscroll = ttk.Scrollbar(log_frame, orient="vertical",
                                command=self.log.yview)
        self.log.configure(yscrollcommand=lscroll.set)
        self.log.pack(side="left", fill="both", expand=True, padx=(8, 0), pady=6)
        lscroll.pack(side="right", fill="y", pady=6)
        self.last_out_dir = None
        self._sync_options()

    # -- file list ---------------------------------------------------------
    def _refresh_count(self):
        n = len(self.files)
        self.count_label.config(
            text="No files queued" if n == 0 else f"{n} file(s) queued")

    def _add_paths(self, paths):
        added = 0
        for p in paths:
            if p not in self.files and os.path.isfile(p):
                self.files.append(p)
                self.listbox.insert("end", p)
                added += 1
        self._refresh_count()
        return added

    def add_files(self):
        paths = filedialog.askopenfilenames(title="Choose files to convert",
                                            filetypes=FILE_TYPES)
        self._add_paths(list(paths))

    def add_folder(self):
        folder = filedialog.askdirectory(title="Choose a folder of files")
        if not folder:
            return
        found = collect_from_folder(folder, self.recursive_var.get())
        if not found:
            messagebox.showinfo("No files found",
                                "No supported image or PDF files in that folder.")
        self._add_paths(found)

    def remove_selected(self):
        for idx in reversed(self.listbox.curselection()):
            del self.files[idx]
            self.listbox.delete(idx)
        self._refresh_count()

    def clear_all(self):
        self.files.clear()
        self.listbox.delete(0, "end")
        self._refresh_count()

    def pick_out_dir(self):
        folder = filedialog.askdirectory(title="Choose output folder")
        if folder:
            self.out_dir_var.set(folder)
            self.out_mode_var.set("chosen")

    # -- options state -----------------------------------------------------
    def _sync_options(self):
        combine = self.mode_var.get() == "combine"
        state = "normal" if combine else "disabled"
        self.name_entry.config(state=state)
        self.name_label.config(state=state)
        if combine and self.format_var.get() not in MULTIPAGE_FORMATS:
            self.format_var.set("PDF")

    def _out_dir_for(self, src):
        if self.out_mode_var.get() == "chosen" and self.out_dir_var.get():
            return self.out_dir_var.get()
        return os.path.join(os.path.dirname(os.path.abspath(src)), "Converted")

    # -- converting --------------------------------------------------------
    def _log(self, text):
        self.log.config(state="normal")
        self.log.insert("end", text + "\n")
        self.log.see("end")
        self.log.config(state="disabled")

    def start_convert(self):
        if self.converting:
            return
        if not self.files:
            messagebox.showwarning("Nothing to convert",
                                   "Add some files or a folder first.")
            return
        out_label = self.format_var.get()
        mode = self.mode_var.get()
        if mode == "combine" and out_label not in MULTIPAGE_FORMATS:
            messagebox.showwarning(
                "Can't combine into that format",
                "Combining everything into one file needs PDF or TIFF output.")
            return
        try:
            quality = int(self.quality_var.get())
            dpi = int(self.dpi_var.get())
        except (tk.TclError, ValueError):
            messagebox.showwarning("Check numbers", "Quality and DPI must be numbers.")
            return

        jobs = list(self.files)
        self.converting = True
        self.convert_btn.config(state="disabled")
        self.progress.config(maximum=len(jobs), value=0)
        self._log(f"--- Converting {len(jobs)} file(s) to {out_label} ---")
        threading.Thread(target=self._worker,
                         args=(jobs, out_label, mode, quality, dpi),
                         daemon=True).start()

    def _worker(self, jobs, out_label, mode, quality, dpi):
        done = failed = 0
        try:
            if mode == "combine":
                out_dir = (self.out_dir_var.get()
                           if self.out_mode_var.get() == "chosen" and self.out_dir_var.get()
                           else self._out_dir_for(jobs[0]))
                name = self.combine_name_var.get().strip() or "combined"
                try:
                    made = convert_combine(jobs, out_dir, out_label, name,
                                           quality, dpi)
                    done = len(jobs)
                    self.last_out_dir = out_dir
                    self.events.put(("log", f"OK  combined -> {made[0]}"))
                except Exception:
                    failed = len(jobs)
                    self.events.put(("log", "FAILED to combine:\n"
                                            + traceback.format_exc(limit=2)))
                self.events.put(("progress", done + failed))
            else:
                for src in jobs:
                    out_dir = self._out_dir_for(src)
                    try:
                        made = convert_one(src, out_dir, out_label, mode,
                                           quality, dpi)
                        done += 1
                        self.last_out_dir = out_dir
                        for m in made:
                            self.events.put(("log", f"OK  {os.path.basename(src)} -> {m}"))
                    except Exception as exc:
                        failed += 1
                        self.events.put(("log", f"FAILED  {os.path.basename(src)}: {exc}"))
                    self.events.put(("progress", done + failed))
        finally:
            self.events.put(("finished", (done, failed)))

    def _poll(self):
        try:
            while True:
                kind, payload = self.events.get_nowait()
                if kind == "log":
                    self._log(payload)
                elif kind == "progress":
                    self.progress.config(value=payload)
                elif kind == "finished":
                    done, failed = payload
                    self.converting = False
                    self.convert_btn.config(state="normal")
                    self.open_btn.config(
                        state="normal" if self.last_out_dir else "disabled")
                    self._log(f"--- Done. {done} converted, {failed} failed. ---")
        except queue.Empty:
            pass
        self.after(100, self._poll)

    def open_output(self):
        if not self.last_out_dir or not os.path.isdir(self.last_out_dir):
            return
        if sys.platform.startswith("win"):
            os.startfile(self.last_out_dir)  # noqa: S606
        elif sys.platform == "darwin":
            os.system(f'open "{self.last_out_dir}"')
        else:
            os.system(f'xdg-open "{self.last_out_dir}"')


def main():
    app = ConverterApp()
    app.mainloop()


if __name__ == "__main__":
    main()
