"""Adapted from brand-ops app/reseller_risk.py (deployed 1.12.177, parser 2).
Only the in-memory parsing and scoring functions are used. No database or credential imports.
"""
from collections import defaultdict
from datetime import date, datetime, timedelta
import hashlib, html, hmac, math, re, unicodedata
SHEETS={"bulk":("다량구매자",0),"blacklist":("블랙리스트",1617587966),"orders":("주문수집",545896595)}
RECENT_DAYS=90

def clean(value):
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return unicodedata.normalize("NFKC", str(value)).strip()


def compact(value):
    return "".join(c for c in clean(value).casefold() if c.isalnum())


def token(value, key):
    return hmac.new(key, value.encode("utf-8"), hashlib.sha256).hexdigest() if value else ""


def phone(value):
    digits = re.sub(r"[^0-9]", "", clean(value))
    if digits.startswith("82") and len(digits) >= 11:
        digits = "0" + digits[2:]
    if len(digits) == 10 and digits.startswith("10"):
        digits = "0" + digits
    return digits if 8 <= len(digits) <= 13 else ""


def address_parts(value):
    text = clean(value)
    text = re.sub(r"^\s*\(?\d{5}\)?\s*", "", text)
    text = re.sub(r"\s+", " ", text)
    for old, new in {"서울특별시":"서울", "부산광역시":"부산", "대구광역시":"대구", "인천광역시":"인천", "광주광역시":"광주",
                     "대전광역시":"대전", "울산광역시":"울산", "세종특별자치시":"세종", "경기도":"경기", "강원특별자치도":"강원",
                     "전북특별자치도":"전북", "제주특별자치도":"제주"}.items():
        text = text.replace(old, new)
    text = re.sub(r"(\d+)\s*동\s*[-, ]*\s*(\d+)\s*호", r"\1동 \2호", text)
    # A documented road/lot number is required for geocoding; never substitute a district centroid.
    match = re.search(r"(?:로|길|번길)\s*\d+(?:-\d+)?(?=\s|$|[,(])", text)
    if not match:
        match = re.search(r"(?:동|리|가)\s*\d+(?:-\d+)?(?=\s|$|[,(])", text)
    base = text[:match.end()].strip() if match else ""
    # The mask exposes only city/district for operator screening; the source row is linked for detailed review.
    mask = " ".join(text.split()[:2]) + " …" if text else ""
    if base:
        tail=text[len(base):]
        tail=re.sub(r"\b(\d{1,4})\s*-\s*(\d{2,4})\s*$",r"\1동 \2호",tail)
        text=base+tail
    def address_key(v):return re.sub(r"[^0-9a-z가-힣-]","",v.casefold())
    return address_key(text), address_key(base), base, mask


def variants(value, key):
    if len(value) < 3 or len(value) > 48:
        return []
    return sorted({token(value[:i] + value[i+1:], key) for i in range(len(value))})


def day(value):
    if isinstance(value, (datetime, date)):
        return value.strftime("%Y-%m-%d")
    m = re.search(r"(\d{2,4})[./-]\s*(\d{1,2})[./-]\s*(\d{1,2})", clean(value))
    if not m:
        return ""
    try:
        year, month, d = map(int, m.groups())
        return date(year + 2000 if year < 100 else year, month, d).isoformat()
    except ValueError:
        return ""


def quantity(value):
    txt = clean(value)
    if re.fullmatch(r"\d+", txt):
        return int(txt)
    m = re.search(r"(\d+)\s*\+\s*(\d+)\s*(?:개|박스)(?!월|입|\s*당)", txt)
    if m:
        return int(m[1]) + int(m[2])
    matches = re.findall(r"(\d+)\s*(?:개|박스)(?!월|입|\s*당)", txt)
    return int(matches[0]) if len(matches) == 1 else None


def _brand(known, explicit, text, products):
    name = clean(explicit)
    if name in known:
        return known[name], name
    candidates = [(k, v) for k, v in known.items() if compact(k) and compact(k) in compact(text)]
    if candidates:
        name, bid = max(candidates, key=lambda kv: len(kv[0]))
        return bid, name
    matches=[(p,b) for p,b in products.items() if p and p in compact(text)]
    if matches:
        longest=max(len(x[0]) for x in matches); ids={b for p,b in matches if len(p)==longest}
        if len(ids)==1:
            bid=ids.pop(); return bid,next((n for n,v in known.items() if v==bid),name or "미매핑")
    return "", name or "미매핑"


def _mask_name(value):
    v = clean(value)
    return (v[0] + "*" * max(1, min(len(v)-1, 5))) if v else ""


def _mask_memo(value):
    value = html.unescape(re.sub(r"<[^>]*>", "", clean(value)))
    return re.sub(r"(?:\d{2,4}[- ]\d{3,4}[- ]\d{4}|\d{7,})", "***", value)[:160]


