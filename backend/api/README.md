# backend/api — người chơi · trận đấu · ranking (SQLite)

API nhỏ bằng Python stdlib trên một file SQLite (`/app/data/badminton.db`).
Không dính ALOBO, không thư viện ngoài. Chạy cùng compose với `crawler`.

## Vì sao có service này

- **Một nguồn người chơi chung.** `id` người chơi = **id gốc của sổ tiền** (Blob) —
  không phải remap dữ liệu tiền cầu. Flutter tạo thêm người test thì đẩy lên đây.
- **Lịch sử trận + ranking.** Flutter sync trận → tính Elo.
- **Host xoay người.** Mỗi buổi biết ai chưa đánh / đánh ít / đánh nhiều để chia cho chuẩn.

Danh bạ được **mirror lên Blob** (`roster.json` qua `web/api/roster.js`) nên web và
Flutter **đọc được kể cả khi home server tắt**. Backend là nơi **ghi** duy nhất.

## Endpoint

| Method | Path | Việc |
|---|---|---|
| GET | `/api/health` | sống chưa + số người |
| GET | `/api/roster` | danh bạ người chơi |
| GET | `/api/ranking` | bảng xếp hạng Elo (người đã đánh ≥1 trận) |
| GET | `/api/pickup?date=YYYY-MM-DD` | số trận từng người trong ngày (mặc định hôm nay, giờ VN) + tổng trận |
| GET | `/api/pickup?session=<id>` | như trên theo buổi (cũ, giữ tương thích) |
| GET | `/api/board?date=` | bảng xếp sân của ngày: ai có mặt + các sân (4 ô Đỏ1, Đỏ2, Xanh1, Xanh2) |
| GET | `/api/boards?from=&days=7` | lịch: mỗi ngày số sân đã đặt (`plan` của bảng), giờ, ghi chú, số người |
| POST | `/api/pairs` | cặp hợp/tránh cho "Tự xếp" `{pass[,a,b,kind]}`; đọc cũng cần mật khẩu, không có bản GET |
| POST | `/api/board` | lưu bảng `{pass,date,rev,board}` — lệch `rev` → 409 kèm bản server |
| POST | `/api/rounds` | ghi/sửa/xoá 1 lượt đấu của tab Xếp sân `{pass,round}` — idempotent theo `round.id` |
| POST | `/api/players/level` | đặt trình độ `{pass,id,level}` (newbie/yeu/tb-yeu/tb/kha/gioi hoặc `""`) → tính lại Elo |
| POST | `/api/guests` | tạo khách vãng lai `{pass,name}` → id `g-…`, tên ngắn có `*` |
| POST | `/api/guests/hide` | ẩn khách `{pass,id}` (chỉ khách) |
| POST | `/api/players` | tạo/sửa người `{players:[{id,name,short?,avatar?,phone_id?}]}` |
| POST | `/api/sync/matches` | đẩy trận (xem payload dưới) |
| POST | `/api/roster/reseed` | kéo lại danh bạ từ sổ tiền + đẩy mirror |

POST từ internet phải kèm `Authorization: Bearer <API_TOKEN>`. Máy trong
`TRUSTED_NETS` (PC qua WireGuard) khỏi token. GET mở.

Payload sync (Flutter → backend), `team_a`/`team_b` là **id gốc người chơi**:

```json
{
  "sessions": [{"id":"s1","played_on":"2026-10-19","court_cost":120000}],
  "matches": [{
    "id":"<Match.id của Flutter>", "session_id":"s1",
    "played_at":"2026-10-19T10:00:00", "ended_at":"...",
    "team_a":["p0","p1"], "team_b":["p2","p3"],
    "team_a_score":21, "team_b_score":15, "winner":"A",
    "rally_sequence":"...", "duration_seconds":600, "video_url":""
  }]
}
```

Sync **idempotent** theo `match.id` (gửi lại đè bản cũ). Elo tính **lại từ đầu**
theo thứ tự thời gian mỗi lần sync nên luôn nhất quán.

## Deploy (Dokploy) + migrate dữ liệu

