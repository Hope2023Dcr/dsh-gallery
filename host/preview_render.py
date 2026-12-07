# -*- coding: utf-8 -*-
"""把 DXF / STL / OBJ / DAE / PDF 渲染成可预览的图，供资产台浮层显示。

调用约定（仅供 host/preview.js 使用）：
    python preview_render.py <in.dxf> <out.svg>              # CAD：出单张 SVG
    python preview_render.py --stl <in.stl> <out.svg>         # STL：正视剪影 SVG
    python preview_render.py --obj <in.obj> <out.svg>         # OBJ：正视剪影 SVG
    python preview_render.py --dae <in.dae> <out.svg>         # DAE：正视剪影 SVG
    python preview_render.py --pdf <in.pdf> <outdir>          # PDF：每页一张 PNG

成功时 stdout 输出一行 JSON：
    CAD ：{"ok":true,"entities":N,"ms":M}
    三维 ：{"ok":true,"kind":"stl|obj|dae","triangles":N,"ms":M}
    PDF ：{"ok":true,"pages":N,"sizes":[[w,h],...],"ms":M}
失败时 stdout 输出 {"ok":false,"error":"..."}，退出码 1。

要点：
  * CAD 不依赖 matplotlib / PyMuPDF，只用 ezdxf 自带的 SVG 后端（纯核心依赖）。
  * PDF 用 pypdfium2（PDFium 绑定，比依赖 Electron 自带阅读器可靠：
    后者受 webPreferences.plugins 开关影响，关掉就是一片空白）。
  * v1.7.4：CAD 强制白底黑线 —— ezdxf 默认按图层原色出图，且背景透明。
  * v1.7.9：STL 走「正视剪影」—— 3D 网格画成线框会糊成黑块（老板的
    biang_1230.stl 有 68196 个三角面，试过等轴测线框/轮廓边提取都不清晰），
    改成把全部三角面投影填充成黑剪影，白底黑形，字形一眼可辨。
    观察方向自动取包围盒最短轴：平板字牌看正面，竖立零件看主面。
    只用标准库（struct），不引入 numpy-stl / trimesh / matplotlib。
  * v1.7.13：OBJ / DAE 沿用 STL 的同一套剪影（老板要求「dae / obj 也和 stl
    一样收录进文件」）。OBJ 纯文本，逐行解析 v/f（支持多边形与负索引）；
    DAE 用标准库 ElementTree 读 COLLADA，按 library_visual_scenes 的
    node 变换把 instance_geometry 的网格贴到世界坐标，再投影成剪影。
    三种格式共用 write_silhouette()，保证卡片 / 浮层观感一致。
  * v1.7.7：兼容脚本直写的极简 DXF（无 $ACADVER / 无子类标记）；
    线宽以 1px 基准落缓存，放大浮层由宿主按 variant 改成 2px。
    v1.7.3 试过黑底白线（ColorPolicy.WHITE + BackgroundPolicy.BLACK），
    老板实测「还是看不清」，改回白底黑线：ColorPolicy.BLACK +
    BackgroundPolicy.WHITE，SVG 自带白色 <rect> 背景、所有实体强制黑色，
    卡片缩略图与放大浮层一致。注意 ezdxf 1.4.5 的 config 要传给 Frontend，
    不是 SVGBackend。
"""
import json
import math
import os
import struct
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
# 三维三角面上限：超过就均匀抽样。再密的网格在卡片尺寸上也分辨不出，
# 却会把 SVG 撑到十几 MB（老板的字模 68196 面已经 4 MB）。
# STL / OBJ / DAE 共用这一上限。
MAX_STL_TRIANGLES = 250000


def read_stl(path: str):
    """读二进制 / ASCII STL，返回三角面顶点列表 [(v0, v1, v2), ...]。

    二进制 STL：80 字节头 + 4 字节面数 + 每面 50 字节（12 float + 2 属性字节）。
    ASCII STL：逐行找 `vertex x y z`，三个一组。两种都只取顶点，不信任文件
    里的法向 —— 剪影投影根本用不到法向，也就不会被写反的法向带偏。
    """
    with open(path, 'rb') as fh:
        data = fh.read()
    if len(data) >= 84:
        count = struct.unpack_from('<I', data, 80)[0]
        if count > 0 and 84 + count * 50 == len(data):
            tris = []
            off = 84
            for _ in range(count):
                v = struct.unpack_from('<12f', data, off)
                off += 50
                tris.append((v[3:6], v[6:9], v[9:12]))
            return tris
    tris = []
    cur = []
    for line in data.decode('utf-8', 'replace').splitlines():
        parts = line.split()
        if len(parts) == 4 and parts[0].lower() == 'vertex':
            try:
                cur.append((float(parts[1]), float(parts[2]), float(parts[3])))
            except ValueError:
                cur = []
                continue
            if len(cur) == 3:
                tris.append(tuple(cur))
                cur = []
    return tris


