import express from 'express';
import crypto from 'crypto';
import { pool, ensureEquipmentTables } from '../lib/db.js';
import { authenticateToken, requireRoles } from '../middleware/auth.js';
import { io, userRoom } from '../lib/realtime.js';
import { getClientIp } from '../lib/clientIp.js';
import { newApiKey, encryptKey, decryptKey, sameKey, serverCertInfo } from '../lib/chromaStation.js';
import { getLineInfo } from '../lib/mesClient.js';
import { MES_QUERY_EMP_NO } from '../lib/config.js';

// ==========================================
// 🏷️ อุปกรณ์ที่มี SN — หน้า "Serial Number Control" (service chroma port 5006)
//  - agent = โปรแกรมบน PC ที่อ่าน SN ของอุปกรณ์ (ตอนนี้: PowerSupplySnMonitor อ่าน Power Supply ทาง SCPI)
//    1 PC = 1 Agent ID + API key ของตัวเอง (ลงทะเบียนที่หน้าเว็บ, key แสดงครั้งเดียว) และผูกกับคอม 1 เครื่อง (X-Machine-Id)
//  - agent ส่ง X-Agent-Id + X-Api-Key + X-Machine-Id (ไม่ใช้ JWT) / หน้าเว็บใช้ JWT (admin, me)
//  - ออกแบบกลาง: device.type แยกชนิด (psu, ...) ชนิดใหม่ส่งรูปแบบเดียวกันได้เลย ไม่ต้องแก้ server (ข้อมูลเฉพาะชนิดใส่ extra)
//  - ตาราง automation_lines.equipment_* สร้างใน initDatabase() ของ service data
// ==========================================

const router = express.Router();

// สร้างตารางเองตอนใช้งานครั้งแรก (ไม่ต้องรอ Restart service data) — สำเร็จแล้วจำไว้ / พังแล้วลองใหม่รอบหน้า
let tablesReady = null;
router.use('/api/equipment', (req, res, next) => {
  if (!tablesReady) {
    tablesReady = ensureEquipmentTables().catch((err) => {
      tablesReady = null;
      throw err;
    });
  }
  tablesReady.then(() => next(), (err) => {
    console.error('equipment tables:', err.message);
    res.status(503).json({ error: 'เตรียมตารางอุปกรณ์ใน Database ไม่สำเร็จ', detail: err.message });
  });
});

const auth = [authenticateToken, requireRoles('admin', 'me')];
const T = 'automation_lines';
const ONLINE_MS = 60 * 1000; // agent ส่งทุก 10 วิ → เงียบเกิน 60 วิ = offline
const SEEN_WRITE_MS = 30 * 1000; // last_seen ที่ไม่มีอะไรเปลี่ยน เขียน DB ไม่เกินทุก 30 วิ
const KEY_CACHE_MS = 5 * 60 * 1000;
const MAX_DEVICES = 50;
const MAX_HISTORY_DAYS = 366;

const fail = (res, status, message) => res.status(status).json({ success: false, message });
// Express 4 ไม่จับ error ของ async handler เอง → ตอบ 500 แทน process ล้ม
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((err) => {
  console.error('equipment:', err);
  if (!res.headersSent) fail(res, 500, 'ทำรายการไม่สำเร็จ');
});
const asInt = (v) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? null : Math.trunc(Number(v)));
const str = (v, n) => {
  const s = v === undefined || v === null ? '' : String(v).trim();
  return s ? s.slice(0, n) : null;
};
const toDate = (v) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};
const normType = (v) => (str(v, 40) || 'unknown').toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'unknown';

// ---------- agent + key (จำ key ที่ถอดแล้วในหน่วยความจำ — ไม่ต้องอ่าน DB / ถอดรหัสทุก request) ----------
const agentCache = new Map(); // id → { row, key, at }
const forgetAgent = (id) => agentCache.delete(Number(id));

const getAgent = async (id) => {
  const n = asInt(id);
  if (!n || n < 1) return null;
  const c = agentCache.get(n);
  if (c && Date.now() - c.at < KEY_CACHE_MS) return c;
  const { rows } = await pool.query(`SELECT * FROM ${T}.equipment_agents WHERE id = $1`, [n]);
  if (!rows[0]) {
    agentCache.delete(n);
    return null;
  }
  let key;
  try {
    key = decryptKey(rows[0].api_key_enc);
  } catch {
    key = null; // JWT_SECRET เปลี่ยน → ต้องสร้าง key ใหม่
  }
  const entry = { row: rows[0], key, at: Date.now() };
  agentCache.set(n, entry);
  return entry;
};

