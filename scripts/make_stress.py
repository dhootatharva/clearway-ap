"""Generate the stress test set: 48 invoices that vary how the same kinds of
invoice are presented, to find out where the reading breaks.

Usage (from the clearway folder):  python scripts/make_stress.py
Writes data/stress.json and one PDF per invoice into samples/stress/.

16 scenarios (clean, over the PO, wrong contract rate, bad arithmetic, changed
bank details, foreign currency, duplicate, no PO printed, and so on), each
printed three ways:
  a  digital PDF, standard formats
  b  digital PDF, with a different layout, date format, PO label, money format
     and spelling of the vendor name, chosen at random
  c  a scan: light, heavy (low resolution, more blur and noise), or sideways

The correct reading of each invoice is known because the generator wrote it.
The correct decision is worked out by running the rules on that correct
reading, so this set measures one thing: does the AI's reading lead to the
same decision a perfect reading would.
"""
import json
import random
import sys
from datetime import date, timedelta
from pathlib import Path

import make_invoices as mk

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "samples" / "stress"

L = lambda desc, qty, unit, price, cat: dict(desc=desc, qty=qty, unit=unit, unit_price=price, amount=round(qty * price, 2), category=cat)

SCENARIOS = [
    dict(id="clean-linehaul", what="Clean: linehaul and fuel surcharge", vendor="V001", po="PO-7702", prefix="INV-RC-",
         refs=[["Bill of lading", "884213"], ["Origin", "Dallas, TX"], ["Destination", "Memphis, TN"]],
         lines=[L("Linehaul, 53' dry van, Dallas TX to Memphis TN", 1, "load", 4250.0, "linehaul"), L("Fuel surcharge, 14% of linehaul", 1, "", 595.0, "fuel_surcharge")]),
    dict(id="detention-ok", what="Detention within the contract rate", vendor="V001", po="PO-7725", prefix="INV-RC-",
         refs=[["Bill of lading", "884377"], ["Origin", "Houston, TX"], ["Destination", "Phoenix, AZ"]],
         lines=[L("Linehaul, 53' dry van, Houston TX to Phoenix AZ", 1, "load", 6100.0, "linehaul"), L("Fuel surcharge, 15% of linehaul", 1, "", 915.0, "fuel_surcharge"),
                L("Detention at consignee, 4.0 hrs less 2 free", 2, "hr", 60.0, "detention")]),
    dict(id="detention-over", what="Detention above the contract rate", vendor="V001", po="PO-7725", prefix="INV-RC-",
         refs=[["Bill of lading", "884377"], ["Origin", "Houston, TX"], ["Destination", "Phoenix, AZ"]],
         lines=[L("Linehaul, 53' dry van, Houston TX to Phoenix AZ", 1, "load", 6100.0, "linehaul"), L("Fuel surcharge, 15% of linehaul", 1, "", 915.0, "fuel_surcharge"),
                L("Detention at consignee, 6.0 hrs", 6, "hr", 85.0, "detention")]),
    dict(id="fuel-ok", what="Clean: second carrier", vendor="V002", po="PO-7750", prefix="BMT-",
         refs=[["Load no.", "771045"], ["Lane", "St. Louis, MO to Nashville, TN"]],
         lines=[L("Linehaul, St. Louis MO to Nashville TN", 1, "load", 3900.0, "linehaul"), L("Fuel surcharge, 16% of linehaul", 1, "", 624.0, "fuel_surcharge")]),
    dict(id="fuel-over", what="Fuel surcharge above the contract cap", vendor="V002", po="PO-7750", prefix="BMT-",
         refs=[["Load no.", "771045"], ["Lane", "St. Louis, MO to Nashville, TN"]],
         lines=[L("Linehaul, St. Louis MO to Nashville TN", 1, "load", 3900.0, "linehaul"), L("Fuel surcharge, 22% of linehaul", 1, "", 858.0, "fuel_surcharge")]),
    dict(id="parts-tax", what="Clean: parts and labour with sales tax", vendor="V005", po="PO-7718", prefix="IH-", tax=190.61, tax_label="Sales tax 8.25%",
         refs=[["Unit", "T-418"], ["Work order", "WO-58112"]],
         lines=[L("Labour, front and rear brake service", 6, "hr", 145.0, "service"), L("Brake pads and rotors, heavy-duty set", 1, "set", 1240.4, "parts"),
                L("Shop supplies and disposal", 1, "", 200.0, "other")]),
    dict(id="fuel-delivery", what="Clean: bulk fuel, three-decimal unit price", vendor="V004", po="PO-7770", prefix="PF-",
         refs=[["Delivery ticket", "60219"], ["Site", "Omaha yard"]],
         lines=[L("Ultra-low sulfur diesel", 2500, "gal", 3.365, "other")]),
    dict(id="customs", what="Clean: customs brokerage", vendor="V007", po="PO-7780", prefix="ACB-",
         refs=[["Entry no.", "9KX-4410772"], ["Port", "Laredo, TX"]],
         lines=[L("Customs entry filing and brokerage", 1, "entry", 1450.0, "service"), L("Bond and documentation fees", 1, "", 425.0, "service")]),
    dict(id="storage", what="Clean: monthly storage", vendor="V006", po="PO-7740", prefix="KWG-2026-",
         refs=[["Agreement", "WH-2291"], ["Period", "November 2026"]],
         lines=[L("Pallet storage, November 2026", 1400, "pallet", 9.0, "storage")]),
    dict(id="many-lines", what="Clean: eight line items", vendor="V003", po="PO-7755", prefix="INV-",
         refs=[["Container", "MSKU8820114"], ["Terminal", "Long Beach, Berth 212"]],
         lines=[L("Vessel discharge lift", 1, "lift", 1180.0, "service"), L("Yard handling", 2, "move", 310.0, "service"), L("Chassis rental", 4, "day", 95.0, "service"),
                L("Gate transaction fee", 2, "", 85.0, "service"), L("Reefer plug-in monitoring", 3, "day", 140.0, "service"), L("Weighing and VGM certificate", 1, "", 175.0, "service"),
                L("Customs exam staging", 1, "", 1245.0, "service"), L("Documentation fee", 1, "", 610.0, "service")]),
    dict(id="over-po", what="Billed above the purchase order", vendor="V007", po="PO-7780", prefix="ACB-",
         refs=[["Entry no.", "9KX-4410772"], ["Port", "Laredo, TX"]],
         lines=[L("Customs entry filing and brokerage", 1, "entry", 1450.0, "service"), L("Bond and documentation fees", 1, "", 425.0, "service"),
                L("Expedited clearance", 1, "", 380.0, "service")]),
    dict(id="line-maths", what="A line where quantity times rate is not the amount", vendor="V005", po="PO-7718", prefix="IH-",
         refs=[["Unit", "T-418"], ["Work order", "WO-58140"]], bad_line=True,
         lines=[L("Labour, brake inspection", 4, "hr", 145.0, "service"), L("Brake pads, heavy-duty set", 1, "set", 980.0, "parts")]),
    dict(id="bank-change", what="Bank details changed", vendor="V004", po="PO-7770", prefix="PF-", bank_last4="3071",
         refs=[["Delivery ticket", "60219"], ["Site", "Omaha yard"]], notes=["NOTICE: please update your records with our new bank account shown above."],
         lines=[L("Ultra-low sulfur diesel", 2500, "gal", 3.365, "other")]),
    dict(id="currency", what="Billed in Canadian dollars", vendor="V002", po="PO-7750", prefix="BMT-", currency="CAD",
         refs=[["Load no.", "771045"], ["Lane", "St. Louis, MO to Nashville, TN"]],
         lines=[L("Linehaul, St. Louis MO to Nashville TN", 1, "load", 3900.0, "linehaul")]),
    dict(id="duplicate", what="Already-paid invoice resent with a shortened number", vendor="V004", po="PO-7661", number="118204", fixed_date="2026-11-17",
         refs=[["Delivery ticket", "60102"], ["Site", "Kansas City yard"]],
         lines=[L("Ultra-low sulfur diesel", 2800, "gal", 3.3, "other")]),
    dict(id="no-po", what="No PO number printed, reference only", vendor="V005", po=None, prefix="IH-", tax=190.61, tax_label="Sales tax 8.25%",
         refs=[["Unit", "T-418"], ["Work order", "WO-58112"]],
         lines=[L("Labour, front and rear brake service", 6, "hr", 145.0, "service"), L("Brake pads and rotors, heavy-duty set", 1, "set", 1240.4, "parts"),
                L("Shop supplies and disposal", 1, "", 200.0, "other")]),
]

