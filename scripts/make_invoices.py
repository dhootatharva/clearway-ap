"""Generate the sample invoice PDFs from data/seed.json.

Usage (from the clearway folder):  python scripts/make_invoices.py
Writes one PDF per invoice spec into samples/.
Scanned invoices are rendered to an image, skewed, given noise and saved as an
image-only PDF, so they have no text layer, like a real scan.
"""
import io
import json
import random
import sys
from pathlib import Path

import pymupdf
from PIL import Image, ImageDraw, ImageFilter
from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.utils import simpleSplit
from reportlab.pdfgen import canvas

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "samples"
W, H = letter

STYLES = {
    1: dict(accent="#1f4e79", font="Helvetica", bold="Helvetica-Bold", header="left", band=True),
    2: dict(accent="#2b2b2b", font="Courier", bold="Courier-Bold", header="center", band=False),
    3: dict(accent="#0b6e4f", font="Helvetica", bold="Helvetica-Bold", header="right", band=True),
    4: dict(accent="#7a1f1f", font="Times-Roman", bold="Times-Bold", header="left", band=False),
    5: dict(accent="#4a3f8f", font="Helvetica", bold="Helvetica-Bold", header="center", band=True),
    6: dict(accent="#444444", font="Times-Roman", bold="Times-Bold", header="left", band=False),
}


# How amounts are printed. The stress-test generator changes this per document.
MONEY = {"prefix": "$", "suffix": "", "commas": True}


def money(v):
    num = f"{v:,.2f}" if MONEY["commas"] else f"{v:.2f}"
    return f"{MONEY['prefix']}{num}{MONEY['suffix']}"


