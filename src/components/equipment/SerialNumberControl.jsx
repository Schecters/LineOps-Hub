import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { socket } from "../../socket";
import AgentConfigEditor from "./AgentConfigEditor";

// 🏷️ Serial Number Control (แท็บใน Home, admin / me) — อุปกรณ์ที่มี SN อยู่ Line / Station ไหน
//  - ข้อมูลมาจากโปรแกรมบน PC (agent) เช่น PowerSupplySnMonitor อ่าน SN ของ Power Supply ทาง SCPI แล้วส่งมา
//    Line / Station / IP / Interval / โหมด ตั้งได้ทั้งที่ PC และที่นี่ (ปุ่ม "ตั้งค่า" ในแท็บ PC — AgentConfigEditor.jsx)
//  - สั่ง PC: "อ่าน SN" (เครื่องโหมด Manual: เชื่อมต่อ → อ่าน → ตัดการเชื่อมต่อ) / Start-Stop Realtime
//    POST /api/equipment/agents/:id/command → ผลกลับทาง socket equipment_command
//  - 1 PC = 1 Agent ID + API key ของตัวเอง (ลงทะเบียนที่แท็บ "PC / ลงทะเบียน") ผูกกับคอม 1 เครื่อง
//  - API: /api/equipment (service chroma 5006, ตาราง automation_lines.equipment_*)
//  - ชนิดอุปกรณ์ใหม่: เพิ่มชื่อใน DEVICE_TYPES บรรทัดเดียว (ไม่มีใน map = แสดงรหัสชนิด) — server ไม่ต้องแก้
const API_URL = "/api";
const RELOAD_MS = 30000;
const DEVICE_TYPES = {
  psu: "Power Supply",
};
const typeLabel = (t) => DEVICE_TYPES[t] || t || "-";
const EVENT_LABEL = { first_seen: "พบครั้งแรก", sn_changed: "SN เปลี่ยน", moved: "ย้าย Line / Station", removed: "เอาออก" };
const MODE_LABEL = { realtime: "Realtime", manual: "Manual (กดอ่าน)" };
const ACTION_LABEL = { read: "อ่าน SN", start: "Start Realtime", stop: "Stop Realtime" };
const STATUS_LABEL = {
  Online: "Online", Offline: "Offline", NoResponse: "ไม่ตอบ", NoSn: "อ่าน SN ไม่ได้", Connecting: "กำลังเชื่อมต่อ",
  Detecting: "กำลังตรวจหาคำสั่ง", Stopped: "หยุดอ่าน", Idle: "รอกดอ่าน",
};

const authHeaders = (json = false) => {
  const token = localStorage.getItem("token") || localStorage.getItem("sessionToken");
  return { Authorization: `Bearer ${token}`, ...(json ? { "Content-Type": "application/json" } : {}) };
};
const formatTime = (v) =>
  v
    ? new Date(v).toLocaleString("th-TH", {
        timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
      })
    : "-";
const ago = (v) => {
  if (!v) return "-";
  const s = Math.max(0, Math.round((Date.now() - new Date(v).getTime()) / 1000));
  if (s < 60) return `${s} วิที่แล้ว`;
  if (s < 3600) return `${Math.floor(s / 60)} นาทีที่แล้ว`;
  if (s < 86400) return `${Math.floor(s / 3600)} ชม.ที่แล้ว`;
  return formatTime(v);
};
const dateInput = (d) => {
  const x = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return x.toISOString().slice(0, 10);
};

