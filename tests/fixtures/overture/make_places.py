"""Writes places.zstd.parquet: a tiny synthetic file shaped like an Overture Maps places file.

Three row groups with bbox statistics: Tampa (5 places), Kansas (2, far from every area) and
Charlotte (2). Only invented names, `.example` sites and 555 phone numbers. places.groups.json
holds the byte span of each row group, so a test can check which groups a reader downloaded.
Run with pyarrow installed: python make_places.py
"""

import json

import pyarrow as pa
import pyarrow.parquet as pq

ADDRESS = pa.struct([(name, pa.string()) for name in ("freeform", "locality", "postcode", "region", "country")])
SCHEMA = pa.schema(
    [
        ("id", pa.string()),
        ("names", pa.struct([("primary", pa.string())])),
        ("taxonomy", pa.struct([("primary", pa.string())])),
        ("addresses", pa.list_(ADDRESS)),
        ("websites", pa.list_(pa.string())),
        ("emails", pa.list_(pa.string())),
        ("phones", pa.list_(pa.string())),
        ("confidence", pa.float64()),
        ("sources", pa.list_(pa.struct([("dataset", pa.string()), ("license", pa.string())]))),
        ("operating_status", pa.string()),
        ("bbox", pa.struct([(name, pa.float32()) for name in ("xmin", "xmax", "ymin", "ymax")])),
    ]
)


def place(id, name, category, lon, lat, *, website=None, email=None, phone=None, address=None,
          confidence=0.9, licences=("CDLA-Permissive-2.0",), status="open"):
    return {
        "id": id,
        "names": {"primary": name},
        "taxonomy": {"primary": category},
        "addresses": [address] if address else [],
        "websites": [website] if website else [],
        "emails": [email] if email else [],
        "phones": [phone] if phone else [],
        "confidence": confidence,
        "sources": [{"dataset": "fixture", "license": licence} for licence in licences],
        "operating_status": status,
        "bbox": {"xmin": lon, "xmax": lon, "ymin": lat, "ymax": lat},
    }


GROUPS = [
    [
        place("fx-roof-1", "Fixture Roofing One", "roofing", -82.50, 27.95,
              website="https://roof-one.example", email="info@roof-one.example",
              phone="+1 813-555-0101",
              address={"freeform": "1 Example St", "locality": "Tampa", "postcode": "33601",
                       "region": "FL", "country": "US"}),
        place("fx-clean-1", "Fixture Cleaning", "home_cleaning", -82.40, 28.00,
              phone="(813) 555-0102", confidence=0.7,
              licences=("Apache-2.0", "CDLA-Permissive-2.0"), status=None),
        place("fx-food-1", "Fixture Diner", "restaurant", -82.45, 27.90,
              website="https://diner.example"),
        place("fx-hvac-odbl", "Fixture Share Alike", "hvac_service", -82.30, 27.80,
              website="https://share-alike.example", licences=("ODbL-1.0",)),
        place("fx-roof-closed", "Fixture Closed Roofing", "roofing", -82.60, 28.10,
              website="https://closed.example", status="permanently_closed"),
    ],
    [
        place("fx-roof-far", "Fixture Far Roofing", "roofing", -98.00, 38.50,
              website="https://far.example", email="far@far.example"),
        place("fx-clean-far", "Fixture Far Cleaning", "home_cleaning", -97.00, 39.00),
    ],
    [
        place("fx-hvac-1", "Fixture Heating & Air", "hvac_service", -80.84, 35.22,
              website="http://hvac-one.example/", email="Office@HVAC-One.example",
              phone="+17045550103", confidence=0.95,
              address={"freeform": "2 Sample Ave", "locality": "Charlotte", "postcode": "28202",
                       "region": "NC", "country": "US"}),
        place("fx-roof-2", "Fixture Roofing Two", "roofing", -80.70, 35.30, confidence=0.6),
    ],
]

with pq.ParquetWriter("places.zstd.parquet", SCHEMA, compression="zstd") as writer:
    for rows in GROUPS:
        writer.write_table(pa.Table.from_pylist(rows, schema=SCHEMA))

metadata = pq.ParquetFile("places.zstd.parquet").metadata
spans = []
for index in range(metadata.num_row_groups):
    group = metadata.row_group(index)
    starts, ends = [], []
    for column in range(group.num_columns):
        chunk = group.column(column)
        start = chunk.dictionary_page_offset if chunk.has_dictionary_page else chunk.data_page_offset
        starts.append(start)
        ends.append(start + chunk.total_compressed_size)
    spans.append({"rows": group.num_rows, "start": min(starts), "end": max(ends)})
with open("places.groups.json", "w") as out:
    json.dump({"groups": spans}, out, indent=2)
    out.write("\n")