const publicAgent = (a) => ({
  id: a.id,
  name: a.name,
  line: a.line,
  station: a.station,
  agentType: a.agent_type,
  machineName: a.machine_name,
  bound: !!a.machine_id,
  version: a.version,
  ip: a.ip,
  running: a.running,
  capabilities: Array.isArray(a.capabilities) ? a.capabilities : [],
  config: a.config || null,
  configRev: a.config_rev || 0,
  lastSeen: a.last_seen,
  online: !!a.last_seen && Date.now() - new Date(a.last_seen).getTime() < ONLINE_MS,
  createdBy: a.created_by,
  createdAt: a.created_at,
});

const publicDevice = (d) => ({
  agentId: d.agent_id,
  slot: d.slot,
  type: d.device_type,
  name: d.name,
  address: d.address,
  line: d.line,
  station: d.station,
  sn: d.sn,
  model: d.model,
  status: d.status,
  extra: d.extra,
  lastRead: d.last_read,
  lastSeen: d.last_seen,
  updatedAt: d.updated_at,
});

// ตรวจ agent: Agent ID + API key + เครื่องที่ผูกไว้ (ส่งครั้งแรก = ผูกเครื่องนี้)
const authAgent = wrap(async (req, res, next) => {
  let entry;
  try {
    entry = await getAgent(req.get('x-agent-id'));
  } catch (err) {
    console.error('equipment authAgent:', err.message);
    return fail(res, 503, 'อ่านข้อมูล PC จาก Database ไม่ได้');
  }
  if (!entry || !entry.key || !sameKey(entry.key, req.get('x-api-key'))) {
    return fail(res, 401, 'Agent ID / API key ไม่ถูกต้อง (ดูที่หน้า Serial Number Control → PC / ลงทะเบียน)');
  }
  const machineId = str(req.get('x-machine-id'), 100);
  if (!machineId) return fail(res, 400, 'ไม่มี X-Machine-Id');
  const machineName = str(decodeURIComponent(req.get('x-machine-name') || ''), 100);
  const a = entry.row;
  if (!a.machine_id) {
    // ส่งครั้งแรก → ผูก key นี้กับคอมเครื่องนี้ (WHERE machine_id IS NULL กันสองเครื่องแย่งผูกพร้อมกัน)
    const { rows } = await pool.query(
      `UPDATE ${T}.equipment_agents SET machine_id = $2, machine_name = $3 WHERE id = $1 AND machine_id IS NULL RETURNING *`,
      [a.id, machineId, machineName]
    );
    forgetAgent(a.id);
    if (!rows[0]) return fail(res, 409, 'PC นี้เพิ่งถูกผูกกับเครื่องอื่น — ลองใหม่');
    entry = await getAgent(a.id);
    io.emit('equipment_changed', { agentId: a.id });
  } else if (a.machine_id !== machineId) {
    return fail(res, 401, `API key นี้ผูกกับเครื่อง ${a.machine_name || '(อื่น)'} แล้ว — ให้ admin / me กด "ปลดผูกเครื่อง" ที่หน้า Serial Number Control ก่อน`);
  }
  req.agent = entry.row;
  next();
});

// ---------- agent: cert ของ server (pin เอง แบบเดียวกับคอมเทส Chroma) ----------
//  agent ยังไม่เชื่อ cert ตอนเรียก → ไม่ส่ง API key มา: ส่งแค่ X-Agent-Id + nonce
//  sig = HMAC-SHA256(API key, "equipment-server-cert|<agentId>|<nonce>|<sha256>") (hex ตัวเล็ก)
//  agent เชื่อเมื่อ sig ถูก + sha256 = cert ที่ได้จาก TLS จริง
router.get('/api/equipment/server-cert/signed', wrap(async (req, res) => {
  const nonce = String(req.query.nonce || '');
  if (!/^[0-9a-fA-F]{16,128}$/.test(nonce)) return fail(res, 400, 'nonce ต้องเป็น hex 16-128 ตัว');
  const entry = await getAgent(req.get('x-agent-id')).catch(() => null);
  if (!entry) return fail(res, 401, 'Agent ID ไม่ถูกต้อง');
  if (!entry.key) return fail(res, 500, 'อ่าน API key ของ PC นี้ไม่ได้ — สร้าง key ใหม่ที่หน้าเว็บ');
  const info = serverCertInfo();
  if (!info) return fail(res, 404, 'server ยังใช้ cert ชั่วคราว — Restart หน้าเว็บ (Vite) ให้สร้าง cert ถาวรก่อน');
  const sig = crypto.createHmac('sha256', entry.key).update(`equipment-server-cert|${entry.row.id}|${nonce}|${info.sha256}`).digest('hex');
  res.json({ success: true, sha256: info.sha256, validTo: info.validTo, nonce, sig });
}));

