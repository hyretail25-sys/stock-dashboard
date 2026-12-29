"""Offline test of the existing-auth, approved-only workstation handler."""
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import json
import time

source = Path(__file__).resolve().parents[1]
ns = {"json":json, "re":__import__("re")}
compile((source / "cafe-action.py").read_bytes() + b"\n" + (source / "cafe-reader.py").read_bytes(),
             "<combined>", "exec")
exec((source / "cafe-action.py").read_bytes(), ns)
calls = []
class Local:
    def __init__(self, host, timeout):
        assert host == "example.cafe24api.com"
    def request(self, method, path, data, headers):
        calls.append((method,path,json.loads(data)))
    def getresponse(self):
        return SimpleNamespace(status=201, read=lambda n:b'{"articles":[{"article_no":2}],"reply":{"article_no":1},"returnrequests":[{"undone":"T"}]}')
    def close(self):
        pass
row=dict(revision="version",article_no=1,board=6,secret=True,order_id="order",ref="line")
ns.update(brands=SimpleNamespace(brand_scope=lambda key:nullcontext()),db=SimpleNamespace(new_session=lambda key:nullcontext()),
          client_for=lambda s:SimpleNamespace(token_status=lambda:dict(user_id="test",mall_id="example"),access_token=lambda:""),
          collect=lambda b,src:{src:[row],"permissions":[True]*4})
def run(**fields):
    job=dict(source="board",revision="version",action="reply",until=time.time()*1000+10000,message="<test>")
    job.update(fields)
    return ns["execute_once"]({"id":"sample"},job,"192.0.2.1")
with patch("http.client.HTTPSConnection",Local):
    assert not run(revision="changed")
    assert not run(until=0)
    assert not run(action="approve")
    assert not run(source="refund")
    assert not calls
    assert run() and calls[-1][2]["requests"][0]["content"]=="&lt;test&gt;"
    assert calls[-1][2]["requests"][0]["secret"]=="T"
    assert run(source="urgent")
    assert run(source="return",action="reject")
    assert len(calls)==3
print("Offline Cafe24 worker checks passed")
