// Xếp sân cho host (điện thoại thứ 3, mở web).
//   1. "Hôm nay ai tới": tick người có mặt (Dialog giống chọn người của Tiền cầu).
//   2. Các sân: chọn bằng thanh trên hoặc vuốt trái/phải. Mỗi sân 4 ô Đỏ 1-2 / Xanh 1-2.
//   3. Khay "Đang chờ": card từng người, đúng thứ tự máy sẽ gọi (ít trận, rồi chờ lâu —
//      xem courts.rankWaiting). Chạm card → vào ô đang chọn (hoặc ô trống đầu tiên).
//      Chạm người trên sân → về khay. "Tự xếp" lấy 4 người ưu tiên, chia cặp lệch Elo ít nhất.
//   4. "Xong trận" ghi một lượt vào lịch sử ngày (không cần app đếm điểm; trận app sync lên
//      thì backend tự ghép, không đếm đôi). Lịch sử đó nuôi số trận, giờ chờ và "Tự xếp".
//      Kéo-thả (giữ ~0.2s trên điện thoại): card → ô, ô → ô (đổi chỗ), ô → khay (gỡ ra).
// Bảng lưu ở backend theo ngày (rev chống ghi đè) → máy khác cùng thấy; sau này phone
// đọc bảng này để gửi cặp xuống band. Logic thuần ở lib/courts.js (có test).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Autocomplete, Avatar, Box, Button, Card, Checkbox, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, IconButton, InputAdornment, List, ListItem, ListItemAvatar,
  ListItemText, Menu, MenuItem, Paper, Snackbar, Stack, TextField, ToggleButton, ToggleButtonGroup, Typography,
} from "@mui/material";
import {
  DndContext, DragOverlay, MouseSensor, TouchSensor, pointerWithin, rectIntersection,
  useDraggable, useDroppable, useSensor, useSensors,
} from "@dnd-kit/core";

// Ô đích = ô nằm DƯỚI NGÓN TAY (không phải ô chồng nhiều nhất với chip đang kéo — chip nhỏ,
// lệch trái so với ngón tay nên hay rơi nhầm sang cột Đỏ). Ngoài mọi ô thì mới xét chồng hình.
const collide = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : rectIntersection(args);
};
import { alpha } from "@mui/material/styles";
import { api, API_BASE, todayVN } from "../lib/api.js";
import * as C from "../lib/courts.js";
import { useAuth } from "../lib/auth.jsx";
import { useRoundQueue } from "../lib/rounds.js";
import { attendance, pickList } from "../lib/attendance.js";
import { loadBookRO } from "../lib/bookRO.js";
import { rankOf } from "../lib/ranks.js";
import { norm } from "../lib/model.js";
import { LEVELS, levelOf } from "../lib/levels.js";
import RankFrame from "../components/rank/RankFrame.jsx";
import { Iconify } from "../components/iconify/index.jsx";
import { Label } from "../components/label/index.jsx";
import Money, { SectionLabel } from "../components/Money.jsx";

const SAVE_DELAY = 600;
const POLL_BOARD = 15000;
const POLL_COUNTS = 60000;

function GuestTag() {
  return <Label color="warning" sx={{ ml: 0.75, height: 18, fontSize: 10, px: 0.6 }}>khách</Label>;
}

function PAvatar({ p, size = 32, color }) {
  return (
    <Avatar src={p.avatar || undefined}
      sx={{ width: size, height: size, fontSize: size * 0.45, color: "#fff", bgcolor: color || (p.guest ? "warning.main" : "primary.main") }}>
      {(p.name || "?").slice(0, 1)}
    </Avatar>
  );
}

// ---------- một ô trên sân (thả vào được; có người thì kéo đi được) ----------
function Slot({ ci, si, p, side, selected, onClick, disabled }) {
  const drop = useDroppable({ id: `d:${ci}:${si}`, data: { ci, si }, disabled });
  const drag = useDraggable({ id: `s:${ci}:${si}`, data: { pid: p?.id }, disabled: disabled || !p });
  const setRef = (el) => { drop.setNodeRef(el); drag.setNodeRef(el); };
  const dnd = p && !disabled ? { ...drag.attributes, ...drag.listeners } : {};
  return (
    <Box ref={setRef} component="button" type="button" onClick={onClick} disabled={disabled} {...dnd}
      sx={(t) => {
        const c = t.palette[side];
        const hot = drop.isOver || selected;
        return {
          display: "flex", alignItems: "center", gap: 1, width: 1, minHeight: 52, px: 1, py: 0.5, borderRadius: 1.25,
          font: "inherit", textAlign: "left", cursor: disabled ? "default" : "pointer", transition: "all .15s",
          touchAction: "manipulation", userSelect: "none", WebkitTouchCallout: "none",
          opacity: drag.isDragging ? 0.35 : 1,
          bgcolor: drop.isOver ? alpha(c.main, 0.24) : p ? alpha(c.main, 0.1) : selected ? alpha(c.main, 0.14) : t.palette.background.paper,
          border: `${hot ? 2 : 1}px ${p ? "solid" : "dashed"} ${hot ? c.main : alpha(p ? c.main : t.palette.grey[500], p ? 0.4 : 0.48)}`,
          color: "text.primary",
        };
      }}>
      {p ? (
        <>
          <RankFrame p={p} size={42} sx={{ my: -0.5 }} />
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="subtitle2" noWrap sx={{ lineHeight: 1.3 }}>{p.short || p.name}</Typography>
            <Typography variant="caption" color="text.secondary" noWrap component="div">{p.played} trận · <Money sx={{ fontSize: 11, fontWeight: 500 }}>{Math.round(p.elo || 1000)}</Money></Typography>
          </Box>
        </>
      ) : (
        <Typography variant="caption" sx={{ color: selected ? `${side}.dark` : "text.disabled", fontWeight: 600, mx: "auto" }}>
          {selected ? "Chạm / thả người vào" : "Trống"}
        </Typography>
      )}
    </Box>
  );
}

// ---------- một sân ----------
function CourtCard({ court, ci, people, sel, setSel, isAdmin, onSlot, onAuto, onReshuffle, onDone, onClear, onRemove, canRemove }) {
  const ps = court.slots.map((id) => (id ? people.get(id) || { id, name: id, elo: 1000, played: 0 } : null));
  const full = ps.every(Boolean);
  const diff = full ? Math.abs((ps[0].elo || 1000) + (ps[1].elo || 1000) - (ps[2].elo || 1000) - (ps[3].elo || 1000)) : null;
  const slot = (si, color, row, col) => (
    <Box sx={{ gridRow: row, gridColumn: col, minWidth: 0, position: "relative", zIndex: 1 }}>
      <Slot ci={ci} si={si} p={ps[si]} side={color} disabled={!isAdmin}
        selected={isAdmin && sel && sel.ci === ci && sel.si === si}
        onClick={() => onSlot(ci, si)} />
    </Box>
  );
  return (
    <Card sx={{ p: 1.5 }}>
      {/* tên sân đã có trên thanh chọn sân — ở đây chỉ Đỏ | độ lệch Elo | Xanh */}
      <Box sx={{ display: "grid", gridTemplateColumns: "1fr auto 1fr", alignItems: "center", columnGap: 1, px: 0.5, mb: 0.75, minHeight: 30 }}>
        <Typography variant="overline" sx={{ color: "error.main", fontWeight: 800 }}>Đỏ</Typography>
        <Stack direction="row" alignItems="center" spacing={0.5}>
          {diff != null && <Label color={diff <= 30 ? "success" : diff <= 80 ? "info" : "warning"}>lệch {Math.round(diff)} Elo</Label>}
          {/* chỉ xoá được sân TRỐNG — tránh một chạm mất cả 4 người đang đánh */}
          {isAdmin && canRemove && !ps.some(Boolean) && (
            <IconButton size="small" onClick={() => onRemove(ci)} sx={{ color: "text.disabled" }} aria-label={`Xoá ${court.name}`}><Iconify icon="solar:trash-bin-trash-bold" width={18} /></IconButton>
          )}
        </Stack>
        <Typography variant="overline" sx={{ color: "info.main", fontWeight: 800, textAlign: "right" }}>Xanh</Typography>
      </Box>
      {/* mặt sân: viền nét đứt, lưới (dọc, giữa) và vạch giữa (ngang) — chỉ gợi ý kiểu vạch sân */}
      <Box sx={(t) => ({
        position: "relative", display: "grid", gridTemplateColumns: "1fr 1fr", gridTemplateRows: "auto auto",
        columnGap: 3, rowGap: 1.5, p: 1, borderRadius: 1.5,
        border: `1.5px dashed ${alpha(t.palette.grey[500], 0.36)}`, bgcolor: alpha(t.palette.primary.main, 0.03),
        "&::before": { content: '""', position: "absolute", top: 6, bottom: 6, left: "50%", borderLeft: `2px dashed ${alpha(t.palette.primary.main, 0.36)}` },
        "&::after": { content: '""', position: "absolute", left: 6, right: 6, top: "50%", borderTop: `1px dashed ${alpha(t.palette.grey[500], 0.32)}` },
      })}>
        {slot(0, "error", 1, 1)}{slot(1, "error", 2, 1)}
        {slot(2, "info", 1, 2)}{slot(3, "info", 2, 2)}
        <Box sx={(t) => ({ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%,-50%)", zIndex: 2,
          px: 0.75, py: 0.1, borderRadius: 1, bgcolor: "background.paper", border: `1px solid ${alpha(t.palette.grey[500], 0.24)}`,
          typography: "caption", fontWeight: 700, color: "text.disabled" })}>vs</Box>
      </Box>
      {isAdmin && (
        <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
          <Button fullWidth size="small" variant="contained" onClick={() => (full ? onReshuffle(ci) : onAuto(ci))} startIcon={<Iconify icon="solar:shuffle-bold" width={18} />}>{full ? "Xếp lại" : "Tự xếp"}</Button>
          <Button fullWidth size="small" variant="outlined" color="inherit" onClick={() => (full ? onDone(ci) : onClear(ci))} disabled={!ps.some(Boolean)} startIcon={<Iconify icon="solar:check-circle-bold" width={18} />}>{full || !ps.some(Boolean) ? "Xong trận" : "Dọn sân"}</Button>
        </Stack>
      )}
    </Card>
  );
}

