<p align="center"><img src="assets/woof_large_850.png" alt="Woof" height="360"></p>

# Woof — See your Photo Gallery in your AI assistant

[![Status: Early Preview](https://img.shields.io/badge/status-early%20preview-orange)](#status)

[![macOS](https://img.shields.io/badge/macOS-supported-success?logo=apple&logoColor=white)](#status) [![Linux](https://img.shields.io/badge/Linux-supported-success?logo=linux&logoColor=white)](#status) [![Windows](https://img.shields.io/badge/Windows-supported-success?logo=windows&logoColor=white)](#status)

[![MCP Server](https://badge.mcpx.dev?type=server)](https://modelcontextprotocol.io/) [![uv](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/astral-sh/uv/main/assets/badge/v0.json)](https://github.com/astral-sh/uv)

mcp-name: io.github.ouestcharlie/ouestcharlie-woof

Woof is the photo and video gallery companion to your **your AI harness** (aka. AI assistant like Claude Desktop, Goose, VS Code / GitHub Copilot...). It complements those powerful tools with a searchable **gallery**. Your photos and videos remain exactly where they are — on your own drives (local or mounted).

No cloud subscription. No proprietary lock-in. Your library, your way.

Woof is the **MCP App** frontend to **"Où est Charlie ?"**  ("Where is Wally?" in French), a full AI native framework to manage your photos and videos.

## What makes it different

Most photo managers lock your library into a cloud service (Google Photos, iCloud) or require a database server that becomes a single point of failure. Woof takes a different approach:

- **Conversation as your gallery.** Woof connects to your AI assistant (Claude Desktop, Goose, VS Code / GitHub Copilot…) and turns it into a full photo browser. Ask in plain language, get results inline. No separate app to learn.
- **Privacy by design.** Only metadata travels to your AI assistant — your actual photos are served locally by Woof. Your pictures are never uploaded to any AI service unless you explicitly ask.
- **No database lock-in.** Metadata lives as XMP sidecar files right next to your photos, plus lightweight JSON manifests. Move a drive, copy a folder — your entire organization travels with your photos.
- **Open formats, forever.** XMP is an ISO standard. JSON is universal. AVIF is royalty-free. Every tool you already use — Lightroom, darktable, ExifTool — can read your metadata today and long after OuEstCharlie is gone.
- **Your photos are never touched.** Woof reads your library as-is. It never modifies, moves, or deletes your original files. It also honors existing XMP metadata from Lightroom, darktable, or any other tool — rather than overwriting it.
- **Works with your existing folder structure.** Just point Woof at your photos folder. No migration, no reorganization required.

> **More about OuEstCharlie and Woof on the [OuEstCharlie Blog](https://ouestcharlie.github.io)**

---

## Installation and first steps

> **See [OuEstCharlie Woof install and first steps](https://ouestcharlie.github.io/2026/04/01/ouestcharlie-woof-install-first-steps/)**

Every install runs the same command, which starts Woof from PyPI:

```bash
uv tool run --python 3.14 --from ouestcharlie-woof@latest woof-bridge
```

**Prerequisite:** [uv](https://docs.astral.sh/uv/getting-started/installation/), except for the Claude
Desktop extension, which runs on the uv that Claude Desktop ships. On macOS, also
`brew install inih brotli gettext`.

| You use | Install | Includes |
|---|---|---|
| Claude Cowork (paid plan) | **Plugin** `woof-photo-workflows` from the `ouestcharlie/ouestcharlie-woof` marketplace, or the `.plugin` file from the [releases](https://github.com/ouestcharlie/ouestcharlie-woof/releases) | Server and skills |
| VS Code / GitHub Copilot | The same plugin (`chat.plugins.enabled`, then **Chat: Manage Plugin Marketplace** › **Add Marketplace** › `ouestcharlie/ouestcharlie-woof`) | Server and skills |
| Claude Desktop Chat tab, or the Free plan | **`.mcpb`** desktop extension from the [releases](https://github.com/ouestcharlie/ouestcharlie-woof/releases) (Settings › Desktop app › Extensions) | Server |
| Goose | Extension running the command above; skills copied to `~/.agents/skills/` from [`plugins/woof-photo-workflows/skills`](plugins/woof-photo-workflows/skills) | Server, skills |
| Cursor, LM Studio, others | The command above in the host's MCP config | Server |

A plugin's server doesn't run in the Claude Desktop Chat tab, hence the `.mcpb` there. Install
Woof one way only per app: two installs connect it twice. See the
[plugin README](plugins/woof-photo-workflows/README.md) for details.

---

## Status

Woof is an **early preview**. It works well today for browsing and searching a local photo library.

<p align="center"><img src="assets/screenshot_vscode_2026-08-25.jpg" alt="Woof in VSCode" height="500"></p>
<p align="center"><i>Ouestcharlie Woof photo gallery inside VSCode, an alternative to Claude CoWork for techies</i></p>


### Current features

| Feature | Notes |
|---|---|
| Compatible with Claude Desktop, Goose, VS Code| Any desktop application with MCP App support|
| Available on MacOs, Windows, Linux| Python packages are built and released in Pypi |
| Local filesystem indexing | Files must be locally synced |
| Photos (JPEG, PNG, TIFF, WebP, GIF, BMP, JPEG XL, HEIC, AVIF, RAW) | See [supported formats](#supported-photo-formats) here below |
| Video support (MOV, MP4) ||
| Gallery view as grid or preview | Photo details on preview |
| Image thumbnails and previews | Optimized for display |
| Search description, tags, rating, date, partition | full text search on description |
| Hierarchical tags (`Places\|Europe\|France`), shared with darktable and Lightroom | search a whole branch or a tag at any level; darktable's own tags are left out |
| Search photo features (date, dimensions, aspect ratio, GPS bounding box) | portrait, landscape or panorama, with the camera's rotation taken into account |
| Search video features (duration, dimensions, GPS bounding box) |  |
| Search camera features (make, model, aperture, lens) | | 
| Sort ascending or descending on any field |  |
| Change detection / automatic re-indexing | Partial — added and removed pictures, and sidecars edited by other tools (darktable, digiKam…); indexing is not yet triggered automatically |

#### Supported photo formats

| Group | Extensions |
|---|---|
| Standard | `.jpg` `.jpeg` `.png` `.tif` `.tiff` `.webp` `.gif` `.bmp` `.jxl` |
| HEIF | `.heic` `.heif` `.hif` `.avif` |
| RAW | `.cr2` `.cr3` `.crw` `.nef` `.nrw` `.arw` `.srf` `.sr2` `.dng` `.raf` `.orf` `.rw2` `.rwl` `.pef` `.srw` `.erf` `.3fr` `.fff` `.iiq` `.mos` |
| Video | `.mov` `.mp4` |

Animated GIF and WebP files and multi-page TIFF files show their first frame. RAW support also depends on the camera model: a few models are not recognized yet. To ask for a format or a camera, [open an issue](https://github.com/ouestcharlie/ouestcharlie-woof/issues).

### Planned features

| Feature |
|---|
| Albums and smart filters |
| Share pictures with host (Claude Desktop, ChatGPT, Goose…) |
| Enrichment agents (faces, scene recognition) |
| Mobile companion app |
| Native cloud libraries (S3, OneDrive, GCS…) |

---

## Privacy Policy

Woof is designed with privacy as a core principle.

- **Data collected**: Only photo metadata (EXIF, GPS coordinates, camera make/model, dates, file paths) is read and indexed. No account or personal information is collected.
- **Data storage**: All metadata is stored locally on your own device as XMP sidecar files and JSON manifests alongside your photos. No data is stored on any remote server.
- **AI assistant**: Only metadata is sent to your AI assistant (Claude, ChatGPT, Goose…) when you perform a search. Thumbnails and previews remain in the MCP App gallery widgets: they are served by Woof from your machine (loopback only) and never pass through the assistant. Your original photo files are never uploaded to any AI service unless you explicitly share them.
- **Third parties**: No metadata or usage data is shared with any third party.
- **Retention**: All data remains under your full control. Deleting the XMP sidecars and `.ouestcharlie/` folders from your photo library completely removes all Woof metadata.

For privacy questions, please [open an issue](https://github.com/ouestcharlie/ouestcharlie-woof/issues).

---

## Support

**Bug reports and feature requests**: [GitHub Issues](https://github.com/ouestcharlie/ouestcharlie-woof/issues)

---

## Developers' corner

For developer and architecture documentation, see [README_DEV.md](README_DEV.md).

### Contributing

See the [Contributing section in OuEstCharlie](https://github.com/ouestcharlie/ouestcharlie#contributing)

---

## License

[MIT license](LICENCE)
