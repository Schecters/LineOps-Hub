import { useState, useEffect, useMemo } from "react";

// ⚙️ แก้ค่าตั้งของโปรแกรมบน PC (PowerSupplySnMonitor) จากหน้าเว็บ — ใช้ใน SerialNumberControl
//  - ค่าเริ่มต้น = ค่าที่ PC รายงานล่าสุด (agent.config, rev = agent.configRev)
//  - บันทึก: PUT /api/equipment/agents/:id/config { baseRev, config } → มีคนแก้ก่อน (ที่ PC / คนอื่น) = 409 ให้โหลดใหม่
//  - PC ได้ค่าใหม่ภายในไม่กี่วินาที (ปิดอยู่ = ตอนเปิดโปรแกรมครั้งถัดไป) · Realtime ที่กำลังรัน = PC เริ่มใหม่ด้วยค่าใหม่เอง
//  - โหมด Manual = กดอ่านทีละครั้ง: เชื่อมต่อ → อ่าน SN → ตัดการเชื่อมต่อ
const MAX_DEVICES = 20;
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const COMMANDS = ["Auto", "*IDN?", "SYST:SERN?", "SYSTem:SERial?", "*SN?", "SN?", "SYST:INF?"];

const blankDevice = (slot) => ({ slot, enabled: false, name: `PSU ${slot}`, ip: "", mode: "realtime", expectedSn: "" });
const fromAgent = (c) => {
  const devices = Array.from({ length: MAX_DEVICES }, (_, i) => {
    const d = (c?.devices || []).find((x) => Number(x.slot) === i + 1);
    return d ? { ...blankDevice(i + 1), ...d, slot: i + 1 } : blankDevice(i + 1);
  });
  return {
    deviceCount: c?.deviceCount || 4,
    port: c?.port || 5025,
    intervalMs: c?.intervalMs || 1000,
    timeoutMs: c?.timeoutMs || 2000,
    command: c?.command || "Auto",
    terminator: c?.terminator || "Auto",
    line: c?.line || "",
    station: c?.station || "",
    devices,
  };
};

