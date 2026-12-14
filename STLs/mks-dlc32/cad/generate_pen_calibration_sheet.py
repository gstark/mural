#!/usr/bin/env python3
"""
Generate a precision vector PDF calibration sheet for measuring pens and ink swatches
from a single overhead photo (US Letter 215.9 x 279.4 mm; active frame 180 x 240 mm
also fits A4 at 100% / Actual Size without clipping).

Output: pen_calibration_sheet.pdf (in the same directory as this script).
"""

from pathlib import Path

MM_TO_PT = 72.0 / 25.4

# US Letter page size in mm (active fiducial box 180 x 240 mm also fits A4 210 x 297 mm)
PAGE_W_MM = 215.9
PAGE_H_MM = 279.4

# Active fiducial frame (center-to-center of the 4 corner finder targets)
FRAME_W_MM = 180.0
FRAME_H_MM = 240.0
FRAME_X0 = (PAGE_W_MM - FRAME_W_MM) / 2.0  # 17.95 mm
FRAME_Y0 = (PAGE_H_MM - FRAME_H_MM) / 2.0  # 19.70 mm

# Pen bay layout in frame coordinates (origin at bottom-left fiducial center)
TIP_STOP_X = 18.0       # 0 mm tip-stop vertical line
MURAL_RIM_MM = 76.0     # Exact Mural v2 DLC32 pen tube rim -> tip datum (68 mm tube + 8 mm projection)
BAY_X_END = 170.0       # 152 mm total measuring span from 0 mm stop
BAY_CENTERS_Y = [198.0, 164.0, 130.0, 96.0]
BAY_HALF_H = 14.0       # 28 mm tall clear interior per bay


def pt(mm: float) -> float:
    return mm * MM_TO_PT


def pdf_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


class VectorPDF:
    def __init__(self, width_mm: float, height_mm: float):
        self.w = width_mm
        self.h = height_mm
        self.ops: list[str] = []

    def set_fill(self, r: float, g: float, b: float) -> None:
        self.ops.append(f"{r:.3f} {g:.3f} {b:.3f} rg")

    def set_stroke(self, r: float, g: float, b: float) -> None:
        self.ops.append(f"{r:.3f} {g:.3f} {b:.3f} RG")

    def set_line_width(self, mm: float) -> None:
        self.ops.append(f"{pt(mm):.3f} w")

    def set_dash(self, dash_mm: list[float] | None = None) -> None:
        if not dash_mm:
            self.ops.append("[] 0 d")
        else:
            vals = " ".join(f"{pt(v):.2f}" for v in dash_mm)
            self.ops.append(f"[{vals}] 0 d")

    def rect(self, x: float, y: float, w: float, h: float, fill: bool = False, stroke: bool = True) -> None:
        op = "B" if (fill and stroke) else ("f" if fill else "S")
        self.ops.append(f"{pt(x):.3f} {pt(y):.3f} {pt(w):.3f} {pt(h):.3f} re {op}")

    def line(self, x1: float, y1: float, x2: float, y2: float) -> None:
        self.ops.append(f"{pt(x1):.3f} {pt(y1):.3f} m {pt(x2):.3f} {pt(y2):.3f} l S")

    def polygon(self, pts: list[tuple[float, float]], fill: bool = True, stroke: bool = False) -> None:
        if not pts:
            return
        parts = [f"{pt(pts[0][0]):.3f} {pt(pts[0][1]):.3f} m"]
        for x, y in pts[1:]:
            parts.append(f"{pt(x):.3f} {pt(y):.3f} l")
        parts.append("h")
        parts.append("B" if (fill and stroke) else ("f" if fill else "S"))
        self.ops.append(" ".join(parts))

    def text(self, x: float, y: float, s: str, size_pt: float = 8.0, bold: bool = False, align: str = "left") -> None:
        font = "/F2" if bold else "/F1"
        # Approximate Helvetica width for right/center alignment (good to ~0.5 pt for labels)
        est_w_pt = len(s) * size_pt * (0.54 if bold else 0.50)
        x_pt = pt(x)
        if align == "center":
            x_pt -= est_w_pt / 2.0
        elif align == "right":
            x_pt -= est_w_pt
        self.ops.append(f"BT {font} {size_pt:.2f} Tf {x_pt:.3f} {pt(y):.3f} Td ({pdf_escape(s)}) Tj ET")

    def save(self, path: Path) -> None:
        stream = "\n".join(self.ops).encode("ascii")
        objects: list[bytes] = []

        # 1: Catalog
        objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
        # 2: Pages
        objects.append(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
        # 3: Page
        media = f"[0 0 {pt(self.w):.3f} {pt(self.h):.3f}]"
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox {media} "
            f"/Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> "
            f"/Contents 6 0 R >>".encode("ascii")
        )
        # 4: Helvetica
        objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
        # 5: Helvetica-Bold
        objects.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>")
        # 6: Content stream
        objects.append(
            f"<< /Length {len(stream)} >>\nstream\n".encode("ascii")
            + stream
            + b"\nendstream"
        )

        out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
        offsets: list[int] = [0]
        for idx, obj in enumerate(objects, start=1):
            offsets.append(len(out))
            out.extend(f"{idx} 0 obj\n".encode("ascii"))
            out.extend(obj)
            out.extend(b"\nendobj\n")

        xref_pos = len(out)
        out.extend(f"xref\n0 {len(objects) + 1}\n".encode("ascii"))
        out.extend(b"0000000000 65535 f \n")
        for off in offsets[1:]:
            out.extend(f"{off:010d} 00000 n \n".encode("ascii"))

        out.extend(
            f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
            f"startxref\n{xref_pos}\n%%EOF\n".encode("ascii")
        )
        path.write_bytes(out)