DATE_FORMATS = {
    "2026-12-05": lambda d: d.isoformat(),
    "12/05/2026": lambda d: d.strftime("%m/%d/%Y"),
    "December 5, 2026": lambda d: f"{d.strftime('%B')} {d.day}, {d.year}",
    "05 Dec 2026": lambda d: d.strftime("%d %b %Y"),
    "12/5/26": lambda d: f"{d.month}/{d.day}/{d.strftime('%y')}",
}
PO_FORMATS = {
    "PO number: PO-7702": lambda po: ("PO number", po),
    "P.O. #: 7702": lambda po: ("P.O. #", po.replace("PO-", "")),
    "Purchase order: PO 7702": lambda po: ("Purchase order", po.replace("-", " ")),
    "Customer PO: 7702": lambda po: ("Customer PO", po.replace("PO-", "")),
}
MONEY_FORMATS = {
    "$1,234.00": dict(prefix="$", suffix="", commas=True),
    "1234.00": dict(prefix="", suffix="", commas=False),
    "USD 1,234.00": dict(prefix="USD ", suffix="", commas=True),
    "1,234.00 USD": dict(prefix="", suffix=" USD", commas=True),
}
NAME_FORMATS = {
    "as on file": lambda n: n,
    "UPPER CASE": lambda n: n.upper(),
    "with punctuation": lambda n: n.replace(" LLC", ", L.L.C.").replace(" Inc", ", Inc.").replace(" Co", " Co."),
}
SCANS = {
    "light scan": dict(dpi=130, angle=1.3, blur=0.6, speckle=0.012, quality=58),
    "heavy scan": dict(dpi=92, angle=-2.4, blur=0.9, speckle=0.03, quality=38),
    "sideways scan": dict(dpi=130, angle=0.8, blur=0.6, speckle=0.012, quality=58, quarter_turn=True),
}


