import { createServiceApp, listenService } from '../lib/service.js';
import chromaRoutes from '../routes/chroma.js';
import equipmentRoutes from '../routes/equipment.js';

// 🔌 Chroma Tester (หน้า /chroma) — สั่งงานคอมเทส Chroma 19036 + รับ log / ผลเทส / OEE จากคอมเทส
//  แยก service ไว้ เพราะถือ connection SSE ไปคอมเทสค้างไว้ และรีสตาร์ทได้โดยไม่กระทบส่วนอื่น
//  ตารางใน Database สร้างโดย initDatabase() ของ service data (ตาราง automation_lines.chroma_*)
// 🏷️ + อุปกรณ์ที่มี SN (หน้า Serial Number Control, /api/equipment) — PC ส่ง SN ของอุปกรณ์มา (ตาราง automation_lines.equipment_*)
const { server } = createServiceApp('chroma', [chromaRoutes, equipmentRoutes]);
listenService(server, 'chroma');
