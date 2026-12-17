# CLAUDE.md — กติกาการทำงานในโปรเจกต์ Automation Dashboard

## ✅ แก้โค้ดเสร็จทุกครั้ง ต้อง commit + push ขึ้น GitHub

ระบบจริงรันอยู่บน server อีกเครื่อง (`10.204.206.1` ที่ `C:\Website\Automation 1.0.1`)
และ server ดึงโค้ดจาก GitHub ด้วย `git pull` ไม่ใช้วิธีก็อปไฟล์ทีละไฟล์อีกแล้ว
(เคยลืมก็อป `src/api/middleware/auth.js` จน server เปิดไม่ขึ้น)

**ก่อนเริ่มแก้ทุกครั้ง** ให้ `git pull` ก่อน เพราะอาจมีคนแก้บน server แล้ว push ขึ้นมา
(เครื่อง dev ถ้า `git` ไม่อยู่ใน PATH ให้ใช้ `& "$env:ProgramFiles\Git\cmd\git.exe"`)

ขั้นตอนหลังแก้เสร็จ:

1. ตรวจ syntax ไฟล์ที่แก้ (`node --check <ไฟล์>.js` สำหรับฝั่ง API, `npx eslint <ไฟล์>.jsx` สำหรับหน้าเว็บ)
2. `git status` แล้วดูให้แน่ใจว่า **ไม่มีไฟล์ลับ** ติดไปด้วย (ดูหัวข้อด้านล่าง)
3. `git add` เฉพาะไฟล์ที่เกี่ยวข้อง
4. `git commit` พร้อมข้อความที่บอกว่าแก้อะไร เพราะอะไร (ภาษาไทยได้)
5. `git push`
6. แจ้งผู้ใช้ว่า push แล้ว พร้อมบอกขั้นตอนอัปเดตบน server (ด้านล่าง)
   และถ้ามีอะไรที่ต้องทำเพิ่มบน server (เช่น ค่าใหม่ใน `.env`, `npm install`, รัน SQL) ต้องบอกให้ชัด

ถ้า push ไม่ได้ (ยังไม่มี remote, ไม่มีสิทธิ์, conflict) ให้แจ้งผู้ใช้ตรง ๆ ห้ามข้ามไปเงียบ ๆ

## 🔒 ห้ามขึ้น GitHub เด็ดขาด

- `.env` และ `.env.*` (มี `JWT_SECRET`, รหัสผ่าน DB, Azure ID)
- `*.bak` (ไฟล์สำรองเก่ามี secret เดิมอยู่)
- `uploads/`, `browser_profile/`, `release/`, `node_modules/`
- รหัสผ่าน / token / connection string ที่เขียนไว้ในโค้ด ถ้าเจอให้ย้ายไป `.env` ก่อน commit

ทั้งหมดนี้อยู่ใน `.gitignore` แล้ว แต่ต้องเช็ก `git status` ทุกครั้งก่อน commit

## 🖥️ อัปเดตบน server (บอกผู้ใช้ทุกครั้งหลัง push)

```powershell
cd "C:\Website\Automation 1.0.1"
git pull
```

จากนั้น restart:

- แก้ฝั่ง API → กด **Restart เฉพาะส่วนที่แก้** ใน launcher (ดูตาราง "backend แยกเป็นหลาย service" ด้านล่างว่าไฟล์ไหนอยู่ส่วนไหน)
  เช่น แก้ `routes/mes.js` → Restart "MES Update" อย่างเดียว / แก้ `src/api/lib/**` ที่ใช้ร่วมกัน → Restart ทุกส่วนที่ import ไฟล์นั้น (ไม่แน่ใจ = Stop ทั้งหมด → Start ทั้งหมด)
- แก้ `launcher-main.cjs` / `launcher.html` → ปิด launcher แล้วเปิดใหม่
  - เปิดแบบไม่ต้อง build: `npm run start:launcher`
  - ใช้ `.exe`: `npm run build:launcher:dir` → `release\win-unpacked\Automation Server Control.exe` (ใช้ Electron ใน node_modules ไม่ต้องโหลดจากเน็ต)
    (`npm run build:launcher` แบบ portable ต้องโหลด NSIS จาก GitHub — เน็ตบน server ตัด ECONNRESET ใช้ไม่ได้)
  - `.exe` ตัวเก่าที่ build ก่อนแยก service ห้ามใช้ (มี launcher เก่าฝังอยู่)
- แก้หน้าเว็บ (`src/components/**`, `src/pages/**` ฯลฯ) → กด **Restart ที่ "หน้าเว็บ (Vite)"** ใน launcher
  (build ใหม่ขณะเว็บเดิมยังเปิดอยู่ แล้วสลับ — ดับแค่ ~2 วินาที / build ไม่ผ่าน = เว็บเดิมใช้ต่อ) แล้วผู้ใช้กดรีเฟรชหน้าเว็บ
  ถ้าไม่ใช้ launcher: `npm run start:web`
  แก้หน้า /MES (`src/components/mes/**`) → Restart "หน้าเว็บ (Vite)" ให้เสร็จก่อน แล้ว Restart "หน้า MES /MES (5174)" (5174 ไม่อัปเดตตาม 5173 เอง)
- แก้ `services.json` (port / path) → Stop ทั้งหมด แล้วปิดเปิด launcher ใหม่ (ไม่ต้อง build .exe ใหม่)
- มี package ใหม่ใน `package.json` → `npm install` ก่อน restart

## ✏️ ถ้าแก้โค้ดบน server โดยตรง → push กลับขึ้น GitHub

ตั้งชื่อผู้ commit ครั้งแรกครั้งเดียว:

```powershell
git config --global user.name "ชื่อของคุณ"
git config --global user.email "อีเมลของคุณ"
```

แก้เสร็จ วางทั้งก้อนนี้ใน PowerShell (จะถามว่าแก้อะไร แล้ว push ให้เลย):

```powershell
cd "C:\Website\Automation 1.0.1"
$msg = Read-Host "แก้อะไร (ข้อความ commit)"
git pull --rebase --autostash
git add -A
git status --short
git commit -m "[server] $msg"
git push
```

## 🗂️ หน้าเว็บ ↔ API (แยกโฟลเดอร์ตามเรื่อง)

หน้าเว็บอยู่ที่ `src/components/<เรื่อง>/` ส่วน API อยู่ที่ `src/api/routes/` (ฟังก์ชันที่ใช้ร่วมกันอยู่ `src/api/lib/`)
เพิ่มหน้าใหม่ให้วางในโฟลเดอร์ของเรื่องนั้น ถ้าเป็นเรื่องใหม่ให้สร้างโฟลเดอร์ใหม่

