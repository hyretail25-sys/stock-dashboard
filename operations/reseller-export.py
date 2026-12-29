# Run in the existing brand-ops service, using a read-only SQLite handle. No raw customer fields leave it.
import sqlite3, gzip, base64
from app.db import DB_PATH
from app.reseller_risk import compact
from collections import defaultdict
conn=sqlite3.connect("file:"+DB_PATH+"?mode=ro",uri=True)
conn.row_factory=sqlite3.Row
conn.execute("PRAGMA query_only=ON")
conn.execute("BEGIN")
meta=conn.execute("SELECT fetched_at,latest_order,imported_counts FROM reseller_risk_sync WHERE id=1").fetchone()
fields="id,source,row_no,brand,product,quantity,ordered_at,channel,score,reasons,black_match,cluster_id,phone_key,real_phone_key,address_key,name_key,ip_key,card_key"
rows=[project(dict(r)) for r in conn.execute(f"SELECT {fields} FROM reseller_risk_records WHERE active=1 ORDER BY source,row_no")]
known={r["name"]:r["id"] for r in conn.execute("SELECT name,id FROM brands")}
products=defaultdict(set)
for r in conn.execute("SELECT name,brand_id FROM product_catalog"):
    products[compact(r["name"])].add(r["brand_id"])
catalog={p:next(iter(ids)) for p,ids in products.items() if len(ids)==1}
out=dict(mode="brand",at=int(meta["fetched_at"]*1000),latest=meta["latest_order"],counts=json.loads(meta["imported_counts"]),rows=rows,known=known,catalog=catalog,
         buildings=conn.execute("select count(distinct building_key) from reseller_risk_records where active=1 and building_key<>''").fetchone()[0],
         geocoded=conn.execute("select count(distinct building_key) from reseller_risk_records where active=1 and building_key in (select building_key from reseller_geocode_cache where status='ok')").fetchone()[0])
conn.close()
payload=base64.b64encode(gzip.compress(json.dumps(out,ensure_ascii=False,separators=(",",":")).encode(),compresslevel=5)).decode()
for i in range(0,len(payload),900):
    print("RDATA",i,payload[i:i+900])
print("REND",len(payload))
