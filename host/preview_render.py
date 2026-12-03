# -*- coding: utf-8 -*-
"""把 DXF / PDF 渲染成可预览的图，供资产台浮层显示。

调用约定（仅供 host/preview.js 使用）：
    python preview_render.py <in.dxf> <out.svg>              # CAD：出单张 SVG
    python preview_render.py --pdf <in.pdf> <outdir>          # PDF：每页一张 PNG

成功时 stdout 输出一行 JSON：
    CAD ：{"ok":true,"entities":N,"ms":M}
    PDF ：{"ok":true,"pages":N,"sizes":[[w,h],...],"ms":M}
失败时 stdout 输出 {"ok":false,"error":"..."}，退出码 1。

要点：
  * CAD 不依赖 matplotlib / PyMuPDF，只用 ezdxf 自带的 SVG 后端（纯核心依赖）。
  * PDF 用 pypdfium2（PDFium 绑定，比依赖 Electron 自带阅读器可靠：
    后者受 webPreferences.plugins 开关影响，关掉就是一片空白）。
  * 深色背景沿用 ezdxf 默认（老板确认默认即可看图）。
"""
import json
import os
import sys
import time

# 单次最多渲这么多页：再多的 PDF 也不是「看一眼」的场景，
# 全量转 PNG 会把响应体和内存一起拖垮。
MAX_PDF_PAGES = 12
PDF_RENDER_SCALE = 2


def render_cad(src: str, dst: str) -> int:
    t0 = time.time()
    import ezdxf
    from ezdxf.addons.drawing import Frontend, RenderContext
    from ezdxf.addons.drawing import layout as laymod
    from ezdxf.addons.drawing.svg import SVGBackend

    doc = ezdxf.readfile(src)
    msp = doc.modelspace()
    count = len(list(msp))
    backend = SVGBackend()
    Frontend(RenderContext(doc), backend).draw_layout(msp, finalize=True)
    svg = backend.get_string(laymod.Page(0, 0))
    tmp = dst + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(svg)
    os.replace(tmp, dst)
    print(json.dumps({
        "ok": True,
        "entities": count,
        "bytes": os.path.getsize(dst),
        "ms": int((time.time() - t0) * 1000),
    }, ensure_ascii=False))
    return 0


def render_pdf(src: str, outdir: str) -> int:
    t0 = time.time()
    import pypdfium2 as pdfium

    doc = pdfium.PdfDocument(src)
    total = len(doc)
    if total <= 0:
        doc.close()
        print(json.dumps({"ok": False, "error": "pdf-has-no-page"}, ensure_ascii=False))
        return 1
    limit = min(total, MAX_PDF_PAGES)
    os.makedirs(outdir, exist_ok=True)
    sizes = []
    for i in range(limit):
        page = doc[i]
        bitmap = page.render(scale=PDF_RENDER_SCALE)
        pil = bitmap.to_pil()
        sizes.append([int(pil.size[0]), int(pil.size[1])])
        pil.save(os.path.join(outdir, "page-%02d.png" % (i + 1)))
    doc.close()
    print(json.dumps({
        "ok": True,
        "pages": total,
        "rendered": limit,
        "sizes": sizes,
        "ms": int((time.time() - t0) * 1000),
    }, ensure_ascii=False))
    return 0


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    argv = sys.argv[1:]
    if len(argv) < 2:
        print(json.dumps({"ok": False, "error": "usage: preview_render.py <in.dxf> <out.svg> | --pdf <in.pdf> <outdir>"}))
        return 1
    try:
        if argv[0] == "--pdf":
            if len(argv) < 3:
                print(json.dumps({"ok": False, "error": "usage: preview_render.py --pdf <in.pdf> <outdir>"}))
                return 1
            return render_pdf(argv[1], argv[2])
        return render_cad(argv[0], argv[1])
    except Exception as exc:  # noqa: BLE001 - 任何失败都要变成可读 JSON
        print(json.dumps({
            "ok": False,
            "error": "%s: %s" % (type(exc).__name__, str(exc)[:300]),
        }, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