// ---------- card người chờ (gọn, 2 cột trên điện thoại) ----------
function WaitCard({ p, rank, streak, onClick, disabled, now }) {
  const first = rank < 4;
  const drag = useDraggable({ id: `p:${p.id}`, data: { pid: p.id }, disabled });
  return (
    <Card ref={drag.setNodeRef} component="button" type="button" onClick={onClick} disabled={disabled}
      {...(disabled ? {} : { ...drag.attributes, ...drag.listeners })}
      sx={(t) => ({
        position: "relative", p: 0.75, pr: first ? 3 : 0.75, display: "flex", alignItems: "center", gap: 0.75, width: 1, minWidth: 0,
        font: "inherit", textAlign: "left", cursor: disabled ? "default" : "grab", boxShadow: "none", borderRadius: 1.25,
        touchAction: "manipulation", userSelect: "none", WebkitTouchCallout: "none", opacity: drag.isDragging ? 0.35 : 1,
        border: `1px solid ${first ? alpha(t.palette.primary.main, 0.4) : alpha(t.palette.grey[500], 0.2)}`,
        bgcolor: first ? alpha(t.palette.primary.main, 0.04) : "background.paper",
        "&:hover": disabled ? undefined : { borderColor: "primary.main" },
      })}>
      <RankFrame p={p} size={44} sx={{ my: -0.5, ml: -0.25 }} />
      <Box sx={{ minWidth: 0, flexGrow: 1 }}>
        <Typography variant="subtitle2" noWrap sx={{ fontSize: 13, lineHeight: 1.35 }}>
          {p.name}{p.guest && " *"}
        </Typography>
        <Typography variant="caption" color="text.secondary" component="div" noWrap sx={{ fontSize: 11 }}>
          {p.played}tr · {C.waitLabel(p, now)}{streak > 1 && ` · liền ${streak}`}
        </Typography>
      </Box>
      {first && <Money sx={{ position: "absolute", top: 4, right: 6, fontSize: 11, color: "primary.main" }}>#{rank + 1}</Money>}
    </Card>
  );
}

// ---------- khay: thả người từ sân về đây để gỡ ----------
function TrayZone({ children, sx }) {
  const drop = useDroppable({ id: "tray" });
  return (
    <Box ref={drop.setNodeRef} sx={[(t) => ({ borderRadius: 2, transition: "all .15s", outline: drop.isOver ? `2px dashed ${t.palette.primary.main}` : "none", outlineOffset: 2 }), ...(Array.isArray(sx) ? sx : [sx])]}>
      {children}
    </Box>
  );
}

// ---------- chip đi theo ngón tay khi kéo ----------
function DragChip({ p }) {
  if (!p) return null;
  return (
    <Stack direction="row" alignItems="center" spacing={1} sx={(t) => ({ px: 1, py: 0.75, pr: 1.5, borderRadius: 5, width: "max-content",
      bgcolor: "background.paper", boxShadow: t.customShadows?.z16 || 8, border: `1px solid ${t.palette.primary.main}` })}>
      <RankFrame p={p} size={40} sx={{ my: -0.5 }} />
      <Typography variant="subtitle2">{p.short || p.name}</Typography>
    </Stack>
  );
}

// ---------- lịch tháng: nhìn tổng thể, chạm một ngày là vào ngày đó ----------
function MonthDialog({ open, onClose, day, today, infoOf, onMonth, onPick }) {
  const [ym, setYm] = useState(day.slice(0, 7));
  useEffect(() => { if (open) setYm(day.slice(0, 7)); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (open) onMonth(ym); }, [open, ym, onMonth]);
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs" PaperProps={{ sx: { m: 1.5, width: "calc(100% - 24px)" } }}>
      <Stack direction="row" alignItems="center" sx={{ px: 1.5, pt: 1.5, pb: 0.5 }}>
        <IconButton onClick={() => setYm((m) => C.shiftMonth(m, -1))} aria-label="Tháng trước"><Iconify icon="solar:alt-arrow-left-bold" /></IconButton>
        <Typography variant="h6" component="h2" sx={{ flexGrow: 1, textAlign: "center" }}>Tháng {Number(ym.slice(5))}/{ym.slice(0, 4)}</Typography>
        <IconButton onClick={() => setYm((m) => C.shiftMonth(m, 1))} aria-label="Tháng sau"><Iconify icon="solar:alt-arrow-right-bold" /></IconButton>
      </Stack>
      <Box sx={{ px: 1.5, display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))", gap: 0.5 }}>
        {["T2", "T3", "T4", "T5", "T6", "T7", "CN"].map((w) => (
          <Typography key={w} component="div" sx={{ fontSize: 11, fontWeight: 600, textAlign: "center", color: "text.disabled", py: 0.5 }}>{w}</Typography>
        ))}
        {C.monthCells(ym).map((date, i) => {
          if (!date) return <Box key={`x${i}`} />;
          const d = infoOf(date);
          const on = date === day, isToday = date === today, past = date < today;
          const short = !past && d.courts > 0 && d.people < d.courts * 4; // sắp tới mà chưa đủ người cho số sân đã đặt
          return (
            <Box key={date} component="button" type="button" onClick={() => onPick(date)} aria-current={isToday ? "date" : undefined} aria-pressed={on}
              aria-label={`${C.dayLabel(date)}: ${d.courts ? `${d.courts} sân` : "chưa đặt sân"}, ${d.people} người`}
              sx={(t) => ({ font: "inherit", cursor: "pointer", minWidth: 0, height: 54, p: 0, pt: 0.5, borderRadius: 1, textAlign: "center",
                display: "flex", flexDirection: "column", alignItems: "center", opacity: past ? 0.6 : 1,
                border: `1.5px solid ${on ? t.palette.primary.main : "transparent"}`,
                bgcolor: d.courts ? alpha(t.palette.primary.main, 0.12) : d.people ? alpha(t.palette.grey[500], 0.12) : "transparent",
                "&:hover": { borderColor: alpha(t.palette.primary.main, 0.5) } })}>
              <Typography component="span" sx={{ fontSize: 13, lineHeight: 1.35, fontWeight: isToday || on ? 800 : 500, color: isToday ? "primary.main" : "text.primary" }}>{Number(date.slice(8))}</Typography>
              {d.courts > 0 && <Typography component="span" noWrap sx={{ fontSize: 10.5, lineHeight: 1.25, fontWeight: 700, color: "primary.dark" }}>{d.courts} sân</Typography>}
              {(d.courts > 0 || d.people > 0) && <Typography component="span" noWrap sx={{ fontSize: 10.5, lineHeight: 1.25, fontWeight: short ? 700 : 400, color: short ? "warning.dark" : "text.secondary" }}>{d.people} ng</Typography>}
            </Box>
          );
        })}
      </Box>
      <Stack direction="row" alignItems="center" sx={{ px: 2, py: 1.5 }}>
        <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>Số cam: còn thiếu người</Typography>
        <Button size="small" sx={{ whiteSpace: "nowrap" }} onClick={() => onPick(today)}>Hôm nay</Button>
        <Button size="small" color="inherit" onClick={onClose}>Đóng</Button>
      </Stack>
    </Dialog>
  );
}