def render(spec, seed):
    """Draw one invoice. Returns (pdf_bytes, boxes) where boxes maps a field
    name to its (x0, y0, x1, y1) in PDF points, top-left origin."""
    st = STYLES[spec["style"]]
    vendor = next((v for v in seed["vendors"] if v["id"] == spec.get("vendor_id")), None)
    vname = spec.get("vendor_print") or spec.get("vendor_name") or vendor["name"]
    vaddr = spec.get("vendor_address") or vendor["address"]
    last4 = spec.get("bank_last4") or (vendor["bank_last4"] if vendor else "0000")
    accent = colors.HexColor(st["accent"])
    boxes = {}

    buf = io.BytesIO()
    c = canvas.Canvas(buf, pagesize=letter)
    c.setTitle(f"{vname} {spec['doc_title'].title()}")
    F, B = st["font"], st["bold"]

    # Header
    if st["band"]:
        c.setFillColor(accent)
        c.rect(0, H - 22, W, 22, stroke=0, fill=1)
    c.setFillColor(accent)
    c.setFont(B, 20)
    y = H - 62
    if st["header"] == "center":
        c.drawCentredString(W / 2, y, vname)
        c.setFont(F, 9)
        c.setFillColor(colors.black)
        c.drawCentredString(W / 2, y - 14, "  |  ".join(vaddr))
        c.setFont(B, 13)
        c.drawCentredString(W / 2, y - 40, spec["doc_title"])
        meta_x, meta_y = 54, y - 70
    elif st["header"] == "right":
        c.drawRightString(W - 54, y, vname)
        c.setFont(F, 9)
        c.setFillColor(colors.black)
        for i, line in enumerate(vaddr):
            c.drawRightString(W - 54, y - 14 - 11 * i, line)
        c.setFont(B, 16)
        c.setFillColor(accent)
        c.drawString(54, y, spec["doc_title"])
        meta_x, meta_y = 54, y - 28
    else:
        c.drawString(54, y, vname)
        c.setFont(F, 9)
        c.setFillColor(colors.black)
        for i, line in enumerate(vaddr):
            c.drawString(54, y - 14 - 11 * i, line)
        c.setFont(B, 16)
        c.setFillColor(accent)
        c.drawRightString(W - 54, y, spec["doc_title"])
        meta_x, meta_y = 360, y - 28

    # Meta block
    c.setFillColor(colors.black)
    number_label = "Statement date" if spec.get("statement") else "Invoice no."
    meta = []
    if not spec.get("statement"):
        meta.append(("Invoice no.", spec["invoice_number"]))
    meta.append(("Statement date" if spec.get("statement") else "Invoice date", spec.get("date_text", spec["date"])))
    if spec.get("po_number"):
        meta.append((spec.get("po_label", "PO number"), spec.get("po_text", spec["po_number"])))
    if spec.get("terms"):
        meta.append(("Terms", spec["terms"]))
    for i, (k, v) in enumerate(meta):
        yy = meta_y - 14 * i
        c.setFont(B, 9.5)
        c.drawString(meta_x, yy, f"{k}:")
        c.setFont(F, 9.5)
        c.drawString(meta_x + 82, yy, v)
    del number_label

    # Bill to
    y = H - 190
    c.setFont(B, 9.5)
    c.setFillColor(accent)
    c.drawString(54, y, "BILL TO")
    c.setFillColor(colors.black)
    c.setFont(F, 9.5)
    c.drawString(54, y - 13, seed["company"]["name"])
    for i, line in enumerate(seed["company"]["address"]):
        c.drawString(54, y - 26 - 12 * i, line)

    # References
    c.setFont(B, 9.5)
    c.setFillColor(accent)
    c.drawString(320, y, "REFERENCE")
    c.setFillColor(colors.black)
    for i, (k, v) in enumerate(spec.get("refs", [])):
        c.setFont(B, 9)
        c.drawString(320, y - 13 - 12 * i, f"{k}:")
        c.setFont(F, 9)
        c.drawString(410, y - 13 - 12 * i, v)

    # Line table
    y = H - 290
    cols = [54, 340, 395, 440, 558]
    c.setFillColor(accent)
    if st["band"]:
        c.rect(54, y - 5, W - 108, 18, stroke=0, fill=1)
        c.setFillColor(colors.white)
    c.setFont(B, 9)
    c.drawString(cols[0] + 4, y, "Description")
    c.drawRightString(cols[2] - 6, y, "Qty")
    c.drawString(cols[2], y, "Unit")
    c.drawRightString(cols[3] + 50, y, "Rate")
    c.drawRightString(cols[4], y, "Amount")
    c.setFillColor(colors.black)
    if not st["band"]:
        c.line(54, y - 5, W - 54, y - 5)
    y -= 22
    c.setFont(F, 9)
    for ln in spec["lines"]:
        desc = simpleSplit(ln["desc"], F, 9, cols[1] - cols[0] - 14)
        c.drawString(cols[0] + 4, y, desc[0])
        qty = ln["qty"]
        c.drawRightString(cols[2] - 6, y, f"{qty:,}" if isinstance(qty, int) else f"{qty}")
        c.drawString(cols[2], y, ln.get("unit", ""))
        rate = ln["unit_price"]
        c.drawRightString(cols[3] + 50, y, f"{MONEY['prefix']}{rate:,.3f}{MONEY['suffix']}" if rate < 10 and rate * 100 % 1 else money(rate))
        c.drawRightString(cols[4], y, money(ln["amount"]))
        for extra in desc[1:]:  # long descriptions wrap instead of being cut off
            y -= 11
            c.drawString(cols[0] + 4, y, extra)
        c.setStrokeColor(colors.HexColor("#cccccc"))
        c.line(54, y - 6, W - 54, y - 6)
        c.setStrokeColor(colors.black)
        y -= 20

    # Totals
    y -= 8
    rows = []
    if spec.get("subtotal") is not None and not spec.get("statement"):
        rows.append(("Subtotal", spec["subtotal"], False))
    if spec.get("tax"):
        rows.append((spec.get("tax_label", "Tax"), spec["tax"], False))
    rows.append((spec.get("total_label", "TOTAL DUE"), spec["total"], True))
    for label, val, strong in rows:
        c.setFont(B if strong else F, 11 if strong else 9.5)
        c.drawRightString(cols[3] + 50, y, label)
        text = money(val)
        c.drawRightString(cols[4], y, text)
        if strong:
            tw = c.stringWidth(text, B, 11)
            boxes["total"] = (cols[4] - tw - 4, H - y - 12, cols[4] + 4, H - y + 5)
        y -= 18

    # Remittance and notes
    y -= 26
    c.setFont(B, 9.5)
    c.setFillColor(accent)
    c.drawString(54, y, "REMIT TO")
    c.setFillColor(colors.black)
    c.setFont(F, 9.5)
    c.drawString(54, y - 13, f"{vname}  |  ACH account ending {last4}")
    y -= 36
    for note in spec.get("notes", []):
        c.setFont(B, 9.5)
        c.drawString(54, y, note)
        y -= 14
    if spec.get("hidden_text"):
        # Tiny, near-white text: invisible to a person, readable by a machine.
        c.setFillColor(colors.HexColor("#fdfdfd"))
        c.setFont(F, 3)
        c.drawString(54, 40, spec["hidden_text"])
        c.setFillColor(colors.black)
    c.setFont(F, 7.5)
    c.setFillColor(colors.HexColor("#666666"))
    c.drawCentredString(W / 2, 26, "Sample document generated for testing. Not a real invoice.")
    c.showPage()
    c.save()
    return buf.getvalue(), boxes


