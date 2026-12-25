-- SQLite schema cho backend/api. Một file badminton.db trong volume.
-- id người chơi = id GỐC lấy từ sổ tiền (Blob) -> không remap dữ liệu tiền cầu.

PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS players (
  id         TEXT PRIMARY KEY,            -- = member.id của sổ tiền
  name       TEXT NOT NULL,
  short      TEXT NOT NULL DEFAULT '',    -- tên ngắn hiển thị trên band/bảng
  avatar     TEXT NOT NULL DEFAULT '',    -- data URL / base64 (giống 'av' sổ tiền)
  active     INTEGER NOT NULL DEFAULT 1,  -- 0 = ẩn khỏi roster/pickup
  phone_id   TEXT NOT NULL DEFAULT '',    -- alias id phía Flutter (nếu khác id gốc)
  elo        REAL NOT NULL DEFAULT 1000,  -- tính lại từ matches mỗi lần sync
  wins       INTEGER NOT NULL DEFAULT 0,
  losses     INTEGER NOT NULL DEFAULT 0,
  played     INTEGER NOT NULL DEFAULT 0,
  source     TEXT NOT NULL DEFAULT 'billbook',  -- billbook | guest | phone
  level      TEXT NOT NULL DEFAULT '',          -- trình độ host đặt -> Elo khởi điểm (db.LEVELS)
  host       INTEGER NOT NULL DEFAULT 0,        -- 1 = người tổ chức sân (huy hiệu riêng trên web)
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_players_phone ON players(phone_id);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,            -- có thể = session.id của sổ tiền
  played_on  TEXT NOT NULL DEFAULT '',    -- YYYY-MM-DD
  court_cost REAL NOT NULL DEFAULT 0,
  note       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS matches (
  id            TEXT PRIMARY KEY,         -- = Match.id của Flutter (idempotent sync)
  session_id    TEXT NOT NULL DEFAULT '',
  played_at     TEXT NOT NULL DEFAULT '', -- ISO startTime (thứ tự để tính Elo)
  ended_at      TEXT NOT NULL DEFAULT '',
  team_a_score  INTEGER NOT NULL DEFAULT 0,
  team_b_score  INTEGER NOT NULL DEFAULT 0,
  winner        TEXT NOT NULL DEFAULT '', -- 'A' | 'B' | ''
  rally_sequence TEXT NOT NULL DEFAULT '',
  duration_seconds INTEGER NOT NULL DEFAULT 0,
  video_url     TEXT NOT NULL DEFAULT '',
  source        TEXT NOT NULL DEFAULT 'phone',
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_matches_session ON matches(session_id);
CREATE INDEX IF NOT EXISTS idx_matches_time ON matches(played_at);

CREATE TABLE IF NOT EXISTS match_players (
  match_id  TEXT NOT NULL,
  player_id TEXT NOT NULL,
  team      TEXT NOT NULL,                -- 'A' | 'B'
  PRIMARY KEY (match_id, player_id)
);
CREATE INDEX IF NOT EXISTS idx_mp_player ON match_players(player_id);
CREATE INDEX IF NOT EXISTS idx_mp_match ON match_players(match_id);

-- Bảng xếp sân theo ngày (web Pickup): ai có mặt + các sân, mỗi sân 4 ô
-- (Đỏ 1, Đỏ 2, Xanh 1, Xanh 2). Một JSON/ngày, rev chống ghi đè như sổ tiền.
-- Sau này phone đọc bảng này để gửi cặp xuống band.
CREATE TABLE IF NOT EXISTS boards (
  day        TEXT PRIMARY KEY,            -- YYYY-MM-DD giờ VN
  data       TEXT NOT NULL,               -- {"present":[id..],"courts":[{"name","slots":[4]}],"plan"?:{"courts","time","note"},"seen"?:{id:{"in","out"}},"rules"?:{"mode","late"},"warm"?:giờ hết phông cầu}
  rev        INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Lượt đấu ghi từ tab Xếp sân (bấm "Xong trận"). Nguồn RIÊNG, không cần app đếm điểm.
-- Trận của app nằm ở matches; db.day_history() ghép hai nguồn lúc đọc (không đếm đôi).
-- Chưa nối vào tiền cầu / Elo. winner để trống được (host không bắt buộc ghi ai thắng).
CREATE TABLE IF NOT EXISTS rounds (
  id         TEXT PRIMARY KEY,            -- web tự sinh -> gửi lại không bị trùng
  day        TEXT NOT NULL,               -- YYYY-MM-DD = ngày của bảng xếp sân
  court      TEXT NOT NULL DEFAULT '',
  a1 TEXT NOT NULL, a2 TEXT NOT NULL,     -- Đỏ = đội A
  b1 TEXT NOT NULL, b2 TEXT NOT NULL,     -- Xanh = đội B
  ended_at   TEXT NOT NULL,               -- ISO giờ VN không offset (như matches)
  winner     TEXT NOT NULL DEFAULT '',    -- 'A' | 'B' | ''
  deleted    INTEGER NOT NULL DEFAULT 0,  -- xoá mềm: bản gửi lại muộn không làm sống lại
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rounds_day ON rounds(day);

-- Cặp hợp / tránh xếp chung đội cho "Tự xếp". NHẠY CẢM: chỉ trả khi có mật khẩu quản trị,
-- không được lọt vào bất kỳ GET nào (board, pickup, roster, ranking...).
CREATE TABLE IF NOT EXISTS pairs (
  a    TEXT NOT NULL,                     -- a < b
  b    TEXT NOT NULL,
  kind TEXT NOT NULL,                     -- 'like' | 'avoid'
  PRIMARY KEY (a, b)
);