function PlanDialog({ open, onClose, day, plan, onSave }) {
  const [d, setD] = useState(plan);
  useEffect(() => { if (open) setD(plan); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>Sân đặt · {C.dayLabel(day)}</DialogTitle>
      <DialogContent>
        <SectionLabel>Số sân</SectionLabel>
        <ToggleButtonGroup size="small" exclusive fullWidth value={d.courts} onChange={(_, v) => v != null && setD((x) => ({ ...x, courts: v }))}>
          {[0, 1, 2, 3, 4, 5, 6].map((n) => <ToggleButton key={n} value={n} sx={{ px: 0 }} aria-label={n ? `${n} sân` : "Chưa đặt"}>{n || "–"}</ToggleButton>)}
        </ToggleButtonGroup>
        <TextField fullWidth label="Giờ" placeholder="vd: 19:00–21:00" value={d.time} onChange={(e) => setD((x) => ({ ...x, time: e.target.value }))} inputProps={{ maxLength: 20 }} sx={{ mt: 2 }} />
        <TextField fullWidth label="Sân nào / ghi chú" placeholder="vd: Pooc GV, sân 3 và 4" value={d.note} onChange={(e) => setD((x) => ({ ...x, note: e.target.value }))} inputProps={{ maxLength: 60 }} sx={{ mt: 1.5 }} />
      </DialogContent>
      <DialogActions><Button color="inherit" onClick={onClose}>Đóng</Button><Button variant="contained" onClick={() => { onSave({ courts: d.courts, time: d.time.trim(), note: d.note.trim() }); onClose(); }}>Lưu</Button></DialogActions>
    </Dialog>
  );
}

// ---------- cài đặt "Tự xếp" ----------
const MODE_INFO = {
  fair: ["Công bằng", "Vừa đổi người vừa cân hai đội. Hợp với đa số buổi."],
  even: ["Cân kèo", "Hai đội ngang trình nhất có thể. Đổi lại, dễ gặp lại đồng đội cũ hơn."],
  mix: ["Giao lưu", "Đổi đồng đội và đối thủ nhiều nhất. Đổi lại, kèo có thể lệch hơn."],
};
const LATE_INFO = {
  near: ["Bù gần đủ", "Được ưu tiên tới khi còn kém mọi người khoảng 1 trận."],
  none: ["Không bù", "Tính từ lúc tới, đánh đều với mọi người từ đó."],
};
const KIND_INFO = { like: ["Hợp nhau", "success"], avoid: ["Tránh chung đội", "warning"] };

function Choice({ info, value, onChange }) {
  return (
    <>
      <ToggleButtonGroup size="small" exclusive fullWidth value={value} onChange={(_, v) => v && onChange(v)}>
        {Object.entries(info).map(([k, [name]]) => <ToggleButton key={k} value={k} sx={{ px: 0.5, whiteSpace: "nowrap" }}>{name}</ToggleButton>)}
      </ToggleButtonGroup>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 0.5, mb: 2, minHeight: 36 }}>{info[value][1]}</Typography>
    </>
  );
}

function RulesDialog({ open, onClose, day, rules, onRules, pairs, onPair, onRetry, list, present, nameOf }) {
  const [show, setShow] = useState(false); // gấp sẵn: người đứng cạnh nhìn vào không thấy ngay
  const [draft, setDraft] = useState({ a: null, b: null, kind: "avoid" });
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setShow(false); setDraft({ a: null, b: null, kind: "avoid" }); } }, [open]);
  // cùng cách lọc với "Ai tới": người đã ẩn trong Tiền cầu không hiện; đang tải sổ thì để trống
  const [att, setAtt] = useState(undefined);
  useEffect(() => { if (open) loadBookRO().then((b) => setAtt(b?.sessions.length ? attendance(b) : null)); }, [open]);
  const people = useMemo(() => {
    if (att === undefined) return [];
    const { main, rest, off } = pickList(list, att, "recent", present);
    return [...main, ...rest, ...off.filter((p) => present.has(p.id))];
  }, [list, att, present]);
  const save = async (x) => { setBusy(true); const ok = await onPair(x); setBusy(false); return ok; };
  const who = (k, label) => (
    <Autocomplete size="small" options={people.filter((p) => p.id !== draft[k === "a" ? "b" : "a"]?.id)} value={draft[k]} onChange={(_, v) => setDraft((d) => ({ ...d, [k]: v }))}
      getOptionLabel={(p) => p.name} getOptionKey={(p) => p.id} isOptionEqualToValue={(x, y) => x.id === y.id} noOptionsText="Không có ai"
      renderInput={(params) => <TextField {...params} label={label} />} sx={{ flex: "1 1 0", minWidth: 0 }} />
  );
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs" PaperProps={{ sx: { m: 2, width: "calc(100% - 32px)" } }}>
      <DialogTitle sx={{ pb: 1 }}>Cài đặt tự xếp
        <Typography variant="body2" color="text.secondary">Áp dụng cho {C.dayLabel(day)}. Ngày mới bắt đầu lại từ Công bằng.</Typography>
      </DialogTitle>
      <DialogContent>
        <SectionLabel>Kiểu buổi</SectionLabel>
        <Choice info={MODE_INFO} value={rules.mode} onChange={(mode) => onRules({ ...rules, mode })} />
        <SectionLabel>Người tới trễ</SectionLabel>
        <Choice info={LATE_INFO} value={rules.late} onChange={(late) => onRules({ ...rules, late })} />
        <Button fullWidth color="inherit" variant="outlined" onClick={() => setShow((x) => !x)} aria-expanded={show}
          endIcon={<Iconify icon={show ? "solar:alt-arrow-up-bold" : "solar:alt-arrow-down-bold"} width={16} />} sx={{ justifyContent: "space-between" }}>
          Cặp hợp / tránh{pairs ? ` · ${pairs.length}` : ""}
        </Button>
        {show && (
          <Box sx={{ mt: 1.5 }}>
            <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>Dùng cho mọi ngày. Chỉ người mở khoá quản trị mới thấy.</Typography>
            {!pairs && <Alert severity="warning" action={<Button size="small" color="inherit" onClick={onRetry}>Tải lại</Button>}>Chưa tải được danh sách cặp.</Alert>}
            {pairs?.map((x) => (
              <Stack key={x.a + "|" + x.b} direction="row" alignItems="center" spacing={1} sx={{ py: 0.25 }}>
                <Typography variant="body2" sx={{ flexGrow: 1, minWidth: 0 }}>{nameOf(x.a)} + {nameOf(x.b)}</Typography>
                <Label color={KIND_INFO[x.kind][1]}>{KIND_INFO[x.kind][0]}</Label>
                <IconButton size="small" disabled={busy} aria-label={`Bỏ cặp ${nameOf(x.a)} và ${nameOf(x.b)}`} onClick={() => save({ a: x.a, b: x.b, kind: "" })}><Iconify icon="solar:trash-bin-trash-bold" width={16} /></IconButton>
              </Stack>
            ))}
            {pairs && (
              <>
                <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>{who("a", "Người 1")}{who("b", "Người 2")}</Stack>
                <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                  <ToggleButtonGroup size="small" exclusive value={draft.kind} onChange={(_, v) => v && setDraft((d) => ({ ...d, kind: v }))} sx={{ flexGrow: 1 }}>
                    {Object.entries(KIND_INFO).map(([k, [name]]) => <ToggleButton key={k} value={k} sx={{ flexGrow: 1, px: 0.5, whiteSpace: "nowrap" }}>{name}</ToggleButton>)}
                  </ToggleButtonGroup>
                  <Button variant="contained" disabled={busy || !draft.a || !draft.b}
                    onClick={async () => { if (await save({ a: draft.a.id, b: draft.b.id, kind: draft.kind })) setDraft((d) => ({ ...d, a: null, b: null })); }}>Thêm</Button>
                </Stack>
              </>
            )}
          </Box>
        )}
      </DialogContent>
      <DialogActions><Button onClick={onClose}>Xong</Button></DialogActions>
    </Dialog>
  );
}