const callApi = async (path, opts = {}) => {
  const res = await fetch(`${API_URL}${path}`, { ...opts, headers: authHeaders(Boolean(opts.body)) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) throw new Error(data.message || `HTTP ${res.status}`);
  return data;
};

export default function SerialNumberControl({ isDarkMode = false }) {
  const [tab, setTab] = useState("devices");
  const [agents, setAgents] = useState([]);
  const [devices, setDevices] = useState([]);
  const [types, setTypes] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState(null);
  const [typeFilter, setTypeFilter] = useState("");
  const [lineFilter, setLineFilter] = useState("");
  const [search, setSearch] = useState("");
  const [, setTick] = useState(0);
  const reloadTimer = useRef(null);
  const [editing, setEditing] = useState(null); // agent ที่กำลังแก้ค่าตั้ง
  const [pendingCmds, setPendingCmds] = useState({}); // cmdId → { key, label }

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await callApi("/equipment");
      setAgents(data.agents || []);
      setDevices(data.devices || []);
      setTypes(data.types || []);
      setError("");
    } catch (err) {
      setError(`โหลดรายการอุปกรณ์ไม่ได้: ${err.message}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const timer = setInterval(load, RELOAD_MS);
    const tick = setInterval(() => setTick((t) => t + 1), 15000);
    const onChanged = () => {
      clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(load, 800);
    };
    socket.on("equipment_changed", onChanged);
    const onCommand = (r) => {
      setPendingCmds((p) => {
        const c = p[r.id];
        if (!c) return p;
        setMessage({ type: r.ok ? "ok" : "error", text: `${c.label}: ${r.ok ? "สำเร็จ" : "ไม่สำเร็จ"}${r.message ? ` — ${r.message}` : ""}` });
        const next = { ...p };
        delete next[r.id];
        return next;
      });
    };
    socket.on("equipment_command", onCommand);
    return () => {
      socket.off("equipment_command", onCommand);
      clearTimeout(first);
      clearInterval(timer);
      clearInterval(tick);
      clearTimeout(reloadTimer.current);
      socket.off("equipment_changed", onChanged);
    };
  }, [load]);

  const agentById = useMemo(() => new Map(agents.map((a) => [a.id, a])), [agents]);

  // ---------- สั่ง PC ----------
  const cmdKey = (agentId, action, slot) => `${agentId}:${action}:${slot ?? "all"}`;
  const isPending = (agentId, action, slot) => Object.values(pendingCmds).some((c) => c.key === cmdKey(agentId, action, slot));
  const can = (a, action) => !!a?.online && (a.capabilities || []).includes(action);
  const sendCommand = async (a, action, slot = null, deviceName = "") => {
    if (action === "stop" && !window.confirm(`หยุดอ่าน Realtime ที่ "${a.name}"?`)) return;
    const label = `${a.name}${slot ? ` / ${deviceName || `#${slot}`}` : ""} ${action === "read" && !slot ? "อ่าน SN ทุกเครื่อง Manual" : ACTION_LABEL[action]}`;
    try {
      const r = await callApi(`/equipment/agents/${a.id}/command`, { method: "POST", body: JSON.stringify({ action, slot }) });
      setPendingCmds((p) => ({ ...p, [r.id]: { key: cmdKey(a.id, action, slot), label } }));
      // กันค้าง: server แจ้งผลเองภายใน 90 วิ — เผื่อ socket หลุด
      setTimeout(() => setPendingCmds((p) => {
        if (!p[r.id]) return p;
        const next = { ...p };
        delete next[r.id];
        return next;
      }), 100000);
    } catch (err) {
      setMessage({ type: "error", text: `${label}: ${err.message}` });
    }
  };
  const lines = useMemo(() => [...new Set(devices.map((d) => d.line).filter(Boolean))].sort(), [devices]);
  const allTypes = useMemo(() => [...new Set([...Object.keys(DEVICE_TYPES), ...types])], [types]);

  // จัดกลุ่ม Line → Station
  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = devices.filter(
      (d) =>
        (!typeFilter || d.type === typeFilter) &&
        (!lineFilter || d.line === lineFilter) &&
        (!q || [d.sn, d.name, d.model, d.address, d.station].some((v) => String(v || "").toLowerCase().includes(q)))
    );
    const byLine = new Map();
    for (const d of list) {
      const line = d.line || "(ยังไม่กำหนด Line)";
      const station = d.station || "(ยังไม่กำหนด Station)";
      if (!byLine.has(line)) byLine.set(line, new Map());
      const st = byLine.get(line);
      if (!st.has(station)) st.set(station, []);
      st.get(station).push(d);
    }
    return [...byLine.entries()].map(([line, st]) => ({ line, stations: [...st.entries()].map(([station, items]) => ({ station, items })) }));
  }, [devices, typeFilter, lineFilter, search]);
  const shownCount = groups.reduce((n, g) => n + g.stations.reduce((m, s) => m + s.items.length, 0), 0);

  // ---------- ประวัติ ----------
  const [hForm, setHForm] = useState(() => {
    const now = new Date();
    return { type: "", sn: "", line: "", from: dateInput(new Date(now.getTime() - 30 * 86400000)), to: dateInput(now) };
  });
  const [history, setHistory] = useState([]);
  const [hLoading, setHLoading] = useState(false);
  const [hError, setHError] = useState("");
  const loadHistory = useCallback(async (f) => {
    setHLoading(true);
    try {
      const qs = new URLSearchParams();
      if (f.type) qs.set("type", f.type);
      if (f.sn.trim()) qs.set("sn", f.sn.trim());
      if (f.line) qs.set("line", f.line);
      if (f.from) qs.set("from", new Date(`${f.from}T00:00:00`).toISOString());
      if (f.to) qs.set("to", new Date(`${f.to}T23:59:59`).toISOString());
      const data = await callApi(`/equipment/history?${qs}`);
      setHistory(data.history || []);
      setHError("");
    } catch (err) {
      setHError(`โหลดประวัติไม่ได้: ${err.message}`);
    } finally {
      setHLoading(false);
    }
  }, []);
  useEffect(() => {
    if (tab !== "history") return undefined;
    const t = setTimeout(() => loadHistory(hForm), 0);
    return () => clearTimeout(t);
    // โหลดตอนเปิดแท็บเท่านั้น — เปลี่ยนตัวกรองแล้วกด "ค้นหา"
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, loadHistory]);

  // ---------- PC / ลงทะเบียน ----------
  const [regForm, setRegForm] = useState({ name: "" });
  const [busy, setBusy] = useState(false);
  const [newKey, setNewKey] = useState(null); // { agent, apiKey }
  const deviceCount = useMemo(() => {
    const m = new Map();
    devices.forEach((d) => m.set(d.agentId, (m.get(d.agentId) || 0) + 1));
    return m;
  }, [devices]);

  const run = async (fn, okText) => {
    setBusy(true);
    try {
      const r = await fn();
      if (okText) setMessage({ type: "ok", text: okText });
      await load();
      return r;
    } catch (err) {
      setMessage({ type: "error", text: err.message });
      return null;
    } finally {
      setBusy(false);
    }
  };
  const register = async (e) => {
    e.preventDefault();
    if (!regForm.name.trim()) return;
    const r = await run(() => callApi("/equipment/agents", { method: "POST", body: JSON.stringify(regForm) }));
    if (r) {
      setNewKey({ agent: r.agent, apiKey: r.apiKey });
      setRegForm({ name: "" });
    }
  };
  const rotateKey = async (a) => {
    if (!window.confirm(`สร้าง API key ใหม่ให้ "${a.name}"?\nkey เดิมใช้ไม่ได้ทันที — ต้องใส่ key ใหม่ที่โปรแกรมบน PC`)) return;
    const r = await run(() => callApi(`/equipment/agents/${a.id}/rotate-key`, { method: "POST" }));
    if (r) setNewKey({ agent: r.agent, apiKey: r.apiKey });
  };
  const unbind = (a) => {
    if (!window.confirm(`ปลดผูก "${a.name}" จากเครื่อง ${a.machineName || ""}?\nเครื่องถัดไปที่ส่งด้วย key นี้จะถูกผูกแทน (ใช้ตอนเปลี่ยนคอม)`)) return;
    run(() => callApi(`/equipment/agents/${a.id}/unbind`, { method: "POST" }), `ปลดผูก ${a.name} แล้ว`);
  };
  const rename = (a) => {
    const name = window.prompt("ชื่อ PC", a.name);
    if (name === null || !name.trim()) return;
    run(() => callApi(`/equipment/agents/${a.id}`, { method: "PUT", body: JSON.stringify({ name }) }), "บันทึกแล้ว");
  };
  const remove = (a) => {
    if (!window.confirm(`ลบ "${a.name}"?\nอุปกรณ์ของ PC นี้จะหายจากตาราง (ประวัติยังอยู่) และ key ใช้ไม่ได้อีก`)) return;
    run(() => callApi(`/equipment/agents/${a.id}`, { method: "DELETE" }), `ลบ ${a.name} แล้ว`);
  };
  const copy = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage({ type: "ok", text: "คัดลอกแล้ว" });
    } catch {
      setMessage({ type: "error", text: "คัดลอกไม่ได้ — เลือกข้อความแล้วกด Ctrl+C" });
    }
  };

  // ---------- styles ----------
  const card = isDarkMode ? "bg-[#1E293B] border-slate-700/60" : "bg-white border-gray-200";
  const sub = isDarkMode ? "bg-slate-900/60" : "bg-gray-50";
  const textMain = isDarkMode ? "text-slate-100" : "text-gray-800";
  const textSub = isDarkMode ? "text-slate-400" : "text-gray-500";
  const input = `px-3 py-2 rounded-xl border text-xs outline-none focus:border-blue-500 ${
    isDarkMode ? "bg-slate-900 border-slate-700 text-slate-100" : "bg-white border-gray-300 text-gray-800"
  }`;
  const label = "text-[11px] font-bold text-gray-400 block mb-1";
  const btnPrimary = "px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40";
  const btnGhost = `px-3 py-1.5 rounded-lg text-[11px] font-bold border disabled:opacity-40 ${
    isDarkMode ? "border-slate-600 text-slate-300 hover:bg-slate-700" : "border-gray-300 text-gray-600 hover:bg-gray-100"
  }`;
  const th = `px-3 py-2 text-left text-[11px] font-bold ${textSub}`;
  const td = `px-3 py-2 text-xs ${textMain}`;
  const rowBorder = isDarkMode ? "border-slate-700/60" : "border-gray-100";
  const tabBtn = (id) =>
    `px-4 py-2 rounded-xl text-xs font-bold ${
      tab === id ? "bg-blue-600 text-white" : isDarkMode ? "text-slate-300 hover:bg-slate-700" : "text-gray-600 hover:bg-gray-100"
    }`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className={`text-2xl font-bold ${isDarkMode ? "text-white" : "text-gray-900"}`}>Serial Number Control</h2>
          <p className={`text-xs mt-1 ${textSub}`}>
            อุปกรณ์แต่ละชิ้น (SN) อยู่ Line / Station ไหน — PC อ่าน SN จากอุปกรณ์แล้วส่งมา, Line / Station กำหนดที่ PC
          </p>
        </div>
        <div className={`flex gap-1 p-1 rounded-2xl border ${card}`}>
          <button type="button" className={tabBtn("devices")} onClick={() => setTab("devices")}>อุปกรณ์</button>
          <button type="button" className={tabBtn("history")} onClick={() => setTab("history")}>ประวัติ</button>
          <button type="button" className={tabBtn("agents")} onClick={() => setTab("agents")}>PC / ลงทะเบียน</button>
        </div>
      </div>

      {message && (
        <div className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
          message.type === "ok" ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-500" : "bg-rose-500/10 border-rose-500/30 text-rose-500"
        }`}>
          <span>{message.text}</span>
          <button type="button" onClick={() => setMessage(null)} className="opacity-70 hover:opacity-100">✕</button>
        </div>
      )}
      {error && <div className="p-3 rounded-xl border text-xs font-semibold bg-rose-500/10 border-rose-500/30 text-rose-500">{error}</div>}

      {tab === "devices" && (
        <>
          <div className={`rounded-2xl border p-4 flex flex-wrap items-end gap-3 ${card}`}>
            <div>
              <span className={label}>ชนิดอุปกรณ์</span>
              <select className={input} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
                <option value="">ทั้งหมด</option>
                {allTypes.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}
              </select>
            </div>
            <div>
              <span className={label}>Line</span>
              <select className={input} value={lineFilter} onChange={(e) => setLineFilter(e.target.value)}>
                <option value="">ทั้งหมด</option>
                {lines.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
            <div className="flex-1 min-w-[180px]">
              <span className={label}>ค้นหา (SN / ชื่อ / Model / IP / Station)</span>
              <input className={`${input} w-full`} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="พิมพ์เพื่อค้นหา" />
            </div>
            <div className={`text-xs ${textSub}`}>
              {shownCount} / {devices.length} รายการ {loading && "· กำลังโหลด..."}
            </div>
            <button type="button" className={btnGhost} onClick={load} disabled={loading}>⟳ โหลดใหม่</button>
          </div>

          {groups.length === 0 ? (
            <div className={`rounded-2xl border p-10 text-center text-xs ${textSub} ${card}`}>
              {devices.length === 0 ? "ยังไม่มีอุปกรณ์ — ลงทะเบียน PC ที่แท็บ \"PC / ลงทะเบียน\" แล้วเปิดโปรแกรมที่ PC" : "ไม่พบรายการตามตัวกรอง"}
            </div>
          ) : (
            groups.map((g) => (
              <div key={g.line} className={`rounded-2xl border overflow-hidden ${card}`}>
                <div className={`px-4 py-2 text-sm font-bold ${textMain} ${sub}`}>Line: {g.line}</div>
                {g.stations.map((s) => (
                  <div key={s.station} className="overflow-x-auto">
                    <div className={`px-4 pt-3 pb-1 text-xs font-bold ${textMain}`}>Station: {s.station}</div>
                    <table className="w-full min-w-[900px]">
                      <thead>
                        <tr>
                          <th className={th}>ชนิด</th>
                          <th className={th}>ชื่อ</th>
                          <th className={th}>Serial Number</th>
                          <th className={th}>Model</th>
                          <th className={th}>Address</th>
                          <th className={th}>PC</th>
                          <th className={th}>โหมด</th>
                          <th className={th}>สถานะ</th>
                          <th className={th}>อ่านล่าสุด</th>
                          <th className={th}></th>
                        </tr>
                      </thead>
                      <tbody>
                        {s.items.map((d) => {
                          const a = agentById.get(d.agentId);
                          return (
                            <tr key={`${d.agentId}-${d.slot}`} className={`border-t ${rowBorder}`}>
                              <td className={td}>{typeLabel(d.type)}</td>
                              <td className={td}>{d.name || `#${d.slot}`}</td>
                              <td className={`${td} font-mono font-bold`}>{d.sn || "-"}</td>
                              <td className={td}>{d.model || "-"}</td>
                              <td className={`${td} font-mono`}>{d.address || "-"}</td>
                              <td className={td}>
                                {a ? a.name : `#${d.agentId}`}
                                <span className={`ml-1 ${textSub}`}>({a?.online ? "online" : "offline"})</span>
                              </td>
                              <td className={td}>{MODE_LABEL[d.extra?.mode] || "-"}</td>
                              <td className={td}>{STATUS_LABEL[d.status] || d.status || "-"}</td>
                              <td className={`${td} ${textSub}`} title={formatTime(d.lastRead)}>{ago(d.lastRead || d.lastSeen)}</td>
                              <td className={`${td} whitespace-nowrap`}>
                                {d.extra?.mode === "manual" && (
                                  <button type="button" className={btnGhost}
                                    disabled={!can(a, "read") || isPending(d.agentId, "read", d.slot)}
                                    title={can(a, "read") ? "เชื่อมต่อ → อ่าน SN → ตัดการเชื่อมต่อ" : "PC offline / โปรแกรมยังไม่รองรับ"}
                                    onClick={() => sendCommand(a, "read", d.slot, d.name)}>
                                    {isPending(d.agentId, "read", d.slot) ? "กำลังอ่าน..." : "อ่าน SN"}
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            ))
          )}
        </>
      )}

      {tab === "history" && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadHistory(hForm);
            }}
            className={`rounded-2xl border p-4 flex flex-wrap items-end gap-3 ${card}`}
          >
            <div>
              <span className={label}>ชนิดอุปกรณ์</span>
              <select className={input} value={hForm.type} onChange={(e) => setHForm({ ...hForm, type: e.target.value })}>
                <option value="">ทั้งหมด</option>
                {allTypes.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}
              </select>
            </div>
            <div>
              <span className={label}>SN</span>
              <input className={input} value={hForm.sn} onChange={(e) => setHForm({ ...hForm, sn: e.target.value })} placeholder="บางส่วนก็ได้" />
            </div>
            <div>
              <span className={label}>Line</span>
              <select className={input} value={hForm.line} onChange={(e) => setHForm({ ...hForm, line: e.target.value })}>
                <option value="">ทั้งหมด</option>
                {lines.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
            <div>
              <span className={label}>ตั้งแต่</span>
              <input type="date" className={input} value={hForm.from} onChange={(e) => setHForm({ ...hForm, from: e.target.value })} />
            </div>
            <div>
              <span className={label}>ถึง</span>
              <input type="date" className={input} value={hForm.to} onChange={(e) => setHForm({ ...hForm, to: e.target.value })} />
            </div>
            <button type="submit" className={btnPrimary} disabled={hLoading}>{hLoading ? "กำลังค้นหา..." : "ค้นหา"}</button>
          </form>
          {hError && <div className="p-3 rounded-xl border text-xs font-semibold bg-rose-500/10 border-rose-500/30 text-rose-500">{hError}</div>}
          <div className={`rounded-2xl border overflow-x-auto ${card}`}>
            <table className="w-full min-w-[1000px]">
              <thead className={sub}>
                <tr>
                  <th className={th}>เวลา</th>
                  <th className={th}>เหตุการณ์</th>
                  <th className={th}>ชนิด</th>
                  <th className={th}>ชื่อ / Address</th>
                  <th className={th}>PC</th>
                  <th className={th}>SN</th>
                  <th className={th}>Line / Station</th>
                </tr>
              </thead>
              <tbody>
                {history.length === 0 ? (
                  <tr><td colSpan={7} className={`px-3 py-8 text-center text-xs ${textSub}`}>{hLoading ? "กำลังโหลด..." : "ไม่มีประวัติในช่วงนี้"}</td></tr>
                ) : (
                  history.map((h) => (
                    <tr key={h.id} className={`border-t ${rowBorder}`}>
                      <td className={`${td} whitespace-nowrap`}>{formatTime(h.at)}</td>
                      <td className={`${td} font-bold`}>{EVENT_LABEL[h.event] || h.event}</td>
                      <td className={td}>{typeLabel(h.type)}</td>
                      <td className={td}>{h.name || `#${h.slot}`} <span className={`font-mono ${textSub}`}>{h.address || ""}</span></td>
                      <td className={td}>{h.agentName || `#${h.agentId}`}</td>
                      <td className={`${td} font-mono`}>
                        {h.event === "sn_changed" ? `${h.oldSn || "-"} → ${h.newSn || "-"}` : h.newSn || h.oldSn || "-"}
                      </td>
                      <td className={td}>
                        {h.event === "moved"
                          ? `${h.oldLine || "-"} / ${h.oldStation || "-"} → ${h.newLine || "-"} / ${h.newStation || "-"}`
                          : `${h.newLine || h.oldLine || "-"} / ${h.newStation || h.oldStation || "-"}`}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {tab === "agents" && (
        <>
          {newKey && (
            <div className="rounded-2xl border p-4 space-y-2 border-amber-500/40 bg-amber-500/10">
              <div className="text-sm font-bold text-amber-600">
                API key ของ "{newKey.agent.name}" — แสดงครั้งเดียว คัดลอกไปใส่ในโปรแกรมที่ PC (ปุ่ม Server...)
              </div>
              <div className={`text-xs ${textMain}`}>Agent ID: <b className="font-mono text-base">{newKey.agent.id}</b></div>
              <div className="flex flex-wrap items-center gap-2">
                <code className={`px-3 py-2 rounded-lg text-xs font-mono break-all ${isDarkMode ? "bg-slate-900 text-slate-100" : "bg-white text-gray-800"}`}>
                  {newKey.apiKey}
                </code>
                <button type="button" className={btnGhost} onClick={() => copy(newKey.apiKey)}>คัดลอก key</button>
                <button type="button" className={btnGhost} onClick={() => setNewKey(null)}>ปิด (บันทึกแล้ว)</button>
              </div>
              <div className={`text-[11px] ${textSub}`}>key นี้ใช้ได้กับคอมเครื่องแรกที่ส่งข้อมูลเท่านั้น (ผูกอัตโนมัติ) — ย้ายคอมให้กด "ปลดผูกเครื่อง"</div>
            </div>
          )}

          <form onSubmit={register} className={`rounded-2xl border p-4 flex flex-wrap items-end gap-3 ${card}`}>
            <div className={`w-full text-sm font-bold ${textMain}`}>ลงทะเบียน PC ใหม่</div>
            <div>
              <span className={label}>ชื่อ PC</span>
              <input className={input} value={regForm.name} onChange={(e) => setRegForm({ ...regForm, name: e.target.value })} placeholder="เช่น PSU Line A" maxLength={100} />
            </div>
            <div className={`text-[11px] ${textSub} pb-2`}>Line / Station เลือกที่โปรแกรมบน PC (หน้า Settings) — IP ของ PC เปลี่ยนได้ ระบบดูจาก Agent ID + API key</div>
            <button type="submit" className={btnPrimary} disabled={busy || !regForm.name.trim()}>ลงทะเบียน + สร้าง API key</button>
          </form>

          <div className={`rounded-2xl border overflow-x-auto ${card}`}>
            <table className="w-full min-w-[1100px]">
              <thead className={sub}>
                <tr>
                  <th className={th}>Agent ID</th>
                  <th className={th}>ชื่อ PC</th>
                  <th className={th}>Line / Station (ตั้งที่ PC)</th>
                  <th className={th}>ผูกกับเครื่อง</th>
                  <th className={th}>IP / โปรแกรม</th>
                  <th className={th}>อุปกรณ์</th>
                  <th className={th}>สถานะ</th>
                  <th className={th}></th>
                </tr>
              </thead>
              <tbody>
                {agents.length === 0 ? (
                  <tr><td colSpan={8} className={`px-3 py-8 text-center text-xs ${textSub}`}>ยังไม่มี PC ที่ลงทะเบียน</td></tr>
                ) : (
                  agents.map((a) => (
                    <tr key={a.id} className={`border-t ${rowBorder}`}>
                      <td className={`${td} font-mono font-bold`}>{a.id}</td>
                      <td className={`${td} font-bold`}>{a.name}</td>
                      <td className={td}>{a.line || a.station ? `${a.line || "-"} / ${a.station || "-"}` : "-"}</td>
                      <td className={td}>{a.bound ? a.machineName || "(ผูกแล้ว)" : <span className={textSub}>ยังไม่ผูก (รอส่งครั้งแรก)</span>}</td>
                      <td className={td}>
                        <span className="font-mono">{a.ip || "-"}</span>
                        <span className={`block text-[11px] ${textSub}`}>{[a.agentType, a.version].filter(Boolean).join(" ") || "-"}</span>
                      </td>
                      <td className={td}>{deviceCount.get(a.id) || 0}</td>
                      <td className={td}>
                        {a.online ? (a.running ? "online (Realtime กำลังอ่าน)" : "online (Realtime หยุด)") : "offline"}
                        <span className={`block text-[11px] ${textSub}`}>{ago(a.lastSeen)}</span>
                      </td>
                      <td className={`${td} whitespace-nowrap space-y-1`}>
                        <div className="space-x-1">
                          {a.running ? (
                            <button type="button" className={btnGhost} disabled={!can(a, "stop") || isPending(a.id, "stop")} onClick={() => sendCommand(a, "stop")}>
                              {isPending(a.id, "stop") ? "กำลังหยุด..." : "■ Stop Realtime"}
                            </button>
                          ) : (
                            <button type="button" className={btnGhost} disabled={!can(a, "start") || isPending(a.id, "start")} onClick={() => sendCommand(a, "start")}>
                              {isPending(a.id, "start") ? "กำลังเริ่ม..." : "▶ Start Realtime"}
                            </button>
                          )}
                          <button type="button" className={btnGhost}
                            disabled={!can(a, "read") || isPending(a.id, "read") || !devices.some((d) => d.agentId === a.id && d.extra?.mode === "manual")}
                            onClick={() => sendCommand(a, "read")}>
                            {isPending(a.id, "read") ? "กำลังอ่าน..." : "อ่าน SN (Manual ทั้งหมด)"}
                          </button>
                          <button type="button" className={btnGhost} disabled={!a.config}
                            title={a.config ? "IP / Interval / Timeout / โหมด / Line-Station" : "โปรแกรมบน PC ยังไม่ส่งค่าตั้งมา — อัปเดตโปรแกรมเป็นรุ่นใหม่"}
                            onClick={() => setEditing(a)}>⚙ ตั้งค่า</button>
                        </div>
                        <div className="space-x-1">
                        <button type="button" className={btnGhost} disabled={busy} onClick={() => rename(a)}>แก้ชื่อ</button>
                        <button type="button" className={btnGhost} disabled={busy} onClick={() => rotateKey(a)}>สร้าง key ใหม่</button>
                        <button type="button" className={btnGhost} disabled={busy || !a.bound} onClick={() => unbind(a)}>ปลดผูกเครื่อง</button>
                        <button type="button" className={btnGhost} disabled={busy} onClick={() => remove(a)}>ลบ</button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {editing && (
        <AgentConfigEditor
          agent={editing}
          callApi={callApi}
          isDarkMode={isDarkMode}
          onClose={() => setEditing(null)}
          onSaved={(text) => {
            setEditing(null);
            setMessage({ type: "ok", text });
            load();
          }}
        />
      )}
    </div>
  );
}