def write_silhouette(tris, dst: str, kind: str) -> int:
    """三角面 → 白底黑剪影 SVG（正视，自动选包围盒最短轴为观察方向）。

    STL / OBJ / DAE 共用这一段，保证三种三维格式的卡片与浮层观感一致。
    为什么不是线框：3D 网格的三角边在正视投影上会叠成密集网格，
    老板的 68196 面字模实测糊成一团黑块；把所有面直接填成剪影，
    反而一眼能认出字形，放大也仍是矢量锐边。宿主原生打不开三维文件，
    卡片与放大浮层用这份 SVG，外开交给系统关联软件（SketchUp / 3ds Max 等）。
    """
    t0 = time.time()
    total = len(tris)
    if total == 0:
        raise ValueError('%s-has-no-triangle' % kind)
    if total > MAX_STL_TRIANGLES:
        stride = math.ceil(total / MAX_STL_TRIANGLES)
        tris = tris[::stride]

    xs = [v[0] for t in tris for v in t]
    ys = [v[1] for t in tris for v in t]
    zs = [v[2] for t in tris for v in t]
    lo = (min(xs), min(ys), min(zs))
    spans = (max(xs) - lo[0], max(ys) - lo[1], max(zs) - lo[2])
    # 平板字牌（Z 厚 3mm）最短轴是 Z → 正视 XY 看字形；
    # 竖立模型最短轴可能是 Y → 正视 XZ 看主面。
    axis = spans.index(min(spans))
    if axis == 2:
        projected = [[(v[0], v[1]) for v in t] for t in tris]
        view = 'front-xy'
    elif axis == 1:
        projected = [[(v[0], v[2]) for v in t] for t in tris]
        view = 'front-xz'
    else:
        projected = [[(v[1], v[2]) for v in t] for t in tris]
        view = 'front-yz'
    pts = [p for tri in projected for p in tri]

    minx = min(p[0] for p in pts)
    maxx = max(p[0] for p in pts)
    miny = min(p[1] for p in pts)
    maxy = max(p[1] for p in pts)
    width = 900
    pad = 40
    scale = (width - 2 * pad) / max(maxx - minx, maxy - miny, 1e-9)
    height = min(1600, max(200, int(round((maxy - miny) * scale)) + 2 * pad))
    offx = (width - (maxx - minx) * scale) / 2
    offy = (height - (maxy - miny) * scale) / 2

    # 必须保留 1 位小数：字模这类网格的三角面投影后只有 1~2px 宽，
    # 取整会把它们压成面积 0 的退化三角形，整张图渲染出来是空白（实测踩过）。
    def px(x):
        return offx + (x - minx) * scale

    def py(y):
        return offy + (maxy - y) * scale  # SVG 的 y 轴向下

    # 每个三角面必须是**独立元素**：这种字模由扫描线生成，大量三角面在同一位
    # 置重叠且顶点方向不一致，合并进同一条 path 后 nonzero 填充规则会把重叠区
    # 互相抵消，整张图渲染成空白（实测 20 个面就全白）。独立 polygon 各算各的
    # winding，后画的覆盖先画的，才是正确的剪影。
    chunks = []
    for a, b, c in projected:
        chunks.append('<polygon points="%.1f,%.1f %.1f,%.1f %.1f,%.1f"/>' % (
            px(a[0]), py(a[1]), px(b[0]), py(b[1]), px(c[0]), py(c[1]),
        ))
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" '
        'viewBox="0 0 %d %d">'
        '<rect x="0" y="0" width="%d" height="%d" fill="#fff"/>'
        '<g fill="#000" stroke="none" '
        'style="vector-effect:non-scaling-stroke;stroke-width:1">%s</g></svg>'
    ) % (width, height, width, height, width, height, ''.join(chunks))

    tmp = dst + '.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='\n') as fh:
        fh.write(svg)
    os.replace(tmp, dst)
    print(json.dumps({
        'ok': True,
        'kind': kind,
        'triangles': total,
        'rendered': len(tris),
        'view': view,
        'bytes': os.path.getsize(dst),
        'ms': int((time.time() - t0) * 1000),
    }, ensure_ascii=False))
    return 0


