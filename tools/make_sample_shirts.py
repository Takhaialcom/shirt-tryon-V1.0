"""Generate original sample T-shirt PNGs (front view, transparent background) + their anchors."""
import cairocffi as cairo, math, json, sys, os

OUT = sys.argv[1]
W, H = 640, 580

# Silhouette (image px). Left = image left.
NECK_L, NECK_R = (262, 46), (378, 46)
SH_L, SH_R = (160, 78), (480, 78)
SLV_OUT_L, SLV_OUT_R = (45, 174), (595, 174)
CUFF_L, CUFF_R = (118, 262), (522, 262)
PIT_L, PIT_R = (158, 228), (482, 228)
HEM_L, HEM_R = (160, 556), (480, 556)

ANCHORS = {
    "shoulderL": [SH_L[0] / W, (SH_L[1] + 6) / H],
    "shoulderR": [SH_R[0] / W, (SH_R[1] + 6) / H],
    "sleeveL": [(SLV_OUT_L[0] + CUFF_L[0]) / 2 / W, (SLV_OUT_L[1] + CUFF_L[1]) / 2 / H],
    "sleeveR": [(SLV_OUT_R[0] + CUFF_R[0]) / 2 / W, (SLV_OUT_R[1] + CUFF_R[1]) / 2 / H],
    "hipL": [160 / W, 520 / H],
    "hipR": [480 / W, 520 / H],
    "neckL": [NECK_L[0] / W, NECK_L[1] / H],
    "neckR": [NECK_R[0] / W, NECK_R[1] / H],
    "neck": [320 / W, 72 / H],
}


def shirt_path(c):
    c.move_to(*NECK_L)
    c.curve_to(285, 92, 355, 92, *NECK_R)
    c.curve_to(420, 56, 450, 62, *SH_R)
    c.curve_to(530, 100, 570, 140, *SLV_OUT_R)
    c.line_to(*CUFF_R)
    c.curve_to(505, 250, 490, 240, *PIT_R)
    c.curve_to(478, 340, 484, 460, *HEM_R)
    c.curve_to(400, 566, 240, 566, *HEM_L)
    c.curve_to(156, 460, 162, 340, *PIT_L)
    c.curve_to(150, 240, 135, 250, *CUFF_L)
    c.line_to(*SLV_OUT_L)
    c.curve_to(70, 140, 110, 100, *SH_L)
    c.curve_to(190, 62, 220, 56, *NECK_L)
    c.close_path()


def rgb(h):
    h = h.lstrip('#'); return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))


def shading(c):
    # volume: darker sides, lighter centre
    g = cairo.LinearGradient(150, 0, 490, 0)
    g.add_color_stop_rgba(0, 0, 0, 0, 0.28); g.add_color_stop_rgba(0.25, 0, 0, 0, 0.02)
    g.add_color_stop_rgba(0.5, 1, 1, 1, 0.06); g.add_color_stop_rgba(0.75, 0, 0, 0, 0.02)
    g.add_color_stop_rgba(1, 0, 0, 0, 0.28)
    c.set_source(g); c.paint()
    # sleeves slightly darker
    for (a, b, d) in [(SH_L, SLV_OUT_L, CUFF_L), (SH_R, SLV_OUT_R, CUFF_R)]:
        g = cairo.LinearGradient(a[0], a[1], (b[0] + d[0]) / 2, (b[1] + d[1]) / 2)
        g.add_color_stop_rgba(0, 0, 0, 0, 0.0); g.add_color_stop_rgba(1, 0, 0, 0, 0.22)
        c.set_source(g); c.paint()
    # soft folds
    c.set_line_width(14)
    for x0, x1, a in [(250, 236, .07), (392, 408, .07), (320, 316, .04)]:
        c.move_to(x0, 250); c.curve_to(x0 - 10, 340, x1 + 10, 440, x1, 545)
        c.set_source_rgba(0, 0, 0, a); c.stroke()
    # armpit creases
    c.set_line_width(3)
    for p, s in [(PIT_L, 1), (PIT_R, -1)]:
        c.move_to(p[0] + 8 * s, p[1] - 4); c.curve_to(p[0] + 30 * s, p[1] + 10, p[0] + 40 * s, p[1] + 30, p[0] + 46 * s, p[1] + 46)
        c.set_source_rgba(0, 0, 0, .12); c.stroke()
    # hem + cuff stitching
    c.set_dash([6, 5]); c.set_line_width(1.6); c.set_source_rgba(0, 0, 0, .25)
    c.move_to(HEM_L[0] + 2, HEM_L[1] - 14); c.curve_to(240, 552, 400, 552, HEM_R[0] - 2, HEM_R[1] - 14); c.stroke()
    for a, b in [(SLV_OUT_L, CUFF_L), (SLV_OUT_R, CUFF_R)]:
        dx, dy = b[0] - a[0], b[1] - a[1]; n = math.hypot(dx, dy); nx, ny = -dy / n, dx / n
        s = 1 if a[0] < 320 else -1
        c.move_to(a[0] + nx * 12 * s, a[1] + ny * 12 * s); c.line_to(b[0] + nx * 12 * s, b[1] + ny * 12 * s); c.stroke()
    c.set_dash([])


