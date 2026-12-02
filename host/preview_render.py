# -*- coding: utf-8 -*-
"""把 DXF 渲染成 SVG，供资产台预览。

调用约定（仅供 host/preview.js 使用）：
    python preview_render.py <in.dxf> <out.svg>

成功时 stdout 输出一行 JSON：{"ok":true,"entities":N,"ms":M}
失败时 stdout 输出 {"ok":false,"error":"..."}，退出码 1。

要点：
  * 不依赖 matplotlib / PyMuPDF，只用 ezdxf 自带的 SVG 后端（纯核心依赖）。
  * 深色背景沿用 ezdxf 默认（老板确认默认即可看图）。
  * 块引用、HATCH、标注由 Frontend 统一展开，不需要自己递归。
"""
import json
import os
import sys
import time


def main() -> int:
    sys.stdout.reconfigure(encoding="utf-8")
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "usage: preview_render.py <in.dxf> <out.svg>"}))
        return 1
    src, dst = sys.argv[1], sys.argv[2]
    t0 = time.time()
    try:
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
    except Exception as exc:  # noqa: BLE001 - 任何失败都要变成可读 JSON
        print(json.dumps({
            "ok": False,
            "error": "%s: %s" % (type(exc).__name__, str(exc)[:300]),
        }, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
