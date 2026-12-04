# -*- coding: utf-8 -*-
"""把 DXF / PDF 渲染成可预览的图，供资产台浮层显示。

调用约定（仅供 host/preview.js 使用）：
    python preview_render.py <in.dxf> <out.svg>              # CAD：出单张 SVG
    python preview_render.py --pdf <in.pdf> <outdir>          # PDF：每页一张 PNG
    python preview_render.py --pdf <in.pdf> <outdir> --office excel|word --mode fit|full

成功时 stdout 输出一行 JSON：
    CAD ：{"ok":true,"entities":N,"ms":M}
    PDF ：{"ok":true,"pages":N,"sizes":[[w,h],...],"ms":M}
          带 --office/--mode 时额外带 "crops":[[x,y,w,h],...]（相对整页的归一化裁剪框）
失败时 stdout 输出 {"ok":false,"error":"..."}，退出码 1。

要点：
  * CAD 不依赖 matplotlib / PyMuPDF，只用 ezdxf 自带的 SVG 后端（纯核心依赖）。
  * PDF 用 pypdfium2（PDFium 绑定，比依赖 Electron 自带阅读器可靠：
    后者受 webPreferences.plugins 开关影响，关掉就是一片空白）。
  * 深色背景沿用 ezdxf 默认（老板确认默认即可看图）。

2026-12-04（v1.7.10）新增「分级渲染」：
  老板反馈 Excel / Word 预览「渲染太大」——整页 A4 铺在浮层里，文字缩到看不清。
  现在的策略是分两档：
    · fit（浮层首次打开）：按内容多少自动取景
        - 墨迹占比小（内容稀疏）→ 只渲染有内容的那块，空白裁掉
        - 墨迹占比大（内容密集）→ 只渲染左上角一小块
            · Excel：左上角含表头的那几行几列（看得清字）
            · Word ：左上角 1/8 页面范围（看得清字）
    · full（点「查看完整内容」）：
            · Excel：按内容渲染全（整张表铺开）
            · Word ：按页面渲染（整页版式）
  取景靠「墨迹检测」：先低倍率探针渲一次，量出非白像素的包围盒。
  裁剪用 pypdfium2 的 crop 参数（语义是「从每边切掉多少」，PDF 画布单位，
  左下原点），不是「保留哪个矩形」——踩过这个坑，别改回去。
"""
import json
import os
import sys
import time

# 单次最多渲这么多页：再多的 PDF 也不是「看一眼」的场景，
# 全量转 PNG 会把响应体和内存一起拖垮。
MAX_PDF_PAGES = 12
# PDF 是位图预览，倍率直接决定放大后能不能看清。
# scale 2 时 A3 只有 2382px 宽，缩到面板里显示已经是 3 倍下采样，
# 再放大就成马赛克（老板实测「放大的仍是缩略图」）。
# 提到 4：A3 出 4764px 宽，放大到 6 倍仍然是 1:1，够看标注；单页 PNG 约 1~3 MB。
# 改这里必须同步 preview.js 的 PDF_SCALE_TAG，否则老缓存会继续命中。
PDF_RENDER_SCALE = 4
# 探针倍率：只为量墨迹包围盒，1 倍足够（612x792 的 Letter 页，误差 1px ≈ 1pt）。
PROBE_SCALE = 1.0
# 墨迹判定阈值：像素灰度低于这个值算「有内容」（白底 255，浅灰网格线约 200）。
INK_LEVEL = 246
# 墨迹面积占整页比例超过这个值 → 判定为「内容密集」→ 走左上角取景。
DENSE_FRACTION = 0.30
# 密集时左上角取景范围（占整页比例）。Word 要「左上角 1/8 页面」——
# 1/8 ≈ 0.354 × 0.354，但那宽度切在字中间会断行，这里放宽到 0.46 宽、
# 0.30 高（面积仍约 1/8），保证一行字能完整看到。
DENSE_W = 0.46
DENSE_H = 0.30
# 稀疏时内容块外面留一点边距，别把字贴着裁切线。
CONTENT_MARGIN = 10.0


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


def _ink_bbox(pil):
    """量出页面里「非白内容」的包围盒（像素坐标，左上原点）。

    返回 (x0, y0, x1, y1)；整页全白时返回 None。
    """
    gray = pil.convert("L")
    # 逐像素判墨：灰度 < INK_LEVEL 视为有内容（文字、表格线、边框都算）。
    mask = gray.point(lambda p: 255 if p < INK_LEVEL else 0, mode="1")
    box = mask.getbbox()
    if box is None:
        return None
    return box


