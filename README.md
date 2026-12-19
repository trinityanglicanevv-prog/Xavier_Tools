# Xavier's Map Tools — Windows builds

Two double-click Windows programs, no Python install needed:

- **UniversalImageConverter.exe** — converts images and PDFs between
  PNG / JPEG / TIFF / BMP / GIF / WEBP / PDF (source: `converter/converter.py`).
- **TimeLayers.exe** — the Time Layers map app. It serves the bundled web
  app on localhost and opens it in the default browser; a small window
  stays up while it runs (source: `map/launcher.py`, app in `map/app/`).

## Building

GitHub Actions (`.github/workflows/build.yml`) builds both exes on a
Windows runner with PyInstaller on every push, and again on demand via
"Run workflow". Download them from the run's **xavier-map-tools-exes**
artifact.

Note: the exes are unsigned, so Windows SmartScreen may warn on first
run — choose "More info" → "Run anyway".
