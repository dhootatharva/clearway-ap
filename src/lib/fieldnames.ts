// Vendors label the same thing in many ways ("B/L", "BOL No.", "Bill of
// lading"). The reader copies every labelled value it finds, with the label as
// printed; this list turns those labels into one standard name, so the same
// fact is always found under the same heading. A label that is not on the list
// is still kept and shown, marked as not recognised, so nothing is lost and a
// label that keeps turning up can be added here.

const KNOWN: [name: string, group: string, labels: string[]][] = [
  ["Bill of lading", "Shipment", ["bill of lading", "bol", "b/l", "bl no", "bol no", "bol number", "lading"]],
  ["PRO number", "Shipment", ["pro", "pro no", "pro number", "freight bill", "freight bill no"]],
  ["Load number", "Shipment", ["load", "load no", "load number", "load id", "shipment", "shipment no", "shipment id", "trip", "trip no"]],
  ["Container", "Shipment", ["container", "container no", "container number", "cntr", "equipment no"]],
  ["Booking", "Shipment", ["booking", "booking no", "booking number"]],
  ["Origin", "Shipment", ["origin", "from", "pickup", "pick up", "shipper", "ship from"]],
  ["Destination", "Shipment", ["destination", "to", "delivery", "consignee", "ship to", "deliver to"]],
  ["Ship date", "Shipment", ["ship date", "shipped", "pickup date", "pick up date", "date shipped"]],
  ["Delivery date", "Shipment", ["delivered", "delivery date", "date delivered", "pod date"]],
  ["Service date", "Shipment", ["service date", "date of service", "service period", "period", "billing period"]],
  ["Weight", "Shipment", ["weight", "gross weight", "wt", "lbs"]],
  ["Distance", "Shipment", ["miles", "distance", "mileage"]],
  ["Equipment", "Shipment", ["equipment", "equipment type", "trailer type", "trailer", "trailer no"]],
  ["Vehicle or unit", "Shipment", ["unit", "unit no", "unit number", "truck", "truck no", "tractor", "vehicle", "vin"]],
  ["Odometer", "Shipment", ["odometer", "mileage in", "odometer reading"]],
  ["Driver", "Shipment", ["driver", "driver name"]],
  ["Port", "Shipment", ["port", "port of entry", "terminal"]],
  ["Customs entry", "Shipment", ["entry no", "entry number", "customs entry", "entry"]],
  ["Work order", "Order", ["work order", "wo", "wo no", "work order no", "job", "job no", "ticket", "delivery ticket", "ticket no"]],
  ["Agreement", "Order", ["agreement", "agreement no", "contract", "contract no", "storage agreement"]],
  ["Customer number", "Order", ["customer no", "customer number", "account", "account no", "account number", "customer id", "cust no"]],
  ["Bill to", "Order", ["bill to", "billed to", "sold to", "customer"]],
  ["Ordered by", "Order", ["ordered by", "requested by", "buyer", "attention", "attn"]],
  ["Currency", "Payment", ["currency"]],
  ["Payment terms", "Payment", ["terms", "payment terms"]],
  ["Due date", "Payment", ["due", "due date", "payment due", "pay by"]],
  ["Early payment discount", "Payment", ["discount", "discount terms", "early payment discount"]],
  ["Late fee", "Payment", ["late fee", "interest", "late charge", "finance charge"]],
  ["Tax rate", "Payment", ["tax rate", "sales tax rate", "gst rate", "hst rate", "vat rate"]],
  ["Tax ID", "Vendor", ["tax id", "ein", "fein", "tin", "gst no", "hst no", "gst/hst no", "business no", "vat no", "rfc"]],
  ["Carrier authority", "Vendor", ["mc", "mc no", "mc number", "dot", "dot no", "usdot", "scac"]],
  ["Vendor contact", "Vendor", ["contact", "phone", "tel", "telephone", "email", "e-mail", "website", "fax"]],
  ["Remit-to address", "Vendor", ["remit to", "remittance address", "remit address", "pay to"]],
];

const key = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[#.:]/g, " ")
    .replace(/\b(number|num|nbr)\b/g, "no")
    .replace(/\s+/g, " ")
    .trim();

const LOOKUP = new Map<string, { name: string; group: string }>();
for (const [name, group, labels] of KNOWN) {
  LOOKUP.set(key(name), { name, group });
  for (const l of labels) LOOKUP.set(key(l), { name, group });
}

/** The standard name for a label as printed, or null when it is not on the list. */
export function standardName(label: string): { name: string; group: string } | null {
  const k = key(label);
  return LOOKUP.get(k) ?? LOOKUP.get(k.replace(/ no$/, "")) ?? null;
}

export const KNOWN_FIELD_COUNT = KNOWN.length;