def _optional_fields(headers, cells, channel, key):
    empty=dict(ip_key="",card_key="",member_key="",email_key="")
    if not ("카페24" in clean(channel) or "자사몰" in clean(channel)):
        return empty
    values={compact(h):clean(v) for h,v in zip(headers,cells) if h and v is not None}
    def get(*labels): return next((values.get(compact(l),"") for l in labels if values.get(compact(l))),"")
    ip=get("동일 주문 IP","주문 IP","주문자 IP","IP")
    if ip:
        import ipaddress
        try:empty["ip_key"]=token(str(ipaddress.ip_address(ip)),key)
        except ValueError:pass
    member=get("회원 ID","회원ID","회원아이디","주문자 ID")
    email=get("이메일","회원 이메일","주문자 이메일")
    empty["member_key"]=token(compact(member),key)
    empty["email_key"]=token(email.casefold(),key) if "@" in email else ""
    issuer=compact(get("카드사","PG 카드사")); first=get("카드 앞6","앞6자리","카드 BIN"); last=get("카드 뒤4","뒤4자리")
    masked=get("PG 마스킹 카드","마스킹 카드번호","마스킹 카드")
    m=re.fullmatch(r"(\d{6})[\s-]*[Xx*•●]+[\s-]*(\d{4})",masked)
    if m:first,last=m.groups()
    if issuer and re.fullmatch(r"\d{6}",first) and re.fullmatch(r"\d{4}",last):
        empty["card_key"]=token(issuer+first+last,key)
    return empty


def _make_record(source, row_no, values, known, key, now, headers=(),products=None):
    cells = list(values) + [None] * max(0, 12 - len(values))
    if not any(clean(v) for v in cells):
        return None
    if source == "bulk":
        name, brand, address, contact, product, qty, ordered = cells[:7]
        real, memo, channel = "", "", ""
        quantity_text=clean(qty)
        qty = quantity(qty)
        if not clean(product):
            match=re.match(r"(.+?)\s+\d+\s*(?:개|박스)\s*구매",quantity_text)
            if match:product=match[1]
    elif source == "blacklist":
        name, brand, address, contact, real, memo, ordered = cells[:7]
        match=re.match(r"(.+?)\s+\d+\s*(?:개|박스)\s*구매",clean(memo))
        product, qty, channel = (match[1] if match else ""), quantity(memo), ""
    else:
        product, option, name, address, ordered, channel, contact = cells[:7]
        brand, real, memo = "", "", clean(option)[:120]
        qty = quantity(option)
    if not any(clean(v) for v in (name, address, contact)):
        return None
    brand_id, brand_name = _brand(known, brand, f"{clean(product)} {clean(channel)} {clean(brand)}",products or {})
    full, building, base, address_mask = address_parts(address)
    name_normal = compact(name)
    contact_normal, real_normal = phone(contact), phone(real)
    encrypted_base = base  # In-memory geocoding only. Never included in the exported rows.
    # Optional first-party keys only when validated upstream; source sheet does not contain these fields.
    return dict(id=f"{source}:{row_no}",source=source,row_no=row_no,brand_id=brand_id,brand=brand_name,
                product=clean(product)[:180],quantity=qty,ordered_at=day(ordered),channel=clean(channel)[:100],
                name_mask=_mask_name(name),phone_mask="***-****-"+contact_normal[-4:] if contact_normal else "",
                real_phone_mask="***-****-"+real_normal[-4:] if real_normal else "",address_mask=address_mask,memo=_mask_memo(memo),name_key=token(name_normal,key),phone_key=token(contact_normal,key),
                real_phone_key=token(real_normal,key),address_key=token(full,key),building_key=token(building,key),
                name_variants=variants(name_normal,key),address_variants=variants(building,key),base_cipher=encrypted_base,
                **_optional_fields(headers,cells,channel,key),score=0,reasons=[],black_match=0,cluster_id="",active=1,source_stamp=now)


def parse_snapshot(tabs, known, key, today=None, products=None):
    today = today or date.today()
    cutoff = (today - timedelta(days=RECENT_DAYS-1)).isoformat()
    now = 0; records=[]; counts={}; imported={}; latest=""
    for source,(name,_) in SHEETS.items():
        rows=tabs[name]
        if not rows:
            raise ValueError(f"{name} 헤더 없음")
        head=[clean(v) for v in rows[0][:7]]
        required={"bulk":{0:"수령자명",1:"브랜드",2:"주소",3:"연락처",4:"제품명",5:"수량",6:"발주일자"},
                  "blacklist":{0:"수령자명",1:"브랜드",2:"주소",3:"연락처",4:"실번호",5:"메모",6:"발주일자"},
                  "orders":{1:"판매처 옵션",2:"수령자이름",3:"수령자주소",4:"발주일",5:"판매처",6:"수령자휴대폰"}}[source]
        if len(head)<7 or any(head[i]!=label for i,label in required.items()):
            raise ValueError(f"{name} 열 구조 확인 필요")
        counts[source]=0; imported[source]=0
        for row_no,row in enumerate(rows[1:],2):
            if not any(clean(v) for v in row):continue
            counts[source]+=1
            if source=="orders":
                ordered=day(row[4] if len(row)>4 else None)
                latest=max(latest,ordered)
                if not ordered or ordered<cutoff:continue
            record=_make_record(source,row_no,row,known,key,now,rows[0],products)
            if record:
                records.append(record); imported[source]+=1
    return records,counts,imported,latest