def _pick_crop(bbox, page_w, page_h, dense, office, mode):
    """决定裁哪一块。返回 PDF 画布单位（左上原点）的 (x, y, w, h)。

    三种取景，对应老板的三条要求：
      · Excel + full → 按内容渲染全：裁到内容块（整张表铺开，不留大白边）
      · Word  + full → 按页面渲染：整页版式原样，不裁
      · fit 档         → 密集时取左上角（Excel 含标头的几行几列 / Word 1/8 页面），
                         稀疏时裁到内容块
    """
    if mode == "full":
        if office == "word":
            return (0.0, 0.0, page_w, page_h)
        # Excel 按内容渲染全：裁到内容块。
        if bbox is None:
            return (0.0, 0.0, page_w, page_h)
        return _content_crop(bbox, page_w, page_h)
    # ---- fit 档 ----
    if bbox is None:
        return (0.0, 0.0, page_w, page_h)
    if not dense:
        return _content_crop(bbox, page_w, page_h)
    # 密集：只取左上角一小块（Excel 是含表头的几行几列，Word 是 1/8 页面）。
    # 起点贴「内容左上角」而不是页面左上角 —— Word/Excel 都有页边距，
    # 从页面角开始裁会带上大片空白（看着还是「渲染太大」），字反而被挤到右下。
    w = min(page_w, page_w * DENSE_W)
    h = min(page_h, page_h * DENSE_H)
    cx = max(0.0, min(bbox[0], page_w - w))
    cy = max(0.0, min(bbox[1], page_h - h))
    return (cx, cy, w, h)


def _content_crop(bbox, page_w, page_h):
    """只留内容块，四周留一点边距，别把字贴着裁切线。"""
    x0, y0, x1, y1 = bbox
    cx0 = max(0.0, x0 - CONTENT_MARGIN)
    cy0 = max(0.0, y0 - CONTENT_MARGIN)
    cx1 = min(page_w, x1 + CONTENT_MARGIN)
    cy1 = min(page_h, y1 + CONTENT_MARGIN)
    return (cx0, cy0, cx1 - cx0, cy1 - cy0)


def render_pdf(src: str, outdir: str, office: str = "", mode: str = "full") -> int:
    t0 = time.time()
    import pypdfium2 as pdfium

    doc = pdfium.PdfDocument(src)
    total = len(doc)
    if total <= 0:
        doc.close()
        print(json.dumps({"ok": False, "error": "pdf-has-no-page"}, ensure_ascii=False))
        return 1
    limit = min(total, MAX_PDF_PAGES)
    if office and mode == "fit":
        # fit 档只取第一页：浮层首屏就这一张，其余页等「查看完整内容」再看。
        limit = 1
    os.makedirs(outdir, exist_ok=True)
    sizes = []
    crops = []
    for i in range(limit):
        page = doc[i]
        page_w, page_h = float(page.get_size()[0]), float(page.get_size()[1])
        crop = None
        if office:
            # Office 文档：按内容多少决定取景。
            # 先探针量墨迹，量完只渲最终那块 —— 省掉整页大图。
            probe = page.render(scale=PROBE_SCALE).to_pil()
            bbox = _ink_bbox(probe)
            if bbox is not None:
                bx0, by0, bx1, by1 = bbox
                ink_area = (bx1 - bx0) * (by1 - by0)
                page_area = page_w * page_h
                dense = page_area > 0 and (ink_area / page_area) > DENSE_FRACTION
            else:
                dense = False
            crop = _pick_crop(bbox, page_w, page_h, dense, office, mode)
        if crop is None:
            pil = page.render(scale=PDF_RENDER_SCALE).to_pil()
            crops.append([0.0, 0.0, 1.0, 1.0])
        else:
            cx, cy, cw, ch = crop
            # pypdfium2 的 crop 是「从四边各切掉多少」，且原点在左下。
            # 保留矩形 = 左边切 cx、上面切 cy（画布单位）、
            # 右边切 page_w - (cx+cw)、下面切 page_h - (cy+ch)。
            cut_left = cx
            cut_top = cy
            cut_right = max(0.0, page_w - (cx + cw))
            cut_bottom = max(0.0, page_h - (cy + ch))
            pil = page.render(
                scale=PDF_RENDER_SCALE,
                crop=(cut_left, cut_bottom, cut_right, cut_top),
            ).to_pil()
            # 归一化裁剪框（相对整页），前端批注换算要用。
            crops.append([
                round(cx / page_w, 6),
                round(cy / page_h, 6),
                round(cw / page_w, 6),
                round(ch / page_h, 6),
            ])
        sizes.append([int(pil.size[0]), int(pil.size[1])])
        pil.save(os.path.join(outdir, "page-%02d.png" % (i + 1)))
    doc.close()
    result = {
        "ok": True,
        "pages": total,
        "rendered": limit,
        "sizes": sizes,
        "ms": int((time.time() - t0) * 1000),
    }
    if office:
        result["crops"] = crops
        result["office"] = office
        result["mode"] = mode
    print(json.dumps(result, ensure_ascii=False))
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
            office = ""
            mode = "full"
            rest = argv[3:]
            while rest:
                flag = rest.pop(0)
                if flag == "--office" and rest:
                    office = rest.pop(0)
                elif flag == "--mode" and rest:
                    mode = rest.pop(0)
            return render_pdf(argv[1], argv[2], office=office, mode=mode)
        return render_cad(argv[0], argv[1])
    except Exception as exc:  # noqa: BLE001 - 任何失败都要变成可读 JSON
        print(json.dumps({
            "ok": False,
            "error": "%s: %s" % (type(exc).__name__, str(exc)[:300]),
        }, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
