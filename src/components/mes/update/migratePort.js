import { useEffect, useRef } from "react";
import { scannerMode, isSerialMode, BRIDGE_URL } from "./scanner";

// ==========================================
// TEMP: ย้าย 5173 → 5174 — ถอดออกได้เมื่อทุกเครื่องย้ายแล้ว
//  ถอด = ลบไฟล์นี้ + บรรทัด import ใน src/main.jsx + บรรทัด useMoveToMesPort ใน MesUpdate.jsx
//
//  หน้า /MES ย้ายไปอยู่ที่ https://<server>:5174/MES (5173 ยังเป็นหน้า dashboard)
//  เบราว์เซอร์แยก localStorage ตาม port → ที่ 5174 ยังไม่มีค่าตั้งของเครื่อง (Device ID / station / เครื่องสแกน / WO / operator)
//  วิธีย้าย: หน้า /MES ที่ 5173 ส่งค่าทั้งหมดไปทาง #hash ของ URL (ไม่ถูกส่งไป server) → 5174 เขียนลง localStorage ก่อนแอปเริ่ม
//  Device ID เดิม = แถวเดิมในแท็บ MES Terminals (ถ้า hash หาย ค่าตั้งก็ยังกู้จาก server ได้ผ่าน useConfigSync)
//  เครื่องที่ใช้ MES Bridge: ย้ายเมื่อ Bridge อนุญาต :5174 แล้วเท่านั้น (Bridge รุ่นเก่า = อยู่ 5173 ต่อ ไม่ให้เครื่องสแกนหลุด)
//  Scanner COM: สิทธิ์ COM ผูกกับ port ของเว็บ → ที่ 5174 ต้องกดเลือก COM 1 ครั้ง (ปุ่มขึ้นข้างสถานะเครื่องสแกน)
// ==========================================
export const MES_PORT = "5174";
const OLD_PORT = "5173";
const HASH_KEY = "mesmigrate";
const CHECK_MS = 20000;

const carriedKeys = () =>
  Object.keys(localStorage).filter((k) => k === "deviceId" || k === "isDarkMode" || k.startsWith("mes"));

const toB64Url = (text) => {
  let bin = "";
  new TextEncoder().encode(text).forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const fromB64Url = (s) => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

const targetOrigin = () => `${window.location.protocol}//${window.location.hostname}:${MES_PORT}`;

// ---------- ฝั่ง 5174: รับค่าจาก #hash ----------
//  ทำตอนโหลดไฟล์นี้ — src/main.jsx import ไฟล์นี้เป็นบรรทัดแรก จึงทำก่อน socket.js อ่าน deviceId
function adoptMigratedSettings() {
  try {
    const m = new RegExp(`[#&]${HASH_KEY}=([^&]+)`).exec(window.location.hash);
    if (!m) return;
    // ลบ hash ทันที (ไม่ค้างใน history / ไม่ถูก bookmark)
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    // เครื่องนี้มีค่าตั้งที่ 5174 อยู่แล้ว (ย้ายไปก่อนหน้า) = ค่าที่นี่ใหม่กว่า ไม่ทับ
    if (carriedKeys().some((k) => k.startsWith("mes"))) return;
    const items = JSON.parse(fromB64Url(m[1]))?.items;
    if (!items || typeof items !== "object") return;
    Object.entries(items).forEach(([k, v]) => {
      if (typeof v === "string" && (k === "deviceId" || k === "isDarkMode" || k.startsWith("mes"))) localStorage.setItem(k, v);
    });
  } catch {
    // hash เสีย / localStorage ใช้ไม่ได้ — เริ่มแบบเครื่องใหม่ (ค่าตั้งยังกู้จาก server ได้ถ้า Device ID ตรง)
  }
}

if (typeof window !== "undefined" && window.location.port === MES_PORT) adoptMigratedSettings();

// Bridge ต้องอนุญาตเว็บ :5174 (Bridge 1.5.0 ขึ้นไปบอก origins ใน /health)
const bridgeAllowsTarget = async () => {
  try {
    const res = await fetch(`${BRIDGE_URL}/health`, { cache: "no-store" });
    const origins = (await res.json())?.origins;
    return Array.isArray(origins) && origins.includes(targetOrigin());
  } catch {
    return false;
  }
};

// 5174 เปิดอยู่จริงและเบราว์เซอร์เชื่อ cert (no-cors: เข้าถึงได้ = resolve / ต่อไม่ได้, cert ไม่ผ่าน = reject)
const targetReachable = async () => {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    await fetch(`${targetOrigin()}/version.json?t=${Date.now()}`, { mode: "no-cors", cache: "no-store", signal: ctrl.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};

// ---------- ฝั่ง 5173: ย้ายไป 5174 เองเมื่อพร้อม ----------
//  รอให้ว่าง (ไม่ได้ส่งงาน / ไม่ได้เปิด popup งานเสีย / หน้าตั้งค่า) แบบเดียวกับ useAutoReload
//  scannerCfg = mesModbus ของเครื่อง (ใช้ดูว่าต้องผ่าน Bridge ไหม)
export function useMoveToMesPort(sendingRef, busy, scannerCfg) {
  const busyRef = useRef(busy);
  const cfgRef = useRef(scannerCfg);
  useEffect(() => {
    busyRef.current = busy;
    cfgRef.current = scannerCfg;
  }, [busy, scannerCfg]);

  useEffect(() => {
    if (window.location.port !== OLD_PORT) return undefined;
    let stopped = false;
    let running = false;
    const check = async () => {
      if (stopped || running || sendingRef.current || busyRef.current) return;
      running = true;
      try {
        const cfg = cfgRef.current;
        const viaBridge = Boolean(cfg) && !isSerialMode(cfg) && ["tcp", "modbus"].includes(scannerMode(cfg));
        if (viaBridge && !(await bridgeAllowsTarget())) return;
        if (!(await targetReachable())) return;
        if (stopped || sendingRef.current || busyRef.current) return;
        const items = {};
        carriedKeys().forEach((k) => {
          items[k] = localStorage.getItem(k);
        });
        const path = window.location.pathname || "/MES";
        window.location.replace(`${targetOrigin()}${path}#${HASH_KEY}=${toB64Url(JSON.stringify({ v: 1, items }))}`);
      } finally {
        running = false;
      }
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [sendingRef]);
}