// ---------- agent: Line / Station จาก MES (ใช้ทำ dropdown ที่ PC) ----------
let lineInfoCache = null; // { at, data }
router.get('/api/equipment/lineinfo', authAgent, async (req, res) => {
  try {
    if (!lineInfoCache || Date.now() - lineInfoCache.at > 5 * 60 * 1000) {
      const rows = await getLineInfo(MES_QUERY_EMP_NO, 'ALL');
      lineInfoCache = {
        at: Date.now(),
        data: rows.map((r) => ({ line: r.LINE_NAME, section: r.SECTION_NAME, group: r.GROUP_NAME, station: r.STATION_NAME })),
      };
    }
    res.json({ success: true, data: lineInfoCache.data });
  } catch (err) {
    if (lineInfoCache) return res.json({ success: true, data: lineInfoCache.data, stale: true }); // MES ล่ม → ใช้ชุดเดิม
    fail(res, 502, `ดึง Line / Station จาก MES ไม่ได้: ${err.message}`);
  }
});

// ---------- agent: ส่งสถานะอุปกรณ์ (ทุก 10 วิ + ทันทีที่มีการเปลี่ยน) ----------
//  { agent: { type, version, running }, devices: [{ slot, type, name, address, line, station, sn, model, status, lastRead, extra }] }
//  devices = รายการทั้งหมดของ PC นี้ — slot ที่ไม่อยู่ในรายการ (ลดจำนวนอุปกรณ์) ถูกเอาออก
const DEVICE_FIELDS = ['device_type', 'name', 'address', 'line', 'station', 'sn', 'model', 'status'];

const normDevice = (d) => {
  const slot = asInt(d?.slot);
  if (!slot || slot < 1 || slot > MAX_DEVICES) return null;
  const extra = d.extra && typeof d.extra === 'object' && !Array.isArray(d.extra) ? d.extra : null;
  return {
    slot,
    device_type: normType(d.type),
    name: str(d.name, 100),
    address: str(d.address, 100),
    line: str(d.line, 100),
    station: str(d.station, 100),
    sn: str(d.sn, 200),
    model: str(d.model, 200),
    status: str(d.status, 30),
    last_read: toDate(d.lastRead),
    extra: extra && JSON.stringify(extra).length <= 4000 ? extra : null,
  };
};

// ---------- ค่าตั้งของโปรแกรม (PowerSupplySnMonitor) — แก้ได้ทั้งที่ PC และหน้าเว็บ (rev ใหม่กว่าชนะ) ----------
//  { deviceCount, port, intervalMs, timeoutMs, command, terminator, line, station,
//    devices: [{ slot, enabled, name, ip, mode: 'realtime'|'manual', expectedSn }] }
const MAX_CONFIG_DEVICES = 20;
const TERMINATORS = ['Auto', 'LF', 'CRLF'];
const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const clampInt = (v, min, max, def) => {
  const n = asInt(v);
  return n === null ? def : Math.min(max, Math.max(min, n));
};

// strict = มาจากหน้าเว็บ (IP ของเครื่องที่ใช้ต้องถูกต้อง) / ไม่ strict = PC รายงานมา (เก็บตามจริง)
const normConfig = (c, strict) => {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return { error: 'config ไม่ถูกต้อง' };
  const list = Array.isArray(c.devices) ? c.devices.slice(0, MAX_CONFIG_DEVICES) : [];
  const devices = [];
  for (let i = 0; i < MAX_CONFIG_DEVICES; i++) {
    const d = list.find((x) => asInt(x?.slot) === i + 1) || list[i] || {};
    devices.push({
      slot: i + 1,
      enabled: d.enabled === true,
      name: str(d.name, 100) || '',
      ip: str(d.ip, 64) || '',
      mode: d.mode === 'manual' ? 'manual' : 'realtime',
      expectedSn: str(d.expectedSn, 200) || '',
    });
  }
  const config = {
    deviceCount: clampInt(c.deviceCount, 1, MAX_CONFIG_DEVICES, 4),
    port: clampInt(c.port, 1, 65535, 5025),
    intervalMs: clampInt(c.intervalMs, 200, 60000, 1000),
    timeoutMs: clampInt(c.timeoutMs, 200, 30000, 2000),
    command: str(c.command, 60) || 'Auto',
    terminator: TERMINATORS.includes(c.terminator) ? c.terminator : 'Auto',
    line: str(c.line, 100) || '',
    station: str(c.station, 100) || '',
    devices,
  };
  if (strict) {
    for (const d of devices.slice(0, config.deviceCount)) {
      if (d.enabled && !IPV4.test(d.ip)) return { error: `เครื่อง #${d.slot}: IP "${d.ip}" ไม่ถูกต้อง` };
    }
  }
  return { config };
};

