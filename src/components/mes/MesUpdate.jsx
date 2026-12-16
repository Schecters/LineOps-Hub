import { useState, useEffect, useCallback, useRef, useMemo } from "react";
import { socket, deviceId } from "../../socket";
import MesLogin from "../../pages/MesLogin";
import { openSerialScanner, pickSerialPort, serialPortLabel } from "./serialScanner";
import { changedStationIds } from "../../shared/mesTerminalConfig";
import {
  API_URL, MES_AUTH_KEY, MES_LOCKED_KEY, MES_TERMINAL_KEY, MES_STATIONS_KEY, MES_MODBUS_KEY, MES_QUAL_KEY, MES_WO_KEY,
  qualKey, MES_SEND_KEY, loadSendOptions, wait,
  POLL_INTERVAL_MS, PASS_POPUP_MS, loadJson, saveJson, loadMesAuth, loadDashboardStaff, formatTime,
  isInputMode,
} from "./update/storage";
import {
  scannerMode, isSerialMode, scannerReady, scannerAddrOf, bridgeRead, bridgeDisconnect, SOURCE_LABEL, EMPTY_MODBUS_FORM,
} from "./update/scanner";
import { mesStyles, resultBadge, statusPill } from "./update/styles";
import useAutoReload from "./update/useAutoReload";
import { useMoveToMesPort } from "./update/migratePort";
import useAnnouncements from "./update/useAnnouncements";
import useConfigSync from "./update/useConfigSync";
import AnnouncementPopup from "./update/AnnouncementPopup";
import useWoProgress from "./update/useWoProgress";
import WoPanel from "./update/WoPanel";
import DefectPopup from "./update/DefectPopup";
import SettingsPanel from "./update/SettingsPanel";

// 🏭 MES Update (เปิดที่ https://<server>:5174/MES — เปิดที่ 5173 จะย้ายมาเอง update/migratePort.js)
//  - operator login ด้วยรหัสพนักงาน → เลือก WO ครั้งเดียว (ใช้กับทุก station) → Lock station ที่จะใช้
//  - แสดง Progress ของ WO (Output / Target) จาก WMS ผ่าน /api/mes/wo-progress (โหลดใหม่ทุก 30 วินาที)
//  - เครื่องนี้ตั้งการเชื่อมต่อ "ครั้งเดียว" (ต่อเครื่อง): กล้อง Keyence (TCP / Modbus ผ่าน MES Bridge) หรือ Scanner COM port (Web Serial)
//  - สแกน QR 1 ครั้ง → ส่ง routing-update ไปทุก station ที่ Lock ตามลำดับ บนลงล่าง (station 1 → 2 → ...)
//  - สแกนด้วย scanner ที่ต่อเครื่อง (พิมพ์ลงช่อง + Enter) ได้ด้วย
//  - การตั้งค่า (ชื่อเครื่อง / Modbus / station) ทำได้เฉพาะ ME และ admin — เก็บในเบราว์เซอร์ของเครื่องนี้ (ไม่ใช้ DB)
//  - ประวัติการส่ง server เขียนเป็นไฟล์ CSV ที่ D:\MES logs