// ---------- phông cầu: đếm ngược chung cho mọi máy (giờ hết lưu trong board.warm) ----------
function WarmUp({ until, canStart, isAdmin, onSet, onEnd }) {
  const [t, setT] = useState(Date.now());
  const [anchor, setAnchor] = useState(null);
  const end = C.vnTime(until);
  const left = end == null ? null : Math.ceil((end - t) / 1000);
  const running = left != null && left > 0;
  const fired = useRef(null);
  useEffect(() => {
    if (end == null) return undefined;
    setT(Date.now());
    const id = setInterval(() => setT(Date.now()), 1000);
    return () => clearInterval(id);
  }, [end]);
  useEffect(() => { // chỉ báo nếu máy này thấy đồng hồ chạy về 0, mở trang sau đó thì thôi
    if (running) fired.current = end;
    else if (end != null && fired.current === end) { fired.current = null; onEnd(); }
  }, [running, end]); // eslint-disable-line react-hooks/exhaustive-deps
  if (end == null && !(isAdmin && canStart)) return null;
  const set = (min) => { setAnchor(null); onSet(min ? C.vnIso((running ? end : Date.now()) + min * 60e3) : ""); };
  return (
    <>
      <Button size="small" color={end == null ? "inherit" : running ? "info" : "warning"} variant={end == null ? "text" : "contained"} disableElevation
        onClick={isAdmin ? (e) => setAnchor(e.currentTarget) : undefined} startIcon={<Iconify icon="solar:clock-circle-bold" width={14} />}
        sx={{ py: 0, px: 0.75, minHeight: 26, fontSize: 12, whiteSpace: "nowrap", flexShrink: 0, fontVariantNumeric: "tabular-nums", ...(end == null && { color: "text.secondary" }) }}>
        {end == null ? "Phông cầu" : running ? `Phông ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` : "Hết giờ phông"}
      </Button>
      <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
        {!running && [5, 7, 10].map((m) => <MenuItem key={m} onClick={() => set(m)}>{end == null ? `Phông ${m} phút` : `Thêm ${m} phút`}</MenuItem>)}
        {running && <MenuItem onClick={() => set(2)}>Thêm 2 phút</MenuItem>}
        {end != null && <MenuItem onClick={() => set(0)}>Vào trận luôn</MenuItem>}
      </Menu>
    </>
  );
}

// ---------- dialog lịch sử trận trong ngày ----------
function HistoryDialog({ open, onClose, history, nameOf, isAdmin, onWinner, onDelete }) {
  const team = (h, side) => {
    const win = h.winner === side;
    const color = side === "A" ? "error" : "info";
    const canEdit = isAdmin && h.source === "court";
    return (
      <Box component={canEdit ? "button" : "div"} type={canEdit ? "button" : undefined}
        onClick={canEdit ? () => onWinner(h, win ? "" : side) : undefined}
        aria-pressed={canEdit ? win : undefined} aria-label={canEdit ? `${side === "A" ? "Đỏ" : "Xanh"} thắng` : undefined}
        sx={(t) => ({ flex: "1 1 0", minWidth: 0, px: 1, py: 0.75, borderRadius: 1, font: "inherit", textAlign: "left", color: "text.primary",
          cursor: canEdit ? "pointer" : "default", border: `1px solid ${alpha(t.palette[color].main, win ? 0.8 : 0.2)}`,
          bgcolor: win ? alpha(t.palette[color].main, 0.12) : "transparent" })}>
        {(side === "A" ? h.team_a : h.team_b).map((id) => (
          <Typography key={id} variant="body2" noWrap sx={{ fontWeight: win ? 700 : 400, lineHeight: 1.4 }}>{nameOf(id)}</Typography>
        ))}
      </Box>
    );
  };
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Lịch sử trận · {history.length}</DialogTitle>
      <DialogContent>
        {history.length === 0 && <Typography variant="body2" color="text.secondary">Chưa có trận nào. Bấm "Xong trận" là tự ghi vào đây.</Typography>}
        <Stack spacing={1.5}>
          {history.map((h, i) => ({ h, no: i + 1 })).reverse().map(({ h, no }) => (
            <Box key={h.id}>
              <Stack direction="row" alignItems="center" sx={{ mb: 0.5, minHeight: 28 }}>
                <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
                  Trận {no} · {String(h.ended_at).slice(11, 16)}{h.court && ` · ${h.court}`}
                </Typography>
                {h.source === "app"
                  ? <Label color="success">{h.score_a}–{h.score_b}</Label>
                  : isAdmin && <IconButton size="small" onClick={() => onDelete(h)} aria-label={`Xoá trận ${no}`} sx={{ color: "text.disabled" }}><Iconify icon="solar:trash-bin-trash-bold" width={16} /></IconButton>}
              </Stack>
              <Stack direction="row" spacing={1}>{team(h, "A")}{team(h, "B")}</Stack>
            </Box>
          ))}
        </Stack>
        {history.length > 0 && (
          <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1.5 }}>
            {isAdmin && "Chạm đội thắng để ghi kết quả (không bắt buộc). "}Trận có tỉ số lấy từ app đếm điểm. Trận ghi ở đây chưa tính vào Elo và tiền cầu.
          </Typography>
        )}
      </DialogContent>
      <DialogActions><Button variant="contained" onClick={onClose}>Xong</Button></DialogActions>
    </Dialog>
  );
}

