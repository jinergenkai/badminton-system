import { test } from "node:test";
import assert from "node:assert/strict";
import * as A from "../src/lib/attendance.js";

const ses = (mids, o = {}) => ({ id: "s", date: "", parts: mids.map((mid) => ({ mid, weight: 1 })), paid: {}, ...o });
const book = {
  members: [{ id: "a", name: "An" }, { id: "b", name: "Bình" }, { id: "c", name: "Cường" }, { id: "d", name: "Dũng", off: true }, { id: "e", name: "Em" }],
  sessions: [ses(["c", "b"]), ses(["c"]), ...Array.from({ length: 9 }, () => ses(["b", "d"])), ses(["a"]), ses(["c"], { kind: "meal" })],
};
const ppl = book.members.map((m) => ({ id: m.id, name: m.name, played: 0 }));
const ids = (l) => l.map((p) => p.id).join("");

test("danh sách: gần đây / nhiều buổi, gấp người lâu không chơi và người đã ẩn", () => {
  const att = A.attendance(book);
  assert.deepEqual(att.get("c"), { n: 2, last: 1, recent: false, off: false }); // kèo ăn không tính
  let r = A.pickList(ppl, att, "recent");
  assert.deepEqual([ids(r.main), ids(r.rest), ids(r.off)], ["ab", "ce", "d"]);
  assert.equal(ids(A.pickList(ppl, att, "count").main), "ba");
  r = A.pickList(ppl, att, "recent", new Set(["e"]));
  assert.equal(ids(r.main), "eab");
  // người đã ẩn: có trận hôm nay hay đang tick cũng không chen lên đầu
  r = A.pickList(ppl.map((p) => ({ ...p, played: 1 })), att, "recent", new Set(["d"]));
  assert.deepEqual([ids(r.main), ids(r.off)], ["ab", "d"]);
  r = A.pickList(ppl, null, "recent");                 // không đọc được sổ -> không giấu ai
  assert.deepEqual([ids(r.main), r.rest.length], ["abcde", 0]);
});

test("ngày trong sổ", () => {
  const T = "2026-12-19";
  assert.equal(A.billDay("19/12", T), "2026-12-19");
  assert.equal(A.billDay("8/12 22h", T), "2026-12-08");
  assert.equal(A.billDay("5/11 Thứ 5", T), "2026-11-05");
  assert.equal(A.billDay("30/12", "2027-01-02"), "2026-12-30"); // qua năm
  for (const x of ["", "hôm qua", "31/2", "5/13"]) assert.equal(A.billDay(x, T), null, x);
  assert.equal(A.billDate("2026-12-09"), "9/12");
});

test("lấy người từ Xếp sân: có trận + có mặt, tách khách chưa có trong sổ", () => {
  const counts = { history: [{ team_a: ["a", "b"], team_b: ["c", "g-1"] }], pickup: [{ id: "g-1", name: "Tuấn" }], names: {} };
  const r = A.courtPeople(counts, { present: ["a", "e"] }, book);
  assert.deepEqual(r, { ids: ["a", "b", "c", "e"], missing: [{ id: "g-1", name: "Tuấn" }] });
  assert.deepEqual(A.courtPeople({ history: [], pickup: [] }, { present: [] }, book), { ids: [], missing: [] });
});