export default function MesUpdate({ isDarkMode = false }) {
  const [mesAuth, setMesAuth] = useState(loadMesAuth);
  const [message, setMessage] = useState(null); // { type: 'ok'|'error', text }

  const [terminal, setTerminal] = useState(() => loadJson(MES_TERMINAL_KEY, ""));
  const [terminalInput, setTerminalInput] = useState(terminal);
  const [modbusCfg, setModbusCfg] = useState(() => loadJson(MES_MODBUS_KEY, null)); // null = ไม่ใช้ Modbus

  const [stations, setStationsState] = useState(() => loadJson(MES_STATIONS_KEY, []));
  const [lineInfo, setLineInfo] = useState([]);
  const [moByLine, setMoByLine] = useState({});
  const [logs, setLogs] = useState([]);
  // ยอดส่งสำเร็จของเครื่องนี้ในกะปัจจุบัน { shift, start, end, total: { ok, ng }, stations: [{ line, station, ok, ng }] }
  const [shiftSummary, setShiftSummary] = useState(null);
  // WO เดียวใช้กับทุก station { line, mo, model } — ครั้งแรกใช้ WO ที่เคยเลือกไว้ใน station (รุ่นก่อนเลือกแยกต่อ station)
  const [savedWo, setWoState] = useState(() => {
    const saved = loadJson(MES_WO_KEY, null);
    if (saved?.mo) return saved;
    const old = loadJson(MES_STATIONS_KEY, []).find((s) => s.mo);
    return old ? { line: old.line, mo: String(old.mo), model: old.model_name || "" } : null;
  });
  const [woLineSel, setWoLine] = useState(() => savedWo?.line || "");
  // Line ของ station ทั้งหมดในเครื่องนี้
  const stationLines = useMemo(() => [...new Set(stations.map((s) => s.line).filter(Boolean))], [stations]);
  // Line ที่ใช้เลือก WO: Line ที่เลือกไว้ต้องยังมี station อยู่ ไม่งั้นใช้ Line แรก (เปลี่ยน station ไป Line ใหม่ = ตาม Line ใหม่)
  const woLine = stationLines.includes(woLineSel) ? woLineSel : stationLines[0] || "";
  // WO ที่จำไว้ใช้ได้เฉพาะเมื่อเป็นของ Line ที่เลือกอยู่ (WO ของ Line เดิมไม่ค้างมาส่งกับ Line ใหม่)
  const wo = savedWo?.mo && (!savedWo.line || !woLine || savedWo.line === woLine) ? savedWo : null;
  const [locked, setLocked] = useState(() => new Set(loadJson(MES_LOCKED_KEY, [])));
  const [runtime, setRuntime] = useState({}); // stationId -> { sn, result, status, text }
  // popup งานเสีย { stationId, station, label, sn, source, codes, loading, error, defectId }
  // ระหว่างเปิด ผลสแกนจากเครื่องสแกนเข้า popup แทนการส่งปกติ
  const [defectPopup, setDefectPopup] = useState(null);

  // QR ล่าสุด (จาก Modbus หรือ Scanner)
  const [scan, setScan] = useState(null); // { sn, source, at }
  const [modbusStatus, setModbusStatus] = useState(null); // { ok, text }
  const [manualInput, setManualInput] = useState("");
  const [sending, setSending] = useState(false);

  // ตั้งค่า (ME/admin)
  const [staff, setStaff] = useState(loadDashboardStaff);
  const [showSettings, setShowSettings] = useState(false);
  const [staffLogin, setStaffLogin] = useState({ employeeId: "", password: "" });
  const [stationForm, setStationForm] = useState(null);
  const [modbusForm, setModbusForm] = useState(EMPTY_MODBUS_FORM);
  const [testResult, setTestResult] = useState(null);
  const [saving, setSaving] = useState(false);
  const [qualStations, setQualStations] = useState(() => loadJson(MES_QUAL_KEY, []));
  const [sendOptions, setSendOptions] = useState(() => loadSendOptions(loadJson(MES_SEND_KEY, null)));
  const [delayInput, setDelayInput] = useState(() => String(sendOptions.delay_sec));
  const [qualForm, setQualForm] = useState({ line: "", station: "" });
  const [qualExams, setQualExams] = useState({}); // "line|station" -> [{ file_name, min_score, is_required }] | { error }

  const stationsRef = useRef([]);
  const lockedRef = useRef(locked);
  const defectPopupRef = useRef(null);
  const mesAuthRef = useRef(mesAuth);
  const sendingRef = useRef(false);
  const [passPopup, setPassPopup] = useState(false);
  const passPopupTimerRef = useRef(null);
  useEffect(() => () => clearTimeout(passPopupTimerRef.current), []);
  const lastSeenRef = useRef(""); // SN ล่าสุดที่อ่านจาก Modbus ("" = register ว่าง / ถูกล้าง)
  const tcpAfterRef = useRef(null); // seq ล่าสุดที่รับจาก TCP data port แล้ว (null = เพิ่งเริ่ม)
  const tcpRunRef = useRef(null); // runId ของ Bridge ที่ seq ข้างบนอ้างถึง (Bridge เริ่มใหม่ = runId ใหม่ seq นับใหม่)
  const manualRef = useRef(null);
  const terminalRef = useRef(terminal);
  const modbusCfgRef = useRef(modbusCfg);
  const sendOptionsRef = useRef(sendOptions);
  const woRef = useRef(wo);

  // ให้ loop อ่านสแกน / callback เห็นค่าล่าสุด (effect นี้ประกาศก่อน effect อื่น จึงรันก่อน)
  useEffect(() => {
    stationsRef.current = stations;
    lockedRef.current = locked;
    defectPopupRef.current = defectPopup;
    mesAuthRef.current = mesAuth;
    terminalRef.current = terminal;
    modbusCfgRef.current = modbusCfg;
    sendOptionsRef.current = sendOptions;
    woRef.current = wo;
  }, [stations, locked, defectPopup, mesAuth, terminal, modbusCfg, sendOptions, wo]);

  const operatorHeaders = useCallback(
    () => ({ "Content-Type": "application/json", Authorization: `Bearer ${mesAuthRef.current?.token || ""}` }),
    []
  );
  const staffHeaders = useCallback(
    () => ({ "Content-Type": "application/json", Authorization: `Bearer ${staff?.token || ""}`, "x-device-id": deviceId }),
    [staff]
  );
  // ข้อมูลอ่านอย่างเดียว ใช้ token operator ก่อน ถ้าไม่มีใช้ token ME/admin
  const readHeaders = useCallback(
    () => (mesAuthRef.current ? operatorHeaders() : staffHeaders()),
    [operatorHeaders, staffHeaders]
  );
  const canRead = Boolean(mesAuth || staff);

  const logoutOperator = useCallback((text) => {
    saveJson(MES_AUTH_KEY, null);
    setMesAuth(null);
    setLocked(new Set());
    saveJson(MES_LOCKED_KEY, []);
    setDefectPopup(null);
    if (text) setMessage({ type: "error", text });
  }, []);

  const handleOperator401 = useCallback(
    async (res) => {
      if (res.status !== 401) return false;
      let text = "หมดเวลาการใช้งาน กรุณาเข้าสู่ระบบใหม่";
      try {
        text = (await res.json())?.message || text;
      } catch {
        // ใช้ข้อความ default
      }
      logoutOperator(text);
      return true;
    },
    [logoutOperator]
  );

  // Progress ของ WO จาก WMS (โหลดทันทีที่เลือก WO แล้วโหลดใหม่ทุก 30 วินาที)
  const woMo = wo?.mo || "";
  const { woProgress, setWoProgress, fetchWoProgress } = useWoProgress({ canRead, woMo, readHeaders, handleOperator401, mesAuthRef, woRef });

  // ---------- station ในเครื่อง ----------
  const setStations = useCallback((updater) => {
    setStationsState((prev) => {
      const next = typeof updater === "function" ? updater(prev) : updater;
      saveJson(MES_STATIONS_KEY, next);
      return next;
    });
  }, []);

  // ---------- ซิงก์ค่าตั้งกับ server (หน้า Home แท็บ "MES Terminals" ดู / แก้ได้) — update/useConfigSync.js ----------
  // ประกาศจากหน้า Home (รายการมาจากการซิงก์ด้านล่าง) — popup จนกว่าจะกดรับทราบ / ปิดเองตามเวลา
  const { setAnnouncements, currentAnnouncement, announcementQueue, left: announcementLeft, ackAnnouncement } = useAnnouncements();

  // ค่าตั้งจากหน้า Home → ใช้ทันที / station ที่ค่าเปลี่ยนหรือถูกลบที่ Lock อยู่ → Unlock
  //  (เปลี่ยนเครื่องสแกน / เปลี่ยน WO = ทุก station — WO ใช้ร่วมกันทุก station และเปลี่ยนได้เมื่อไม่มี station Lock เท่านั้น)
  const applyRemoteConfig = useCallback(
    (next, prev, by) => {
      const scannerChanged = JSON.stringify(prev.scanner) !== JSON.stringify(next.scanner);
      const woChanged = JSON.stringify(prev.wo) !== JSON.stringify(next.wo);
      const affected = new Set(scannerChanged || woChanged ? prev.stations.map((s) => s.id) : changedStationIds(prev, next));
      if (woChanged) {
        saveJson(MES_WO_KEY, next.wo);
        setWoState(next.wo);
        if (next.wo?.line) setWoLine(next.wo.line);
        setWoProgress(null);
      }
      const unlocked = stationsRef.current.filter((s) => lockedRef.current.has(s.id) && affected.has(s.id));
      if (unlocked.length) {
        setLocked((p) => {
          const n = new Set([...p].filter((id) => !affected.has(id)));
          saveJson(MES_LOCKED_KEY, [...n]);
          return n;
        });
        if (defectPopupRef.current && affected.has(defectPopupRef.current.stationId)) setDefectPopup(null);
      }
      saveJson(MES_TERMINAL_KEY, next.terminal);
      setTerminal(next.terminal);
      setTerminalInput(next.terminal);
      if (next.terminal !== prev.terminal) setLogs([]);
      saveJson(MES_MODBUS_KEY, next.scanner);
      setModbusCfg(next.scanner);
      if (scannerChanged) {
        lastSeenRef.current = "";
        setModbusForm(next.scanner ? { ...EMPTY_MODBUS_FORM, ...next.scanner } : EMPTY_MODBUS_FORM);
        setTestResult(null);
      }
      setStations(next.stations);
      saveJson(MES_QUAL_KEY, next.qualStations);
      setQualStations(next.qualStations);
      saveJson(MES_SEND_KEY, next.sendOptions);
      setSendOptions(next.sendOptions);
      setDelayInput(String(next.sendOptions.delay_sec));
      setStationForm(null);
      const who = by?.name || by?.employee_id;
      setMessage({
        type: unlocked.length ? "error" : "ok",
        text: `ค่าตั้งของเครื่องนี้ถูกแก้จากหน้า Home${who ? ` โดย ${who}` : ""}${
          woChanged ? ` — WO เปลี่ยนเป็น ${next.wo ? `${next.wo.mo}${next.wo.model ? ` (${next.wo.model})` : ""}` : "(ยังไม่เลือก)"}` : ""}${
          unlocked.length ? ` — Unlock ${unlocked.map((s) => s.label || s.station).join(", ")} แล้ว กด Lock ใหม่` : ""
        }`,
      });
    },
    [setStations, setWoProgress]
  );

  useConfigSync({
    terminal, modbusCfg, stations, qualStations, sendOptions, savedWo,
    showSettings, mesAuth, wo, locked, modbusStatus,
    staff, readHeaders, mesAuthRef, onRemoteConfig: applyRemoteConfig, setAnnouncements,
  });

  // ---------- เว็บรุ่นใหม่ (server กด Restart หน้าเว็บ = build ใหม่) → รีเฟรชเอง (update/useAutoReload.js) ----------
  useAutoReload(sendingRef, showSettings || Boolean(defectPopup));
  // TEMP: เปิดที่ 5173 → ย้ายไป 5174 พร้อมค่าตั้งของเครื่อง (update/migratePort.js)
  useMoveToMesPort(sendingRef, showSettings || Boolean(defectPopup), modbusCfg);

  // ---------- โหลดข้อมูล ----------
  const fetchLogs = useCallback(async () => {
    if ((!mesAuthRef.current && !staff) || !terminal) return;
    const q = `terminal=${encodeURIComponent(terminal)}`;
    try {
      const [logRes, sumRes] = await Promise.all([
        fetch(`${API_URL}/mes/logs?limit=30&${q}`, { headers: readHeaders() }),
        fetch(`${API_URL}/mes/shift-summary?${q}`, { headers: readHeaders() }),
      ]);
      const [data, sum] = await Promise.all([logRes.json(), sumRes.json()]);
      if (data.success) setLogs(data.data);
      if (sum.success) setShiftSummary(sum.data);
    } catch (err) {
      console.error("Fetch MES logs error:", err);
    }
  }, [readHeaders, staff, terminal]);

  const fetchLineInfo = useCallback(async () => {
    try {
      const res = await fetch(`${API_URL}/mes/lineinfo`, { headers: readHeaders() });
      const data = await res.json();
      if (data.success) setLineInfo(data.data);
      else setMessage({ type: "error", text: data.message });
    } catch (err) {
      setMessage({ type: "error", text: `ดึง Line / Station จาก MES ไม่ได้: ${err.message}` });
    }
  }, [readHeaders]);

  const fetchMoList = useCallback(
    async (line) => {
      if (!line) return;
      try {
        const res = await fetch(`${API_URL}/mes/molist?line=${encodeURIComponent(line)}`, { headers: readHeaders() });
        const data = await res.json();
        if (data.success) setMoByLine((prev) => ({ ...prev, [line]: data.data }));
        else setMessage({ type: "error", text: data.message });
      } catch (err) {
        setMessage({ type: "error", text: `ดึง WO จาก MES ไม่ได้: ${err.message}` });
      }
    },
    [readHeaders]
  );

  useEffect(() => {
    if (!canRead) return;
    fetchLogs();
  }, [canRead, fetchLogs]);

  // ขึ้นกะใหม่ (07:40 / 19:40) -> ยอด OK / NG เริ่มนับใหม่
  useEffect(() => {
    if (!canRead || !shiftSummary?.end) return;
    const ms = new Date(shiftSummary.end).getTime() - Date.now() + 2000;
    const timer = setTimeout(fetchLogs, Math.max(1000, Math.min(ms, 2 ** 31 - 1)));
    return () => clearTimeout(timer);
  }, [canRead, shiftSummary?.end, fetchLogs]);

  const shiftCount = (st) =>
    shiftSummary?.stations?.find((s) => s.line === st.line && s.station === st.station) || { ok: 0, ng: 0 };

  // โหลด WO ของทุก Line ที่มี station
  useEffect(() => {
    if (!canRead) return;
    stationLines.forEach((line) => {
      if (!moByLine[line]) fetchMoList(line);
    });
  }, [canRead, stationLines, moByLine, fetchMoList]);

  // ---------- WO (เลือกครั้งเดียว ใช้ทุก station) + Progress จาก WMS ----------
  const setWo = (next) => {
    saveJson(MES_WO_KEY, next);
    setWoState(next);
    setWoProgress(null);
  };

  useEffect(() => {
    // server แจ้งทุกเครื่อง -> โหลด log ใหม่เฉพาะเครื่องที่เป็นคนส่ง (log ของเครื่องอื่นไม่ได้แสดงที่นี่อยู่แล้ว)
    const onUpdated = (evt) => {
      if (evt?.terminal && evt.terminal !== terminalRef.current) return;
      fetchLogs();
    };
    socket.on("mes_updated", onUpdated);
    return () => socket.off("mes_updated", onUpdated);
  }, [fetchLogs]);

  // token operator หมดอายุตอนเปลี่ยนกะ (07:40 / 19:40) -> กลับหน้า login อัตโนมัติ
  useEffect(() => {
    if (!mesAuth) return;
    const ms = new Date(mesAuth.expires_at).getTime() - Date.now();
    const timer = setTimeout(
      () => logoutOperator("หมดเวลากะแล้ว (07:40 / 19:40) กรุณาเข้าสู่ระบบใหม่"),
      Math.max(0, Math.min(ms, 2 ** 31 - 1))
    );
    return () => clearTimeout(timer);
  }, [mesAuth, logoutOperator]);

  // ---------- ส่ง QR 1 ตัว ไปทุก station ที่ Lock ตามลำดับบนลงล่าง ----------
  const setStationRuntime = (id, patch) => setRuntime((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));

  // defect = { stationId, defectId, code, description } -> งานเสีย: ส่ง station ที่ Lock ก่อนหน้าให้ผ่านก่อน
  //   แล้วส่ง FAIL + อาการที่ station นั้น และหยุด (station ก่อนหน้าไม่ผ่าน ก็ส่งต่อจนถึง FAIL เสมอ)
  const processScan = useCallback(
    async (rawSn, source, defect = null) => {
      // SN ตามที่สแกนได้ทั้งหมด (บาง model มีช่องว่าง เช่น "... Y" ห้ามตัด) ตัดแค่ Enter และ "}"
      const sn = String(rawSn || "").replace(/[}\r\n]/g, "").trim();
      if (!sn || sendingRef.current) return false;
      let targets = stationsRef.current.filter((s) => lockedRef.current.has(s.id));
      if (defect) {
        const idx = targets.findIndex((s) => s.id === defect.stationId);
        if (idx < 0) {
          setMessage({ type: "error", text: "station ที่จะส่งงานเสียยังไม่ได้ Lock" });
          return false;
        }
        targets = targets.slice(0, idx + 1);
      }
      if (targets.length === 0) {
        setMessage({ type: "error", text: "ยังไม่ได้ Lock station ใด — กด Lock station ที่จะส่งก่อน" });
        return false;
      }
      const currentWo = woRef.current;
      if (!currentWo?.mo) {
        setMessage({ type: "error", text: "ยังไม่ได้เลือก WO — เลือก WO ด้านบนก่อน" });
        return false;
      }
      sendingRef.current = true;
      setSending(true);
      setScan({ sn, source, at: new Date().toISOString() });
      setRuntime((prev) => {
        const next = { ...prev };
        targets.forEach((st) => {
          next[st.id] = { sn, status: "waiting", text: "รอส่ง" };
        });
        return next;
      });

      let allOk = true;
      let sentPass = false; // มี station ที่ส่ง PASS / INPUT สำเร็จจริง (ไม่นับที่ข้ามเพราะซ้ำ)
      const { delay_sec: delaySec, continue_on_error: sendOptContinue } = sendOptionsRef.current;
      // งานเสีย: station ก่อนหน้าไม่ผ่าน ก็ส่งต่อจนถึง station ที่เสียเสมอ (ไม่ขึ้นกับตั้งค่า)
      const continueOnError = defect ? true : sendOptContinue;
      let defectSent = false; // งานเสีย: ส่ง FAIL ที่ station ที่เสียสำเร็จ
      let calledMes = false; // station ก่อนหน้าเรียก MES จริง (ไม่ใช่ข้ามเพราะซ้ำ) -> ต้องรอ delay ก่อนส่ง station ถัดไป
      try {
        for (let i = 0; i < targets.length; i++) {
          const st = targets[i];
          if (calledMes && delaySec > 0) {
            setStationRuntime(st.id, { sn, status: "waiting", text: `รอ ${delaySec} วินาที ก่อนส่ง` });
            await wait(delaySec * 1000);
            if (!mesAuthRef.current) return false; // ออกจากระบบระหว่างรอ
          }
          const isDefect = Boolean(defect) && st.id === defect.stationId;
          // งานเสีย: station แบบ input ส่ง FAIL ที่ routing-input / station แบบ routing ส่ง routing-check -> routing-update FAIL
          const inputMode = isInputMode(st) && !isDefect;
          const result = isDefect ? "FAIL" : inputMode ? "INPUT" : "PASS";
          setStationRuntime(st.id, {
            sn,
            result,
            status: "sending",
            text: isDefect ? `กำลังส่งงานเสีย ${defect.code}...` : `กำลังส่ง ${result}...`,
          });
          let out;
          try {
            const upd = await fetch(`${API_URL}/mes/update-route`, {
              method: "POST",
              headers: operatorHeaders(),
              body: JSON.stringify({
                terminal: terminalRef.current,
                sn,
                result,
                mode: inputMode ? "input" : "routing",
                fail_via_input: isDefect && isInputMode(st) ? true : undefined,
                barcode_prefix: isInputMode(st) ? st.barcode_prefix || "" : undefined,
                barcode_length: isInputMode(st) ? Number(st.barcode_length) || 0 : undefined,
                line: st.line,
                station: st.station,
                group: st.group_name,
                mo: currentWo.mo, // WO เดียวกันทุก station
                defect_id: isDefect ? defect.defectId : undefined,
              }),
            });
            if (await handleOperator401(upd)) return false;
            out = await upd.json();
          } catch (err) {
            // ต่อ server ไม่ได้ / ตอบกลับผิดรูปแบบ -> นับเป็นไม่สำเร็จของ station นี้
            out = { success: false, message: `ส่งไป MES ไม่สำเร็จ: ${err.message}` };
          }
          setStationRuntime(st.id, {
            sn,
            result,
            status: out.success ? (out.skipped ? "skipped" : "ok") : "error",
            text: out.success
              ? out.message || "Update สำเร็จ"
              : `${out.message || "Update ไม่สำเร็จ"}${out.mes_response ? ` — ${out.mes_response}` : ""}`,
          });

          calledMes = !(out.success && out.skipped);
          const rest = targets.slice(i + 1);
          if (!out.success) {
            allOk = false;
            // ตั้งค่า "ส่งต่อแม้ไม่สำเร็จ" -> ส่ง station ถัดไปต่อ / ไม่ตั้ง -> หยุด
            if (continueOnError) continue;
            rest.forEach((r) =>
              setStationRuntime(r.id, {
                sn,
                status: "stopped",
                text: "ไม่ได้ส่ง (station ก่อนหน้าไม่สำเร็จ)",
              })
            );
            break;
          }
          if (result !== "FAIL" && !out.skipped) sentPass = true;
          if (result === "FAIL") {
            defectSent = true;
            // ชิ้นงาน FAIL ที่ station นี้ -> ไม่ส่ง station ถัดไป
            sentPass = false;
            rest.forEach((r) => setStationRuntime(r.id, { sn, status: "stopped", text: "ไม่ได้ส่ง (ชิ้นงาน FAIL ก่อนหน้า)" }));
            break;
          }
        }
      } catch (err) {
        allOk = false;
        setMessage({ type: "error", text: `ส่งไป MES ไม่สำเร็จ: ${err.message}` });
      } finally {
        sendingRef.current = false;
        setSending(false);
      }
      if (allOk && sentPass) {
        // ส่ง MES ผ่านครบทุก station -> popup PASS 0.3 วินาที
        clearTimeout(passPopupTimerRef.current);
        setPassPopup(true);
        passPopupTimerRef.current = setTimeout(() => setPassPopup(false), PASS_POPUP_MS);
      }
      return defect ? defectSent : allOk;
    },
    [operatorHeaders, handleOperator401]
  );

  // ผลสแกน: popup งานเสียเปิดอยู่ -> ใส่ SN ใน popup (ยังไม่ส่ง) / ปกติ -> ส่งทุก station ที่ Lock
  const routeScan = useCallback(
    async (rawSn, source) => {
      if (defectPopupRef.current) {
        const sn = String(rawSn || "").replace(/[}\r\n]/g, "").trim();
        if (sn) setDefectPopup((prev) => (prev ? { ...prev, sn, source, error: null } : prev));
        return true;
      }
      return processScan(rawSn, source);
    },
    [processScan]
  );

  // อ่านเครื่องสแกน (ครั้งเดียวต่อรอบ ไม่ใช่ต่อ station)
  const modbusReady = scannerReady(modbusCfg);
  const hasLocked = locked.size > 0;

  // Scanner COM port: เบราว์เซอร์เปิด port ค้างไว้ระหว่าง Lock / SN เข้าคิว ส่งทีละชิ้นตามลำดับ (ไม่ทิ้งชิ้นที่สแกนระหว่างส่ง)
  const serialActive = Boolean(mesAuth) && modbusReady && hasLocked && isSerialMode(modbusCfg);
  useEffect(() => {
    if (!serialActive) return;
    let cancelled = false;
    let queue = Promise.resolve();
    const close = openSerialScanner(modbusCfgRef.current, {
      onSn: (sn) => {
        queue = queue
          .then(async () => {
            // กำลังส่งชิ้นอื่นอยู่ (เช่น ยิงลงช่องพิมพ์) -> รอให้เสร็จก่อน ไม่ทิ้ง SN นี้
            while (!cancelled && sendingRef.current) await new Promise((r) => setTimeout(r, 100));
            if (!cancelled) await routeScan(sn, "COM");
          })
          .catch(() => {});
      },
      onStatus: (s) => {
        if (!cancelled) setModbusStatus(s);
      },
    });
    return () => {
      cancelled = true;
      close(); // Unlock / ออกจากระบบ / เปลี่ยนการตั้งค่า / ปิดหน้า -> ปิด port ให้โปรแกรมอื่นใช้ได้
    };
  }, [serialActive, modbusCfg, routeScan]);

  // อนุญาต COM port ในเว็บนี้ (popup ของเบราว์เซอร์) — loop ด้านบนลองเปิดใหม่ทุก 3 วิ จะเจอ port เอง ไม่เปลี่ยนค่าตั้ง
  const grantSerialPort = useCallback(async () => {
    try {
      const picked = await pickSerialPort();
      const cfg = modbusCfgRef.current;
      if ((picked.usb_vendor_id ?? null) !== (cfg?.usb_vendor_id ?? null) || (picked.usb_product_id ?? null) !== (cfg?.usb_product_id ?? null)) {
        setMessage({ type: "error", text: `เลือก ${picked.port_label} ไม่ตรงกับที่ตั้งไว้ (${serialPortLabel(cfg)}) — เลือกใหม่ หรือให้ ME เปลี่ยนในหน้าตั้งค่า` });
        return;
      }
      setMessage({ type: "ok", text: `อนุญาต ${picked.port_label} แล้ว — กำลังเชื่อมต่อ Scanner` });
    } catch (err) {
      setMessage({ type: "error", text: err.message });
    }
  }, []);

  useEffect(() => {
    if (!mesAuth || !modbusReady || !hasLocked || isSerialMode(modbusCfg)) return;
    let cancelled = false;
    let timer = null;
    tcpAfterRef.current = null; // เริ่มใหม่: ไม่ส่งค่าที่สแกนไว้ก่อน Lock
    tcpRunRef.current = null;

    // TCP data port: รับทุกครั้งที่สแกน (ชิ้นเดิมซ้ำก็นับ) ตามลำดับ
    const tickTcp = async () => {
      const cfg = modbusCfgRef.current;
      const data = await bridgeRead("/tcp/read", {
        host: cfg.modbus_host,
        port: Number(cfg.tcp_port),
        after: tcpAfterRef.current,
        run_id: tcpRunRef.current, // Bridge 1.4+: runId ไม่ตรง = Bridge นับ after ใหม่ตั้งแต่ 0 ให้
      });
      if (cancelled) return false;
      if (data.runId) tcpRunRef.current = data.runId;
      setModbusStatus({ ok: !data.error, text: data.error || "เชื่อมต่อแล้ว" });
      if (tcpAfterRef.current === null) {
        tcpAfterRef.current = data.seq;
        return true;
      }
      for (const item of data.items) {
        if (cancelled) return false;
        tcpAfterRef.current = item.seq;
        try {
          await routeScan(item.sn, "TCP");
        } finally {
          // ส่ง MES เสร็จแล้ว -> ให้ Bridge ส่ง QR นี้ต่อให้โปรแกรมอื่นที่ต่อ relay (Bridge รุ่นเก่าไม่มี endpoint นี้ ไม่เป็นไร)
          await bridgeRead("/tcp/release", { host: cfg.modbus_host, port: Number(cfg.tcp_port), seq: item.seq }).catch(() => {});
        }
      }
      // Bridge รุ่นเก่า (ไม่มี runId) เริ่มนับใหม่
      if (!data.runId && data.items.length === 0 && data.seq < tcpAfterRef.current) tcpAfterRef.current = data.seq;
      return true;
    };

    const tick = async () => {
      try {
        if (!sendingRef.current && scannerMode(modbusCfgRef.current) === "tcp") {
          if (!(await tickTcp())) return;
        } else if (!sendingRef.current) {
          const data = await bridgeRead("/modbus/read", modbusCfgRef.current);
          if (cancelled) return;
          {
            setModbusStatus({ ok: true, text: "เชื่อมต่อแล้ว" });
            const sn = data.sn;
            if (!sn) {
              // register ว่าง (ถูกล้างหลังอ่าน) -> สแกนครั้งถัดไปนับเป็นชิ้นใหม่ แม้ SN เดิม
              lastSeenRef.current = "";
            } else if (sn !== lastSeenRef.current) {
              lastSeenRef.current = sn;
              await routeScan(sn, "Modbus");
            }
          }
        }
      } catch (err) {
        if (!cancelled) setModbusStatus({ ok: false, text: err.message });
      }
      if (!cancelled) timer = setTimeout(tick, POLL_INTERVAL_MS);
    };
    tick();
    // ปิดหน้า / รีเฟรช ระหว่าง Lock -> ปล่อยเครื่องสแกนให้เครื่องอื่น
    const cfgAtStart = modbusCfgRef.current;
    const onPageHide = () => bridgeDisconnect(cfgAtStart);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("pagehide", onPageHide);
      // Unlock ทั้งหมด / ออกจากระบบ / เปลี่ยนการตั้งค่า -> ปิด connection ทันที
      bridgeDisconnect(cfgAtStart);
    };
  }, [mesAuth, modbusReady, hasLocked, modbusCfg, routeScan]);

  // ---------- operator actions ----------
  const applyOperatorAuth = (auth) => {
    saveJson(MES_AUTH_KEY, auth);
    setMesAuth(auth);
    setMessage(null);
  };

  const submitManual = async (e) => {
    e.preventDefault();
    if (sendingRef.current) {
      setMessage({ type: "error", text: "กำลังส่งชิ้นก่อนหน้าอยู่ รอสักครู่" });
      return;
    }
    const value = manualInput;
    setManualInput("");
    await routeScan(value, "Scanner");
    manualRef.current?.focus();
  };

  const resendLast = () => {
    if (scan?.sn) processScan(scan.sn, scan.source);
  };

  const toggleLock = (st) => {
    if (!locked.has(st.id) && !wo?.mo) {
      setMessage({ type: "error", text: "กรุณาเลือก WO ด้านบนก่อน Lock" });
      return;
    }
    if (locked.has(st.id) && defectPopup?.stationId === st.id) setDefectPopup(null);
    setLocked((prev) => {
      const next = new Set(prev);
      if (next.has(st.id)) next.delete(st.id);
      else next.add(st.id);
      saveJson(MES_LOCKED_KEY, [...next]);
      return next;
    });
  };

  // ---------- งานเสีย ----------
  const openDefect = async (st) => {
    if (sendingRef.current) {
      setMessage({ type: "error", text: "กำลังส่งชิ้นก่อนหน้าอยู่ รอสักครู่" });
      return;
    }
    const base = { stationId: st.id, station: st.station, label: st.label || st.station, sn: "", source: "Scanner", codes: [], loading: true, error: null, defectId: null };
    setDefectPopup(base);
    try {
      const res = await fetch(`${API_URL}/mes/defect-codes?station=${encodeURIComponent(st.station)}`, { headers: readHeaders() });
      if (mesAuthRef.current && (await handleOperator401(res))) return;
      const data = await res.json().catch(() => ({}));
      setDefectPopup((prev) =>
        prev?.stationId !== st.id
          ? prev
          : data.success
            ? { ...prev, codes: data.data, loading: false, error: data.data.length ? null : `ยังไม่มีอาการเสียของ Station ${st.station} — ให้ ME / Q เพิ่มในแท็บ Defect Code ของ dashboard` }
            : { ...prev, loading: false, error: data.message || `โหลดรายการอาการไม่ได้ (HTTP ${res.status})` }
      );
    } catch (err) {
      setDefectPopup((prev) => (prev?.stationId === st.id ? { ...prev, loading: false, error: `โหลดรายการอาการไม่ได้: ${err.message}` } : prev));
    }
  };

  const submitDefect = async () => {
    const p = defectPopupRef.current;
    const code = p?.codes.find((c) => c.id === p.defectId);
    if (!p?.sn || !code) return;
    setDefectPopup(null); // ปิดก่อน ให้ผลสแกนถัดไปกลับไปส่งปกติ — ผลแต่ละ station ดูในแถว station
    const ok = await processScan(p.sn, p.source, { stationId: p.stationId, defectId: code.id, code: code.defect_code, description: code.description });
    setMessage(
      ok
        ? { type: "ok", text: `ส่งงานเสีย ${p.sn} ที่ ${p.label} สำเร็จ (${code.defect_code} ${code.description})` }
        : { type: "error", text: `ส่งงานเสีย ${p.sn} ไม่สำเร็จ — ดูรายละเอียดในแถว station` }
    );
  };

  // เลือก WO ครั้งเดียว ใช้กับทุก station (เปลี่ยนได้เมื่อยังไม่ Lock)
  const changeWo = (mo) => {
    if (!mo) return setWo(null);
    const found = (moByLine[woLine] || []).find((m) => String(m.mo) === mo);
    setWo({ line: woLine, mo, model: found?.model || "" });
  };

  // ---------- เกณฑ์ความสามารถ operator (Line / Station จาก MES, ข้อสอบตั้งในหน้า Lines & Station ของ dashboard) ----------
  const fetchQualExams = async (q) => {
    try {
      const res = await fetch(`${API_URL}/lines/${encodeURIComponent(q.line)}/stations/${encodeURIComponent(q.station)}/exams`);
      const data = await res.json();
      setQualExams((prev) => ({
        ...prev,
        [qualKey(q)]: data.success ? data.data.filter((e) => e.is_required !== false) : { error: data.message || "โหลดเกณฑ์ไม่ได้" },
      }));
    } catch (err) {
      setQualExams((prev) => ({ ...prev, [qualKey(q)]: { error: err.message } }));
    }
  };

  // Line / Station ให้เลือกมาจาก MES (lineInfo ชุดเดียวกับหน้าตั้งค่า station) — ตรงกับหน้า Lines & Station ที่ดึงจาก MES
  const loadQualSettings = () => {
    qualStations.forEach(fetchQualExams);
  };

  const openSettings = () => {
    setShowSettings(true);
    setStationForm(null);
    setTestResult(null);
    setModbusForm(modbusCfg ? { ...EMPTY_MODBUS_FORM, ...modbusCfg } : EMPTY_MODBUS_FORM);
    loadQualSettings();
  };

  useEffect(() => {
    if (showSettings && staff && lineInfo.length === 0) fetchLineInfo();
  }, [showSettings, staff, lineInfo.length, fetchLineInfo]);

  const scannerAddr = scannerAddrOf(modbusCfg);

  // ---------- styles ----------
  const { card, input, textMain, btnPrimary, btnGhost } = mesStyles(isDarkMode);

  const messageBar = message && (
    <div
      className={`p-3 rounded-xl border text-xs font-semibold flex items-center justify-between gap-2 ${
        message.type === "ok"
          ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-500"
          : "bg-rose-500/10 border-rose-500/30 text-rose-500"
      }`}
    >
      <span>{message.text}</span>
      <button type="button" onClick={() => setMessage(null)} className="opacity-60 hover:opacity-100">
        ✕
      </button>
    </div>
  );


  // ---------- render ----------
  const wrapper = `min-h-screen p-4 sm:p-6 space-y-5 ${isDarkMode ? "bg-[#0F172A]" : "bg-[#F4F6F8]"}`;

  const header = (
    <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
      <div>
        <h2 className={`text-2xl font-bold ${isDarkMode ? "text-white" : "text-gray-900"}`}>MES Update</h2>
        <p className={`text-xs mt-1 ${isDarkMode ? "text-slate-400" : "text-gray-500"}`}>
          เลือก WO ครั้งเดียว → สแกน QR 1 ครั้ง → ส่ง update route ไปทุก station ที่ Lock ตามลำดับบนลงล่าง (WO เดียวกันทุก station)
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className={`px-3 py-2 rounded-xl border text-xs ${card}`}>
          <span className="text-gray-400">เครื่อง </span>
          <span className={`font-bold ${terminal ? "text-blue-400" : "text-rose-500"}`}>{terminal || "ยังไม่ได้ตั้ง"}</span>
        </div>
        {mesAuth && (
          <div className={`px-3 py-2 rounded-xl border text-xs ${card}`}>
            <span className={`font-bold ${textMain}`}>{mesAuth.operator?.name || mesAuth.operator?.employee_id}</span>
            <span className="text-gray-400"> · #{mesAuth.operator?.employee_id} · หมดเวลา {formatTime(mesAuth.expires_at)}</span>
          </div>
        )}
        {!showSettings && (
          <button type="button" className={btnGhost} onClick={openSettings}>⚙ ตั้งค่า (ME/Admin)</button>
        )}
        {mesAuth && (
          <button type="button" className={btnGhost} onClick={() => logoutOperator()}>ออกจากระบบ</button>
        )}
      </div>
    </div>
  );

  if (showSettings) {
    return (
      <div className={wrapper}>
        <AnnouncementPopup announcement={currentAnnouncement} queue={announcementQueue} left={announcementLeft}
          onAck={ackAnnouncement} isDarkMode={isDarkMode} />
        {header}
        {messageBar}
        <SettingsPanel
          isDarkMode={isDarkMode}
          staff={staff} setStaff={setStaff} setShowSettings={setShowSettings} setMessage={setMessage}
          staffLogin={staffLogin} setStaffLogin={setStaffLogin}
          terminal={terminal} setTerminal={setTerminal} terminalInput={terminalInput} setTerminalInput={setTerminalInput} setLogs={setLogs}
          modbusCfg={modbusCfg} setModbusCfg={setModbusCfg} modbusForm={modbusForm} setModbusForm={setModbusForm}
          testResult={testResult} setTestResult={setTestResult} saving={saving} setSaving={setSaving}
          lastSeenRef={lastSeenRef} hasLocked={hasLocked}
          stations={stations} setStations={setStations} setLocked={setLocked} stationForm={stationForm} setStationForm={setStationForm}
          lineInfo={lineInfo} fetchLineInfo={fetchLineInfo}
          qualStations={qualStations} setQualStations={setQualStations} qualForm={qualForm} setQualForm={setQualForm}
          qualExams={qualExams} fetchQualExams={fetchQualExams} loadQualSettings={loadQualSettings}
          sendOptions={sendOptions} setSendOptions={setSendOptions} delayInput={delayInput} setDelayInput={setDelayInput}
        />
      </div>
    );
  }

  if (!mesAuth) {
    return (
      <>
        <AnnouncementPopup announcement={currentAnnouncement} queue={announcementQueue} left={announcementLeft}
          onAck={ackAnnouncement} isDarkMode={isDarkMode} />
        <MesLogin
          onLoggedIn={applyOperatorAuth}
          onOpenSettings={openSettings}
          terminal={terminal}
          qualStations={qualStations}
          message={message?.type === "error" ? message.text : ""}
        />
      </>
    );
  }

  return (
    <div className={wrapper}>
      <AnnouncementPopup announcement={currentAnnouncement} queue={announcementQueue} left={announcementLeft}
          onAck={ackAnnouncement} isDarkMode={isDarkMode} />
      {passPopup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center pointer-events-none">
          <div className="px-16 py-8 rounded-3xl bg-emerald-600 text-white text-7xl font-black shadow-2xl">PASS</div>
        </div>
      )}
      <DefectPopup popup={defectPopup} stations={stations} locked={locked} wo={wo} sending={sending}
        setDefectPopup={setDefectPopup} onSubmit={submitDefect} isDarkMode={isDarkMode} />
      {header}
      {messageBar}

      {/* WO เลือกครั้งเดียว + Progress (อยู่บนสุด เลือกก่อนสแกน) */}
      <WoPanel isDarkMode={isDarkMode} wo={wo} woLine={woLine} stationLines={stationLines} mos={moByLine[woLine] || []}
        hasLocked={hasLocked} woProgress={woProgress} onSelectLine={setWoLine} onChangeWo={changeWo}
        onReloadMo={() => fetchMoList(woLine)} onReloadProgress={() => fetchWoProgress(wo.mo)} />

      {/* QR ที่อ่านได้ล่าสุด + ช่องสแกนด้วย scanner */}
      <div className={`rounded-2xl border p-4 space-y-3 ${card}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className={`text-sm font-bold ${textMain}`}>QR Code ที่อ่านได้</div>
          <div className="text-[11px]">
            {!modbusReady ? (
              <span className="text-gray-400">เครื่องสแกน: ไม่ได้เชื่อมต่อ (สแกนด้วย scanner ลงช่องด้านล่าง)</span>
            ) : !hasLocked ? (
              <span className="text-gray-400">เครื่องสแกน {scannerAddr} — รอ Lock station</span>
            ) : modbusStatus?.ok === false ? (
              <span className="text-rose-500 font-bold">
                เครื่องสแกน {scannerAddr}: {modbusStatus.text}
                {/* COM ที่ยังไม่ได้อนุญาตในเว็บนี้ (เช่น เพิ่งย้ายมา port ใหม่) → กดเลือกได้เลย ไม่ต้องเข้าหน้าตั้งค่า */}
                {isSerialMode(modbusCfg) && /^ไม่พบ COM port/.test(modbusStatus.text || "") && (
                  <button type="button" onClick={grantSerialPort}
                    className="ml-2 px-2 py-0.5 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold">
                    เชื่อมต่อ Scanner (เลือก COM)
                  </button>
                )}
              </span>
            ) : (
              <span className="text-emerald-500 font-bold">● เครื่องสแกน {scannerAddr} พร้อมรับค่า</span>
            )}
          </div>
        </div>

        <div className={`flex flex-wrap items-center gap-3 p-3 rounded-xl ${isDarkMode ? "bg-slate-900" : "bg-gray-50"}`}>
          {scan ? (
            <>
              <span className={`px-2 py-0.5 rounded-md text-[10px] font-black ${scan.source === "Scanner" ? "bg-violet-600 text-white" : "bg-blue-600 text-white"}`}>
                {SOURCE_LABEL[scan.source] || scan.source}
              </span>
              <span className={`text-lg font-mono font-black break-all ${textMain}`}>{scan.sn}</span>
              <span className="text-[11px] text-gray-400">{formatTime(scan.at)}</span>
              <button type="button" className={`${btnGhost} ml-auto`} onClick={resendLast} disabled={sending}>
                ↻ ส่งอีกครั้ง
              </button>
            </>
          ) : (
            <span className="text-xs text-gray-400">ยังไม่มีการสแกน</span>
          )}
        </div>

        <form onSubmit={submitManual} className="flex gap-2">
          <input
            ref={manualRef}
            className={`${input} flex-1 text-sm font-mono`}
            placeholder="สแกนด้วย scanner หรือพิมพ์ QR แล้วกด Enter"
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            disabled={!hasLocked}
          />
          <button type="submit" className={btnPrimary} disabled={!manualInput.trim() || sending || !hasLocked}>
            {sending ? "กำลังส่ง..." : "ส่ง"}
          </button>
        </form>
      </div>

      {stations.length === 0 ? (
        <div className={`rounded-2xl border p-10 text-center text-xs text-gray-400 ${card}`}>
          เครื่องนี้ยังไม่มี station — ให้ ME / Admin กด "⚙ ตั้งค่า" เพื่อเพิ่ม
        </div>
      ) : (
        <div className="space-y-3">
          {stations.map((st, i) => {
            const isLocked = locked.has(st.id);
            const rt = runtime[st.id];
            return (
              <div
                key={st.id}
                className={`rounded-2xl border p-4 flex flex-col lg:flex-row lg:items-center gap-3 ${card} ${
                  isLocked ? "ring-2 ring-emerald-500/60" : ""
                }`}
              >
                <div className="flex items-center gap-3 lg:w-72 min-w-0">
                  <span className="w-7 h-7 shrink-0 rounded-full bg-blue-600 text-white text-xs font-black flex items-center justify-center">
                    {i + 1}
                  </span>
                  <div className="min-w-0">
                    <div className={`text-sm font-bold truncate ${textMain}`}>{st.label || st.station}</div>
                    <div className="text-[11px] text-gray-400 truncate">
                      <span className="text-blue-400 font-semibold">{st.line}</span> · {st.station}
                      {isInputMode(st) && <span className="text-amber-500 font-semibold"> · INPUT</span>}
                    </div>
                  </div>
                </div>

                {/* WO มาจากกล่องด้านบน (เลือกครั้งเดียวใช้ทุก station) */}
                <div className="lg:w-56 text-xs">
                  <span className="text-gray-400">WO </span>
                  {wo?.mo
                    ? <span className={`font-mono font-bold ${textMain}`}>{wo.mo}</span>
                    : <span className="text-rose-500 font-bold">ยังไม่เลือก</span>}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    {isLocked ? statusPill(rt) : <span className="text-[11px] text-gray-400">ยังไม่ Lock (ไม่ส่ง)</span>}
                    {isLocked && rt?.sn && <span className={`text-xs font-mono font-bold truncate ${textMain}`}>{rt.sn}</span>}
                  </div>
                  {isLocked && rt?.text && (
                    <div className={`text-[11px] truncate ${rt.status === "error" ? "text-rose-500" : "text-gray-400"}`} title={rt.text}>
                      {rt.text}
                    </div>
                  )}
                </div>

                {/* ยอด OK / NG ของ station นี้ในกะนี้ (ส่ง MES สำเร็จ) */}
                <div className="flex gap-2 shrink-0"
                  title={`ยอดส่ง MES สำเร็จของ station นี้ใน${shiftSummary?.shift === "night" ? "กะดึก (19:40 - 07:40)" : "กะเช้า (07:40 - 19:40)"}`}>
                  <div className="w-24 py-1.5 rounded-xl bg-emerald-600 text-white text-center">
                    <div className="text-[11px] font-black opacity-80 leading-none">OK</div>
                    <div className="text-3xl font-black leading-tight tabular-nums">{shiftCount(st).ok}</div>
                  </div>
                  <div className="w-24 py-1.5 rounded-xl bg-rose-600 text-white text-center">
                    <div className="text-[11px] font-black opacity-80 leading-none">NG</div>
                    <div className="text-3xl font-black leading-tight tabular-nums">{shiftCount(st).ng}</div>
                  </div>
                </div>

                {/* ส่งงานเสียที่ station นี้ (station ที่ Lock ก่อนหน้าจะถูกส่งผ่านให้ก่อน) */}
                {isLocked && (
                  <button
                    type="button"
                    onClick={() => openDefect(st)}
                    disabled={sending}
                    className="px-5 py-2.5 self-stretch rounded-xl text-sm font-black shrink-0 bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-40"
                  >
                    ✖ งานเสีย
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => toggleLock(st)}
                  className={`px-5 py-2.5 self-stretch rounded-xl text-sm font-black shrink-0 ${
                    isLocked ? "bg-emerald-600 hover:bg-emerald-700 text-white" : "bg-slate-500/15 text-gray-500 hover:bg-slate-500/25"
                  }`}
                >
                  {isLocked ? "🔒 Locked" : "🔓 Lock"}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className={`rounded-2xl border ${card}`}>
        <div className={`px-4 py-3 text-sm font-bold ${textMain}`}>ประวัติล่าสุด</div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-gray-400 text-left">
              <tr>
                <th className="px-4 py-2">เวลา</th>
                <th className="px-4 py-2">Line / Station</th>
                <th className="px-4 py-2">WO</th>
                <th className="px-4 py-2">SN</th>
                <th className="px-4 py-2">ผู้สแกน</th>
                <th className="px-4 py-2">ผล</th>
              </tr>
            </thead>
            <tbody className={textMain}>
              {logs.length === 0 && (
                <tr><td colSpan={6} className="px-4 py-6 text-center text-gray-400">ยังไม่มีประวัติ</td></tr>
              )}
              {logs.map((l, idx) => (
                <tr key={`${l.time}-${idx}`} className={`border-t ${isDarkMode ? "border-slate-700/60" : "border-gray-100"}`}>
                  <td className="px-4 py-2 whitespace-nowrap">{l.time}</td>
                  <td className="px-4 py-2 whitespace-nowrap">{l.line} / {l.station}</td>
                  <td className="px-4 py-2">{l.mo}</td>
                  <td className="px-4 py-2 font-mono">{l.sn}</td>
                  <td className="px-4 py-2 whitespace-nowrap">{l.emp_name || l.emp_no}</td>
                  <td className="px-4 py-2 whitespace-nowrap" title={l.mes_response || ""}>
                    <span className="inline-flex items-center gap-1">
                      {resultBadge(l.result || "PASS")}
                      {l.success
                        ? <span className="px-2 py-0.5 rounded-md text-[10px] font-black bg-emerald-600 text-white">ส่งแล้ว</span>
                        : <span className="px-2 py-0.5 rounded-md text-[10px] font-black bg-rose-600 text-white">ส่งไม่สำเร็จ</span>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
