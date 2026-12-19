// Nối Xếp sân <-> sổ tiền: hàm thuần, test bằng node.
//  - Sổ tiền cho biết ai hay chơi  -> sắp danh sách "Hôm nay ai tới".
//  - Xếp sân cho biết hôm đó ai tới -> điền sẵn người cho buổi trong Tiền cầu.
import * as M from "./model.js";
import { shiftDay } from "./courts.js";

export const RECENT_SESSIONS = 10; // có mặt trong chừng này buổi cầu gần nhất = "hay chơi"

/** Map id -> { n: số buổi, last: thứ tự buổi cuối (-1 = chưa), recent: hay chơi gần đây, off }. */
export function attendance(book) {
  const out = new Map(book.members.map((m) => [m.id, { n: 0, last: -1, recent: false, off: M.isOff(m) }]));
  const plays = book.sessions.filter((s) => !M.isMeal(s));
  plays.forEach((s, i) => s.parts.forEach((p) => {
    const a = out.get(p.mid);
    if (a) { a.n += 1; a.last = i; a.recent = i >= plays.length - RECENT_SESSIONS; }
  }));
  return out;
}

/**
 * Sắp + chia danh sách chọn người. order: "recent" (chơi gần nhất) | "count" (nhiều buổi nhất).
 * pinned: Set id luôn hiện ở đầu (người đã tick lúc mở). att = null (không đọc được sổ) -> hiện hết.
 * Trả { main, rest, off }: rest = lâu không chơi (gấp lại) · off = đã ẩn trong Tiền cầu: không
 * bao giờ tự hiện, kể cả khi có trận hôm nay — chỉ ra khi gõ tìm (hoặc đang được tick).
 */
export function pickList(people, att, order, pinned = new Set()) {
  const none = { n: 0, last: -1, recent: false, off: false };
  const a = (p) => att?.get(p.id) || none;
  const sorted = people.slice().sort((x, y) => {
    const A = a(x), B = a(y);
    return (pinned.has(y.id) - pinned.has(x.id))
      || (order === "count" ? B.n - A.n || B.last - A.last : B.last - A.last || B.n - A.n)
      || String(x.name).localeCompare(String(y.name), "vi");
  });
  if (!att) return { main: sorted, rest: [], off: [] };
  const on = sorted.filter((p) => !a(p).off);
  const show = (p) => pinned.has(p.id) || a(p).recent;
  return { main: on.filter(show), rest: on.filter((p) => !show(p)), off: sorted.filter((p) => a(p).off) };
}

/** Ngày gõ tay trong sổ ("19/12", "8/12 22h", "5/11 Thứ 5") -> YYYY-MM-DD gần nhất không ở tương lai. */
export function billDay(text, today) {
  const m = /^\s*(\d{1,2})\s*[/.-]\s*(\d{1,2})(?!\d)/.exec(String(text || ""));
  if (!m) return null;
  const tail = `${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  const year = Number(today.slice(0, 4));
  for (const y of [year, year - 1]) {
    const d = `${y}-${tail}`;
    const t = new Date(d + "T00:00:00Z");
    if (Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== d) return null;
    if (d <= shiftDay(today, 1)) return d;
  }
  return null;
}
/** YYYY-MM-DD -> "19/12" (kiểu ngày của sổ). */
export const billDate = (day) => `${Number(day.slice(8, 10))}/${Number(day.slice(5, 7))}`;

/**
 * Ai tới hôm đó theo Xếp sân: người có trận + người được tick có mặt.
 * Trả { ids: đã có trong sổ, missing: [{id,name}] chưa có trong sổ (khách) }.
 */
export function courtPeople(counts, board, book) {
  const ids = new Set();
  for (const h of counts?.history || []) for (const id of [...h.team_a, ...h.team_b]) ids.add(id);
  for (const id of board?.present || []) ids.add(id);
  const known = new Set(book.members.map((m) => m.id));
  const name = new Map((counts?.pickup || []).map((p) => [p.id, p.name]));
  return {
    ids: [...ids].filter((id) => known.has(id)),
    missing: [...ids].filter((id) => !known.has(id)).map((id) => ({ id, name: name.get(id) || counts?.names?.[id] })).filter((g) => g.name),
  };
}