// ---------- dialog "hôm nay ai tới" ----------
function PresentDialog({ title, open, onClose, list, present, onToggle, isAdmin, onAddGuest, onLevel, onHost }) {
  const [q, setQ] = useState("");
  const [lvMenu, setLvMenu] = useState(null); // {el, p}
  const [guest, setGuest] = useState("");
  const [busy, setBusy] = useState(false);
  const [order, setOrder] = useState("recent"); // recent = chơi gần nhất · count = nhiều buổi nhất
  const [mode, setMode] = useState("who");      // who = tick có mặt · level = đặt trình hàng loạt
  const [more, setMore] = useState(false);
  const [att, setAtt] = useState(undefined);    // sổ tiền: ai hay chơi (undefined = đang tải · null = không đọc được -> hiện hết)
  const [pinned, setPinned] = useState(present); // chốt lúc mở: tick xong hàng không nhảy chỗ dưới ngón tay
  useEffect(() => {
    if (!open) return;
    setPinned(new Set(present)); setQ(""); setMore(false); setMode("who");
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  // tải sẵn từ lúc vào tab, mở lại thì làm mới ngầm (vẫn dùng bản đang có, không nháy)
  useEffect(() => { loadBookRO().then((b) => setAtt(b?.sessions.length ? attendance(b) : null)); }, [open]);
  const { main, rest, off } = useMemo(() => pickList(list, att, order, pinned), [list, att, order, pinned]);
  const shown = useMemo(() => {
    const k = norm(q.trim()); // tìm thì tìm trong tất cả, gõ không dấu cũng ra
    if (k) return [...main, ...rest, ...off].filter((p) => norm(p.name).includes(k) || norm(p.short).includes(k));
    // khách vừa thêm / người vừa tick trong phần gấp vẫn phải thấy
    return [...main, ...(more ? rest : rest.filter((p) => present.has(p.id))), ...off.filter((p) => present.has(p.id))];
  }, [main, rest, off, more, q, present]);
  const nHidden = q.trim() ? 0 : rest.filter((p) => !present.has(p.id)).length;
  const nNoLevel = main.filter((p) => !p.level).length;
  const add = async () => {
    const n = guest.trim();
    if (!n || busy) return;
    setBusy(true);
    try { await onAddGuest(n); setGuest(""); } finally { setBusy(false); }
  };
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        {isAdmin && (
          <ToggleButtonGroup size="small" exclusive fullWidth value={mode} onChange={(_, v) => v && setMode(v)} sx={{ mb: 1.5 }}>
            <ToggleButton value="who">Ai tới</ToggleButton>
            <ToggleButton value="level">Đặt trình{nNoLevel > 0 && ` (${nNoLevel})`}</ToggleButton>
          </ToggleButtonGroup>
        )}
        <SectionLabel right={att && (
          <ToggleButtonGroup size="small" exclusive value={order} onChange={(_, v) => v && setOrder(v)} sx={{ p: 0.3, gap: 0.3 }}>
            <ToggleButton value="recent" sx={{ px: 1, py: 0.1, fontSize: 12, whiteSpace: "nowrap" }}>Gần đây</ToggleButton>
            <ToggleButton value="count" sx={{ px: 1, py: 0.1, fontSize: 12, whiteSpace: "nowrap" }}>Nhiều buổi</ToggleButton>
          </ToggleButtonGroup>)}>{mode === "level" ? "Trình" : `${present.size} đã chọn`}</SectionLabel>
        <TextField size="small" fullWidth placeholder="Tìm tên…" value={q} onChange={(e) => setQ(e.target.value)} sx={{ mb: 1 }}
          InputProps={{ startAdornment: <InputAdornment position="start"><Iconify icon="solar:magnifer-linear" width={18} sx={{ color: "text.disabled" }} /></InputAdornment> }} />
        <Paper variant="outlined" sx={{ maxHeight: 360, overflow: "auto", borderRadius: 1.5 }}>
          <List dense disablePadding>
            {att === undefined && <Box sx={{ display: "grid", placeItems: "center", py: 5 }}><CircularProgress size={28} /></Box>}
            {att !== undefined && shown.map((p) => {
              const on = present.has(p.id);
              const info = `${att?.get(p.id) ? `${att.get(p.id).n} buổi · ` : ""}${mode === "level" ? `${rankOf(p.elo).label} ` : ""}${Math.round(p.elo || 1000)}`;
              const name = <Box component="span" sx={{ display: "inline-flex", alignItems: "center" }}>{p.name}{p.guest && <GuestTag />}{att?.get(p.id)?.off && <Typography component="span" variant="caption" color="text.disabled" sx={{ ml: 0.5 }}>· đã ẩn</Typography>}</Box>;
              if (mode === "level") return (
                <ListItem key={p.id} divider sx={{ flexWrap: "wrap" }}>
                  <ListItemAvatar sx={{ minWidth: 46 }}><RankFrame p={p} size={38} sx={{ my: -0.5 }} /></ListItemAvatar>
                  <ListItemText primary={name} secondary={info} secondaryTypographyProps={{ noWrap: true }} />
                  <Box sx={{ width: 1, display: "grid", gridTemplateColumns: "1.35fr 0.9fr 1.35fr 0.7fr 0.9fr 0.9fr", gap: 0.4, pb: 0.5 }}>
                    {LEVELS.map((l) => (
                      <Button key={l.key} size="small" color={p.level === l.key ? "primary" : "inherit"} variant={p.level === l.key ? "contained" : "outlined"}
                        onClick={() => onLevel(p, p.level === l.key ? "" : l.key)} aria-label={`${p.name}: ${l.label}`} aria-pressed={p.level === l.key} title={`${l.label} · bắt đầu ${l.elo}`}
                        sx={{ minWidth: 0, px: 0, fontSize: 10.5, letterSpacing: "-0.02em", whiteSpace: "nowrap" }}>{l.key === "tb" ? "TB" : l.label}</Button>
                    ))}
                  </Box>
                </ListItem>
              );
              return (
                <ListItem key={p.id} divider sx={{ bgcolor: (t) => (on ? alpha(t.palette.primary.main, 0.05) : undefined) }}>
                  <Checkbox edge="start" checked={on} disabled={!isAdmin} onChange={() => onToggle(p.id)} />
                  <ListItemAvatar sx={{ minWidth: 46 }}><RankFrame p={p} size={38} sx={{ my: -0.5 }} /></ListItemAvatar>
                  <ListItemText onClick={() => isAdmin && onToggle(p.id)} sx={{ cursor: isAdmin ? "pointer" : "default" }}
                    primary={name} secondary={info} secondaryTypographyProps={{ noWrap: true }} />
                  {(isAdmin || p.level) && (
                    <Label role={isAdmin ? "button" : undefined} color={p.level ? "primary" : "default"} variant={p.level ? "soft" : "outlined"}
                      onClick={isAdmin ? (e) => setLvMenu({ el: e.currentTarget, p }) : undefined}
                      sx={{ flexShrink: 0, cursor: isAdmin ? "pointer" : "default", border: p.level ? undefined : "1px dashed", font: "inherit", fontSize: 11 }}>
                      {levelOf(p.level)?.label || "Đặt trình"}
                    </Label>
                  )}
                </ListItem>
              );
            })}
            {att !== undefined && shown.length === 0 && <Box sx={{ py: 3, textAlign: "center" }}><Typography variant="body2" color="text.secondary">Không tìm thấy ai.</Typography></Box>}
          </List>
        </Paper>
        {(nHidden > 0 || more) && !q.trim() && (
          <Button size="small" color="inherit" sx={{ mt: 0.5, color: "text.secondary" }} onClick={() => setMore((v) => !v)}>
            {more ? "Thu gọn" : `Hiện ${nHidden} người lâu không chơi`}
          </Button>
        )}
        {isAdmin && mode === "who" && (
          <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
            <TextField fullWidth placeholder="Thêm khách vãng lai" value={guest} onChange={(e) => setGuest(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && add()} inputProps={{ maxLength: 60 }}
              InputProps={{ startAdornment: <InputAdornment position="start"><Iconify icon="solar:user-plus-bold" sx={{ color: "text.disabled" }} /></InputAdornment> }} />
            <Button variant="outlined" onClick={add} disabled={!guest.trim() || busy}>Thêm</Button>
          </Stack>
        )}
        <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 1 }}>
          {mode === "level"
            ? "Trình là hạng và Elo lúc bắt đầu, theo đánh giá của bạn. Đánh trận có tỉ số thì hạng tự lên xuống từ mức này. Chạm lại để bỏ đặt."
            : "Thành viên thêm ở Tiền cầu. Khách có dấu * trên band."}
        </Typography>
        <Menu anchorEl={lvMenu?.el} open={!!lvMenu} onClose={() => setLvMenu(null)}>
          {LEVELS.map((l) => (
            <MenuItem key={l.key} selected={lvMenu?.p.level === l.key} onClick={() => { onLevel(lvMenu.p, l.key); setLvMenu(null); }}>
              <ListItemText primary={l.label} secondary={`hạng ${rankOf(l.elo).label} · ${l.elo}`} />
            </MenuItem>
          ))}
          <MenuItem onClick={() => { onLevel(lvMenu.p, ""); setLvMenu(null); }}><ListItemText primary="Chưa đặt" secondary="như Trung bình (1000)" /></MenuItem>
          <MenuItem divider={false} sx={{ borderTop: (t) => `1px dashed ${t.palette.divider}` }}
            onClick={() => { onHost(lvMenu.p, !lvMenu.p.host); setLvMenu(null); }}>
            <ListItemText primary={lvMenu?.p.host ? "Bỏ host sân" : "Đặt làm host sân"} secondary="huy hiệu riêng, vẫn giữ khung hạng" />
          </MenuItem>
        </Menu>
      </DialogContent>
      <DialogActions><Button variant="contained" onClick={onClose}>Xong</Button></DialogActions>
    </Dialog>
  );
}