Service đã nằm trong `backend/docker-compose.yml`. Push `main` → Dokploy autodeploy
tạo thêm service `api`. Đặt ở tab **Environment** của Dokploy:

```
API_TOKEN=<chuỗi ngẫu nhiên dài, Flutter sẽ gửi kèm khi sync>
BILLBOOK_URL=https://<project>.vercel.app/api/data
ROSTER_PUSH_URL=https://<project>.vercel.app/api/roster
ROSTER_PUSH_TOKEN=<giống ROSTER_TOKEN đặt trên Vercel>
```

**Migrate tự động:** lần đầu DB rỗng mà có `BILLBOOK_URL`, api tự kéo danh sách
thành viên từ sổ tiền (tên + ảnh, giữ nguyên id) rồi đẩy mirror lên Blob. Muốn
nạp lại sau này: `POST /api/roster/reseed` (từ PC qua WireGuard, khỏi token).

Trên **Vercel** thêm env `ROSTER_TOKEN` (hoặc để trống thì dùng chung `CRAWLER_TOKEN`)
rồi Redeploy. Web gọi ranking/pickup qua domain của api (đặt ở tab **Domains** của
Dokploy, service `api`, port `8000`, HTTPS Let's Encrypt).

Quản trị từ PC: bật WireGuard → `http://10.8.0.4:8002`.

**Khách vãng lai** tạo trên web (tab Pickup, cần mở khoá quản trị), gate bằng
mật khẩu quản trị giống phần Sân trống. Khách không nằm trong sổ tiền; id `g-…`
không bao giờ trùng id sổ tiền. Khách có lên ranking (có nhãn "khách").

**Danh bạ tự cập nhật:** api kéo lại thành viên sổ tiền mỗi `RESEED_MINUTES`
phút (mặc định 10, `0` = tắt) và chỉ đẩy mirror khi có thay đổi. Người mới thêm
ở web tự sang backend → phone bấm *Kéo roster* là thấy.

**Elo:** mỗi người bắt đầu theo trình host đặt (Newbie 800 · Yếu 900 · TB yếu 950 ·
TB 1000 · Khá 1100 · Giỏi 1200; chưa đặt = 1000). Đội = trung bình 2 người. Sau mỗi
trận: K × (kết quả − kỳ vọng), K = 48 cho 10 trận đầu của người đó, sau đó 32. Tỉ số
không tính. Đổi trình → Elo tính lại từ đầu.

**Bảng xếp sân** (`boards`, 1 dòng/ngày) do tab *Xếp sân* trên web ghi. Một người
chỉ ở 1 ô; người trên sân tự tính là có mặt. Pickup trả thêm `last_ended` (giờ rời
sân gần nhất) để web xếp "chờ lâu nhất vào trước". Bước sau: phone đọc bảng này
để gửi cặp xuống band.

**Lịch sử lượt đấu** (`rounds`) do nút *Xong trận* ghi, dùng được khi không có app
đếm điểm. `GET /api/pickup?date=` trả `history` gộp cả trận app (`source: "app"`) và
lượt sân (`source: "court"`); lượt sân trùng trận app (đúng 4 người, lần *Xong trận*
đầu tiên sau khi trận bắt đầu, muộn tối đa 45') chỉ tính 1 lần. Lượt sân **chưa** vào Elo
và chưa nối tiền cầu: `winner` được lưu sẵn để làm sau.

**Sync trả `unknown`:** id người chơi không có trong danh bạ (vd `p12` tạo trên
phone) — trận vẫn lưu nhưng người đó không lên ranking; phone hiện cảnh báo.

## Test + dữ liệu ảo

```bash
python -m unittest discover -s tests -v     # DB tạm + fake Vercel, không đụng data thật
python tools/seed_demo.py                   # tạo data/demo.db (từ chối ghi vào badminton.db)
```

## Chạy thử ở máy

```bash
python app.py --port 8777      # DB mặc định ./data/badminton.db
curl http://127.0.0.1:8777/api/health
```

127.0.0.1 nằm trong `TRUSTED_NETS` mặc định nên POST thử khỏi cần token.