def collar(c, col):
    c.set_line_width(13); c.set_source_rgb(*col)
    c.move_to(NECK_L[0] + 2, NECK_L[1] + 4); c.curve_to(285, 88, 355, 88, NECK_R[0] - 2, NECK_R[1] + 4); c.stroke()
    c.set_line_width(1.5); c.set_source_rgba(0, 0, 0, .25)
    c.move_to(NECK_L[0] + 4, NECK_L[1] + 12); c.curve_to(287, 96, 353, 96, NECK_R[0] - 4, NECK_R[1] + 12); c.stroke()
    # inner back neck
    c.move_to(NECK_L[0] + 6, NECK_L[1] - 2); c.curve_to(300, 50, 340, 50, NECK_R[0] - 6, NECK_R[1] - 2)
    c.curve_to(350, 78, 290, 78, NECK_L[0] + 6, NECK_L[1] - 2)
    c.set_source_rgba(0, 0, 0, .35); c.fill()


def make(name, base, collar_col, design):
    surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    c = cairo.Context(surf)
    shirt_path(c); c.save(); c.clip()
    c.set_source_rgb(*rgb(base)); c.paint()
    design(c)
    shading(c)
    c.restore()
    collar(c, rgb(collar_col))
    # outline for crisp edge
    shirt_path(c); c.set_line_width(1.2); c.set_source_rgba(0, 0, 0, .3); c.stroke()
    surf.write_to_png(os.path.join(OUT, name + ".png"))


def d_none(c): pass


def d_stripes(c):
    c.set_source_rgb(*rgb('#1f2d4d'))
    for y in range(104, 580, 30):
        c.rectangle(0, y, W, 12); c.fill()


def d_emblem(c):
    c.set_source_rgba(*rgb('#e9c46a'), 1)
    c.arc(410, 160, 20, 0, 2 * math.pi); c.set_line_width(4); c.stroke()
    c.move_to(398, 168); c.line_to(410, 148); c.line_to(422, 168); c.close_path(); c.fill()


def d_sunset(c):
    cx, cy, r = 320, 280, 92
    c.save(); c.arc(cx, cy, r, 0, 2 * math.pi); c.clip()
    g = cairo.LinearGradient(0, cy - r, 0, cy + r)
    g.add_color_stop_rgb(0, *rgb('#ffd166')); g.add_color_stop_rgb(1, *rgb('#ef476f'))
    c.set_source(g); c.paint()
    c.set_source_rgb(*rgb('#26303f'))
    for i, y in enumerate(range(cy + 10, cy + r, 16)):
        c.rectangle(cx - r, y, 2 * r, 4 + i * 1.5); c.fill()
    c.move_to(cx - r, cy + 70); c.line_to(cx - 30, cy + 5); c.line_to(cx + 10, cy + 40); c.line_to(cx + 50, cy - 5); c.line_to(cx + r, cy + 60)
    c.line_to(cx + r, cy + r); c.line_to(cx - r, cy + r); c.close_path(); c.fill()
    c.restore()
    c.select_font_face("DejaVu Sans", cairo.FONT_SLANT_NORMAL, cairo.FONT_WEIGHT_BOLD)
    c.set_font_size(34); c.set_source_rgb(*rgb('#26303f'))
    t = "CAIRO 26"; xb, _, ew, *_ = c.text_extents(t); c.move_to(cx - ew / 2 - xb, cy + r + 48); c.show_text(t)


def d_pocket(c):
    c.set_source_rgba(0, 0, 0, .10); c.rectangle(380, 130, 66, 74); c.fill()
    c.set_dash([4, 4]); c.set_line_width(1.5); c.set_source_rgba(0, 0, 0, .35)
    c.rectangle(384, 134, 58, 66); c.stroke(); c.set_dash([])
    c.set_source_rgba(1, 1, 1, .25); c.rectangle(380, 130, 66, 4); c.fill()


shirts = [
    ("navy-emblem", "Navy Emblem Tee", "#22304f", "#1a2540", d_emblem),
    ("breton-stripe", "Breton Stripe Tee", "#f3f1ea", "#1f2d4d", d_stripes),
    ("sunset-graphic", "Sunset Graphic Tee", "#f6efe4", "#e6dccb", d_sunset),
    ("olive-pocket", "Olive Pocket Tee", "#6b7043", "#5a5f37", d_pocket),
]
manifest = {"version": 1, "garments": []}
for sid, title, base, col, fn in shirts:
    make(sid, base, col, fn)
    manifest["garments"].append({"id": sid, "name": title, "image": f"garments/{sid}.png", "anchors": ANCHORS, "armpit": 0.33, "wrap": 0.25, "photoType": "flat"})
json.dump(manifest, open(os.path.join(OUT, "manifest.json"), "w"), indent=2)
print("ok")