def render_stl(src: str, dst: str) -> int:
    return write_silhouette(read_stl(src), dst, 'stl')


def read_obj(path: str):
    """读 Wavefront OBJ，返回三角面顶点列表 [(v0, v1, v2), ...]。

    只认 v / f 两种行：
      * `v x y z [w]`：顶点，w 忽略（OBJ 里极少用）。
      * `f a b c ...`：面可以是任意多边形，按扇形三角化（凸面足够；
        本插件只做剪影，凹多边形扇形化最多啃掉一点凹口，不影响识别）。
    索引支持 `v`、`v/vt`、`v//vn` 三种写法，也支持负数（相对当前已读顶点数）。
    纹理坐标和法向一律不要 —— 剪影投影用不上。
    """
    verts = []
    tris = []
    with open(path, 'r', encoding='utf-8', errors='replace') as fh:
        for line in fh:
            head = line[:2]
            if head != 'v ' and head != 'f ' and head != 'v\t' and head != 'f\t':
                continue
            parts = line.split()
            if len(parts) < 4:
                continue
            if parts[0] == 'v':
                try:
                    verts.append((float(parts[1]), float(parts[2]), float(parts[3])))
                except ValueError:
                    continue
                continue
            idxs = []
            ok = True
            for tok in parts[1:]:
                raw = tok.split('/', 1)[0]
                try:
                    i = int(raw)
                except ValueError:
                    ok = False
                    break
                if i < 0:
                    i += len(verts)
                else:
                    i -= 1
                if i < 0 or i >= len(verts):
                    ok = False
                    break
                idxs.append(i)
            if not ok or len(idxs) < 3:
                continue
            a = verts[idxs[0]]
            for k in range(1, len(idxs) - 1):
                tris.append((a, verts[idxs[k]], verts[idxs[k + 1]]))
    return tris


def _local(tag: str) -> str:
    """ElementTree 的 tag 带命名空间（{uri}name），只取本地名。"""
    return tag.rsplit('}', 1)[-1]


def _dae_floats(text: str):
    try:
        return [float(x) for x in text.split()]
    except (ValueError, AttributeError):
        return []


def _dae_ints(text: str):
    try:
        return [int(x) for x in text.split()]
    except (ValueError, AttributeError):
        return []


def _mat_identity():
    # COLLADA <matrix> 按列主序存：m[c * 4 + r] = M[r][c]
    return [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0]


def _mat_mul(a, b):
    out = [0.0] * 16
    for c in range(4):
        for r in range(4):
            s = 0.0
            for k in range(4):
                s += a[k * 4 + r] * b[c * 4 + k]
            out[c * 4 + r] = s
    return out


def _mat_apply(m, p):
    x, y, z = p
    return (
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
    )


def _mat_rotate(x: float, y: float, z: float, deg: float):
    n = math.sqrt(x * x + y * y + z * z)
    if n == 0:
        return _mat_identity()
    x, y, z = x / n, y / n, z / n
    a = math.radians(deg)
    ca, sa = math.cos(a), math.sin(a)
    t = 1.0 - ca
    m = _mat_identity()
    m[0] = ca + x * x * t
    m[1] = y * x * t + z * sa
    m[2] = z * x * t - y * sa
    m[4] = x * y * t - z * sa
    m[5] = ca + y * y * t
    m[6] = z * y * t + x * sa
    m[8] = x * z * t + y * sa
    m[9] = y * z * t - x * sa
    m[10] = ca + z * z * t
    return m