| โฟลเดอร์หน้าเว็บ | หน้า | API (`src/api/routes/`) |
|---|---|---|
| `lines/` | LinesAndStation | `lines.js`, `stations.js` |
| `operators/` | OperatorContent, PhotoOperator | `operators.js`, `operatorData.js` (+ คะแนน Excel ใน `excelGraph.js`) |
| `layout/` | LayoutViewerContent, LayoutEditorContent | `layout.js`, `stationAssignments.js` |
| `tasks/` | TaskContent, RepairTaskContent, KnowledgeContent | `tasks.js` |
| `pm/` | DailyCheckList, PmChecklistBuilder | `pmChecklist.js` |
| `excel/` | ExcelSearchContent, AutoTriggerExcel | `excelConfigs.js`, `excelGraph.js` |
| `plc/` | StepCustom | `plc.js` |
| `users/` | UserManagementContent, AuditLogContent | `users.js`, `auth.js` |
| `mes/` | MesUpdate (+ `pages/MesLogin.jsx`), MesOutputContent (แท็บ MES Output ใน Home), MesTerminalsContent (แท็บ MES Terminals) | `mes.js` + `lib/mesClient.js`, `lib/mesLog.js`, `lib/operatorExams.js`, `lib/mesTerminals.js`, `lib/mesAnnouncements.js` (+ `src/shared/mesTerminalConfig.js`) |
| `dashboard/` | OverallContent (ภาพรวม ดึงหลายเรื่อง), ApiDocContent (คู่มือ API) | หลายไฟล์ |
| `defects/` | DefectCodeContent (อาการงานเสีย), DefectHistoryContent (ประวัติงานเสีย) | `defects.js` |
| `common/` | NotificationBell, DarkModeToggle | `notifications.js` |
| `chroma/` | ChromaPage (แท็บ "Test Config" ใน Home + หน้าเต็ม `/chroma`), ChromaSteps, ChromaTest, ChromaPlcOee, ChromaHistory, WaveChart, ThermistorPanel | `chroma.js` + `lib/chromaStation.js`, `lib/chromaProxyRules.js` |
| `equipment/` | SerialNumberControl (แท็บ "Serial Number Control" ใน Home) | `equipment.js` (service chroma 5006) |

หน้าหลัก (`src/pages/Home.jsx`) เป็นตัวโหลดหน้าเหล่านี้ / `src/pages/Login.jsx` ใช้ `auth.js`

## 📌 ข้อมูลระบบที่ควรรู้

- **backend แยกเป็นหลาย service** (process แยกกัน ส่วนหนึ่งดับ / รีสตาร์ท ส่วนอื่นยังทำงาน) — ตารางกลางอยู่ที่ `services.json`
  entry แต่ละตัวที่ `src/api/services/<id>.js` (ใช้ `createServiceApp` / `listenService` ใน `src/api/lib/service.js`)

  | Port | id | ไฟล์ (`src/api/routes/`) | เปิดให้ |
  |---|---|---|---|
  | **5000** | data | `lines`, `stations`, `layout`, `stationAssignments`, `operators`, `operatorData`, `plc`, `staticFiles` + `initDatabase()` | ทั้ง LAN (.NET เรียก `/api/plc/sequence/*`, เว็บ OI เรียก `/api/operator-data`) |
  | 5001 | auth | `auth`, `users` | ภายในเครื่อง |
  | 5002 | realtime | socket.io (`lib/realtime.js`) | ภายในเครื่อง |
  | 5003 | graph | `excelGraph`, `excelConfigs` (Microsoft Graph token อยู่ที่นี่ตัวเดียว) | ภายในเครื่อง |
  | 5004 | mes | `mes` | ภายในเครื่อง |
  | 5005 | work | `tasks`, `pmChecklist`, `notifications` + `jobs/pdCallMeEscalation.js` | ภายในเครื่อง |
  | 5006 | chroma | `chroma` (Chroma Tester: proxy ไปคอมเทส + รับ log / ผลเทส / OEE), `equipment` (อุปกรณ์ที่มี SN) | ภายในเครื่อง |

  - service ภายในเครื่อง bind `127.0.0.1` เข้าได้ผ่านหน้าเว็บ 5173 หรือผ่าน 5000 เท่านั้น
  - port 5000 **ส่งต่อ** path ของ service อื่นให้ (`forwardToOtherServices`) โปรแกรมเก่าที่เรียก `:5000/api/...` ตรงจึงยังใช้ได้ / ปลายทางปิด = 503
  - service คุยกันเอง: `serviceUrl('<id>')` (`lib/serviceMap.js`) เช่น อ่านคะแนน Excel → `serviceUrl('graph')/publics/excel-scores`
  - realtime: route ทุกตัวใช้ `io.emit(...)` / `io.to(room).emit(...)` จาก `lib/realtime.js` ได้เหมือนเดิม — ส่ง HTTP ไปที่ service realtime ให้ (`POST /internal/emit`, key คำนวณจาก `JWT_SECRET`)
    ห้องที่มี: `user:<employee_id>` (`userRoom()`), `device:<deviceId>` / เตะ session: `kickOtherSessions`, `logoutDevice` / ห้ามใช้ `deviceSessions` ตรง (อยู่ใน process realtime เท่านั้น)
  - เพิ่ม route ใหม่: ใส่ใน service ของเรื่องนั้น + ถ้า path ขึ้นต้นใหม่ ต้องเพิ่มใน `prefixes` ของ `services.json` (ไม่งั้นจะไปตกที่ data 5000)
  - launcher: Start / Stop / Restart ทีละส่วน, เช็ค `GET /internal/health` ทุก 5 วินาที, ดับเอง = เปิดใหม่ใน 3 วินาที (เกิน 5 ครั้งใน 2 นาที = หยุด สถานะแดง)
  - โหมดรวม (ฉุกเฉิน / ทดสอบ): `npm run api:single` = `node src/api/server.js` ทุกอย่างใน 5000 ตัวเดียว (ห้ามรันพร้อม launcher) + หน้าเว็บต้องรันด้วย `API_MODE=single`
  - เครื่อง dev: `npm run api:all` (เปิดทุก service) + `npm run dev` / เครื่อง dev ไม่มี Database (อยู่บน server) API ที่ใช้ DB จะตอบ 500 เป็นเรื่องปกติ
