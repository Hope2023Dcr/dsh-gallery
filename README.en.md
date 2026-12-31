# Output Gallery · DSH Plugin

English | [简体中文](README.md)

**No more black-box agent runs.** Images, files, audio and video show up in the DSH right sidebar the moment they hit disk — and if something is off, circle it and tell the agent on the spot.

> 🎬 4-minute walkthrough (Chinese): [Bilibili · 产出台](https://www.bilibili.com/video/BV1ea1fzsERd/)

![Output Gallery overview](docs/screenshots/00-hero.jpg)

## What it solves

By default DSH only lists file paths when a task finishes. You find out the third image went off-track after everything is done, and you have to redo the work.

Output Gallery turns the output folder into a live gallery in the sidebar: **see it as it's generated, inspect it in place, write feedback right back.**

## Highlights

- **Live on write**: images, documents, audio and video refresh automatically — no need to wait for the task to end. "Current chat" shows outputs from this conversation only; "Global assets" groups everything by conversation.
- **References inline**: images the agent has read (references) are no longer a separate section. They sit in the main list with a "Reference" badge and are sorted by when the chat read them, so old files are not pushed to the bottom. "Current chat" and "Global assets" follow the same rule.
- **Open almost anything**: image zoom, crop and before/after compare; PDF, CAD drawings and STL / OBJ / DAE models preview in place; Word / Excel / PPT / SVG open in DSH's native right panel; audio/video play, frame capture and clip selection work inside the panel.
- **Tags and feedback**: final / draft / reference / unknown are auto-classified and can be changed manually (changes stick). Tag changes and region annotations collect in a feedback basket — **draft only; nothing is sent until you click send**.
- **Image helpers**: export ComfyUI-ready RGBA masks from a region; frame capture, image crop and audio/video clip selection in one pass.
- **Readable by the agent**: three read-only tools let the agent find assets by title or keyword, know which image you are viewing, and read the region you selected.

## UI

**Current chat**: live on write; the filter tabs on top narrow the list in one click; the ✎ button on each card changes its tag.

![Current chat: filters and manual tags](docs/screenshots/01-current-chat.png)

**Global assets**: grouped by conversation, current chat on top; jump back to any conversation from an asset.

![Global assets: grouped by conversation](docs/screenshots/02-global-assets.png)

## Install

Search `dsh-gallery` in the DSH plugin page, or:

```bash
npm i dsh-gallery
```

Offline: unzip the package and run `node install.mjs` in the folder, then restart DSH.

> After installing, **fully quit DSH (including the tray icon) and reopen it** — refreshing the page is not enough.

## Usage

1. Click `▦` at the bottom of the left sidebar (or next to the input box) to open Output Gallery.
2. If the first launch says the folder does not exist, pick your output folder in **⚙ Settings**; `DSH产出` is detected by default.
3. Switch between "Current chat / Global assets" and "Images / Files / Audio & video".
4. New files appear without manual refresh; hit "Refresh" if you want to be sure.

## FAQ

**A new image does not show up?**
Click "Refresh" first; if it still does not appear, fully quit and reopen DSH (the host half only loads at startup). The panel header includes a refresh-pipeline self-check that turns red with a reason when something is wrong.

**Clicking a file does nothing / cannot open?**
SVG and Office documents open in DSH's native right panel; CAD, PDF and 3D models preview in the plugin overlay; other files can be opened with a local app from the right-click menu.

**How are "latest batch" and "references" shown?**
Since 1.7.6 there is no separate section: the old pinned batch area is gone and references (images the agent read, e.g. screenshots in a temp folder) also sit in the main list with a "Reference" badge on the card. External outputs and references are sorted by when the chat read them (newest first), while files inside the output root use file modification time. References are read-only, do not count as outputs, and "deleting" one only hides it — the original file is kept.

**Will it send messages to the agent by itself?**
No. Feedback is only written as a draft in the input box; sending is always your click.

**Where is data stored?**
Assets stay on your machine under `<DSH_HOME>`; nothing is uploaded or sent automatically. When checking for updates, the version number is queried through the DSH plugin manager on the npm registry; a new version is installed only when you click "Update" on the prompt bar ("Later" / "Skip this version" are available), and nothing is downloaded or installed otherwise.

## Compatibility

- DSH desktop or web edition on Windows / macOS / Linux.
- Requires Node 20+; no third-party npm dependencies.
- "Current chat" output detection relies on the DSH session log format; if a major DSH upgrade breaks it, all other features keep working.

### Optional local tools

These tools are **not bundled** with the plugin and are invoked on demand. When one is missing, only the related feature is unavailable; everything else keeps working:

| Tool | Used for | Lookup order | When missing |
|---|---|---|---|
| `ffmpeg` / `ffprobe` | Audio/video clip selection and trimming (playback does not need them) | `DSH_GALLERY_FFMPEG` env → common install folders → `PATH` | Clip/trim fails with an error; without `ffprobe`, duration verification is skipped and the stream-copy result is used |
| Python + `Pillow`, `numpy` | Region mask export, region crop | `DSH_PYTHON` env → DSH bundled runtime → `PATH` | Mask export / region crop unavailable |
| Python + `ezdxf` | DXF / DWG drawing preview | `DSH_GALLERY_PYTHON` / `DSH_GALLERY_LIBS` env → `~/.dsh/gallery-libs` → `previewLibs` in settings | Drawing preview unavailable; the card can still open with a local app |
| AutoCAD `accoreconsole` | DWG → DXF conversion (preview prerequisite) | `DSH_GALLERY_ACCORECONSOLE` env / `previewAccoreconsole` in settings → auto-detected under `C:\Program Files\Autodesk` and similar | Only DWG preview unavailable; DXF is unaffected |

## Development and license

Source: [Hope2023Dcr/dsh-gallery](https://github.com/Hope2023Dcr/dsh-gallery)

- `client.js`: sidebar UI (build artifact)
- `index.js` + `host/`: scanning, preview, routing and agent tools
- Changes to `client.js` take effect on page refresh; changes to `host/` require restarting DSH.

MIT License — use, modify and redistribute freely.