def _dae_primitive_tris(prim, source_texts, strides, vert_map, pos_cache):
    """把一个 <triangles> / <polylist> / <polygons> 拆成三角面。"""
    inputs = []
    for child in prim:
        if _local(child.tag) != 'input':
            continue
        try:
            off = int(child.get('offset') or '0')
        except ValueError:
            off = 0
        inputs.append(((child.get('semantic') or '').upper(), off, (child.get('source') or '').lstrip('#')))
    if not inputs:
        return []
    vtx_off = None
    vtx_src = ''
    max_off = 0
    for sem, off, src_id in inputs:
        if off > max_off:
            max_off = off
        if sem == 'VERTEX':
            vtx_off, vtx_src = off, src_id
    if vtx_off is None:
        return []
    pos_id = vert_map.get(vtx_src, vtx_src)
    positions = pos_cache.get(pos_id)
    if positions is None:
        text = source_texts.get(pos_id)
        if text is None:
            return []
        positions = _dae_floats(text)
        pos_cache[pos_id] = positions
    stride = strides.get(pos_id, 3)
    step = max_off + 1
    if stride < 3 or step < 1 or len(positions) < 3:
        return []

    def vertex(i):
        base = i * stride
        if base + 2 >= len(positions):
            return None
        return (positions[base], positions[base + 1], positions[base + 2])

    def fan(idxs, out):
        a = vertex(idxs[0])
        if a is None:
            return
        for k in range(1, len(idxs) - 1):
            b = vertex(idxs[k])
            c = vertex(idxs[k + 1])
            if b is None or c is None:
                continue
            out.append((a, b, c))

    out = []
    kind = _local(prim.tag)
    if kind == 'polygons':
        # 每个 <p> 是一个独立多边形
        for p in prim:
            if _local(p.tag) != 'p':
                continue
            flat = _dae_ints(p.text or '')
            n = len(flat) // step
            if n >= 3:
                fan([flat[i * step + vtx_off] for i in range(n)], out)
        return out

    ptext = ''
    for child in prim:
        if _local(child.tag) == 'p':
            ptext = child.text or ''
            break
    flat = _dae_ints(ptext)
    if not flat:
        return out
    if kind == 'triangles':
        face_sizes = [3] * (len(flat) // (3 * step))
    else:
        face_sizes = []
        for child in prim:
            if _local(child.tag) == 'vcount':
                face_sizes = _dae_ints(child.text or '')
                break
    cur = 0
    for n in face_sizes:
        if n < 3:
            cur += n * step
            continue
        if cur + (n - 1) * step + vtx_off >= len(flat):
            break
        fan([flat[cur + i * step + vtx_off] for i in range(n)], out)
        cur += n * step
    return out


def read_dae(path: str):
    """读 COLLADA (.dae)，返回世界坐标下的三角面列表。

    结构：library_geometries 里的 mesh 只给局部坐标，真正的位置由
    library_visual_scenes 的 node 树（translate / rotate / scale / matrix）
    决定，并通过 <instance_geometry url="#id"> 贴进场景。所以这里按 node
    树累积矩阵，把每个实例的网格变换到世界坐标。

    边界处理：
      * 场景里没实例化任何网格（有些导出器只写 geometry）→ 退回全部几何的
        原始坐标，宁可位置不准也要有图。
      * <instance_node> 引用按 id 递归展开，加环检测，最多 64 层。
      * 只支持静态网格。带 <controller>/<skin> 的骨骼蒙皮模型几何仍在
        geometry 里，顶点是绑定姿态，剪影照样能看。
    """
    import xml.etree.ElementTree as ET

    root = ET.parse(path).getroot()

    source_texts = {}
    strides = {}
    for el in root.iter():
        if _local(el.tag) != 'source':
            continue
        sid = el.get('id') or ''
        if sid == '':
            continue
        text = None
        st = 3
        for child in el.iter():
            lt = _local(child.tag)
            if lt == 'float_array' and text is None:
                text = child.text or ''
            elif lt == 'accessor':
                try:
                    st = int(child.get('stride') or '3')
                except ValueError:
                    st = 3
        if text is not None:
            source_texts[sid] = text
            strides[sid] = max(1, st)

    vert_map = {}
    geoms = {}
    nodes_by_id = {}
    for el in root.iter():
        lt = _local(el.tag)
        if lt == 'geometry':
            gid = el.get('id') or ''
            if gid != '':
                geoms[gid] = el
        elif lt == 'vertices':
            vid = el.get('id') or ''
            for inp in el:
                if _local(inp.tag) == 'input' and (inp.get('semantic') or '').upper() == 'POSITION':
                    vert_map[vid] = (inp.get('source') or '').lstrip('#')
        elif lt == 'node':
            nid = el.get('id') or ''
            if nid != '':
                nodes_by_id[nid] = el

    pos_cache = {}
    geom_cache = {}

    def geom_tris(gid):
        if gid in geom_cache:
            return geom_cache[gid]
        el = geoms.get(gid)
        out = []
        if el is not None:
            for mesh in el.iter():
                if _local(mesh.tag) != 'mesh':
                    continue
                for prim in mesh:
                    if _local(prim.tag) in ('triangles', 'polylist', 'polygons'):
                        out.extend(_dae_primitive_tris(prim, source_texts, strides, vert_map, pos_cache))
        geom_cache[gid] = out
        return out

    tris = []
    seen_nodes = set()

    def walk(node, parent_mat, depth):
        if depth > 64:
            return
        mat = parent_mat
        for child in node:
            lt = _local(child.tag)
            if lt == 'matrix':
                vals = _dae_floats(child.text or '')
                if len(vals) == 16:
                    mat = _mat_mul(mat, vals)
            elif lt == 'translate':
                v = _dae_floats(child.text or '')
                if len(v) >= 3:
                    t = _mat_identity()
                    t[12], t[13], t[14] = v[0], v[1], v[2]
                    mat = _mat_mul(mat, t)
            elif lt == 'scale':
                v = _dae_floats(child.text or '')
                if len(v) >= 3:
                    s = _mat_identity()
                    s[0], s[5], s[10] = v[0], v[1], v[2]
                    mat = _mat_mul(mat, s)
            elif lt == 'rotate':
                v = _dae_floats(child.text or '')
                if len(v) >= 4:
                    mat = _mat_mul(mat, _mat_rotate(v[0], v[1], v[2], v[3]))
        for child in node:
            lt = _local(child.tag)
            if lt == 'node':
                walk(child, mat, depth + 1)
            elif lt == 'instance_geometry':
                gid = (child.get('url') or '').lstrip('#')
                for a, b, c in geom_tris(gid):
                    tris.append((_mat_apply(mat, a), _mat_apply(mat, b), _mat_apply(mat, c)))
            elif lt == 'instance_node':
                ref = nodes_by_id.get((child.get('url') or '').lstrip('#'))
                if ref is not None and id(ref) not in seen_nodes:
                    seen_nodes.add(id(ref))
                    walk(ref, mat, depth + 1)

    used = False
    for el in root.iter():
        if _local(el.tag) != 'visual_scene':
            continue
        for child in el:
            if _local(child.tag) == 'node':
                walk(child, _mat_identity(), 0)
                used = True

    if not used or not tris:
        tris = []
        for gid in geoms:
            tris.extend(geom_tris(gid))
    return tris


def render_obj(src: str, dst: str) -> int:
    return write_silhouette(read_obj(src), dst, 'obj')


def render_dae(src: str, dst: str) -> int:
    return write_silhouette(read_dae(src), dst, 'dae')


def normalize_minimal_dxf(src: str) -> str:
    """给脚本直写的极简 DXF 补版本头与子类标记，返回临时副本路径。

    老板的 biang_1230.dxf 只写了 33 个 LWPOLYLINE，既没有 $ACADVER
    也没有 100/AcDbPolyline：ezdxf.readfile 报
    "missing 'AcDbPolyline' subclass in LWPOLYLINE"，recover.readfile
    也救不回来（同样的加载期异常）。这里只在临时副本上补结构，
    绝不改动用户源文件；补完仍读不出来就按原错误降级。
    """
    import tempfile

    with open(src, "r", encoding="utf-8", errors="replace") as fh:
        lines = fh.read().splitlines()
    if len(lines) % 2 != 0:
        lines = lines[:-1]
    pairs = [(lines[i].strip(), lines[i + 1].strip()) for i in range(0, len(lines), 2)]

    has_header = any(c == "2" and v.upper() == "HEADER" for c, v in pairs)
    has_version = any(c == "9" and v.upper() == "$ACADVER" for c, v in pairs)
    if not has_version:
        version = [("9", "$ACADVER"), ("1", "AC1015")]  # R2000：LWPOLYLINE 的最低版本
        if has_header:
            at = next(i for i, (c, v) in enumerate(pairs)
                      if c == "2" and v.upper() == "HEADER") + 1
            pairs[at:at] = version
        else:
            pairs[0:0] = [("0", "SECTION"), ("2", "HEADER")] + version + [("0", "ENDSEC")]

    out = []
    i = 0
    while i < len(pairs):
        pair = pairs[i]
        out.append(pair)
        if pair[0] == "0" and pair[1].upper() == "LWPOLYLINE":
            j = i + 1
            body = []
            while j < len(pairs) and pairs[j][0] != "0":
                body.append(pairs[j])
                j += 1
            if any(c == "100" for c, _ in body):
                out.extend(body)
            else:
                out.append(("100", "AcDbEntity"))
                layer_at = next((k for k, (c, _) in enumerate(body) if c == "8"), None)
                if layer_at is None:
                    out.extend(body)
                    out.append(("100", "AcDbPolyline"))
                else:
                    out.extend(body[:layer_at + 1])
                    out.append(("100", "AcDbPolyline"))
                    out.extend(body[layer_at + 1:])
            i = j
            continue
        i += 1

    fd, tmp = tempfile.mkstemp(suffix=".dxf", prefix="dsh-gallery-normalize-")
    os.close(fd)
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        for code, value in out:
            fh.write(code + "\n" + value + "\n")
    return tmp


def load_cad_doc(src: str):
    """严格读 → recover → 极简格式补齐，返回 (doc, 是否走了修复路径)。"""
    import ezdxf

    try:
        return ezdxf.readfile(src), False
    except Exception as strict_error:
        from ezdxf import recover
        try:
            doc, _ = recover.readfile(src)
            return doc, True
        except Exception:
            pass

        fixed = ""
        try:
            fixed = normalize_minimal_dxf(src)
            try:
                doc = ezdxf.readfile(fixed)
            except Exception:
                doc, _ = recover.readfile(fixed)
            return doc, True
        except Exception:
            raise strict_error
        finally:
            if fixed != "":
                try:
                    os.unlink(fixed)
                except OSError:
                    pass


def render_cad(src: str, dst: str) -> int:
    t0 = time.time()
    from ezdxf.addons.drawing import Frontend, RenderContext
    from ezdxf.addons.drawing import layout as laymod
    from ezdxf.addons.drawing.svg import SVGBackend
    from ezdxf.addons.drawing.config import Configuration, ColorPolicy, BackgroundPolicy

    doc, recovered = load_cad_doc(src)
    msp = doc.modelspace()
    count = len(list(msp))
    backend = SVGBackend()
    # v1.7.4：白底黑线。config 必须传给 Frontend（1.4.5 的 SVGBackend 不接这个参数）。
    # ColorPolicy.BLACK 把实体、文字、填充统一强制黑；BackgroundPolicy.WHITE
    # 让 SVGBackend 在开头输出一个覆盖整页的白色 <rect>。
    cfg = Configuration(
        color_policy=ColorPolicy.BLACK,
        background_policy=BackgroundPolicy.WHITE,
    )
    Frontend(RenderContext(doc), backend, config=cfg).draw_layout(msp, finalize=True)
    svg = backend.get_string(laymod.Page(0, 0))
    # v1.7.5：非缩放描边。ezdxf 默认 output_coordinate_space=1000000，
    # 原生线宽 2~5 个画布单位缩到卡片上只有约 0.001px —— 线条等于消失。
    # vector-effect:non-scaling-stroke 让线宽锁定屏幕像素、不随 SVG 缩放变细。
    # v1.7.7：缓存里只存 1px 基准（卡片用）；放大浮层由 host/preview.js
    # 按 variant='zoom' 把 stroke-width 改成 2px，两档各锁各的像素宽。
    import re
    svg = re.sub(r'stroke-width:\s*[\d.]+', 'stroke-width:1', svg)
    svg = svg.replace('stroke-width:', 'vector-effect:non-scaling-stroke;stroke-width:')
    tmp = dst + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(svg)
    os.replace(tmp, dst)
    print(json.dumps({
        "ok": True,
        "entities": count,
        "bytes": os.path.getsize(dst),
        "recovered": recovered,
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
        print(json.dumps({"ok": False, "error": "usage: preview_render.py <in.dxf|stl|obj|dae> <out.svg> | --pdf <in.pdf> <outdir>"}))
        return 1
    try:
        if argv[0] == "--pdf":
            if len(argv) < 3:
                print(json.dumps({"ok": False, "error": "usage: preview_render.py --pdf <in.pdf> <outdir>"}))
                return 1
            return render_pdf(argv[1], argv[2])
        if argv[0] == "--stl":
            if len(argv) < 3:
                print(json.dumps({"ok": False, "error": "usage: preview_render.py --stl <in.stl> <out.svg>"}))
                return 1
            return render_stl(argv[1], argv[2])
        if argv[0] == "--obj":
            if len(argv) < 3:
                print(json.dumps({"ok": False, "error": "usage: preview_render.py --obj <in.obj> <out.svg>"}))
                return 1
            return render_obj(argv[1], argv[2])
        if argv[0] == "--dae":
            if len(argv) < 3:
                print(json.dumps({"ok": False, "error": "usage: preview_render.py --dae <in.dae> <out.svg>"}))
                return 1
            return render_dae(argv[1], argv[2])
        return render_cad(argv[0], argv[1])
    except Exception as exc:  # noqa: BLE001 - 任何失败都要变成可读 JSON
        print(json.dumps({
            "ok": False,
            "error": "%s: %s" % (type(exc).__name__, str(exc)[:300]),
        }, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