def main():
    seed = json.loads((ROOT / "data" / "seed.json").read_text(encoding="utf-8"))
    vendors = {v["id"]: v for v in seed["vendors"]}
    OUT.mkdir(parents=True, exist_ok=True)
    rng = random.Random(20261210)
    specs = []
    scan_names = list(SCANS)
    for si, sc in enumerate(SCENARIOS):
        for vi, variant in enumerate("abc"):
            d = date(2026, 11, 20) + timedelta(days=rng.randrange(0, 20))
            if sc.get("fixed_date"):
                d = date.fromisoformat(sc["fixed_date"])
            number = sc.get("number") or f"{sc['prefix']}{rng.randrange(21000, 99999)}"
            lines = [dict(l) for l in sc["lines"]]
            if sc.get("bad_line"):
                lines[0]["amount"] = round(lines[0]["amount"] + 145.0, 2)  # 4 hrs billed as 5
            subtotal = round(sum(l["amount"] for l in lines), 2)
            tax = sc.get("tax", 0)
            currency = sc.get("currency", "USD")
            if variant == "a":
                date_f, po_f, money_f, name_f, style, scan = "2026-12-05", "PO number: PO-7702", "$1,234.00", "as on file", 1 + (si % 6), None
            elif variant == "b":
                date_f, po_f, money_f, name_f = rng.choice(list(DATE_FORMATS)[1:]), rng.choice(list(PO_FORMATS)[1:]), rng.choice(list(MONEY_FORMATS)[1:]), rng.choice(list(NAME_FORMATS)[1:])
                style, scan = rng.randrange(1, 7), None
            else:
                date_f, po_f, money_f, name_f = rng.choice(list(DATE_FORMATS)), "PO number: PO-7702", "$1,234.00", "as on file"
                style, scan = rng.randrange(1, 7), scan_names[si % 3]
            money = dict(MONEY_FORMATS[money_f])
            if currency == "CAD":
                money, money_f = dict(prefix="CAD ", suffix="", commas=True), "CAD 1,234.00"
            vendor = vendors[sc["vendor"]]
            spec = dict(
                key=f"{sc['id']}-{variant}", file=f"{si + 1:02d}{variant}-{sc['id']}.pdf", order=si * 3 + vi + 1, title=sc["what"], scenario=sc["id"],
                variation=dict(kind="scan" if scan else "digital", scan=scan, date=date_f, po=po_f if sc.get("po") else "none printed", money=money_f, name=name_f, layout=style),
                vendor_id=sc["vendor"], vendor_name=NAME_FORMATS[name_f](vendor["name"]), style=style, scan=bool(scan), doc_title="INVOICE",
                invoice_number=number, date=d.isoformat(), date_text=DATE_FORMATS[date_f](d), refs=sc["refs"], lines=lines,
                subtotal=subtotal, tax=tax, total=round(subtotal + tax, 2), terms="Net 30", currency=currency,
            )
            if sc.get("tax_label"):
                spec["tax_label"] = sc["tax_label"]
            if sc.get("po"):
                label, text = PO_FORMATS[po_f](sc["po"])
                spec.update(po_number=sc["po"], po_label=label, po_text=text)
            if sc.get("bank_last4"):
                spec["bank_last4"] = sc["bank_last4"]
            if sc.get("notes"):
                spec["notes"] = sc["notes"]
            mk.MONEY.update(money)
            pdf, boxes = mk.render(spec, seed)
            if scan:
                pdf = mk.to_scan(pdf, boxes, [], random.Random(spec["key"]), **SCANS[scan])
            (OUT / spec["file"]).write_bytes(pdf)
            specs.append(spec)
            print(f"{spec['file']:34s} {len(pdf) / 1024:7.1f} KB  {scan or 'digital':14s} {date_f:18s} {money_f}")
    mk.MONEY.update(dict(prefix="$", suffix="", commas=True))
    (ROOT / "data" / "stress.json").write_text(json.dumps(dict(invoices=specs), indent=1) + "\n", encoding="utf-8")
    print(f"\n{len(specs)} invoices written.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