- หน้าเว็บ port **5173** (https) proxy แต่ละ path ไป service ตาม `services.json` (`vite.config.js` สร้าง `apiProxy` จากไฟล์นี้)
  - บน server: launcher รัน `vite build` แล้ว `vite preview` (โหมดใช้งานจริง ไม่มี source map)
  - บนเครื่อง dev: `npm run dev` ได้ตามปกติ (proxy ชุดเดียวกัน)
- อัปโหลดไฟล์รับเฉพาะรูป JPG/PNG/WEBP/GIF ไม่เกิน 20MB (`src/api/lib/uploads.js`), body JSON ไม่เกิน 20MB
- สิทธิ์ตรวจจาก role ใน DB เสมอ (`authenticateToken` ใน `src/api/middleware/auth.js`) ไม่เชื่อ role ใน JWT
- 1 บัญชี ใช้ได้ 1 session (`current_session_token`) login ที่ใหม่จะเตะเครื่องเก่าออก
- **Lines & Station** (`LinesAndStation.jsx`): Line / Station ดึงจาก MES (`/api/mes/lineinfo`) ไม่สร้าง / ลบเองแล้ว — Line / Station ใน DB ที่ไม่มีใน MES ไม่แสดง
  database เก็บแค่หัวหน้า Line (`line_owners`) และข้อสอบของ Station (`station_exams`, ใช้ชื่อ Station ของ MES เป็น id)
  บันทึกครั้งแรกสร้างแถวใน `lines` / `station` ให้อัตโนมัติ + sync `line_stations` ตาม MES
- Daily PM Checklist: API `src/api/routes/pmChecklist.js`, ตาราง `automation_lines.pm_*` (สร้างอัตโนมัติใน `db.js`)
  - หน้า `DailyCheckList.jsx` (กรอก/ประวัติ/อนุมัติ) และ `PmChecklistBuilder.jsx` (สร้างแม่แบบ: admin, me)
  - ผู้อนุมัติ: ตำแหน่ง Line (owner/leader/supervisor จาก `line_owners`) หรือ role (me/ie/q/pd/admin), Admin อนุมัติแทนได้ทุกขั้น