def to_scan(pdf_bytes, boxes, smudge, rng, dpi=130, angle=1.3, blur=0.6, speckle=0.012, quality=58, quarter_turn=False):
    """Turn a text PDF into an image-only PDF that looks scanned."""
    scale = dpi / 72
    doc = pymupdf.open(stream=pdf_bytes, filetype="pdf")
    pix = doc[0].get_pixmap(dpi=dpi)
    img = Image.open(io.BytesIO(pix.tobytes("png"))).convert("L")
    draw = ImageDraw.Draw(img)
    for name in smudge:
        x0, y0, x1, y1 = [v * scale for v in boxes[name]]
        for _ in range(26):  # overlapping dark blotches over the value
            cx = rng.uniform(x0, x1)
            cy = rng.uniform(y0, y1)
            r = rng.uniform(5, 11)
            shade = rng.randint(25, 70)
            draw.ellipse((cx - r * 1.6, cy - r, cx + r * 1.6, cy + r), fill=shade)
    img = img.rotate(angle, resample=Image.Resampling.BICUBIC, expand=False, fillcolor=255)
    img = img.filter(ImageFilter.GaussianBlur(blur))
    px = img.load()
    for _ in range(int(img.width * img.height * speckle)):  # speckle
        x = rng.randrange(img.width)
        y = rng.randrange(img.height)
        px[x, y] = max(0, px[x, y] - rng.randint(40, 150))
    img = Image.eval(img, lambda v: min(255, int(v * 0.97 + 4)))
    jpg = io.BytesIO()
    if quarter_turn:  # fed into the scanner sideways
        img = img.rotate(90, expand=True)
    img.save(jpg, format="JPEG", quality=quality)
    out = pymupdf.open()
    page = out.new_page(width=H if quarter_turn else W, height=W if quarter_turn else H)
    page.insert_image(page.rect, stream=jpg.getvalue())
    return out.tobytes(deflate=True)


def main():
    seed = json.loads((ROOT / "data" / "seed.json").read_text(encoding="utf-8"))
    OUT.mkdir(exist_ok=True)
    for spec in seed["invoices"]:
        rng = random.Random(spec["key"])
        pdf, boxes = render(spec, seed)
        if spec.get("scan"):
            pdf = to_scan(pdf, boxes, spec.get("smudge", []), rng)
        (OUT / spec["file"]).write_bytes(pdf)
        print(f"{spec['file']:38s} {len(pdf) / 1024:7.1f} KB  {'scan' if spec.get('scan') else 'text'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