const NO_PLAN = { courts: 0, time: "", note: "" };
const newRoundId = () => `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export default function Pickup() {
  const auth = useAuth();
  const isAdmin = auth.isAdmin;
  const [day, setDay] = useState(todayVN);
  const [counts, setCounts] = useState(null); // {date, matches, pickup:[...], history:[...], names:{}} từ server
  const [board, setBoard] = useState(null);
  const [err, setErr] = useState("");
  const [ci, setCi] = useState(0);
  const [sel, setSel] = useState(null); // {ci, si} ô đang chọn
  const [openPresent, setOpenPresent] = useState(false);
  const [openHistory, setOpenHistory] = useState(false);
  const [toastState, setToastState] = useState({ open: false, msg: "" }); // + round: vừa xong, hỏi ai thắng · undo: fn
  const setToast = useCallback((msg, extra) => setToastState({ open: !!msg, msg, ...extra }), []);
  const closeToast = () => setToastState((t) => ({ ...t, open: false }));
  const [saving, setSaving] = useState(false);
  const [now, setNow] = useState(Date.now());
  const st = useRef({ rev: 0, dirty: false, timer: null, saving: false, board: null, day: null, inflight: null, leaving: null });

  // ----- lịch tháng -----
  const today = todayVN();
  const [cal, setCal] = useState({}); // ngày -> {people, courts, time, note}
  const [openCal, setOpenCal] = useState(false);
  const [openPlan, setOpenPlan] = useState(false);
  const [openRules, setOpenRules] = useState(false);
  const loadMonth = useCallback((ym) => {
    const days = C.monthCells(ym).filter(Boolean);
    return api.getCalendar(days[0], days.length).then((l) => setCal((c) => ({ ...c, ...Object.fromEntries(l.map((d) => [d.date, d])) }))).catch(() => {});
  }, []);
  useEffect(() => { loadMonth(todayVN().slice(0, 7)); }, [loadMonth]); // tải sẵn để mở ra là có số

  // ----- tải -----
  const seq = useRef({ sent: 0, shown: 0 }); // bỏ câu trả lời về muộn hơn bản đang hiện
  const loadCounts = useCallback((d) => {
    const n = ++seq.current.sent;
    return api.getPickupDay(d).then((j) => {
      if (st.current.day !== d || n < seq.current.shown) return;
      seq.current.shown = n; setCounts(j);
    });
  }, []);
  const loadBoard = useCallback((d, force) => api.getBoard(d).then((j) => {
    const s = st.current;
    if (s.day !== d || (!force && (s.dirty || s.saving))) return; // đang sửa thì không đè
    s.rev = j.rev; s.board = j.board;
    setBoard(j.board);
  }), []);
  const loadAll = useCallback((d) => {
    setErr("");
    return Promise.all([loadCounts(d), loadBoard(d, true)]).catch((e) => setErr(String(e.message || e)));
  }, [loadCounts, loadBoard]);

  useEffect(() => {
    const s = st.current;
    clearTimeout(s.timer);
    if (s.dirty && s.board) { // vừa sửa xong đã chuyển ngày: lưu nốt ngày cũ, đừng bỏ
      const old = { day: s.day, rev: s.rev, board: s.board };
      const job = Promise.resolve(s.inflight)
        .then((r) => api.saveBoard(auth.passRef.current, old.day, r?.day === old.day ? Math.max(r.rev, old.rev) : old.rev, old.board))
        .then((r) => { if (r.conflict) throw new Error("máy khác vừa sửa"); })
        .catch((e) => setToast(`Chưa lưu được ngày ${C.dayLabel(old.day)}: ${e.message || e}`))
        .finally(() => { if (s.leaving === job) s.leaving = null; });
      s.leaving = job;
    }
    s.dirty = false; s.day = day; s.rev = 0; s.board = null;
    setBoard(null); setCounts(null); setSel(null); setCi(0);
    Promise.resolve(s.leaving).then(() => { if (s.day === day) loadAll(day); });
  }, [day, loadAll]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const a = setInterval(() => { loadBoard(st.current.day).catch(() => {}); }, POLL_BOARD);
    const b = setInterval(() => { setNow(Date.now()); loadCounts(st.current.day).catch(() => {}); }, POLL_COUNTS);
    const onFocus = () => { setNow(Date.now()); if (!st.current.dirty && !st.current.saving) loadAll(st.current.day); };
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(a); clearInterval(b); window.removeEventListener("focus", onFocus); };
  }, [loadBoard, loadCounts, loadAll]);

  // ----- lưu (debounce, chống ghi đè bằng rev) -----
  const flush = useCallback(async () => {
    const s = st.current;
    if (!s.dirty || s.saving) return;
    s.saving = true; s.dirty = false; setSaving(true);
    const d = s.day;
    try {
      const req = api.saveBoard(auth.passRef.current, d, s.rev, s.board);
      s.inflight = req.then((r) => (r.conflict ? null : { day: d, rev: r.rev }), () => null);
      const r = await req;
      if (s.day !== d) return;
      if (r.conflict) {
        s.rev = r.server.rev; s.board = r.server.board; setBoard(r.server.board);
        setToast("Máy khác vừa sửa bảng — đã tải bản mới, bạn làm lại thao tác vừa rồi.");
      } else {
        s.rev = r.rev;
        if (!s.dirty) { s.board = r.board; setBoard(r.board); }
      }
    } catch (e) {
      if (s.day === d) s.dirty = true;
      setToast("Chưa lưu được: " + (e.message || e));
    } finally {
      s.saving = false; setSaving(false);
      if (s.dirty) { clearTimeout(s.timer); s.timer = setTimeout(flush, 3000); }
    }
  }, [auth.passRef]);

  const update = useCallback((fn) => {
    const s = st.current;
    if (!s.board) return;
    const next = fn(s.board);
    if (next === s.board) return;
    s.board = next; s.dirty = true; setBoard(next);
    clearTimeout(s.timer); s.timer = setTimeout(flush, SAVE_DELAY);
  }, [flush]);

  // ----- lượt đấu: gửi nền, mất mạng thì chờ gửi lại -----
  const warned = useRef(false);
  const { pending, put: putRound } = useRoundQueue({
    passRef: auth.passRef, enabled: isAdmin,
    onSent: async () => { warned.current = false; await loadCounts(st.current.day).catch(() => {}); },
    onError: (e) => {
      if (warned.current) return; // báo một lần, không lặp mỗi 15 giây
      warned.current = true;
      setToast(`Trận đã ghi trên máy này, chưa gửi được lên server (${e.message || e}). Sẽ tự gửi lại.`);
    },
  });

  // ----- cặp hợp / tránh: chỉ tải khi đã mở khoá, không lưu lại trên máy -----
  const [pairs, setPairs] = useState(null); // null = chưa tải được
  const loadPairs = useCallback(() => api.pairs(auth.passRef.current).then(setPairs, () => {}), [auth.passRef]);
  useEffect(() => { setPairs(null); if (isAdmin) loadPairs(); }, [isAdmin, loadPairs]);
  const onPair = async (x) => {
    try { setPairs(await api.pairs(auth.passRef.current, x)); return true; } catch (e) { setToast("Chưa lưu được: " + (e.message || e)); return false; }
  };
  const pairOf = useMemo(() => C.pairRules(pairs || []), [pairs]);

  // ----- dữ liệu dẫn xuất -----
  const [levels, setLevels] = useState({}); // id -> trình vừa chạm, server chưa xác nhận
  const view = useMemo(() => {
    if (!counts) return null;
    const v = C.mergeRounds(counts, pending.filter((r) => r.day === day));
    return { ...v, pickup: v.pickup.map((p) => (p.id in levels ? { ...p, level: levels[p.id] } : p)) };
  }, [counts, pending, day, levels]);
  const people = useMemo(() => new Map((view?.pickup || []).map((p) => [p.id, p])), [view]);
  const present = useMemo(() => new Set(board?.present || []), [board]);
  const busy = useMemo(() => (board ? C.onCourtIds(board) : new Set()), [board]);
  // đúng thứ tự máy sẽ gọi: 4 người đầu là 4 người "Tự xếp" đưa vào sân trống
  const tray = useMemo(() => (board && view ? C.callOrder(board, view.pickup, now, { history: view.history, salt: day, pairs: pairOf }) : []), [board, view, now, day, pairOf]);
  const courtIdx = board ? Math.min(ci, board.courts.length - 1) : 0;

  // ----- thao tác -----
  const onSlot = (c, si) => {
    const id = st.current.board?.courts[c]?.slots[si];
    if (id) { update((b) => C.removeEverywhere(b, id)); setSel({ ci: c, si }); return; }
    setSel((cur) => (cur && cur.ci === c && cur.si === si ? null : { ci: c, si }));
  };
  const pick = (p) => {
    const cur = st.current.board; // bản mới nhất (state có thể chưa kịp render khi bấm nhanh)
    if (!isAdmin || !cur) return;
    const c = Math.min(sel ? sel.ci : courtIdx, cur.courts.length - 1);
    const si = C.firstEmpty(cur.courts[c], sel && sel.ci === c ? sel.si : -1);
    if (si < 0) { setToast(`${cur.courts[c].name} đã đủ 4 người — bấm "Xong trận" hoặc chạm một ô để gỡ.`); return; }
    const next = C.place(cur, c, si, p.id);
    update(() => next);
    // chọn sẵn ô trống kế tiếp của sân đó cho nhanh
    const nx = C.firstEmpty(next.courts[c]);
    setSel(nx >= 0 ? { ci: c, si: nx } : null);
    setCi(c);
  };
  const onAuto = (c) => {
    if (tray.length === 0) { setToast("Không còn ai đang chờ — tick thêm người ở \"Hôm nay ai tới\"."); return; }
    tried.current[c] = new Set();
    update((b) => C.autoFill(b, c, view.pickup, Date.now(), { history: view.history, salt: day, pairs: pairOf }));
    if (!pairs) { loadPairs(); setToast("Chưa tải được cài đặt cặp đôi nên lượt này chưa tính tới."); }
    setSel(null);
  };
  // "Xếp lại": mỗi lần bấm ra một cách khác; có hoàn tác vì sân có thể đang đánh dở
  const tried = useRef({}); // ci -> Set(lineupKey đã đưa ra)
  const restore = (c, slots) => update((b) => {
    if (!b.courts[c]) return b;
    const elsewhere = new Set(b.courts.flatMap((x, i) => (i === c ? [] : x.slots)));
    return { ...b, courts: b.courts.map((x, i) => (i === c ? { ...x, slots: slots.map((id) => (elsewhere.has(id) || !b.present.includes(id) ? null : id)) } : x)) };
  });
  const onReshuffle = (c) => {
    const cur = st.current.board;
    const old = cur.courts[c].slots;
    const avoid = (tried.current[c] ||= new Set());
    avoid.add(C.lineupKey(old));
    const next = C.reshuffle(cur, c, view.pickup, Date.now(), { history: view.history, avoid, salt: day, pairs: pairOf });
    const k = C.lineupKey(next.courts[c].slots);
    if (avoid.has(k)) tried.current[c] = new Set([k]); // hết cách mới -> bắt đầu vòng lại
    update(() => next);
    setSel(null);
    setToast("Đã xếp lại", { undo: () => restore(c, old) });
  };
  const onDone = (c) => {
    const cur = st.current.board;
    const r = C.makeRound(cur, c, day, newRoundId());
    if (!r) return;
    const slots = cur.courts[c].slots;
    putRound(r);
    update((b) => ({ ...C.clearCourt(b, c), warm: "" }));
    tried.current[c] = new Set();
    setSel(null); setNow(Date.now());
    setToast("Đã ghi trận. Ai thắng?", {
      round: r,
      undo: () => { putRound({ ...r, deleted: true }); if (st.current.day === r.day && !st.current.board?.courts[c]?.slots.some(Boolean)) restore(c, slots); },
    });
  };
  // dòng lịch sử -> bản ghi gửi lên server (bỏ các trường chỉ để hiển thị)
  const asRound = (h) => ({ id: h.round_id, day, court: h.court, team_a: h.team_a, team_b: h.team_b, ended_at: h.ended_at, winner: h.winner });
  const onDeleteRound = (h) => {
    const r = asRound(h);
    putRound({ ...r, deleted: true });
    // id đã xoá thì server không cho sống lại -> hoàn tác = ghi lại y nguyên (giờ, người thắng) với id mới
    setToast(`Đã xoá trận ${String(h.ended_at).slice(11, 16)}`, { undo: () => putRound({ ...r, id: newRoundId() }) });
  };
  const nameOf = (id) => { const p = people.get(id); return p ? p.short || p.name : counts?.names?.[id] || id; };
  // Đặt trình: nút đổi NGAY, gửi nền lần lượt; gửi hết loạt mới tải lại Elo một lần.
  const lvQueue = useRef({ n: 0, tail: Promise.resolve() });
  const onLevel = (p, level) => {
    const Q = lvQueue.current;
    Q.n += 1;
    setLevels((m) => ({ ...m, [p.id]: level }));
    Q.tail = Q.tail.then(async () => {
      let err = null;
      try { await api.setLevel(auth.passRef.current, p.id, level); } catch (e) { err = e; }
      Q.n -= 1;
      if (err) setToast(`Chưa đặt được trình cho ${p.name}: ${err.message || err}`);
      if (Q.n > 0) return;
      await loadCounts(st.current.day).catch(() => {});
      if (Q.n === 0) setLevels({}); // trong lúc tải lại có chạm tiếp thì để lượt sau dọn
    });
  };
  const onHost = async (p, host) => {
    try {
      await api.setHost(auth.passRef.current, p.id, host);
      await loadCounts(st.current.day);
      setToast(host ? `${p.name} là host sân` : `${p.name} không còn là host`);
    } catch (e) { setToast(String(e.message || e)); }
  };
  const onAddGuest = async (name) => {
    try {
      const g = await api.addGuest(auth.passRef.current, name);
      await loadCounts(day);
      update((b) => (b.present.includes(g.id) ? b : C.togglePresent(b, g.id)));
      setToast(`Đã thêm khách ${g.name} — trên band là ${g.short}`);
    } catch (e) { setToast(String(e.message || e)); }
  };

  // kéo-thả. Điện thoại: giữ 0.2s mới kéo (chạm nhanh vẫn là chạm, vuốt vẫn là vuốt/cuộn).
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
  );
  const [dragPid, setDragPid] = useState(null);
  const dragged = useRef(false); // có kéo trong lần chạm này -> đừng hiểu là vuốt đổi sân
  const onDragStart = ({ active }) => {
    dragged.current = true;
    setDragPid(active.data.current?.pid || null);
    try { navigator.vibrate?.(12); } catch { /* */ }
  };
  const onDragEnd = ({ active, over }) => {
    setDragPid(null);
    const pid = active.data.current?.pid;
    if (!pid || !over || !isAdmin) return;
    if (over.id === "tray") {
      if (String(active.id).startsWith("s:")) update((b) => C.removeEverywhere(b, pid));
    } else if (over.data.current && over.data.current.si != null) {
      const { ci: c, si } = over.data.current;
      update((b) => C.moveTo(b, c, si, pid));
    }
    setSel(null);
  };

  // vuốt trái/phải giữa các sân
  const touch = useRef(null);
  const onTouchStart = (e) => { const t = e.touches[0]; dragged.current = false; touch.current = { x: t.clientX, y: t.clientY, lx: t.clientX, ly: t.clientY }; };
  const onTouchMove = (e) => { const s = touch.current, t = e.touches[0]; if (s && t) { s.lx = t.clientX; s.ly = t.clientY; } };
  const onTouchEnd = () => {
    const s = touch.current; touch.current = null;
    if (!s || !board || dragged.current) return;
    const dx = s.lx - s.x, dy = s.ly - s.y;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    setCi((i) => Math.max(0, Math.min(board.courts.length - 1, i + (dx < 0 ? 1 : -1))));
    setSel(null);
  };

  const isToday = day === today;
  const plan = board?.plan || NO_PLAN;
  const rules = C.rulesOf(board);
  // ngày đang mở lấy số từ bảng trên màn hình (vừa tick là đổi), ngày khác lấy từ server
  const infoOf = (d) => (d === day && board ? { people: board.present.length, ...plan } : cal[d] || { people: 0, ...NO_PLAN });
  const goDay = (d) => {
    if (board) setCal((c) => ({ ...c, [day]: infoOf(day) })); // giữ số của ngày vừa rời
    setDay(d);
  };
  const ready = board && counts;

  // Điện thoại: cả màn vừa khít 1 màn hình (trừ thanh trên 60 + thanh dưới 64 + lề),
  // KHÔNG cuộn trang -> kéo thả không bị lẫn với cuộn. Chỉ khay người chờ tự cuộn bên trong.
  // Máy tính: chảy bình thường.
  const FIT = { xs: "calc(100dvh - 166px - env(safe-area-inset-bottom))", sm: "auto" };

  return (
    <Stack spacing={1.25} sx={{ height: FIT, minHeight: { xs: 480, sm: 0 }, overflow: { xs: "hidden", sm: "visible" } }}>
      {/* thanh trên: ngày + ai tới + trạng thái, 1 dòng */}
      <Card sx={{ px: 0.5, py: 0.5, flexShrink: 0 }}>
        <Stack direction="row" alignItems="center" spacing={0.25}>
          <IconButton size="small" aria-label="Ngày trước" onClick={() => goDay(C.shiftDay(day, -1))}><Iconify icon="solar:alt-arrow-left-bold" /></IconButton>
          <Box sx={{ textAlign: "center", minWidth: 0 }} onClick={() => !isToday && goDay(today)}>
            <Typography variant="subtitle2" noWrap sx={{ lineHeight: 1.2 }}>{C.dayLabel(day)}</Typography>
            <Typography variant="caption" noWrap sx={{ color: isToday ? "success.main" : "primary.main", fontWeight: 600, lineHeight: 1.2, display: "block", cursor: isToday ? "default" : "pointer" }}>
              {isToday ? "Hôm nay" : "Về hôm nay"}
            </Typography>
          </Box>
          <IconButton size="small" aria-label="Ngày sau" onClick={() => goDay(C.shiftDay(day, 1))}><Iconify icon="solar:alt-arrow-right-bold" /></IconButton>
          <IconButton size="small" onClick={() => setOpenCal(true)} aria-label="Mở lịch tháng" sx={{ color: "primary.main" }}><Iconify icon="solar:calendar-bold-duotone" /></IconButton>
          <Box sx={{ flexGrow: 1 }} />
          {ready && (
            <Button size="small" variant={present.size ? "outlined" : "contained"} color={present.size ? "inherit" : "primary"}
              onClick={() => setOpenPresent(true)} startIcon={<Iconify icon="solar:user-plus-bold" width={16} />} sx={{ whiteSpace: "nowrap", px: 1 }}>
              Ai tới · {present.size}
            </Button>
          )}
          <IconButton size="small" onClick={() => { setNow(Date.now()); loadAll(day); }} sx={{ color: saving ? "info.main" : "text.secondary" }}>
            <Iconify icon={saving ? "solar:cloud-upload-bold" : "solar:refresh-bold"} />
          </IconButton>
        </Stack>
        {/* sân đã đặt của riêng ngày đang xem */}
        {board && (isAdmin || plan.courts > 0 || plan.time || plan.note || board.warm) && (
          <Stack direction="row" alignItems="center" spacing={0.25}>
          <Box component={isAdmin ? "button" : "div"} type={isAdmin ? "button" : undefined} onClick={isAdmin ? () => setOpenPlan(true) : undefined}
            sx={{ font: "inherit", border: 0, bgcolor: "transparent", flex: "1 1 0", minWidth: 0, display: "flex", alignItems: "center", gap: 0.5, px: 1, minHeight: 26, color: "text.secondary", cursor: isAdmin ? "pointer" : "default", textAlign: "left" }}>
            <Typography variant="caption" noWrap sx={{ minWidth: 0 }}>
              {plan.courts || plan.time || plan.note ? [plan.courts ? `Đã đặt ${plan.courts} sân` : "", plan.time, plan.note].filter(Boolean).join(" · ") : "Ghi sân đã đặt"}
            </Typography>
            {isAdmin && <Iconify icon="solar:pen-bold" width={13} sx={{ flexShrink: 0 }} />}
          </Box>
          {isToday && ready && <WarmUp until={board.warm} canStart={view.history.length === 0} isAdmin={isAdmin} onSet={(warm) => update((b) => ({ ...b, warm }))}
            onEnd={() => { setToast("Hết giờ phông cầu, vào trận thôi!"); try { navigator.vibrate?.([300, 150, 300]); } catch { /* */ } }} />}
          {isAdmin && (
            <Button size="small" color="inherit" onClick={() => setOpenRules(true)} aria-label={`Cài đặt tự xếp, đang là ${MODE_INFO[rules.mode][0]}`} startIcon={<Iconify icon="solar:settings-bold-duotone" width={14} />}
              sx={{ py: 0, px: 0.75, minHeight: 26, fontSize: 12, whiteSpace: "nowrap", flexShrink: 0, color: rules.mode === "fair" ? "text.secondary" : "primary.main" }}>{MODE_INFO[rules.mode][0]}</Button>
          )}
          </Stack>
        )}
      </Card>

      <MonthDialog open={openCal} onClose={() => setOpenCal(false)} day={day} today={today} infoOf={infoOf} onMonth={loadMonth}
        onPick={(d) => { setOpenCal(false); if (d !== day) goDay(d); }} />
      <PlanDialog open={openPlan} onClose={() => setOpenPlan(false)} day={day} plan={plan} onSave={(p) => update((b) => C.setPlan(b, p))} />
      {board && isAdmin && <RulesDialog open={openRules} onClose={() => setOpenRules(false)} day={day} rules={rules} onRules={(r) => { tried.current = {}; update((b) => ({ ...b, rules: r })); }}
        pairs={pairs} onPair={onPair} onRetry={loadPairs} nameOf={nameOf}
        list={view?.pickup || []} present={present} />}

      {err && (
        <Alert severity="warning">
          Không tải được: {err}
          {!API_BASE && <><br />Chưa cấu hình <code>VITE_API_BASE</code> — màn này cần backend.</>}
        </Alert>
      )}
      {!err && !ready && <Box sx={{ display: "grid", placeItems: "center", py: 6 }}><CircularProgress /></Box>}

      {ready && (
        <DndContext sensors={sensors} collisionDetection={collide} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragPid(null)}
          autoScroll={false}>
          {!isAdmin && <Alert severity="info" sx={{ py: 0, flexShrink: 0 }}>Đang xem. Mở khoá <b>Quản trị</b> để xếp sân.</Alert>}

          <Stack direction="row" spacing={1} alignItems="center" sx={{ flexShrink: 0 }}>
            <ToggleButtonGroup size="small" exclusive value={courtIdx} onChange={(_, v) => { if (v != null) { setCi(v); setSel(null); } }}
              sx={{ flexGrow: 1, overflowX: "auto", flexWrap: "nowrap" }}>
              {board.courts.map((c, i) => {
                const n = c.slots.filter(Boolean).length;
                return (
                  <ToggleButton key={i} value={i} sx={{ py: 0.4, px: 1.25, whiteSpace: "nowrap", flexShrink: 0 }}>
                    {c.name}<Box component="span" sx={{ ml: 0.75, fontSize: 11, opacity: 0.7 }}>{n}/4</Box>
                  </ToggleButton>
                );
              })}
            </ToggleButtonGroup>
            {isAdmin && board.courts.length < C.MAX_COURTS && (
              <IconButton size="small" onClick={() => { update((b) => C.addCourt(b)); setCi(board.courts.length); setSel(null); }}
                sx={{ border: (t) => `1px dashed ${alpha(t.palette.grey[500], 0.4)}`, borderRadius: 1.25 }} aria-label="Thêm sân">
                <Iconify icon="mingcute:add-line" />
              </IconButton>
            )}
          </Stack>

          {/* pan-y: trình duyệt chỉ tự cuộn dọc, vuốt ngang để đổi sân. overscroll none: chặn
              Chrome Android hiểu vuốt ngang là "quay lại trang trước" (thoát khỏi web). */}
          <Box onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd} onTouchCancel={() => { touch.current = null; }}
            sx={{ touchAction: "pan-y", overscrollBehaviorX: "none", flexShrink: 0, position: "relative" }}>
            <CourtCard court={board.courts[courtIdx]} ci={courtIdx} people={people} sel={sel} setSel={setSel} isAdmin={isAdmin} 
              onSlot={onSlot} onAuto={onAuto} onReshuffle={onReshuffle} onDone={onDone} onClear={(c) => { update((b) => C.clearCourt(b, c)); setSel(null); }}
              onRemove={(c) => { tried.current = {}; update((b) => C.removeCourt(b, c)); setCi(Math.max(0, c - 1)); setSel(null); }}
              canRemove={board.courts.length > 1} />
            {board.courts.length > 1 && (
              <Stack direction="row" justifyContent="center" spacing={0.75} sx={{ position: "absolute", left: 0, right: 0, bottom: -9 }}>
                {board.courts.map((_, i) => (
                  <Box key={i} sx={{ width: i === courtIdx ? 14 : 5, height: 5, borderRadius: 3, transition: "all .2s",
                    bgcolor: i === courtIdx ? "primary.main" : (t) => alpha(t.palette.grey[500], 0.32) }} />
                ))}
              </Stack>
            )}
          </Box>

          {/* khay: chiếm phần còn lại, tự cuộn bên trong; thả người từ sân vào đây để gỡ */}
          <TrayZone sx={{ flex: { xs: "1 1 0", sm: "0 0 auto" }, minHeight: 0, display: "flex", flexDirection: "column" }}>
            <Stack direction="row" alignItems="center" sx={{ px: 0.5, mb: 0.5, flexShrink: 0 }}>
              <Box sx={{ typography: "overline", color: "text.secondary", flexGrow: 1 }}>
                Đang chờ · {tray.length}
                <Box component="span" sx={{ textTransform: "none", fontWeight: 500, ml: 0.75 }}>· {busy.size} trên sân</Box>
              </Box>
              <Button size="small" color="inherit" onClick={() => setOpenHistory(true)} startIcon={<Iconify icon={pending.length ? "solar:cloud-upload-bold" : "solar:history-bold"} width={16} />}
                sx={{ py: 0, px: 0.75, minHeight: 28, color: "text.secondary", whiteSpace: "nowrap" }}>{view.matches} trận</Button>
              {sel && isAdmin && <Label color={sel.si < 2 ? "error" : "info"}>→ {sel.si < 2 ? "Đỏ" : "Xanh"} {sel.si % 2 + 1}</Label>}
            </Stack>
            <Box sx={{ flex: 1, minHeight: 0, overflowY: { xs: "auto", sm: "visible" }, overscrollBehavior: "contain", pb: 0.5 }}>
              {tray.length === 0 ? (
                <Card sx={{ p: 2.5, textAlign: "center" }}>
                  <Typography variant="body2" color="text.secondary">
                    {present.size === 0 ? "Chưa ai có mặt — bấm \"Ai tới\"." : "Ai có mặt cũng đang trên sân."}
                  </Typography>
                </Card>
              ) : (
                <Box sx={{ display: "grid", gap: 0.75, gridTemplateColumns: { xs: "repeat(2, minmax(0,1fr))", sm: "repeat(3, minmax(0,1fr))" } }}>
                  {tray.map(({ p, streak }, i) => <WaitCard key={p.id} p={p} rank={i} streak={streak} now={now} disabled={!isAdmin} onClick={() => pick(p)} />)}
                </Box>
              )}
            </Box>
          </TrayZone>

          <DragOverlay dropAnimation={null}>{dragPid ? <DragChip p={people.get(dragPid)} /> : null}</DragOverlay>

          <HistoryDialog open={openHistory} onClose={() => setOpenHistory(false)} history={view.history} nameOf={nameOf} isAdmin={isAdmin}
            onWinner={(h, winner) => putRound({ ...asRound(h), winner })}
            onDelete={onDeleteRound} />
          <PresentDialog title={isToday ? "Hôm nay ai tới" : `Ai tới · ${C.dayLabel(day)}`} open={openPresent} onClose={() => setOpenPresent(false)} list={view.pickup} present={present}
            isAdmin={isAdmin} onToggle={(id) => update((b) => C.togglePresent(b, id))} onAddGuest={onAddGuest} onLevel={onLevel} onHost={onHost} />
        </DndContext>
      )}

      <Snackbar open={toastState.open} autoHideDuration={toastState.round ? 9000 : toastState.undo ? 6000 : 3200} message={toastState.msg}
        onClose={(_, why) => { if (why !== "clickaway" || !toastState.undo) closeToast(); }}
        action={toastState.undo && (
          <>
            {toastState.round && <Button size="small" color="error" onClick={() => { putRound({ ...toastState.round, winner: "A" }); closeToast(); }}>Đỏ</Button>}
            {toastState.round && <Button size="small" color="info" onClick={() => { putRound({ ...toastState.round, winner: "B" }); closeToast(); }}>Xanh</Button>}
            <Button size="small" color="inherit" onClick={() => { toastState.undo(); closeToast(); }}>Hoàn tác</Button>
          </>
        )}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }} sx={{ bottom: { xs: 90, sm: 24 } }} />
    </Stack>
  );
}