export default function AgentConfigEditor({ agent, callApi, isDarkMode, onClose, onSaved }) {
  const [form, setForm] = useState(() => fromAgent(agent.config));
  const [lineInfo, setLineInfo] = useState([]);
  const [lineError, setLineError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    callApi("/mes/lineinfo")
      .then((r) => alive && setLineInfo(r.data || []))
      .catch((err) => alive && setLineError(`โหลด Line / Station จาก MES ไม่ได้: ${err.message}`));
    return () => {
      alive = false;
    };
  }, [callApi]);

  const lines = useMemo(() => {
    const s = new Set(lineInfo.map((x) => x.line).filter(Boolean));
    if (form.line) s.add(form.line);
    return [...s].sort();
  }, [lineInfo, form.line]);
  const stations = useMemo(() => {
    const s = new Set(lineInfo.filter((x) => x.line === form.line).map((x) => x.station).filter(Boolean));
    if (form.station) s.add(form.station);
    return [...s].sort();
  }, [lineInfo, form.line, form.station]);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setDev = (i, patch) => setForm((f) => ({ ...f, devices: f.devices.map((d, j) => (j === i ? { ...d, ...patch } : d)) }));
  const shown = form.devices.slice(0, form.deviceCount);
  const badIp = (d) => d.enabled && !IPV4.test(d.ip.trim());

  const save = async () => {
    const bad = shown.find(badIp);
    if (bad) return setError(`เครื่อง #${bad.slot}: IP ไม่ถูกต้อง`);
    setSaving(true);
    setError("");
    try {
      const config = { ...form, devices: form.devices.map((d) => ({ ...d, ip: d.ip.trim(), name: d.name.trim(), expectedSn: d.expectedSn.trim() })) };
      await callApi(`/equipment/agents/${agent.id}/config`, { method: "PUT", body: JSON.stringify({ baseRev: agent.configRev, config }) });
      onSaved(`บันทึกค่าตั้งของ ${agent.name} แล้ว — PC จะใช้ค่าใหม่ภายในไม่กี่วินาที${agent.online ? "" : " (ตอนนี้ offline: ใช้เมื่อเปิดโปรแกรม)"}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  // ---------- styles ----------
  const panel = isDarkMode ? "bg-[#1E293B] border-slate-700 text-slate-100" : "bg-white border-gray-200 text-gray-800";
  const textSub = isDarkMode ? "text-slate-400" : "text-gray-500";
  const input = `px-2 py-1.5 rounded-lg border text-xs outline-none focus:border-blue-500 ${
    isDarkMode ? "bg-slate-900 border-slate-700 text-slate-100" : "bg-white border-gray-300 text-gray-800"
  }`;
  const label = "text-[11px] font-bold text-gray-400 block mb-1";
  const th = `px-2 py-1.5 text-left text-[11px] font-bold ${textSub}`;

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-start justify-center overflow-y-auto p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`w-full max-w-5xl rounded-2xl border shadow-xl my-8 ${panel}`}>
        <div className="px-5 py-3 border-b border-inherit flex items-center justify-between gap-3">
          <div>
            <div className="text-base font-bold">ตั้งค่า PC: {agent.name} <span className={`text-xs font-normal ${textSub}`}>(Agent ID {agent.id}, rev {agent.configRev})</span></div>
            <div className={`text-[11px] ${textSub}`}>
              Realtime = อ่านวนตลอดตอน Start · Manual = กดอ่านทีละครั้ง (เชื่อมต่อ → อ่าน SN → ตัดการเชื่อมต่อ)
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-lg opacity-60 hover:opacity-100">✕</button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex flex-wrap gap-3 items-end">
            <div>
              <span className={label}>จำนวนเครื่อง</span>
              <input type="number" min={1} max={MAX_DEVICES} className={`${input} w-20`} value={form.deviceCount}
                onChange={(e) => set({ deviceCount: Math.min(MAX_DEVICES, Math.max(1, Number(e.target.value) || 1)) })} />
            </div>
            <div>
              <span className={label}>Port (SCPI)</span>
              <input type="number" min={1} max={65535} className={`${input} w-24`} value={form.port} onChange={(e) => set({ port: Number(e.target.value) || 5025 })} />
            </div>
            <div>
              <span className={label}>Interval (ms)</span>
              <input type="number" min={200} max={60000} step={100} className={`${input} w-24`} value={form.intervalMs} onChange={(e) => set({ intervalMs: Number(e.target.value) || 1000 })} />
            </div>
            <div>
              <span className={label}>Timeout (ms)</span>
              <input type="number" min={200} max={30000} step={100} className={`${input} w-24`} value={form.timeoutMs} onChange={(e) => set({ timeoutMs: Number(e.target.value) || 2000 })} />
            </div>
            <div>
              <span className={label}>Command</span>
              <input list="eq-cmds" className={`${input} w-36`} value={form.command} onChange={(e) => set({ command: e.target.value })} />
              <datalist id="eq-cmds">{COMMANDS.map((c) => <option key={c} value={c} />)}</datalist>
            </div>
            <div>
              <span className={label}>Terminator</span>
              <select className={input} value={form.terminator} onChange={(e) => set({ terminator: e.target.value })}>
                <option value="Auto">Auto</option>
                <option value="LF">\n (LF)</option>
                <option value="CRLF">\r\n (CRLF)</option>
              </select>
            </div>
            <div>
              <span className={label}>Line</span>
              <select className={`${input} w-40`} value={form.line} onChange={(e) => set({ line: e.target.value, station: "" })}>
                <option value="">(ไม่ระบุ)</option>
                {lines.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
            <div>
              <span className={label}>Station</span>
              <select className={`${input} w-48`} value={form.station} onChange={(e) => set({ station: e.target.value })}>
                <option value="">(ไม่ระบุ)</option>
                {stations.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
          </div>
          {lineError && <div className="text-[11px] text-amber-500">{lineError}</div>}

          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px]">
              <thead>
                <tr>
                  <th className={th}>#</th>
                  <th className={th}>ใช้</th>
                  <th className={th}>ชื่อเครื่อง</th>
                  <th className={th}>IP Power Supply</th>
                  <th className={th}>โหมด</th>
                  <th className={th}>Expected SN</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((d, i) => (
                  <tr key={d.slot}>
                    <td className={`px-2 py-1 text-xs ${textSub}`}>{d.slot}</td>
                    <td className="px-2 py-1"><input type="checkbox" checked={d.enabled} onChange={(e) => setDev(i, { enabled: e.target.checked })} /></td>
                    <td className="px-2 py-1"><input className={`${input} w-full`} value={d.name} maxLength={100} onChange={(e) => setDev(i, { name: e.target.value })} /></td>
                    <td className="px-2 py-1">
                      <input className={`${input} w-36 font-mono ${badIp(d) ? "border-rose-500" : ""}`} value={d.ip} placeholder="192.168.1.10" onChange={(e) => setDev(i, { ip: e.target.value })} />
                    </td>
                    <td className="px-2 py-1">
                      <select className={input} value={d.mode} onChange={(e) => setDev(i, { mode: e.target.value })}>
                        <option value="realtime">Realtime</option>
                        <option value="manual">Manual (กดอ่าน)</option>
                      </select>
                    </td>
                    <td className="px-2 py-1"><input className={`${input} w-full font-mono`} value={d.expectedSn} maxLength={200} onChange={(e) => setDev(i, { expectedSn: e.target.value })} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {error && <div className="p-2 rounded-lg border text-xs font-semibold bg-rose-500/10 border-rose-500/30 text-rose-500">{error}</div>}
          <div className="flex justify-end gap-2">
            <button type="button" className={`px-4 py-2 rounded-xl text-xs font-bold border ${isDarkMode ? "border-slate-600" : "border-gray-300"}`} onClick={onClose}>ยกเลิก</button>
            <button type="button" className="px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40" disabled={saving} onClick={save}>
              {saving ? "กำลังบันทึก..." : "บันทึก + ส่งให้ PC"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
