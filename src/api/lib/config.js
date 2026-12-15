import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

export let isLoginSessionActive = false;
export let isSyncing = false;
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// โฟลเดอร์โปรเจกต์ (บน server = C:\Website\Automation 1.0.1) — ไม่เขียน path ตายตัว เครื่อง dev จะได้ใช้ได้ด้วย
export const PROJECT_ROOT = path.resolve(__dirname, '../../..');
export const BROWSER_SESSION_DIR = path.join(PROJECT_ROOT, 'browser_profile');
export const STORAGE_STATE_PATH = path.join(BROWSER_SESSION_DIR, 'storage_state.json');
dotenv.config({ path: path.join(PROJECT_ROOT, '.env') });

export const SALT_ROUNDS = 10;
export const PORT = process.env.PORT_USER || 5000;
export const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || 'http://localhost:5173';
// 🛡️ ห้ามมีค่า default ในโค้ด (ใครเห็นซอร์สจะปลอม token ได้) ต้องตั้งใน .env เท่านั้น
export const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32 || JWT_SECRET === 'super_secret_jwt_key_automation_2026') {
  throw new Error('JWT_SECRET ใน .env ไม่ได้ตั้งค่า หรือสั้นเกินไป (ต้องเป็นค่าสุ่มอย่างน้อย 32 ตัวอักษร)');
}

// 🏭 MES API (หน้า MES Update) — ไม่ใช่ความลับ จึงมีค่า default ได้ เปลี่ยนได้ใน .env
export const MES_API_BASE = (process.env.MES_API_BASE || 'http://10.204.212.22:5207').replace(/\/+$/, '');
// ใช้เฉพาะเมื่อ MES_API_BASE เป็น https:// (http:// ไม่ pin) — MES https เดิม (thwgrd6agv) ใช้ cert self-signed (CN 10.204.212.28, หมดอายุ 26 มี.ค. 2027)
// MES เปลี่ยน cert = ตั้ง MES_CERT_SHA256 ใน .env (หลายค่าคั่น "," ได้ ช่วงเปลี่ยน cert) / ตั้งเป็น "-" = ไม่ pin ใช้การตรวจ cert ปกติของระบบ
export const MES_CERT_SHA256 = String(
  process.env.MES_CERT_SHA256 ?? '56:D3:BD:EB:8E:59:BA:65:90:FF:DA:BC:3E:A2:D8:DF:11:9E:7B:74:40:53:5B:70:0B:C1:24:F2:C6:64:EC:88'
);
// รหัสพนักงานที่ใช้ "ดู" Line / Station / WO จาก MES (lineinfo, molist) — ไม่ใช่คนที่ login
// (routing-update ยังใช้รหัสของ operator ที่ login)
export const MES_QUERY_EMP_NO = String(process.env.MES_QUERY_EMP_NO || '86468799').trim();
// 📦 WMS (ข้อมูล Work Order / Progress) — login ที่ WMS_AUTH_BASE ด้วยบัญชีใน .env แล้วเรียก WMS_API_BASE
// 🛡️ WMS_API_USER / WMS_API_PASSWORD ต้องตั้งใน .env เท่านั้น ห้ามเขียนในโค้ด
export const WMS_AUTH_BASE = (process.env.WMS_AUTH_BASE || 'http://10.204.212.28:15000').replace(/\/+$/, '');
export const WMS_API_BASE = (process.env.WMS_API_BASE || 'http://10.204.212.28:5207').replace(/\/+$/, '');
export const WMS_API_USER = process.env.WMS_API_USER || '';
export const WMS_API_PASSWORD = process.env.WMS_API_PASSWORD || '';
// ประวัติการส่ง MES เก็บเป็นไฟล์ CSV ที่นี่ (ไม่ใช้ Database)
export const MES_LOG_DIR = path.resolve(process.env.MES_LOG_DIR || 'D:/MES logs');
// path ของ input-update (station แบบ input) — ถ้า MES ใช้ path อื่น เปลี่ยนได้ใน .env
// path ของ routing-input (ส่ง FAIL / งานเสีย — ส่งผลทดสอบ + check-in SN ในครั้งเดียว)
export const MES_ROUTING_INPUT_PATH = '/' + String(process.env.MES_ROUTING_INPUT_PATH || 'api/mes/tdc/typed/routing-input').trim().replace(/^\/+/, '');
export const MES_INPUT_UPDATE_PATH = '/' + String(process.env.MES_INPUT_UPDATE_PATH || 'api/mes/tdc/input-update').trim().replace(/^\/+/, '');

// ==========================================
// 📁 เตรียมโฟลเดอร์สำหรับจัดเก็บไฟล์
// ==========================================
export const uploadDir = path.join(PROJECT_ROOT, 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// 🟢 โฟลเดอร์เก็บรูปภาพผัง Layout
export const layoutImgDir = path.join(PROJECT_ROOT, 'img', 'Layout');
if (!fs.existsSync(layoutImgDir)) {
  fs.mkdirSync(layoutImgDir, { recursive: true });
}

// 🟢 โฟลเดอร์ assets (เก็บรูปพนักงาน)
export const assetsDir = path.join(PROJECT_ROOT, 'src', 'assets');
if (!fs.existsSync(assetsDir)) {
  fs.mkdirSync(assetsDir, { recursive: true });
}