// ---------- คำสั่งจากหน้าเว็บ → PC (long-poll: PC ค้าง GET /commands ไว้ / server ตอบทันทีที่มีคำสั่ง) ----------
//  เก็บในหน่วยความจำ (service chroma process เดียว) — PC ไม่มารับใน 30 วิ = แจ้งผู้สั่งว่าไม่สำเร็จ
const CMD_TTL_MS = 30 * 1000;
const CMD_RESULT_MS = 90 * 1000; // ส่งถึง PC แล้วแต่ไม่ตอบผล (อ่านทุกเครื่อง Manual อาจนาน)
const LONG_POLL_MAX_SEC = 25;
const hubs = new Map(); // agentId → { queue: [], waiters: Set<fn> }
const commands = new Map(); // cmdId → { id, agentId, action, slot, by, byName, timer }

const hubOf = (agentId) => {
  let h = hubs.get(agentId);
  if (!h) hubs.set(agentId, (h = { queue: [], waiters: new Set() }));
  return h;
};
const wakeAgent = (agentId) => {
  const h = hubs.get(agentId);
  if (h) for (const w of [...h.waiters]) w();
};
const commandResult = (cmd, ok, message) => {
  if (!commands.has(cmd.id)) return;
  commands.delete(cmd.id);
  clearTimeout(cmd.timer);
  const h = hubs.get(cmd.agentId);
  if (h) h.queue = h.queue.filter((c) => c.id !== cmd.id);
  const data = { id: cmd.id, agentId: cmd.agentId, action: cmd.action, slot: cmd.slot ?? null, ok: !!ok, message: message || '' };
  if (cmd.by) io.to(userRoom(cmd.by)).emit('equipment_command', data);
  io.emit('equipment_changed', { agentId: cmd.agentId });
};
const enqueueCommand = (agentId, action, slot, user) => {
  const cmd = { id: crypto.randomUUID(), agentId, action, slot: slot ?? null, by: user?.employee_id ?? null, byName: user?.name || '' };
  cmd.timer = setTimeout(() => commandResult(cmd, false, 'PC ไม่ได้รับคำสั่ง (โปรแกรมไม่ได้เปิด / ต่อ server ไม่ได้)'), CMD_TTL_MS);
  commands.set(cmd.id, cmd);
  hubOf(agentId).queue.push(cmd);
  wakeAgent(agentId);
  return cmd;
};

// PC มารับคำสั่ง: ?wait=วินาที (≤25) &rev=rev ค่าตั้งที่ PC มีอยู่ → ค่าตั้งที่หน้าเว็บแก้ใหม่กว่า = ส่งคำสั่ง config ให้
router.get('/api/equipment/commands', authAgent, async (req, res) => {
  const agentId = req.agent.id;
  const wait = clampInt(req.query.wait, 0, LONG_POLL_MAX_SEC, LONG_POLL_MAX_SEC);
  const pcRev = asInt(req.query.rev);

  const take = async () => {
    const out = [];
    if (pcRev !== null) {
      const entry = await getAgent(agentId).catch(() => null);
      const a = entry?.row;
      if (a?.config && (a.config_rev || 0) > pcRev) out.push({ id: `config-${a.config_rev}`, action: 'config', rev: a.config_rev, config: a.config });
    }
    const h = hubOf(agentId);
    for (const c of h.queue.splice(0)) {
      out.push({ id: c.id, action: c.action, slot: c.slot, by: c.byName });
      // ส่งถึง PC แล้ว → รอผล (นานกว่าเดิม)
      clearTimeout(c.timer);
      c.timer = setTimeout(() => commandResult(c, false, 'PC ไม่ตอบผลคำสั่ง'), CMD_RESULT_MS);
    }
    return out;
  };

  let out = await take();
  if (!out.length && wait > 0) {
    const h = hubOf(agentId);
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        h.waiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, wait * 1000);
      h.waiters.add(finish);
      req.on('close', finish);
    });
    if (res.writableEnded || req.destroyed) return;
    out = await take();
  }
  res.json({ success: true, commands: out });
});

// PC ส่งผลคำสั่ง
router.post('/api/equipment/commands/:id/result', authAgent, (req, res) => {
  const id = String(req.params.id);
  if (id.startsWith('config-')) {
    io.emit('equipment_changed', { agentId: req.agent.id });
    return res.json({ success: true });
  }
  const cmd = commands.get(id);
  if (cmd && cmd.agentId === req.agent.id) commandResult(cmd, req.body?.ok === true, str(req.body?.message, 500));
  res.json({ success: true });
});