def draw_fiducial(pdf: VectorPDF, cx: float, cy: float, corner_label: str) -> None:
    """Draw a 12 mm QR-style concentric finder target centered exactly at (cx, cy)."""
    # Outer black 12x12
    pdf.set_fill(0, 0, 0)
    pdf.rect(cx - 6.0, cy - 6.0, 12.0, 12.0, fill=True, stroke=False)
    # Inner white 8x8
    pdf.set_fill(1, 1, 1)
    pdf.rect(cx - 4.0, cy - 4.0, 8.0, 8.0, fill=True, stroke=False)
    # Center black 4x4
    pdf.set_fill(0, 0, 0)
    pdf.rect(cx - 2.0, cy - 2.0, 4.0, 4.0, fill=True, stroke=False)
    # Tiny white center crosshair dot (0.5 mm)
    pdf.set_fill(1, 1, 1)
    pdf.rect(cx - 0.25, cy - 0.25, 0.5, 0.5, fill=True, stroke=False)
    # Label outside corner
    pdf.set_fill(0.35, 0.35, 0.35)
    ly = cy + 7.2 if cy > PAGE_H_MM / 2 else cy - 9.0
    pdf.text(cx, ly, corner_label, size_pt=6.0, bold=True, align="center")


def build_sheet(output_path: Path) -> None:
    pdf = VectorPDF(PAGE_W_MM, PAGE_H_MM)
    fx = lambda x: FRAME_X0 + x
    fy = lambda y: FRAME_Y0 + y

    # 1. Corner fiducials at exact 180.0 x 240.0 mm rectangle
    draw_fiducial(pdf, fx(0.0), fy(FRAME_H_MM), "TL (0, 240)")
    draw_fiducial(pdf, fx(FRAME_W_MM), fy(FRAME_H_MM), "TR (180, 240)")
    draw_fiducial(pdf, fx(0.0), fy(0.0), "BL (0, 0)")
    draw_fiducial(pdf, fx(FRAME_W_MM), fy(0.0), "BR (180, 0)")

    # Subtle outer frame guide connecting fiducial centers (dashed light gray, avoids corners)
    pdf.set_stroke(0.82, 0.82, 0.82)
    pdf.set_line_width(0.2)
    pdf.set_dash([2.0, 2.0])
    pdf.line(fx(9.0), fy(FRAME_H_MM), fx(FRAME_W_MM - 9.0), fy(FRAME_H_MM))
    pdf.line(fx(9.0), fy(0.0), fx(FRAME_W_MM - 9.0), fy(0.0))
    pdf.line(fx(0.0), fy(9.0), fx(0.0), fy(FRAME_H_MM - 9.0))
    pdf.line(fx(FRAME_W_MM), fy(9.0), fx(FRAME_W_MM), fy(FRAME_H_MM - 9.0))
    pdf.set_dash(None)

    # 2. Header & concise photo instructions
    pdf.set_fill(0.10, 0.12, 0.14)
    pdf.text(fx(12.0), fy(233.5), "MURAL PEN & INK CALIBRATION SHEET", size_pt=12.0, bold=True)
    pdf.set_fill(0.75, 0.15, 0.12)
    pdf.text(fx(168.0), fy(233.8), "PRINT AT 100% / ACTUAL SIZE", size_pt=8.0, bold=True, align="right")

    pdf.set_fill(0.28, 0.31, 0.34)
    pdf.text(
        fx(12.0),
        fy(228.5),
        "1. Verify scale with the 100 mm bar or credit card width check at bottom (do not use Fit to Page).",
        size_pt=7.2,
    )
    pdf.text(
        fx(12.0),
        fy(224.3),
        "2. Uncap each pen, align its drawing tip flush on the 0 mm line, and keep barrel straight along the centerline.",
        size_pt=7.2,
    )
    pdf.text(
        fx(12.0),
        fy(220.1),
        "3. Shoot straight down from ~35-40 cm (2x zoom if available) with all 4 corner targets clearly visible.",
        size_pt=7.2,
    )

    # 3. Four high-contrast pen measurement bays
    bay_labels = [
        "BAY 1  Pen model:",
        "BAY 2  Pen model:",
        "BAY 3  Pen model:",
        "BAY 4  Pen or Cap (align open cap mouth or tip to 0 mm):",
    ]
    # Narrow dark-slate vertical contrast bands so BOTH white/light barrels AND black/dark barrels
    # yield razor-sharp silhouette edges along the full grip zone without heavy ink coverage.
    contrast_band_centers_mm = [25.0, 45.0, 65.0, 85.0, 105.0]  # relative to 0 mm tip line
    contrast_band_w = 4.5

    for idx, cy in enumerate(BAY_CENTERS_Y):
        y_bot = cy - BAY_HALF_H
        y_top = cy + BAY_HALF_H

        # Outer light border of the bay
        pdf.set_stroke(0.75, 0.78, 0.80)
        pdf.set_line_width(0.25)
        pdf.rect(fx(8.0), fy(y_bot), BAY_X_END - 8.0, 2.0 * BAY_HALF_H, fill=False, stroke=True)

        # Dual-polarity vertical contrast strips (dark slate #30363e) inside the bay
        pdf.set_fill(0.19, 0.21, 0.24)
        for offset_mm in contrast_band_centers_mm:
            bx = TIP_STOP_X + offset_mm - contrast_band_w / 2.0
            pdf.rect(fx(bx), fy(y_bot + 3.0), contrast_band_w, 2.0 * BAY_HALF_H - 6.0, fill=True, stroke=False)

        # Subtle centerline ONLY outside the measurement zone (left of 0 mm and right end)
        pdf.set_stroke(0.70, 0.73, 0.76)
        pdf.set_line_width(0.2)
        pdf.set_dash([1.5, 1.5])
        pdf.line(fx(9.0), fy(cy), fx(TIP_STOP_X - 1.5), fy(cy))
        pdf.line(fx(BAY_X_END - 14.0), fy(cy), fx(BAY_X_END - 1.5), fy(cy))
        pdf.set_dash(None)

        # Bold 0 mm TIP STOP line
        pdf.set_stroke(0.08, 0.08, 0.08)
        pdf.set_line_width(0.45)
        pdf.line(fx(TIP_STOP_X), fy(y_bot), fx(TIP_STOP_X), fy(y_top))
        # Small tip-stop pointer triangle pointing right onto 0 mm at centerline
        pdf.set_fill(0.08, 0.08, 0.08)
        pdf.polygon(
            [
                (fx(TIP_STOP_X), fy(cy)),
                (fx(TIP_STOP_X - 2.8), fy(cy + 1.6)),
                (fx(TIP_STOP_X - 2.8), fy(cy - 1.6)),
            ],
            fill=True,
            stroke=False,
        )
        pdf.text(fx(TIP_STOP_X - 3.5), fy(cy + 3.0), "TIP", size_pt=5.8, bold=True, align="right")
        pdf.text(fx(TIP_STOP_X - 3.5), fy(cy - 5.2), "0 mm", size_pt=5.8, bold=False, align="right")

        # 76 mm Mural v2 DLC32 pen tube rim datum ticks (top & bottom margin only, clean interior)
        rim_x = TIP_STOP_X + MURAL_RIM_MM
        pdf.set_stroke(0.80, 0.18, 0.14)
        pdf.set_line_width(0.4)
        pdf.line(fx(rim_x), fy(y_top - 3.0), fx(rim_x), fy(y_top + 1.2))
        pdf.line(fx(rim_x), fy(y_bot - 1.2), fx(rim_x), fy(y_bot + 3.0))
        if idx == 0:
            pdf.set_fill(0.80, 0.18, 0.14)
            pdf.text(fx(rim_x), fy(y_top + 1.8), "76 mm (Mural tube rim)", size_pt=6.2, bold=True, align="center")

        # 10 mm & 5 mm scale ticks strictly along the top & bottom bay border (never crossing barrel)
        pdf.set_stroke(0.45, 0.48, 0.52)
        pdf.set_line_width(0.2)
        for mm in range(0, 151, 5):
            tx = TIP_STOP_X + mm
            if tx > BAY_X_END:
                break
            tick_len = 2.4 if (mm % 10 == 0) else 1.3
            pdf.line(fx(tx), fy(y_bot), fx(tx), fy(y_bot + tick_len))
            pdf.line(fx(tx), fy(y_top), fx(tx), fy(y_top - tick_len))
            if mm % 20 == 0 and mm > 0 and idx == 3:
                pdf.set_fill(0.40, 0.43, 0.46)
                pdf.text(fx(tx), fy(y_bot - 3.0), f"{mm}", size_pt=5.5, align="center")

        # Bay title & handwriting line just above top border
        pdf.set_fill(0.20, 0.23, 0.26)
        pdf.text(fx(8.5), fy(y_top + 1.4), bay_labels[idx], size_pt=6.8, bold=True)

    # 4. Optional Ink Swatch Row (10 scribble boxes + white-balance reference margins)
    swatch_y = 48.0
    swatch_size = 11.5
    pdf.set_fill(0.15, 0.18, 0.21)
    pdf.text(
        fx(8.5),
        fy(swatch_y + swatch_size + 7.0),
        "OPTIONAL INK SWATCHES (fill boxes heavily with each pen to calibrate real-paper hex colors):",
        size_pt=6.8,
        bold=True,
    )
    for i in range(10):
        sx = 12.0 + i * 16.0
        pdf.set_stroke(0.55, 0.58, 0.62)
        pdf.set_line_width(0.25)
        pdf.rect(fx(sx), fy(swatch_y), swatch_size, swatch_size, fill=False, stroke=True)
        pdf.set_fill(0.35, 0.38, 0.42)
        pdf.text(fx(sx + swatch_size / 2.0), fy(swatch_y + swatch_size + 1.5), f"#{i + 1}", size_pt=6.5, bold=True, align="center")

    # 5. Bottom Scale Verification Bar (100 mm exact + Credit Card 85.60 mm width + White Ref)
    scale_y = 22.0
    # 100.0 mm exact ruler bar
    pdf.set_fill(0.12, 0.14, 0.16)
    pdf.text(fx(12.0), fy(scale_y + 7.5), "SCALE CHECK - 100.0 mm EXACT", size_pt=7.2, bold=True)
    pdf.set_stroke(0.08, 0.08, 0.08)
    pdf.set_line_width(0.35)
    pdf.rect(fx(12.0), fy(scale_y), 100.0, 5.5, fill=False, stroke=True)
    # Alternating 10 mm black/white blocks
    for i in range(10):
        if i % 2 == 0:
            pdf.set_fill(0.12, 0.14, 0.16)
            pdf.rect(fx(12.0 + i * 10.0), fy(scale_y), 10.0, 2.75, fill=True, stroke=False)
        else:
            pdf.set_fill(0.12, 0.14, 0.16)
            pdf.rect(fx(12.0 + i * 10.0), fy(scale_y + 2.75), 10.0, 2.75, fill=True, stroke=False)
    for mm in (0, 20, 40, 50, 60, 80, 100):
        pdf.set_fill(0.25, 0.28, 0.31)
        pdf.text(fx(12.0 + mm), fy(scale_y - 3.2), f"{mm}", size_pt=6.0, align="center")

    # Credit card width check (ISO/IEC 7810 ID-1 exact width = 85.60 mm)
    cc_y = 10.5
    pdf.set_stroke(0.20, 0.45, 0.72)
    pdf.set_line_width(0.4)
    pdf.line(fx(12.0), fy(cc_y), fx(12.0 + 85.60), fy(cc_y))
    pdf.line(fx(12.0), fy(cc_y - 2.0), fx(12.0), fy(cc_y + 2.0))
    pdf.line(fx(12.0 + 85.60), fy(cc_y - 2.0), fx(12.0 + 85.60), fy(cc_y + 2.0))
    pdf.set_fill(0.20, 0.45, 0.72)
    pdf.text(
        fx(12.0 + 85.60 / 2.0),
        fy(cc_y + 1.5),
        "CREDIT CARD WIDTH CHECK = 85.60 mm (ISO ID-1)",
        size_pt=6.5,
        bold=True,
        align="center",
    )

    # White-balance clean patch on bottom right
    pdf.set_stroke(0.75, 0.78, 0.80)
    pdf.set_line_width(0.25)
    pdf.set_dash([1.5, 1.5])
    pdf.rect(fx(122.0), fy(10.0), 46.0, 18.0, fill=False, stroke=True)
    pdf.set_dash(None)
    pdf.set_fill(0.45, 0.48, 0.52)
    pdf.text(fx(145.0), fy(29.2), "WHITE BALANCE REF (KEEP CLEAN)", size_pt=5.8, bold=True, align="center")

    pdf.save(output_path)
    print(f"Wrote {output_path} ({output_path.stat().st_size} bytes)")


if __name__ == "__main__":
    out = Path(__file__).resolve().parent / "pen_calibration_sheet.pdf"
    build_sheet(out)