- MES Update: เปิดที่ `https://10.204.206.1:5174/MES` (ไม่มีเมนูใน dashboard) หน้า login `src/pages/MesLogin.jsx`,
  - **port 5174** = `vite preview` ตัวที่ 2 จากสำเนา `dist-mes` (build เดียวกับ 5173, `mesWeb` ใน `services.json`, launcher แถว "หน้า MES /MES (5174)")
    5174 ใช้สำเนา `dist-mes` ของตัวเอง → Restart "หน้าเว็บ (Vite)" = build + สลับเฉพาะ 5173 (5174 ไม่ดับ)
    อัปเดต 5174 เป็นรุ่นล่าสุด = กด Restart แถว "หน้า MES /MES (5174)" (ก็อป `dist` → `dist-mes`, ไม่ build ใหม่ / ดับเองแล้วเปิดใหม่ = ใช้ `dist-mes` เดิม)
    แก้หน้า /MES = Restart หน้าเว็บ (Vite) ก่อน แล้วค่อย Restart 5174 · Start ทั้งหมด = build แล้วก็อปให้เอง / API ผ่าน proxy ชุดเดียวกัน
  - **TEMP ย้าย 5173 → 5174** (`src/components/mes/update/migratePort.js`, ถอดได้ภายหลัง: ลบไฟล์ + import ใน `src/main.jsx` + `useMoveToMesPort` ใน `MesUpdate.jsx`):
    เปิด 5173/MES → ย้ายไป 5174 เองตอนว่าง พร้อม localStorage `deviceId` / `isDarkMode` / `mes*` ทาง `#mesmigrate=` (ไม่รวม token dashboard)
    5174 รับค่าเฉพาะเมื่อยังไม่มีค่า `mes*` · ย้ายเมื่อ 5174 เข้าถึงได้ + (ถ้าใช้ Bridge) Bridge `/health` มี `:5174` ใน `origins` (Bridge 1.5.0)
    Scanner COM: สิทธิ์ผูก port → ที่ 5174 กดปุ่ม "เชื่อมต่อ Scanner (เลือก COM)" ข้างสถานะเครื่องสแกน 1 ครั้ง
  หน้าใช้งาน `src/components/mes/MesUpdate.jsx`, API `src/api/routes/mes.js` — **ไม่ใช้ Database เอง** (อาการ / ประวัติงานเสียอยู่ที่ service data เรียกผ่าน `internalFetch`)
  - operator login ด้วยรหัสพนักงาน ต้องเคยทำข้อสอบ (มีรหัสในไฟล์ Excel คะแนนสอบไฟล์ใดก็ได้ใน `auth.excel_configs`
    ฟังก์ชัน `findOperatorExams` ใน `src/api/lib/operatorExams.js`, เรียกตรงได้ที่ `/api/operator-exam-check?employee_id=`)
    ถ้าเครื่องนั้นตั้ง **เกณฑ์ความสามารถ** (`mesQualStations` = Line / Station จาก MES, ข้อสอบตั้งในหน้า Lines & Station) operator ต้องผ่านข้อสอบบังคับ + คะแนนขั้นต่ำ
    ของ **ทุก** station ที่ตั้ง (`checkOperatorQualification` ใน `operatorExams.js`, เกณฑ์จาก `automation_lines.station_exams`) — ไม่ตั้ง = เช็คแบบเดิม
    station ที่ตั้งเกณฑ์แต่ไม่มีข้อสอบบังคับเลย = ต้องเคยทำข้อสอบอย่างน้อย 1 ไฟล์ (กัน login ด้วยรหัสอะไรก็ได้)
    ได้ token แยก (`kind: mes_operator`) หมดอายุ 07:40 / 19:40 (login ก่อนเปลี่ยนกะไม่ถึง 15 นาที = ใช้ได้ถึงรอบถัดไป)
    token dashboard ที่ค้างบนเครื่องหน้าไลน์หลุด / ถูกเตะ = ล้างเฉย ๆ ไม่พาออกจากหน้า /MES (`AppRoutes.jsx` performLogout)
  - เรียก MES ที่ `MES_API_BASE` (default `http://10.204.212.22:5207`) ผ่าน `src/api/lib/mesClient.js`
    ถ้าตั้งเป็น https (เช่น `https://thwgrd6agv` เดิม, cert self-signed CN 10.204.212.28 หมดอายุ 26 มี.ค. 2027) → **pin** SHA-256 (`MES_CERT_SHA256` ใน `config.js`, เปลี่ยนได้ใน `.env`, หลายค่าคั่น `,`)
    cert ไม่ตรง = ตอบ 502 "certificate ของ MES ... ไม่ตรง" พร้อม SHA-256 ที่ได้ — MES เปลี่ยน cert ต้องอัปเดตค่านี้ / ห้ามปิดการตรวจ TLS
    ดู Line / Station / WO (lineinfo, molist) ใช้รหัสกลาง `MES_QUERY_EMP_NO` (default 86727533) / routing-update ใช้รหัส operator ที่ login
    ส่งแต่ละ station: POST /api/mes/tdc/routing-check (ต้อง OK) แล้วค่อย POST /api/mes/tdc/typed/routing-update (testData "")
    รูปแบบ routing-update: `SN}MO}MODEL}LINE}SECTION}GROUP}STATION}}PASS|FAIL}EMPNO}1` (`buildRoutingRow`) สแกนปกติส่ง PASS / ส่ง FAIL ได้ทางปุ่ม "งานเสีย" เท่านั้น (ด้านล่าง)
  - รับ QR จาก Keyence: **PC หน้าไลน์ต่อเครื่องสแกนเอง** ผ่านโปรแกรม MES Bridge (`tools/mes-bridge/mes-bridge.cjs`,
    เปิดด้วย `start-mes-bridge.bat`, ต้องมี Node.js ไม่ต้องลง package) ฟังที่ `http://127.0.0.1:18080` หน้าเว็บเรียกตรง
    (เครื่องสแกนอยู่ network ของ PC นั้น เช่น 192.168.1.x server เข้าไม่ถึง / เบราว์เซอร์ต่อ TCP เองไม่ได้)
    2 แบบ: TCP data port เช่น 9004 (Keyence SR) หรือ Modbus TCP — server ไม่ได้ต่อเครื่องสแกนแล้ว
    **Scanner COM port** (หน้าตั้งค่าเลือก "กล้อง Keyence" / "Scanner (COM port)"): เบราว์เซอร์อ่าน COM เองด้วย Web Serial
    (`src/components/mes/serialScanner.js`, ไม่ใช้ Bridge, Chrome / Edge เท่านั้น, ต้องเป็น https ที่เบราว์เซอร์ถือว่า secure context)
    ค่าเก็บใน `mesModbus` `{ mode: "serial", baud_rate, data_bits, parity, stop_bits, terminator, usb_vendor_id, usb_product_id }`
    เบราว์เซอร์ไม่บอกชื่อ COM → เลือก port ครั้งแรกผ่าน popup แล้วจำด้วย USB VID / PID / เปิด port เฉพาะระหว่าง Lock (ทีละแท็บ) หลุด = ลองใหม่ทุก 3 วิ
    ถ้าเปลี่ยน URL เว็บ ต้องเพิ่มใน `MES_BRIDGE_ORIGINS` ของ Bridge (default 1.5.0 = `:5174` + `:5173`)
    **relay** (`"relay": { scanner, listenPort: 9005, allow }` ใน `mes-bridge.config.json`): โปรแกรมอื่น (เช่น Themister_Real) ต่อ Keyence ผ่าน Bridge
    ค่าเริ่มต้นส่ง QR ให้ทันที (Themister_Real รอ SN แค่ 10 วิ กักไว้ = SN เหลื่อมชิ้น) / `holdUntilWeb: true` = รอหน้าเว็บส่ง MES ไม่เกิน 8 วิหลังสแกน
    Keyence หลุด = ตัดโปรแกรมที่ต่อ relay ทุกตัว / `/tcp/read` มี `runId` (Bridge เริ่มใหม่ seq นับใหม่ หน้าเว็บส่ง `run_id` กลับ)
    สแกน 1 ครั้ง → ส่งให้ทุก station ที่ Lock ตามลำดับบนลงล่าง รอ `delay_sec` วินาทีระหว่าง station (ตั้งต่อเครื่อง, 0 = ทันที)
    station ไม่สำเร็จ → ส่ง station ถัดไปต่อ (`continue_on_error`, default เปิด / ปิด = หยุด)
  - การตั้งค่าของแต่ละเครื่อง เก็บในเบราว์เซอร์เครื่องนั้น: `mesTerminal` (ชื่อเครื่อง), `mesModbus`, `mesStations`, `mesQualStations` (เกณฑ์ความสามารถ),
    `mesSendOptions` (`{ delay_sec, continue_on_error }`)
    แก้ได้เฉพาะ ME, admin (หน้าตั้งค่าต้อง login) / ล้างข้อมูลเบราว์เซอร์ = ได้ Device ID ใหม่ (ใช้ "คัดลอกค่าตั้งจากเครื่องอื่น" ในแท็บ MES Terminals)
  - **MES Terminals** (แท็บใน Home, admin / me, `src/components/mes/MesTerminalsContent.jsx`): ดู / แก้ค่าตั้งของทุกเครื่อง /MES + ประกาศ popup
    - เครื่องรายงานค่าตั้ง + สถานะ (operator / WO / station ที่ Lock / เครื่องสแกน) ทุก 60 วิ + ทันทีที่เปลี่ยน: `POST /api/mes/terminals/report`
      (ยังไม่ login = `GET /api/mes/terminals/pending?device=&rev=&touch=1` ไม่ต้อง token) · IP = ที่ server เห็น (`getClientIp`) DHCP เปลี่ยนก็ตาม
    - เก็บเป็นไฟล์ **ไม่ใช้ DB**: `<MES_LOG_DIR>\terminals\<deviceId>.json` (`src/api/lib/mesTerminals.js`) · deviceId = `localStorage.deviceId` (`src/socket.js`)
    - ค่าตั้งใช้ `rev` ตัดสินใครใหม่กว่า: เครื่องส่ง `baseRev` (`mesConfigSync` ในเบราว์เซอร์) / server ใหม่กว่า = ค่าจากหน้า Home ชนะ
      หน้า Home แก้ (`PUT /api/mes/terminals/:deviceId/config` ต้องส่ง `baseRev` ตรง ไม่งั้น 409) → socket `mes_terminal_config` ไปห้อง `mesterm:<deviceId>`
      (หน้า /MES emit `mes:terminal` เพื่อเข้าห้อง — `lib/realtime.js`) → เครื่องใช้ทันที, station ที่ Lock อยู่และค่าเปลี่ยน (เปลี่ยนเครื่องสแกน / เปลี่ยน WO = ทุก station) ถูก Unlock
      **WO** (`wo` = `mesWo`) อยู่ในค่าตั้งชุดนี้ — operator เลือก WO ที่เครื่อง = rev ใหม่เหมือนกัน / หน้า Home เลือก WO จาก `/api/mes/molist` ของ Line ใน station
    - รูปแบบ / normalize ค่าตั้งใช้ร่วมกันหน้าเว็บ + API: `src/shared/mesTerminalConfig.js` · COM port ของ Scanner เลือกได้ที่เครื่องเท่านั้น
    - **ประกาศ** (`src/api/lib/mesAnnouncements.js`, ไฟล์ `<MES_LOG_DIR>\mes_announcements.json`): ส่งถึงทุกเครื่อง / ตาม Line / เลือกเครื่อง,
      `durationSec` = popup ปิดเองกี่วินาที (0 = จนกดรับทราบ), ด่วน (แดง), ปุ่มรีเฟรชหน้าจอ, หมดอายุ 1 ชม.-3 วัน — เครื่องที่ปิดอยู่เปิดมาก่อนหมดอายุก็เห็น
      `POST /api/mes/announcements` (+ `/:id/cancel`) → socket `mes_announcement` → เครื่องดึงผ่าน report / pending · กดรับทราบ / ปิดเอง = `POST /:id/ack` (`acks[deviceId] = { at, auto }`)
      popup ไม่แย่ง focus ช่องสแกน — ระหว่าง popup สแกนส่งงานได้ตามปกติ
  - **รีเฟรชเองเมื่อเว็บรุ่นใหม่**: `vite build` เขียน `dist/version.json` (`{ build }`, plugin `build-id` ใน `vite.config.js`) + ฝังรหัสเดียวกันใน `import.meta.env.VITE_BUILD_ID`
    หน้า /MES เช็คทุก 20 วิ / socket ต่อใหม่ / กลับมาที่แท็บ → ไม่ตรง = `location.reload()` ตอนว่าง (ไม่ได้ส่งงาน, ไม่เปิด popup งานเสีย / หน้าตั้งค่า) · `npm run dev` ไม่ทำ
  - ประวัติการส่ง: ไฟล์ CSV ที่ `MES_LOG_DIR` (default `D:\MES logs`) — `YYYY-MM-DD.csv` และ `login_YYYY-MM.csv` (`src/api/lib/mesLog.js`)
  - ยอด OK / NG ของกะปัจจุบัน (กะเช้า 07:40-19:40 / กะดึก 19:40-07:40) นับจากไฟล์ CSV เดียวกัน เฉพาะที่ส่งสำเร็จ
    (OK = PASS/INPUT, NG = FAIL) แสดงเป็นกล่องใหญ่ข้างปุ่ม Lock ของแต่ละ station: `GET /api/mes/shift-summary?terminal=` (`readShiftSummary`)
  - **งานเสีย**: ปุ่ม "✖ งานเสีย" ในแถว station ที่ Lock → popup สแกน SN (ผลสแกนจาก Modbus/TCP/ช่องพิมพ์เข้า popup แทนการส่งปกติ `routeScan`)
    + dropdown อาการ (`GET /api/mes/defect-codes?station=`) → ส่ง station ที่ Lock ก่อนหน้าให้ผ่าน (PASS / INPUT) ก่อน แล้วส่ง FAIL ที่ station นั้นแล้วหยุด
    (station ก่อนหน้าไม่ผ่าน ก็ส่งต่อจนถึง FAIL เสมอ ไม่ขึ้นกับตั้งค่า continue_on_error)
    `update-route` รับ `defect_id` → station แบบ routing: routing-check → routing-update `...}FAIL}...` + testData / station แบบ input: FAIL ส่งที่ **routing-input** (`MES_ROUTING_INPUT_PATH`, default `/api/mes/tdc/typed/routing-input`, ไม่ต้อง routing-check)
    JSON `{ sn, mo, model, line, section, group, station, errorCode: รหัสอาการ, result: "FAIL", employeeId, barcodePrefix, barcodeLength, ..., testData }` (`buildRoutingInputPayload`)
    testData `[SN/FAIL];[รหัสอาการ/อาการ];[รหัสพนักงาน]` (`buildDefectTestData`) + บันทึก `defect_logs` (หน้าเว็บส่ง `fail_via_input: true`)
  - **MES Output** (แท็บใน Home, `src/components/mes/MesOutputContent.jsx`): ยอด OK / NG ของทุกเครื่อง แยก Line / Station / วัน-กะ / Model
    `GET /api/mes/output-summary?from=&to=&line=&shift=` (`readOutputSummary` ใน `mesLog.js`, นับจาก CSV เดียวกัน, ไม่เกิน 93 วัน)
    แท็บ **กราฟราย Line** (`OutputStationChart.jsx`, SVG เขียนเอง ไม่มี library กราฟ): 1 กราฟ / Line, 1 เส้น / station (ไม่รวมยอดข้าม station — ชิ้นเดียวกันยิงหลาย station)
    ช่วงวันที่ < 7 วัน = รายชั่วโมง (`hours`, ชั่วโมงนาฬิกาแต่ตัดที่ต้นกะ + ช่วงพัก กะเช้า 11:00-11:40 / 16:40-17:10, กะดึก 01:00-02:00 / 04:40-05:10 — ตั้งที่ `src/shared/mesWorkTime.js` ที่เดียว ใช้ทั้ง API และหน้าเว็บ, ช่วงพักแรเงาบนกราฟ) / ยาวกว่านั้น = รายวันจาก `days`
    กล่อง **ความคืบหน้า WO ที่กำลังทำ** (`WoProgressPanel.jsx`): `GET /api/mes/output-wo-progress` — WO = `config.wo` ของเครื่อง /MES ที่ติดต่อมาใน 12 ชม. (`activeWorkOrders` ใน `mesTerminals.js`)
    + Output / Target ทั้ง WO จาก WMS (`getWorkOrderProgress`, cache 60 วิ ต่อ WO ใน `routes/mes.js`) · ไม่ขึ้นกับวันที่ / กะ, ใช้ตัวกรอง Line
    real time: update-route ส่ง socket `mes_updated` `{ success, result, at, line, group, station, model, mo, terminal }` หน้านี้บวกยอดทันที
  - **Defect Code / Defect History** (แท็บใน Home): `src/api/routes/defects.js` อยู่ใน service data (5000) ตาราง `automation_lines.defect_codes`
    (station_name = ชื่อ Station ของ MES, defect_code, description, is_active) และ `automation_lines.defect_logs` / แก้อาการได้: admin, me, q
    service อื่นเรียก `/internal/defect-codes`, `/internal/defect-logs` ด้วย `internalFetch` (`lib/internalKey.js` — เฉพาะ 127.0.0.1 + key จาก JWT_SECRET)
  - **WO เลือกครั้งเดียว ใช้ทุก station** (กล่องบนสุดของหน้า, เก็บใน `mesWo` = `{ line, mo, model }`) เปลี่ยนได้เมื่อปลด Lock ทุก station
    ทุก station ส่ง WO เดียวกัน — server เช็คว่า WO อยู่ใน Line ของ station นั้น (station ต่าง Line กัน = ส่งไม่ผ่าน)
    + Progress bar Output / Target จาก WMS (`GET /api/mes/wo-progress?mo=` โหลดใหม่ทุก 30 วินาที, ต้องตั้ง `WMS_API_USER` / `WMS_API_PASSWORD`)
  - ตาราง `automation_lines.mes_*` ที่เคยสร้างไว้รุ่นก่อน เลิกใช้แล้ว (ลบได้)