router.post('/api/equipment/report', authAgent, async (req, res) => {
  const body = req.body || {};
  if (!Array.isArray(body.devices) || body.devices.length > MAX_DEVICES) return fail(res, 400, `devices ต้องเป็น array ไม่เกิน ${MAX_DEVICES} รายการ`);
  const devices = [];
  const seenSlots = new Set();
  for (const raw of body.devices) {
    const d = normDevice(raw);
    if (!d) return fail(res, 400, `slot ต้องเป็นเลข 1-${MAX_DEVICES}`);
    if (seenSlots.has(d.slot)) return fail(res, 400, `slot ${d.slot} ซ้ำ`);
    seenSlots.add(d.slot);
    devices.push(d);
  }
  const a = req.agent;
  const now = new Date();
  const info = {
    agent_type: str(body.agent?.type, 40),
    version: str(body.agent?.version, 40),
    running: body.agent?.running !== false,
    ip: str(getClientIp(req), 64),
    // Line / Station ของ PC (ตั้งที่โปรแกรม ครั้งเดียวทั้งเครื่อง) — โปรแกรมรุ่นเก่าไม่ส่ง = ใช้ของอุปกรณ์ตัวแรก
    line: str(body.agent?.line, 100) ?? devices[0]?.line ?? null,
    station: str(body.agent?.station, 100) ?? devices[0]?.station ?? null,
    capabilities: Array.isArray(body.agent?.capabilities)
      ? body.agent.capabilities.map((x) => str(x, 20)).filter(Boolean).slice(0, 20)
      : null,
  };
  // ค่าตั้งที่ PC รายงาน — เก็บเมื่อ rev ใหม่กว่าที่มี (หน้าเว็บแก้ใหม่กว่า = ไม่ทับ, PC จะได้ค่านั้นตอนรับคำสั่ง)
  const pcRev = asInt(body.configRev);
  const pcConfig = body.config && pcRev !== null && pcRev > (a.config_rev || 0) ? normConfig(body.config, false).config : null;

  const client = await pool.connect().catch(() => null);
  if (!client) return fail(res, 503, 'ต่อ Database ไม่ได้');
  let changed = false;
  try {
    await client.query('BEGIN');
    const { rows: existing } = await client.query(
      `SELECT * FROM ${T}.equipment_devices WHERE agent_id = $1 FOR UPDATE`, [a.id]
    );
    const bySlot = new Map(existing.map((r) => [r.slot, r]));
    const hist = (d, event, old = {}) =>
      client.query(
        `INSERT INTO ${T}.equipment_history
          (at, agent_id, agent_name, slot, device_type, name, address, event, old_sn, new_sn, old_line, new_line, old_station, new_station)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [now, a.id, a.name, d.slot, d.device_type, d.name, d.address, event,
          old.sn ?? null, event === 'removed' ? null : d.sn, old.line ?? null, event === 'removed' ? null : d.line,
          old.station ?? null, event === 'removed' ? null : d.station]
      );

    for (const d of devices) {
      const old = bySlot.get(d.slot);
      bySlot.delete(d.slot);
      if (!old) {
        await client.query(
          `INSERT INTO ${T}.equipment_devices
            (agent_id, slot, device_type, name, address, line, station, sn, model, status, extra, last_read, last_seen, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)`,
          [a.id, d.slot, d.device_type, d.name, d.address, d.line, d.station, d.sn, d.model, d.status, d.extra, d.last_read, now]
        );
        if (d.sn) await hist(d, 'first_seen'); // ยังอ่าน SN ไม่ได้ = บันทึกตอนอ่านได้ครั้งแรก
        changed = true;
        continue;
      }
      // อ่าน SN ไม่ได้ (offline) → คง SN / model เดิม ไม่นับเป็น SN เปลี่ยน
      if (!d.sn) d.sn = old.sn;
      if (!d.model) d.model = old.model;
      if (old.sn && d.sn && old.sn !== d.sn) await hist(d, 'sn_changed', { sn: old.sn, line: old.line, station: old.station });
      else if (!old.sn && d.sn) await hist(d, 'first_seen');
      if ((old.line || null) !== d.line || (old.station || null) !== d.station) {
        await hist(d, 'moved', { sn: old.sn, line: old.line, station: old.station });
      }
      const diff = DEVICE_FIELDS.some((f) => (old[f] ?? null) !== (d[f] ?? null)) ||
        JSON.stringify(old.extra ?? null) !== JSON.stringify(d.extra ?? null);
      const seenDue = !old.last_seen || now - new Date(old.last_seen) >= SEEN_WRITE_MS;
      if (diff || seenDue) {
        await client.query(
          `UPDATE ${T}.equipment_devices SET device_type=$3, name=$4, address=$5, line=$6, station=$7, sn=$8, model=$9, status=$10,
             extra=$11, last_read=COALESCE($12, last_read), last_seen=$13, updated_at = CASE WHEN $14 THEN $13 ELSE updated_at END
           WHERE agent_id = $1 AND slot = $2`,
          [a.id, d.slot, d.device_type, d.name, d.address, d.line, d.station, d.sn, d.model, d.status, d.extra, d.last_read, now, diff]
        );
      }
      if (diff) changed = true;
    }

    for (const old of bySlot.values()) {
      await client.query(`DELETE FROM ${T}.equipment_devices WHERE agent_id = $1 AND slot = $2`, [a.id, old.slot]);
      await hist({ slot: old.slot, device_type: old.device_type, name: old.name, address: old.address }, 'removed',
        { sn: old.sn, line: old.line, station: old.station });
      changed = true;
    }

    const capsJson = info.capabilities ? JSON.stringify(info.capabilities) : null;
    const agentDiff = info.agent_type !== a.agent_type || info.version !== a.version || info.running !== a.running || info.ip !== a.ip ||
      info.line !== (a.line ?? null) || info.station !== (a.station ?? null) ||
      capsJson !== (a.capabilities ? JSON.stringify(a.capabilities) : null);
    if (pcConfig) {
      // WHERE config_rev < $3 กันทับค่าที่หน้าเว็บเพิ่งบันทึกพร้อมกัน
      await client.query(
        `UPDATE ${T}.equipment_agents SET config = $2, config_rev = $3 WHERE id = $1 AND config_rev < $3`,
        [a.id, JSON.stringify(pcConfig), pcRev]
      );
      changed = true;
    }
    if (agentDiff || pcConfig || !a.last_seen || now - new Date(a.last_seen) >= SEEN_WRITE_MS) {
      await client.query(
        `UPDATE ${T}.equipment_agents SET agent_type=$2, version=$3, running=$4, ip=$5, last_seen=$6, line=$7, station=$8, capabilities=$9
          WHERE id = $1`,
        [a.id, info.agent_type, info.version, info.running, info.ip, now, info.line, info.station, capsJson]
      );
      forgetAgent(a.id);
      if (agentDiff || !a.last_seen || now - new Date(a.last_seen) >= ONLINE_MS) changed = true; // เพิ่งกลับมา online
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('equipment report:', err);
    return fail(res, 500, 'บันทึกข้อมูลไม่ได้');
  } finally {
    client.release();
  }
  if (changed) io.emit('equipment_changed', { agentId: a.id });
  // configRev = rev ค่าตั้งที่ server มี → PC ที่แก้ค่าเองใช้เลขต่อจากนี้ (กันเลขชนกับที่หน้าเว็บแก้)
  res.json({ success: true, agentId: a.id, name: a.name, configRev: Math.max(a.config_rev || 0, pcConfig ? pcRev : 0) });
});

// ---------- หน้าเว็บ (admin, me) ----------
router.get('/api/equipment', auth, async (req, res) => {
  const type = req.query.type ? normType(req.query.type) : null;
  try {
    const [agents, devices, types] = await Promise.all([
      pool.query(`SELECT * FROM ${T}.equipment_agents ORDER BY name, id`),
      pool.query(
        `SELECT * FROM ${T}.equipment_devices WHERE ($1::text IS NULL OR device_type = $1) ORDER BY line NULLS LAST, station NULLS LAST, agent_id, slot`,
        [type]
      ),
      pool.query(`SELECT DISTINCT device_type FROM ${T}.equipment_devices ORDER BY 1`),
    ]);
    res.json({
      success: true,
      agents: agents.rows.map(publicAgent),
      devices: devices.rows.map(publicDevice),
      types: types.rows.map((r) => r.device_type),
    });
  } catch (err) {
    console.error('equipment list:', err);
    fail(res, 500, 'อ่านรายการอุปกรณ์ไม่ได้');
  }
});

router.get('/api/equipment/history', auth, async (req, res) => {
  const to = toDate(req.query.to) || new Date();
  const from = toDate(req.query.from) || new Date(to.getTime() - 30 * 86400000);
  if (from > to || to - from > MAX_HISTORY_DAYS * 86400000) return fail(res, 400, `ช่วงวันที่ต้องไม่เกิน ${MAX_HISTORY_DAYS} วัน`);
  const type = req.query.type ? normType(req.query.type) : null;
  const sn = str(req.query.sn, 200);
  const line = str(req.query.line, 100);
  const limit = Math.min(2000, Math.max(1, asInt(req.query.limit) || 500));
  try {
    const { rows } = await pool.query(
      `SELECT * FROM ${T}.equipment_history
        WHERE at BETWEEN $1 AND $2
          AND ($3::text IS NULL OR device_type = $3)
          AND ($4::text IS NULL OR new_sn ILIKE '%' || $4 || '%' OR old_sn ILIKE '%' || $4 || '%')
          AND ($5::text IS NULL OR new_line = $5 OR old_line = $5)
        ORDER BY at DESC, id DESC LIMIT $6`,
      [from, to, type, sn, line, limit]
    );
    res.json({
      success: true,
      history: rows.map((h) => ({
        id: Number(h.id), at: h.at, agentId: h.agent_id, agentName: h.agent_name, slot: h.slot, type: h.device_type,
        name: h.name, address: h.address, event: h.event,
        oldSn: h.old_sn, newSn: h.new_sn, oldLine: h.old_line, newLine: h.new_line, oldStation: h.old_station, newStation: h.new_station,
      })),
    });
  } catch (err) {
    console.error('equipment history:', err);
    fail(res, 500, 'อ่านประวัติไม่ได้');
  }
});

// ลงทะเบียน PC → Agent ID + API key (แสดงครั้งเดียว)
router.post('/api/equipment/agents', auth, async (req, res) => {
  const name = str(req.body?.name, 100);
  if (!name) return fail(res, 400, 'ต้องตั้งชื่อ PC');
  const apiKey = newApiKey();
  try {
    const { rows } = await pool.query(
      `INSERT INTO ${T}.equipment_agents (name, api_key_enc, created_by) VALUES ($1, $2, $3) RETURNING *`,
      [name, encryptKey(apiKey), req.user.employee_id]
    );
    io.emit('equipment_changed', { agentId: rows[0].id });
    res.json({ success: true, agent: publicAgent(rows[0]), apiKey });
  } catch (err) {
    console.error('equipment add agent:', err);
    fail(res, 500, 'ลงทะเบียนไม่ได้');
  }
});

router.put('/api/equipment/agents/:id', auth, wrap(async (req, res) => {
  const name = str(req.body?.name, 100);
  if (!name) return fail(res, 400, 'ต้องตั้งชื่อ PC');
  const { rows } = await pool.query(
    `UPDATE ${T}.equipment_agents SET name = $2 WHERE id = $1 RETURNING *`,
    [asInt(req.params.id), name]
  );
  if (!rows[0]) return fail(res, 404, 'ไม่พบ PC นี้');
  forgetAgent(rows[0].id);
  io.emit('equipment_changed', { agentId: rows[0].id });
  res.json({ success: true, agent: publicAgent(rows[0]) });
}));

// แก้ค่าตั้งของโปรแกรมจากหน้าเว็บ — baseRev ต้องตรงกับที่เก็บ (มีคนแก้ก่อน = 409) / PC ได้ค่าใหม่ตอนมารับคำสั่ง (ปิดอยู่ = ตอนเปิดครั้งถัดไป)
router.put('/api/equipment/agents/:id/config', auth, wrap(async (req, res) => {
  const id = asInt(req.params.id);
  const { config, error } = normConfig(req.body?.config, true);
  if (error) return fail(res, 400, error);
  const baseRev = asInt(req.body?.baseRev);
  const { rows: cur } = await pool.query(`SELECT config, config_rev FROM ${T}.equipment_agents WHERE id = $1`, [id]);
  if (!cur[0]) return fail(res, 404, 'ไม่พบ PC นี้');
  if (!cur[0].config) return fail(res, 409, 'PC นี้ยังไม่เคยส่งค่าตั้งมา — อัปเดตโปรแกรมบน PC เป็นรุ่นใหม่ก่อน');
  const { rows } = await pool.query(
    `UPDATE ${T}.equipment_agents SET config = $2, config_rev = config_rev + 1 WHERE id = $1 AND config_rev = $3 RETURNING *`,
    [id, JSON.stringify(config), baseRev]
  );
  if (!rows[0]) return fail(res, 409, 'ค่าตั้งถูกแก้ไปแล้ว (ที่ PC หรือคนอื่น) — โหลดใหม่แล้วแก้อีกครั้ง');
  forgetAgent(id);
  wakeAgent(id);
  io.emit('equipment_changed', { agentId: id });
  console.log(`equipment: ${req.user.employee_id} แก้ค่าตั้ง PC ${id} → rev ${rows[0].config_rev}`);
  res.json({ success: true, agent: publicAgent(rows[0]) });
}));

// สั่ง PC: read (เครื่อง Manual: เชื่อมต่อ → อ่าน SN → ตัดการเชื่อมต่อ, slot ว่าง = ทุกเครื่อง Manual) / start / stop (เครื่อง Realtime)
//  ผลส่งกลับทาง socket equipment_command ไปที่ห้องของผู้สั่ง
router.post('/api/equipment/agents/:id/command', auth, wrap(async (req, res) => {
  const id = asInt(req.params.id);
  const action = String(req.body?.action || '');
  if (!['read', 'start', 'stop'].includes(action)) return fail(res, 400, 'action ต้องเป็น read / start / stop');
  const slot = req.body?.slot === undefined || req.body?.slot === null ? null : asInt(req.body.slot);
  const { rows } = await pool.query(`SELECT * FROM ${T}.equipment_agents WHERE id = $1`, [id]);
  const a = rows[0];
  if (!a) return fail(res, 404, 'ไม่พบ PC นี้');
  if (!publicAgent(a).online) return fail(res, 409, 'PC นี้ offline (โปรแกรมไม่ได้เปิด / ต่อ server ไม่ได้)');
  if (!Array.isArray(a.capabilities) || !a.capabilities.includes(action)) {
    return fail(res, 409, 'โปรแกรมบน PC นี้ยังไม่รองรับคำสั่งจากเว็บ — อัปเดตโปรแกรมเป็นรุ่นใหม่');
  }
  if (action === 'read') {
    const { rows: dev } = await pool.query(
      `SELECT slot FROM ${T}.equipment_devices WHERE agent_id = $1 AND extra->>'mode' = 'manual' AND ($2::int IS NULL OR slot = $2)`,
      [id, slot]
    );
    if (!dev.length) return fail(res, 400, slot ? `เครื่อง #${slot} ไม่ได้ตั้งเป็นโหมดกดอ่าน (Manual)` : 'PC นี้ไม่มีเครื่องโหมดกดอ่าน (Manual)');
  }
  const cmd = enqueueCommand(id, action, slot, req.user);
  console.log(`equipment: ${req.user.employee_id} สั่ง ${action}${slot ? ` #${slot}` : ''} ที่ PC ${id}`);
  res.json({ success: true, id: cmd.id });
}));

// สร้าง key ใหม่ — key เดิมใช้ไม่ได้ทันที (ผูกเครื่องเดิมไว้เหมือนเดิม)
router.post('/api/equipment/agents/:id/rotate-key', auth, wrap(async (req, res) => {
  const apiKey = newApiKey();
  const { rows } = await pool.query(
    `UPDATE ${T}.equipment_agents SET api_key_enc = $2 WHERE id = $1 RETURNING *`,
    [asInt(req.params.id), encryptKey(apiKey)]
  );
  if (!rows[0]) return fail(res, 404, 'ไม่พบ PC นี้');
  forgetAgent(rows[0].id);
  res.json({ success: true, agent: publicAgent(rows[0]), apiKey });
}));

// ปลดผูกเครื่อง — เครื่องถัดไปที่ส่งด้วย key นี้จะถูกผูกแทน (ใช้ตอนเปลี่ยนคอม)
router.post('/api/equipment/agents/:id/unbind', auth, wrap(async (req, res) => {
  const { rows } = await pool.query(
    `UPDATE ${T}.equipment_agents SET machine_id = NULL, machine_name = NULL WHERE id = $1 RETURNING *`,
    [asInt(req.params.id)]
  );
  if (!rows[0]) return fail(res, 404, 'ไม่พบ PC นี้');
  forgetAgent(rows[0].id);
  io.emit('equipment_changed', { agentId: rows[0].id });
  res.json({ success: true, agent: publicAgent(rows[0]) });
}));

// ลบ PC (อุปกรณ์ของ PC นี้หายจากตาราง / ประวัติยังอยู่)
router.delete('/api/equipment/agents/:id', auth, async (req, res) => {
  const id = asInt(req.params.id);
  const client = await pool.connect().catch(() => null);
  if (!client) return fail(res, 503, 'ต่อ Database ไม่ได้');
  try {
    await client.query('BEGIN');
    const { rows: a } = await client.query(`SELECT * FROM ${T}.equipment_agents WHERE id = $1 FOR UPDATE`, [id]);
    if (!a[0]) {
      await client.query('ROLLBACK');
      return fail(res, 404, 'ไม่พบ PC นี้');
    }
    await client.query(
      `INSERT INTO ${T}.equipment_history (agent_id, agent_name, slot, device_type, name, address, event, old_sn, old_line, old_station)
       SELECT agent_id, $2, slot, device_type, name, address, 'removed', sn, line, station FROM ${T}.equipment_devices WHERE agent_id = $1`,
      [id, a[0].name]
    );
    await client.query(`DELETE FROM ${T}.equipment_agents WHERE id = $1`, [id]); // devices ลบตาม (CASCADE)
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('equipment delete agent:', err);
    return fail(res, 500, 'ลบไม่ได้');
  } finally {
    client.release();
  }
  forgetAgent(id);
  io.emit('equipment_changed', { agentId: id });
  res.json({ success: true });
});

export default router;
