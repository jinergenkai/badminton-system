#!/usr/bin/env python3
"""backend/api — HTTP API nhỏ (stdlib) trên SQLite.

Chức năng:
  GET  /api/health                 -> {ok:true}
  GET  /api/roster                 -> danh bạ người chơi (nguồn chung)
  POST /api/players                 -> tạo/sửa người chơi (Flutter/host); đẩy mirror lên Blob
  POST /api/sync/matches            -> Flutter đẩy trận; tính lại Elo
  GET  /api/ranking                 -> bảng xếp hạng (Elo)
  GET  /api/profile?id=            -> hồ sơ 1 người: các trận + Elo trước/sau, đồng đội, đối thủ
  GET  /api/pickup?date=YYYY-MM-DD  -> số trận từng người trong ngày (mặc định hôm nay)
  GET  /api/pickup?session=<id>     -> như trên nhưng theo buổi (cũ, giữ tương thích)
  POST /api/roster/reseed           -> kéo lại danh bạ từ sổ tiền (Blob) + đẩy mirror
  GET  /api/board?date=             -> bảng xếp sân của ngày (ai có mặt + các sân 4 ô)
  POST /api/board  {pass,date,rev,board}     -> lưu bảng xếp sân (409 nếu lệch rev)
  POST /api/players/level {pass,id,level}    -> đặt trình độ (Elo khởi điểm), tính lại Elo
  POST /api/players/host  {pass,id,host}     -> đánh dấu host sân (nhãn hiển thị)
  POST /api/pairs  {pass[,a,b,kind]}         -> cặp hợp/tránh (like|avoid|''=bỏ); luôn cần mật khẩu, trả cả danh sách
  POST /api/guests        {pass,name,short?} -> tạo khách vãng lai (mật khẩu quản trị)
  POST /api/guests/hide   {pass,id}          -> ẩn khách

Danh bạ sổ tiền được kéo lại định kỳ (RESEED_MINUTES, mặc định 10) để người mới
thêm ở web tự sang backend/phone — kể cả khi home server vừa sống lại.

Bảo vệ ghi (POST): từ internet phải kèm `Authorization: Bearer <API_TOKEN>`;
máy trong TRUSTED_NETS (WireGuard) thì khỏi token. Đọc (GET) mở.
id người chơi = id GỐC sổ tiền.
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

import db

TRUSTED_NETS = os.environ.get("TRUSTED_NETS", "127.0.0.1/32,10.8.0.3/32")
API_TOKEN = os.environ.get("API_TOKEN", "").strip()
BILLBOOK_URL = os.environ.get("BILLBOOK_URL", "").strip()          # vd https://<proj>.vercel.app/api/data
ROSTER_PUSH_URL = os.environ.get("ROSTER_PUSH_URL", "").strip()    # vd https://<proj>.vercel.app/api/roster
ROSTER_PUSH_TOKEN = os.environ.get("ROSTER_PUSH_TOKEN", "").strip()
# Cổng sân trống: proxy nội bộ sang service crawler (cùng docker network).
CRAWLER_URL = os.environ.get("CRAWLER_URL", "http://crawler:8000").rstrip("/")
# Token kích cào/đổi cấu hình — PHẢI khớp token crawler kiểm (TRIGGER_TOKEN/PUSH_TOKEN).
CRAWLER_TOKEN = (os.environ.get("CRAWLER_TOKEN") or os.environ.get("TRIGGER_TOKEN") or os.environ.get("PUSH_TOKEN") or "").strip()
ADMIN_PASS = os.environ.get("ADMIN_PASS", "").strip()         # gate đổi cấu hình / kích cào
# Kéo lại danh bạ sổ tiền mỗi N phút (0 = tắt). Chỉ đẩy mirror khi có thay đổi.
try:
    RESEED_MINUTES = max(0.0, float(os.environ.get("RESEED_MINUTES", "10")))
except ValueError:
    RESEED_MINUTES = 10.0


def _pass_ok(given) -> bool:
    """Mật khẩu quản trị. Có ADMIN_PASS riêng thì so trực tiếp; không thì uỷ quyền
    về Vercel (BILLBOOK_URL = /api/data) — cùng nguồn mật khẩu sổ, khỏi lệch."""
    given = str(given or "")
    if not given:
        return False
    if ADMIN_PASS:
        import hmac
        return hmac.compare_digest(given, ADMIN_PASS)
    if BILLBOOK_URL:
        try:
            data = json.dumps({"pass": given, "check": 1}).encode("utf-8")
            req = urllib.request.Request(BILLBOOK_URL, data=data,
                                         headers={"content-type": "application/json"}, method="POST")
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status == 200
        except Exception:  # noqa: BLE001  (HTTPError 401 / mạng lỗi → coi như sai)
            return False
    return False


def _crawler_get(path: str):
    req = urllib.request.Request(CRAWLER_URL + path, headers={"accept": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode("utf-8"))


def _crawler_post(path: str, body: dict, token: str = ""):
    data = json.dumps(body or {}).encode("utf-8")
    headers = {"content-type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    req = urllib.request.Request(CRAWLER_URL + path, data=data, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.status, json.loads(r.read().decode("utf-8"))


def _nets() -> list:
    out = []
    for part in TRUSTED_NETS.split(","):
        part = part.strip()
        if not part:
            continue
        try:
            out.append(ipaddress.ip_network(part, strict=False))
        except ValueError:
            pass
    return out


_TRUSTED = _nets()


def _is_day(s: str) -> bool:
    from datetime import date
    try:
        date.fromisoformat(s)
        return len(s) == 10
    except ValueError:
        return False


def _trusted(ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return any(addr in n for n in _TRUSTED)


def _token_ok(header: str) -> bool:
    if not API_TOKEN:
        return False
    given = str(header or "")
    if given.lower().startswith("bearer "):
        given = given[7:]
    return given.strip() == API_TOKEN


def fetch_billbook_members() -> list[dict]:
    """Kéo danh sách thành viên từ sổ tiền (Blob qua Vercel GET /api/data)."""
    if not BILLBOOK_URL:
        raise RuntimeError("Chưa đặt BILLBOOK_URL")
    req = urllib.request.Request(BILLBOOK_URL, headers={"accept": "application/json"})
    with urllib.request.urlopen(req, timeout=20) as r:
        payload = json.load(r)
    data = payload.get("data") or {}
    members = data.get("members") or []
    out = []
    for m in members:
        if not isinstance(m, dict):
            continue
        out.append({
            "id": str(m.get("id") or "").strip(),
            "name": str(m.get("name") or "").strip() or "?",
            "avatar": m.get("av") if isinstance(m.get("av"), str) else "",
            "source": "billbook",
        })
    return [m for m in out if m["id"]]


_reseed_lock = threading.Lock()


def reseed_from_billbook(force_push: bool = True) -> int:
    """Upsert thành viên sổ tiền vào players (giữ nguyên id). Không xoá ai, không
    đụng khách. force_push=False: chỉ đẩy mirror khi danh bạ thật sự đổi
    (tránh ghi Blob vô ích mỗi lần chạy định kỳ)."""
    members = fetch_billbook_members()       # lỗi mạng -> raise trước khi đụng DB
    with _reseed_lock:
        before = db.roster()
        con = db.connect()
        try:
            for m in members:
                db.upsert_player(con, m)
            con.commit()
        finally:
            con.close()
        changed = db.roster() != before
    if force_push or changed:
        push_roster_mirror()
    return len(members)


def _reseed_loop():
    """Chạy nền: kéo danh bạ định kỳ. Lỗi chỉ log, không bao giờ làm chết server."""
    while True:
        time.sleep(RESEED_MINUTES * 60)
        try:
            reseed_from_billbook(force_push=False)
        except Exception as e:  # noqa: BLE001
            print(f"[reseed] bỏ qua ({e})", flush=True)


def push_roster_mirror() -> bool:
    """Đẩy danh bạ (không gồm trường nặng ngoài avatar) lên Blob để web/Flutter đọc
    luôn-online. Thiếu cấu hình hoặc lỗi mạng -> chỉ cảnh báo, không làm sập request."""
    if not (ROSTER_PUSH_URL and ROSTER_PUSH_TOKEN):
        return False
    body = {"players": db.roster(active_only=True)}
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        ROSTER_PUSH_URL, data=data, method="POST",
        headers={"content-type": "application/json",
                 "authorization": "Bearer " + ROSTER_PUSH_TOKEN},
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            r.read()
        return True
    except urllib.error.URLError as e:
        print(f"[roster-mirror] cảnh báo: {e}", flush=True)
        return False


_mirror = {"lock": threading.Lock(), "running": False, "again": False}


def push_roster_mirror_bg() -> None:
    """Đẩy mirror ở luồng nền để request của host trả về ngay (đẩy lên Vercel mất vài giây).
    Đang đẩy mà có thay đổi nữa thì gộp: xong lượt này đẩy thêm đúng một lượt."""
    def run():
        while True:
            try:
                push_roster_mirror()
            except Exception as e:  # noqa: BLE001
                print(f"[roster-mirror] cảnh báo: {e}", flush=True)
            with _mirror["lock"]:
                if not _mirror["again"]:
                    _mirror["running"] = False
                    return
                _mirror["again"] = False
    with _mirror["lock"]:
        if _mirror["running"]:
            _mirror["again"] = True
            return
        _mirror["running"] = True
    threading.Thread(target=run, daemon=True).start()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):  # bớt ồn
        pass

    def _send(self, code: int, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        # CORS: các GET (roster/ranking/pickup) là công khai nên cho mọi origin.
        # Frontend Vite trên Vercel gọi thẳng backend (khác origin) → cần header này.
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    # ---- CORS preflight ----
    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "content-type, authorization")
        self.send_header("Access-Control-Max-Age", "86400")
        self.send_header("content-length", "0")
        self.end_headers()

    def _client_ip(self) -> str:
        return self.client_address[0] if self.client_address else ""

    def _may_write(self) -> bool:
        if _trusted(self._client_ip()):
            return True
        return _token_ok(self.headers.get("Authorization", ""))

    def _read_json(self):
        n = int(self.headers.get("content-length") or 0)
        if n <= 0:
            return {}
        raw = self.rfile.read(n)
        try:
            return json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return None

    # ---- GET ----
    def do_GET(self):
        u = urlparse(self.path)
        path = u.path.rstrip("/") or "/"
        q = parse_qs(u.query)
        try:
            if path == "/api/health":
                return self._send(200, {"ok": True, "players": db.players_count()})
            if path == "/api/roster":
                return self._send(200, {"players": db.roster(active_only=False)})
            if path == "/api/ranking":
                return self._send(200, {"ranking": db.ranking()})
            if path == "/api/profile":
                pid = (q.get("id") or [""])[0].strip()
                if not pid:
                    return self._send(400, {"error": "thiếu id"})
                prof = db.profile(pid)
                if prof is None:
                    return self._send(404, {"error": "không có người này"})
                return self._send(200, prof)
            if path == "/api/board":
                day = (q.get("date") or [""])[0].strip() or db.today_vn()
                if not _is_day(day):
                    return self._send(400, {"error": "date phải dạng YYYY-MM-DD"})
                return self._send(200, db.get_board(day))
            if path == "/api/boards":       # lịch nhiều ngày: ?from=YYYY-MM-DD&days=7
                day = (q.get("from") or [""])[0].strip() or db.today_vn()
                days = (q.get("days") or ["7"])[0]
                if not _is_day(day) or not days.isdigit() or not 1 <= int(days) <= 31:
                    return self._send(400, {"error": "from phải dạng YYYY-MM-DD, days từ 1 tới 31"})
                return self._send(200, {"days": db.boards_summary(day, int(days))})
            if path == "/api/pickup":
                sid = (q.get("session") or [""])[0]
                if sid:
                    return self._send(200, {"session": sid, "pickup": db.pickup(sid)})
                day = (q.get("date") or [""])[0].strip() or db.today_vn()
                if not _is_day(day):
                    return self._send(400, {"error": "date phải dạng YYYY-MM-DD"})
                return self._send(200, db.pickup_by_date(day))
            # --- Sân trống: proxy sang crawler (đọc công khai) ---
            if path == "/api/courts":
                data = _crawler_get("/api/data")
                stamp = None
                try:
                    stamp = (_crawler_get("/api/crawl").get("coverage") or {}).get("last_data_at")
                except Exception:  # noqa: BLE001
                    pass
                return self._send(200, {"updatedAt": stamp, "data": data})
            if path == "/api/courts/directory":
                return self._send(200, _crawler_get("/api/directory"))
            if path == "/api/courts/config":
                return self._send(200, _crawler_get("/api/config"))
            if path == "/api/courts/status":
                return self._send(200, _crawler_get("/api/crawl"))
            return self._send(404, {"error": "not found"})
        except Exception as e:  # noqa: BLE001
            return self._send(500, {"error": str(e)})

    # ---- POST ----
    def do_POST(self):
        u = urlparse(self.path)
        path = u.path.rstrip("/") or "/"
        # Sân trống admin: gate bằng mật khẩu quản trị (ADMIN_PASS), không phải API_TOKEN.
        if path in ("/api/courts/crawl", "/api/courts/config"):
            body = self._read_json() or {}
            if not _pass_ok(body.get("pass")):
                return self._send(401, {"error": "sai mật khẩu quản trị"})
            try:
                if path == "/api/courts/crawl":
                    code, j = _crawler_post("/api/crawl/run", {}, CRAWLER_TOKEN)
                    return self._send(code, j)
                cfg = {k: v for k, v in body.items() if k != "pass"}
                code, j = _crawler_post("/api/config", cfg, CRAWLER_TOKEN)
                return self._send(code, j)
            except urllib.error.HTTPError as e:
                return self._send(e.code, {"error": e.read().decode("utf-8", "ignore")})
            except Exception as e:  # noqa: BLE001
                return self._send(502, {"error": "không gọi được crawler: " + str(e)})
        # Bảng xếp sân: web ghi (mật khẩu quản trị), rev chống ghi đè như sổ tiền.
        if path == "/api/board":
            body = self._read_json()
            if not isinstance(body, dict):
                return self._send(400, {"error": "body không phải JSON"})
            if not _pass_ok(body.get("pass")):
                return self._send(401, {"error": "sai mật khẩu quản trị"})
            day = str(body.get("date") or "").strip()
            if not _is_day(day):
                return self._send(400, {"error": "date phải dạng YYYY-MM-DD"})
            try:
                ok, cur = db.save_board(day, int(body.get("rev") or 0), body.get("board"))
            except (ValueError, TypeError) as e:
                return self._send(400, {"error": str(e)})
            except Exception as e:  # noqa: BLE001
                return self._send(500, {"error": str(e)})
            if not ok:
                return self._send(409, {"error": "conflict", "server": cur})
            return self._send(200, {"ok": True, **cur})
        # Lịch sử lượt đấu của tab Xếp sân (ghi / sửa người thắng / xoá), theo id.
        if path == "/api/rounds":
            body = self._read_json()
            if not isinstance(body, dict):
                return self._send(400, {"error": "body không phải JSON"})
            if not _pass_ok(body.get("pass")):
                return self._send(401, {"error": "sai mật khẩu quản trị"})
            try:
                return self._send(200, {"ok": True, "id": db.save_round(body.get("round"))})
            except ValueError as e:
                return self._send(400, {"error": str(e)})
            except Exception as e:  # noqa: BLE001
                return self._send(500, {"error": str(e)})
        # Cặp hợp/tránh: nhạy cảm nên ĐỌC cũng qua POST + mật khẩu, không có bản GET.
        if path == "/api/pairs":
            body = self._read_json()
            if not isinstance(body, dict):
                return self._send(400, {"error": "body không phải JSON"})
            if not _pass_ok(body.get("pass")):
                return self._send(401, {"error": "sai mật khẩu quản trị"})
            try:
                if "a" in body or "b" in body:
                    db.set_pair(body.get("a"), body.get("b"), body.get("kind") or "")
                return self._send(200, {"ok": True, "pairs": db.list_pairs()})
            except ValueError as e:
                return self._send(400, {"error": str(e)})
            except Exception as e:  # noqa: BLE001
                return self._send(500, {"error": str(e)})
        # Host sân: chỉ là nhãn, mật khẩu quản trị.
        if path == "/api/players/host":
            body = self._read_json()
            if not isinstance(body, dict):
                return self._send(400, {"error": "body không phải JSON"})
            if not _pass_ok(body.get("pass")):
                return self._send(401, {"error": "sai mật khẩu quản trị"})
            con = db.connect()
            try:
                ok = db.set_host(con, str(body.get("id") or ""), bool(body.get("host")))
                con.commit()
            finally:
                con.close()
            if not ok:
                return self._send(404, {"error": "không có người này"})
            push_roster_mirror_bg()
            return self._send(200, {"ok": True})
        # Trình độ (Elo khởi điểm): web đặt, mật khẩu quản trị. Tính lại Elo + đẩy mirror.
        if path == "/api/players/level":
            body = self._read_json()
            if not isinstance(body, dict):
                return self._send(400, {"error": "body không phải JSON"})
            if not _pass_ok(body.get("pass")):
                return self._send(401, {"error": "sai mật khẩu quản trị"})
            try:
                con = db.connect()
                try:
                    ok = db.set_level(con, str(body.get("id") or ""), str(body.get("level") or ""))
                    con.commit()
                finally:
                    con.close()
            except ValueError as e:
                return self._send(400, {"error": str(e)})
            if not ok:
                return self._send(404, {"error": "không có người này"})
            push_roster_mirror_bg()
            return self._send(200, {"ok": True})
        # Khách vãng lai: tạo/ẩn từ web, gate bằng mật khẩu quản trị như trên.
        if path in ("/api/guests", "/api/guests/hide"):
            body = self._read_json()
            if not isinstance(body, dict):
                return self._send(400, {"error": "body không phải JSON"})
            if not _pass_ok(body.get("pass")):
                return self._send(401, {"error": "sai mật khẩu quản trị"})
            try:
                con = db.connect()
                try:
                    if path == "/api/guests":
                        g = db.add_guest(con, str(body.get("name") or ""), str(body.get("short") or ""))
                        con.commit()
                        out = {"ok": True, "player": g}
                    else:
                        ok = db.hide_guest(con, str(body.get("id") or ""))
                        con.commit()
                        if not ok:
                            return self._send(404, {"error": "không phải khách (hoặc không có)"})
                        out = {"ok": True}
                finally:
                    con.close()
            except ValueError as e:
                return self._send(400, {"error": str(e)})
            except Exception as e:  # noqa: BLE001
                return self._send(500, {"error": str(e)})
            push_roster_mirror_bg()
            return self._send(200, out)
        if not self._may_write():
            return self._send(401, {"error": "cần Authorization: Bearer <API_TOKEN>"})
        body = self._read_json()
        if body is None:
            return self._send(400, {"error": "body không phải JSON"})
        try:
            if path == "/api/players":
                items = body.get("players") if isinstance(body.get("players"), list) else [body]
                con = db.connect()
                try:
                    ids = [db.upsert_player(con, p) for p in items]
                    con.commit()
                finally:
                    con.close()
                push_roster_mirror_bg()
                return self._send(200, {"ok": True, "ids": ids})

            if path == "/api/sync/matches":
                matches = body.get("matches")
                if not isinstance(matches, list):
                    return self._send(400, {"error": "cần {matches:[...]}"})
                con = db.connect()
                try:
                    for s in (body.get("sessions") or []):
                        if isinstance(s, dict) and s.get("id"):
                            con.execute(
                                "INSERT OR REPLACE INTO sessions(id,played_on,court_cost,note)"
                                " VALUES(?,?,?,?)",
                                (str(s["id"]), str(s.get("played_on") or ""),
                                 float(s.get("court_cost") or 0), str(s.get("note") or "")),
                            )
                    saved = [db.save_match(con, m) for m in matches if isinstance(m, dict)]
                    ids = [pid for m in matches if isinstance(m, dict)
                           for pid in list(m.get("team_a") or []) + list(m.get("team_b") or [])]
                    unknown = db.unknown_ids(con, ids)
                    db.recompute_ratings(con)
                    con.commit()
                finally:
                    con.close()
                # unknown: id không có trong danh bạ -> trận vẫn lưu nhưng người đó
                # KHÔNG lên ranking (vd 'p12' tạo trên phone chưa nối với web).
                return self._send(200, {"ok": True, "saved": len(saved), "unknown": unknown})

            if path == "/api/roster/reseed":
                n = reseed_from_billbook()
                return self._send(200, {"ok": True, "seeded": n})

            return self._send(404, {"error": "not found"})
        except Exception as e:  # noqa: BLE001
            return self._send(500, {"error": str(e)})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="0.0.0.0")
    ap.add_argument("--port", type=int, default=8000)
    args = ap.parse_args()

    db.init_db()
    # Lần đầu DB rỗng mà có BILLBOOK_URL -> tự seed từ sổ tiền (migrate).
    if db.players_count() == 0 and BILLBOOK_URL:
        try:
            n = reseed_from_billbook()
            print(f"[seed] nạp {n} người từ sổ tiền", flush=True)
        except Exception as e:  # noqa: BLE001
            print(f"[seed] bỏ qua ({e})", flush=True)

    if BILLBOOK_URL and RESEED_MINUTES > 0:
        threading.Thread(target=_reseed_loop, name="reseed", daemon=True).start()
        print(f"[reseed] kéo danh bạ sổ tiền mỗi {RESEED_MINUTES:g} phút", flush=True)

    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"api chạy http://{args.host}:{args.port}  (players={db.players_count()})", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    sys.exit(main())