- **Test Config** (เดิมชื่อ Chroma Tester) — แท็บ `chroma_tester` ใน Home (หมวด Engineering Tasks) + หน้าเต็ม `https://10.204.206.1:5173/chroma` (`ChromaPage embedded`)
  คอมเทส 2 ชนิด (`chroma_stations.kind`): **chroma** (Chroma 19036 Station, port 8443) และ **thermistor** (Themister_Real `D:\Themister_Test\Themister_Real`, port 8444)
  **เห็น / แก้ได้เฉพาะ admin, me** — role อื่นห้ามเห็น (tab roles + API `requireRoles('admin','me')` ทุก endpoint + หน้า /chroma เช็ค role) · ห้ามแก้ roles ของแท็บอื่น
  สั่งเครื่อง Chroma 19036 ผ่าน **คอมเทสหน้าเครื่อง** (C# Station App, HTTPS port 8443 ใน WiFi local) — เบราว์เซอร์ไม่ต่อคอมเทสตรง ผ่าน service chroma (5006) เท่านั้น
  - สัญญา API ทั้งสองฝั่งอยู่ที่ `D:\Chroma DCR\CLAUDE.md` (หัวข้อ "Chroma Station App — สเปก") — แก้ฝั่งใดต้องแก้อีกฝั่งให้ตรง
  - ลงทะเบียนเครื่อง: กรอก IP / port → "ตรวจเครื่อง" อ่าน certificate → ผู้ใช้เทียบ fingerprint กับจอคอมเทส → บันทึก → ได้ API key (แสดงครั้งเดียว) ไปใส่ที่คอมเทส
    cert เก็บไว้ (`cert_pem`, `cert_sha256`) แล้วทุก request **pin** cert นั้น (`lib/chromaStation.js` — `ca` + เช็ค fingerprint) ห้ามปิดการตรวจ TLS
    API key เก็บเข้ารหัส AES-256-GCM (key จาก `JWT_SECRET`) — เปลี่ยน `JWT_SECRET` = ต้องสร้าง key ใหม่ทุกเครื่อง
  - proxy: `/api/chroma/stations/:id/api/<path>` → `https://<ip>:<port>/api/v1/<path>` (path ที่อนุญาตอยู่ใน `PROXY_RULES`) ส่ง `X-Api-Key`, `X-User`, `X-User-Name` (encodeURIComponent)
    คอมเทสตอบ 401 → ส่งต่อเป็น 502 (ไม่ให้หน้าเว็บคิดว่า session ผู้ใช้หลุด)
  - ข้อมูลสด: หน้าเว็บเรียก `POST /api/chroma/stations/:id/watch` ทุก 30 วิ → service เปิด SSE `/api/v1/events` ของคอมเทส แล้วส่ง socket `chroma_event`
    `{ stationId, type, data }` ไปที่ห้อง `user:<employee_id>` ของผู้ที่เปิดดู (ไม่มีคนดูเกิน 60 วิ = ปิด SSE)
  - คอมเทสส่งขึ้น server: `POST /api/chroma/ingest` (event มี uuid, ซ้ำ = ไม่บันทึกซ้ำแต่ตอบ accepted) และ `/api/chroma/heartbeat` ทุก 30 วิ
    ใช้ header `X-Station-Id` + `X-Api-Key` (ไม่ใช้ JWT) — คอมเทสเรียกผ่าน `https://10.204.206.1:5173` (vite proxy ตาม services.json)
  - ตาราง `automation_lines.chroma_stations / chroma_events / chroma_param_changes / chroma_test_runs / chroma_test_steps / chroma_oee_minutes`
    (สร้างใน `initDatabase()` ของ service data — ต้อง restart data ครั้งแรกให้ตารางถูกสร้าง)
  - เก็บเฉพาะการเปลี่ยน parameter / memory / โหมด / ค่า PLC + ผลเทส + OEE รายนาที — log TX/RX ละเอียดอยู่ที่คอมเทสเท่านั้น
  - วัน / กะ ของสรุป / OEE ใช้ 07:40-19:40 / 19:40-07:40 เหมือน MES (`workShiftOf` ใน `routes/chroma.js`)
  - คอมเทสส่ง `X-Station-Id` = **เลข id** ของ `chroma_stations` (ใส่ชื่อ = 401) · หน้าลงทะเบียนแสดง "Station ID = <ตัวเลข>"
  - **IP / port / ชื่อ / Line มาจากคอมเทส** (DHCP เปลี่ยน IP ทุก ~3 เดือน): heartbeat ส่ง `{ ip, port, name, line, heartbeatSec }` → server อัปเดต `chroma_stations` เมื่อค่าเปลี่ยน
    + ต่อ SSE ใหม่ไป IP ใหม่ (`routes/chroma.js` heartbeat) — ปลอดภัยเพราะต้องมี API key และ request ไปคอมเทสยัง pin cert เดิม
    ลงทะเบียนครั้งแรกยังกรอก IP เอง · หน้าเว็บ: ชื่อ / Line อ่านอย่างเดียวเมื่อคอมเทสส่งมาแล้ว (`fromStation`), รายการเครื่องจัดกลุ่มตาม Line + ค้นหา
    heartbeat ค่าเริ่ม **ทุก 5 นาที** (ตั้งที่คอมเทส 1-30 นาที, สุ่ม ±20%) + ส่งทันทีตอนเปิดโปรแกรม / IP เปลี่ยน / บันทึกค่าตั้ง · online = เงียบไม่เกิน 2.5 รอบ
  - **Thermistor** (`kind = 'thermistor'`, หน้า `ThermistorPanel.jsx`): proxy ได้แค่ `GET /status`, `GET|PUT /config` (`THERMISTOR_RULES` ใน `chromaProxyRules.js`) · ไม่มี SSE (`/watch` ตอบ polling)
    สถานะ + ตั้งค่า (PLC / MN1-12 / Keyence / DMM / MES Line-Station-MO / Delay / Manual-Auto / Popup / Step) — MO ของ Line ใหม่ดึงจาก `/api/mes/molist`
    ผลเทสเข้า `chroma_test_runs` (มี SN) + `chroma_test_steps` · การแก้ค่าจากเว็บ = event `config_change` → `chroma_param_changes` kind `config`
    สัญญา API ฝั่งโปรแกรม: `D:\Themister_Test\Themister_Real\CLAUDE.md` หัวข้อ Dashboard · mock: `tools/chroma-mock/mock-thermistor.mjs`
    คอลัมน์ `kind` เพิ่มใน `initDatabase()` (service data) — server ต้อง Restart **data** 1 ครั้ง
  - **ไม่ใช้ SN** (เครื่องนี้ไม่สแกน SN) — หน้าเว็บ / คอมเทสไม่มีช่อง SN แล้ว (คอลัมน์ `sn` ใน DB / API `/start` ยังรับได้ เผื่อใช้ภายหลัง)
  - **certificate ของหน้าเว็บ 5173 ต้องคงที่** เพราะคอมเทส pin SHA-256 ของ server ไว้ (ช่อง "Server cert SHA-256")
    `vite.config.js` ใช้ `HTTPS_KEY_FILE` / `HTTPS_CERT_FILE` (.env) หรือ `<โฟลเดอร์แม่ของโปรเจกต์>\certs\dashboard.key|crt`
    (บน server = `C:\Website\certs\`) — ไม่มีไฟล์ = ถอยไปใช้ basicSsl (cert เปลี่ยนทุก 30 วัน → คอมเทสส่งไม่ได้เมื่อหมดอายุ)
    **สร้างอัตโนมัติ** ตอนหน้าเว็บ (vite) เปิดครั้งแรกถ้ายังไม่มีไฟล์ (ใช้ path เริ่มต้นเท่านั้น) — SAN = 10.204.206.1 + ทุก IPv4 ของเครื่อง, อายุ 10 ปี, มีแล้วไม่สร้างทับ
    SHA-256 แสดงในหน้า Chroma Tester (ใต้รายการเครื่อง + ตอนลงทะเบียน, API `GET /api/chroma/server-cert`) และใน log หน้าเว็บของ launcher
    สร้างเอง / ดูค่า: `npm run make:https-cert` (`--force` = สร้างใหม่ทับ)
    **คอมเทสดึง SHA-256 ไปอัปเดตเอง**: `GET /api/chroma/server-cert/signed?nonce=` + `X-Station-Id` (ไม่มี key) → `{ sha256, sig }`
    sig = HMAC-SHA256(API key ของเครื่อง, `chroma-server-cert|<id>|<nonce>|<sha256>`) — คอมเทสตรวจ sig + เทียบกับ cert ที่ได้จาก TLS จริง (กันคนกลาง)
    → เปลี่ยน cert ได้โดยไม่ต้องแก้ที่คอมเทส (ช่อง SHA-256 ที่คอมเทสเว้นว่างได้)
    สร้างใหม่ / เปลี่ยน cert = คอมเทสดึงค่าใหม่เอง (ภายใน ~1 นาที) + เบราว์เซอร์ทุกเครื่องเตือน cert ใหม่ 1 ครั้ง · ไฟล์ `.key` ห้ามขึ้น GitHub
  - **แก้หน้าเว็บ Chroma ไม่ต้อง login / ไม่ใช้ DB** (เครื่อง dev): `npm run dev:chroma` → `https://localhost:5173/chroma`
    = mock-station (8446) + mock-thermistor (8447) + `tools/chroma-mock/dev-api.mjs` (5016, แทน service chroma, เครื่อง id 1 Chroma / id 2 Thermistor, เก็บข้อมูลในหน่วยความจำ) + `vite --mode chroma`
    หน้า ChromaPage ข้ามเช็ค login เฉพาะ `import.meta.env.DEV && MODE === "chroma"` (vite build ไม่มี) · dev-api เลียนแบบ `routes/chroma.js` — แก้รูปแบบข้อมูลฝั่งนั้นต้องแก้ dev-api ด้วย
    ต่อคอมเทสตัวจริงแทน mock: `node tools/chroma-mock/dev-api.mjs --station-url https://127.0.0.1:8443 --thermistor-url https://127.0.0.1:8444 --key <API key>`
    path ที่ proxy ได้ (ทั้ง service จริงและ dev-api) อยู่ที่ `src/api/lib/chromaProxyRules.js` ที่เดียว
  - หน้า Steps: แทรก step ระหว่าง step / ต่อท้าย (`POST /steps { mode, at }`), เปลี่ยนโหมดการเทส (`PUT /steps/:n/mode`),
    เลือก channel เป็นวงกลม Internal 1-10 / Scanner 1-2 1-16 ดับเบิลคลิก = HIGH / LOW / NONE (`ChannelPicker.jsx`, แปลงค่า `channels.js`),
    IWT แยก Pulse เป็น Judge / Dummy + คำอธิบาย Flutter / ค่า Sample Flutter (`CORR:FLUT`) · ประวัติ kind `step_insert`, `step_mode`
  - ทดสอบโดยไม่มีคอมเทสจริง: `node tools/chroma-mock/mock-station.mjs --port 8443 --key <API key> --server https://localhost:5173 --station <id>`
    (cert ของ mock สร้างเองที่ `tools/chroma-mock/.cert/` — gitignore แล้ว, `--fail 2` = FAIL ที่ step 2, `--auto-every 10` = จำลอง PLC สั่ง Start ในโหมด Auto)
- **Serial Number Control** (แท็บ `sn_control` ใน Home, **admin, me**, `src/components/equipment/SerialNumberControl.jsx`) — อุปกรณ์ (SN) อยู่ Line / Station ไหน
  API `src/api/routes/equipment.js` ใน service **chroma 5006** (prefix `/api/equipment` ใน `services.json`) · ตาราง `automation_lines.equipment_agents / equipment_devices / equipment_history` (สร้างใน `initDatabase()` ของ data)
  - **ออกแบบกลาง**: "agent" = โปรแกรมบน PC ที่อ่าน SN · อุปกรณ์แยกด้วย `device_type` (ตอนนี้ `psu`) ข้อมูลเฉพาะชนิดใส่ `extra` (JSONB)
    ชนิดใหม่: โปรแกรมส่ง `type` ใหม่ได้เลย (server ไม่ต้องแก้) + เพิ่มชื่อแสดงใน `DEVICE_TYPES` ของ `SerialNumberControl.jsx` บรรทัดเดียว
  - **1 PC = 1 Agent ID + API key** (ลงทะเบียนที่แท็บ "PC / ลงทะเบียน" ตั้งแค่ชื่อ PC, key แสดงครั้งเดียว, เก็บ AES-GCM ด้วย `encryptKey` ของ `lib/chromaStation.js`)
    agent ส่ง `X-Agent-Id` + `X-Api-Key` + `X-Machine-Id` (Windows MachineGuid) — ส่งครั้งแรก = **ผูก key กับคอมเครื่องนั้น** เครื่องอื่นใช้ key เดียวกัน = 401 (หน้าเว็บกด "ปลดผูกเครื่อง" ก่อนย้ายคอม)
    key ที่ถอดแล้วจำในหน่วยความจำ 5 นาที (ล้างทันทีตอนสร้าง key ใหม่ / ปลดผูก / ลบ) · last_seen ที่ไม่มีอะไรเปลี่ยน เขียน DB ไม่เกินทุก 30 วิ
  - agent API: `GET /api/equipment/server-cert/signed?nonce=` (pin cert ด้วย HMAC แบบเดียวกับคอมเทส Chroma, prefix `equipment-server-cert|<id>|<nonce>|<sha256>`),
    `GET /api/equipment/lineinfo` (Line / Station จาก MES, cache 5 นาที), `POST /api/equipment/report` `{ agent: { type, version, running }, devices: [{ slot, type, name, address, line, station, sn, model, status, lastRead, extra }] }`
    = รายการทั้งหมดของ PC (slot ที่หายไป = ลบ + history `removed`) · sn ว่าง (offline) = คง SN เดิม · history: `first_seen` / `sn_changed` / `moved` / `removed` · socket `equipment_changed`
  - หน้าเว็บ API (JWT admin, me): `GET /api/equipment?type=`, `GET /api/equipment/history?type=&sn=&line=&from=&to=`, `POST /api/equipment/agents` (+ `PUT /:id`, `POST /:id/rotate-key`, `POST /:id/unbind`, `DELETE /:id`)
  - **โหมดต่อเครื่อง** (`extra.mode`): `realtime` = อ่านวนตอน Start / `manual` = กดอ่านทีละครั้ง (**เชื่อมต่อ → อ่าน SN → ตัดการเชื่อมต่อ**) — Start/Stop คุมเฉพาะ Realtime, Manual อ่านได้ทุกเมื่อที่โปรแกรมเปิด
  - **สั่ง PC จากเว็บ**: `POST /api/equipment/agents/:id/command { action: read|start|stop, slot? }` (read = เฉพาะเครื่อง Manual, slot ว่าง = ทุกเครื่อง Manual)
    → PC รับทาง **long-poll** `GET /api/equipment/commands?wait=25&rev=` (คิวในหน่วยความจำของ service chroma, ไม่มารับใน 30 วิ = ล้มเหลว)
    → ผล `POST /api/equipment/commands/:id/result` → socket `equipment_command` ไปห้อง `userRoom(ผู้สั่ง)` · โปรแกรมบอกคำสั่งที่ทำได้ใน `agent.capabilities` (คอลัมน์ `capabilities`)
  - **ค่าตั้งของโปรแกรมแก้จากเว็บได้** (ปุ่ม "⚙ ตั้งค่า" แท็บ PC, `AgentConfigEditor.jsx`): จำนวนเครื่อง / ชื่อ / IP PSU / โหมด / Expected SN / Port / Interval / Timeout / Command / Terminator / Line-Station
    เก็บ `equipment_agents.config` + `config_rev` (รูปแบบ = `normConfig` ใน `routes/equipment.js`) · rev ใหม่กว่าชนะ: PC ส่ง `config` + `configRev` มากับ report (แก้ที่ PC = rev ต่อจาก `configRev` ที่ server ตอบ)
    เว็บ `PUT /api/equipment/agents/:id/config { baseRev, config }` (baseRev ไม่ตรง = 409) → PC ได้ตอนมารับคำสั่ง (`rev` ที่ส่งมาต่ำกว่า = ส่ง `config` ให้, PC ปิด = ตอนเปิดครั้งถัดไป) · Realtime ที่รันอยู่ = PC หยุด → ใช้ค่าใหม่ → เริ่มใหม่เอง
  - โปรแกรม PC ตัวแรก: **PowerSupplySnMonitor** (`D:\Ninebansuan\JETEK MC_Control\PowerSupplySnMonitor`, WinForms .NET 8 — ไม่อยู่ใน repo นี้)
    อ่าน SN ของ Power Supply ทาง SCPI (`*IDN?` + คำสั่งสำรอง) 1-20 เครื่อง (ต่อเครื่องตั้งแค่ชื่อ + IP), **Line / Station เลือกครั้งเดียวต่อ PC** ที่แถบ Settings (dropdown จาก MES)
    ส่ง `agent.line` / `agent.station` → `equipment_agents.line / station` + ใส่ให้อุปกรณ์ทุกตัวของ PC · ส่งทุก 10 วิ + ทันทีที่เปลี่ยน
    IP ของ PC (DHCP) เปลี่ยนได้ — server จำ PC จาก Agent ID + API key + MachineGuid, IP แค่แสดง (อัปเดตทุก report)
    ปุ่ม "Server..." ใส่ URL (`https://10.204.206.1:5173`) / Agent ID / API key (เก็บ DPAPI LocalMachine) · ส่งไม่ได้ไม่กระทบการอ่าน SN
- **WMS** (ข้อมูล WO): `src/api/lib/wmsClient.js` login ที่ `WMS_AUTH_BASE` (default `http://10.204.212.28:15000/auth/login`)
  ด้วย `WMS_API_USER` / `WMS_API_PASSWORD` ใน `.env` แล้วเรียก `WMS_API_BASE` (default `http://10.204.212.28:5207`) เช่น `/workorder/<WO>/detail`
  - token จำในหน่วยความจำ ใกล้หมด (< 2 นาที) หรือได้ 401 → login ใหม่อัตโนมัติ (`wmsGet`) / ไม่ตั้งบัญชี = ตอบ 503