def distance_m(a,b):
    lat1,lon1=map(math.radians,a); lat2,lon2=map(math.radians,b)
    h=math.sin((lat2-lat1)/2)**2+math.cos(lat1)*math.cos(lat2)*math.sin((lon2-lon1)/2)**2
    return 6371000*2*math.asin(min(1,math.sqrt(h)))


def cluster_records(records, coordinates):
    groups=defaultdict(list)
    for r in records:
        if r["source"]!="blacklist" and r["building_key"] in coordinates:
            groups[r["building_key"]].append(r)
    cells=defaultdict(list)
    for building in groups:
        lat,lon=coordinates[building];cells[(math.floor(lat/.0045),math.floor(lon/.0055))].append(building)
    assigned=set()
    for building in sorted(groups,key=lambda x:(-len(groups[x]),x)):
        if building in assigned:continue
        lat,lon=coordinates[building];x,y=math.floor(lat/.0045),math.floor(lon/.0055)
        neighbors=[k for i in range(x-2,x+3) for j in range(y-2,y+3) for k in cells.get((i,j),[])
                   if k not in assigned and distance_m((lat,lon),coordinates[k])<=500]
        identities={(r["phone_key"] or r["name_key"],r["ordered_at"],r["product"]) for k in neighbors for r in groups[k]}
        if len(neighbors)<2 or len(identities)<3:continue
        cid="geo-"+building[:16]
        for k in neighbors:
            assigned.add(k)
            for r in groups[k]:r["cluster_id"]=cid


def score_records(records,coordinates=None):
    phone_index=defaultdict(list); address_index=defaultdict(list); building_index=defaultdict(list)
    blacklist_phones=set(); blacklist_identity=set(); name_variants=defaultdict(set); address_variants=defaultdict(set)
    for r in records:
        for p in {r["phone_key"],r["real_phone_key"]}-{ ""}:
            phone_index[p].append(r)
            if r["source"]=="blacklist":blacklist_phones.add(p)
        if r["address_key"]: address_index[r["address_key"]].append(r)
        if r["building_key"]: building_index[r["building_key"]].append(r)
        if r["source"]=="blacklist" and r["name_key"] and r["address_key"]:
            blacklist_identity.add((r["name_key"],r["address_key"]))
        for v in r["name_variants"]:
            if r["building_key"]:name_variants[(r["building_key"],v)].add(r["name_key"])
        for v in r["address_variants"]:
            if r["name_key"]:address_variants[(r["name_key"],v)].add(r["building_key"])
    cluster_records(records,coordinates or {})
    def distinct(rows):
        return len({(r["name_key"],r["ordered_at"],r["product"],r["address_key"]) for r in rows if r["source"]!="blacklist"})
    phone_counts={p:distinct(rows) for p,rows in phone_index.items()}
    address_counts={p:distinct(rows) for p,rows in address_index.items()}
    building_counts={p:distinct(rows) for p,rows in building_index.items()}
    firstparty={key:defaultdict(set) for key in ("ip_key","card_key","member_key","email_key")}
    for r in records:
        if "카페24" in r["channel"] or "자사몰" in r["channel"]:
            for k,idx in firstparty.items():
                if r[k]:idx[r[k]].add((r["ordered_at"],r["name_key"],r["product"]))
    for r in records:
        reasons=[];score=0
        if r["quantity"] is not None and r["quantity"]>=6:
            score+=40 if r["quantity"]>=12 else 30;reasons.append("6개 이상 대량구매")
        phones={r["phone_key"],r["real_phone_key"]}-{ ""}
        if any(phone_counts.get(p,0)>1 for p in phones):score+=20;reasons.append("연락처·실번호 반복")
        if r["address_key"] and address_counts.get(r["address_key"],0)>1:score+=15;reasons.append("정규화 주소 반복")
        elif r["building_key"] and building_counts.get(r["building_key"],0)>1:score+=10;reasons.append("동일 건물 주소")
        if any(len(name_variants[(r["building_key"],v)])>1 for v in r["name_variants"]):score+=10;reasons.append("동일 건물 이름 유사")
        if any(len(address_variants[(r["name_key"],v)])>1 for v in r["address_variants"]):score+=10;reasons.append("동일 이름 주소 유사")
        if r["cluster_id"]:score+=20;reasons.append("반경 500m 주문 군집")
        if "카페24" in r["channel"] or "자사몰" in r["channel"]:
            for k,points,label in (("ip_key",15,"동일 주문 IP"),("card_key",20,"동일 마스킹 카드")):
                if r[k] and len(firstparty[k][r[k]])>1:score+=points;reasons.append(label)
            if any(r[k] and len(firstparty[k][r[k]])>1 for k in ("member_key","email_key")):
                score+=15;reasons.append("동일 회원·이메일")
        r["base_score"]=min(100,score)
        if r["source"]=="blacklist" or phones&blacklist_phones or (r["name_key"],r["address_key"]) in blacklist_identity:
            score=100;r["black_match"]=1;reasons.append("블랙리스트 일치")
        r["score"]=min(100,score);r["reasons"]=reasons
    return records
