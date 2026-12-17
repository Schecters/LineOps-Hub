import pkg from 'pg';
import './config.js';

const { Pool } = pkg;
export const pool = new Pool({
  user: process.env.DB_USER || 'postgres',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || process.env.DB_USER_NAME || 'Automation',
  password: String(process.env.DB_PASSWORD || ''), // 🛡️ ตั้งใน .env เท่านั้น ห้ามเขียนรหัสผ่านในโค้ด
  port: Number(process.env.DB_PORT) || 5432,
});

// 🕒 คอลัมน์เวลารับงาน (accepted_at) + เติมเวลาให้งานเก่าจาก Audit Log (ACCEPT_TASK)
// แยกออกมามี try/catch ของตัวเอง เพื่อให้เห็น log ชัด ๆ ว่าสำเร็จหรือพัง
const migrateTaskAcceptedAt = async () => {
  try {
    await pool.query(`ALTER TABLE automation_lines.tasks ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ DEFAULT NULL;`);

    // งานที่มีคนรับแล้วแต่ยังไม่มี accepted_at -> ใช้เวลาครั้งล่าสุดที่กดรับงานใน audit_logs
    const backfill = await pool.query(`
      UPDATE automation_lines.tasks t
      SET accepted_at = a.accepted_time
      FROM (
        SELECT substring(target FROM 'Task #(.+)$') AS task_id, MAX(created_at) AS accepted_time
        FROM auth.audit_logs
        WHERE action = 'ACCEPT_TASK'
        GROUP BY 1
      ) a
      WHERE t.task_id = a.task_id
        AND t.accepted_at IS NULL
        AND t.accepted_by IS NOT NULL;
    `);

    console.log(`✅ tasks.accepted_at พร้อมใช้งาน (เติมเวลารับงานให้งานเก่า ${backfill.rowCount} รายการ)`);
  } catch (err) {
    console.error('❌ สร้าง/เติมคอลัมน์ tasks.accepted_at ไม่สำเร็จ:', err.message);
  }
};

// 📋 ตาราง Daily PM Checklist
//  - pm_templates / pm_template_items : แม่แบบเช็คลิสต์ (Line, Process, รายการที่ต้องเช็ค, ลำดับผู้อนุมัติ)
//  - pm_records / pm_record_values    : ผลการเช็คประจำวัน (เก็บสำเนาหัวข้อ/เกณฑ์ไว้ แก้แม่แบบทีหลังประวัติไม่เพี้ยน)
//  - pm_approvals                     : ประวัติการอนุมัติ/ไม่อนุมัติ ทีละขั้น
const migratePmChecklist = async () => {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS automation_lines.pm_templates (
        id SERIAL PRIMARY KEY,
        name VARCHAR(200) NOT NULL,
        line_id TEXT NOT NULL,
        process VARCHAR(200) NOT NULL,
        description TEXT,
        approval_steps JSONB NOT NULL DEFAULT '[]'::jsonb,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by INT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS automation_lines.pm_template_items (
        id SERIAL PRIMARY KEY,
        template_id INT NOT NULL REFERENCES automation_lines.pm_templates(id) ON DELETE CASCADE,
        seq INT NOT NULL DEFAULT 0,
        label TEXT NOT NULL,
        check_type VARCHAR(20) NOT NULL DEFAULT 'pass_fail',
        description TEXT,
        unit VARCHAR(30),
        min_value NUMERIC,
        max_value NUMERIC,
        is_required BOOLEAN NOT NULL DEFAULT TRUE
      );

      CREATE TABLE IF NOT EXISTS automation_lines.pm_records (
        id SERIAL PRIMARY KEY,
        template_id INT NOT NULL REFERENCES automation_lines.pm_templates(id),
        template_name VARCHAR(200) NOT NULL,
        line_id TEXT NOT NULL,
        process VARCHAR(200) NOT NULL,
        check_date DATE NOT NULL,
        shift VARCHAR(10) NOT NULL DEFAULT 'a',
        approval_steps JSONB NOT NULL DEFAULT '[]'::jsonb,
        current_step INT NOT NULL DEFAULT 0,
        status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
        overall_result VARCHAR(5) NOT NULL DEFAULT 'OK' CHECK (overall_result IN ('OK', 'NG')),
        note TEXT,
        checked_by INT,
        checked_by_name VARCHAR(100),
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );


      CREATE TABLE IF NOT EXISTS automation_lines.pm_record_values (
        id SERIAL PRIMARY KEY,
        record_id INT NOT NULL REFERENCES automation_lines.pm_records(id) ON DELETE CASCADE,
        item_id INT,
        seq INT NOT NULL DEFAULT 0,
        label TEXT NOT NULL,
        check_type VARCHAR(20) NOT NULL,
        description TEXT,
        unit VARCHAR(30),
        min_value NUMERIC,
        max_value NUMERIC,
        value_bool BOOLEAN,
        value_number NUMERIC,
        result VARCHAR(5) CHECK (result IN ('OK', 'NG')),
        remark TEXT
      );

      CREATE TABLE IF NOT EXISTS automation_lines.pm_approvals (
        id SERIAL PRIMARY KEY,
        record_id INT NOT NULL REFERENCES automation_lines.pm_records(id) ON DELETE CASCADE,
        step_index INT NOT NULL,
        position VARCHAR(30) NOT NULL,
        action VARCHAR(10) NOT NULL CHECK (action IN ('approve', 'reject')),
        approved_by INT,
        approver_name VARCHAR(100),
        comment TEXT,
        created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
      );

      CREATE INDEX IF NOT EXISTS idx_pm_records_date ON automation_lines.pm_records (check_date DESC);
    `);

    // อัปเกรดจากเวอร์ชันแรก: เพิ่มคำอธิบายรายการ + แถวหัวข้อย่อย (check_type = 'section')
    await pool.query(`
      ALTER TABLE automation_lines.pm_template_items ADD COLUMN IF NOT EXISTS description TEXT;
      ALTER TABLE automation_lines.pm_record_values ADD COLUMN IF NOT EXISTS description TEXT;
      ALTER TABLE automation_lines.pm_template_items DROP CONSTRAINT IF EXISTS pm_template_items_check_type_check;
      ALTER TABLE automation_lines.pm_template_items ADD CONSTRAINT pm_template_items_check_type_check
        CHECK (check_type IN ('pass_fail', 'number', 'section'));
    `);

    // 1 แม่แบบ / 1 วัน บันทึกได้ครั้งเดียว (ไม่แยกกะ) ยกเว้นใบที่ถูก Reject ทำใหม่ได้
    // (แยก query: ถ้ามีข้อมูลซ้ำเดิมจนสร้าง index ไม่ได้ API ยังเช็คซ้ำให้อยู่)
    await pool.query(`DROP INDEX IF EXISTS automation_lines.uq_pm_record_daily;`);
    try {
      await pool.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_pm_record_per_day
          ON automation_lines.pm_records (template_id, check_date)
          WHERE status <> 'rejected';
      `);
    } catch (idxErr) {
      console.warn('⚠️ สร้าง unique index รายวันของ PM ไม่ได้ (อาจมีใบซ้ำวันเดียวกันอยู่แล้ว):', idxErr.message);
    }

    console.log('✅ ตาราง Daily PM Checklist พร้อมใช้งาน');
  } catch (err) {
    console.error('❌ สร้างตาราง Daily PM Checklist ไม่สำเร็จ:', err.message);
  }
};

// 🏷️ ตารางอุปกรณ์ (SN) — เรียกจาก initDatabase (data) และจาก routes/equipment.js (chroma 5006) ตอนใช้งานครั้งแรก
//  (Restart แค่ chroma ก็ใช้ได้ ไม่ต้องรอ data)
export const ensureEquipmentTables = async () => {
    // 🏷️ อุปกรณ์ที่มี SN (หน้า Serial Number Control, service chroma 5006 — routes/equipment.js)
    //  agent = โปรแกรมบน PC ที่อ่าน SN (เช่น PowerSupplySnMonitor) 1 PC = 1 แถว = 1 API key (ผูกกับเครื่องด้วย machine_id)
    //  devices = อุปกรณ์ที่ agent ดูแล 1 slot = 1 อุปกรณ์ / device_type แยกชนิด (psu, ...) ชนิดใหม่ไม่ต้องแก้ตาราง (ข้อมูลเฉพาะชนิดอยู่ใน extra)
    //  history = SN เปลี่ยน / ย้าย Line-Station / เพิ่ม / เอาออก (ไม่ผูก FK — ลบ PC แล้วประวัติยังอยู่)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS automation_lines.equipment_agents (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        line VARCHAR(100),
        agent_type VARCHAR(40),
        api_key_enc TEXT NOT NULL,
        machine_id VARCHAR(100),
        machine_name VARCHAR(100),
        version VARCHAR(40),
        ip VARCHAR(64),
        running BOOLEAN NOT NULL DEFAULT FALSE,
        last_seen TIMESTAMPTZ,
        created_by VARCHAR(30),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS automation_lines.equipment_devices (
        agent_id INT NOT NULL REFERENCES automation_lines.equipment_agents(id) ON DELETE CASCADE,
        slot INT NOT NULL,
        device_type VARCHAR(40) NOT NULL,
        name VARCHAR(100),
        address VARCHAR(100),
        line VARCHAR(100),
        station VARCHAR(100),
        sn VARCHAR(200),
        model VARCHAR(200),
        status VARCHAR(30),
        extra JSONB,
        last_read TIMESTAMPTZ,
        last_seen TIMESTAMPTZ,
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        PRIMARY KEY (agent_id, slot)
      );
      CREATE INDEX IF NOT EXISTS idx_equipment_devices_sn ON automation_lines.equipment_devices (sn);
      CREATE TABLE IF NOT EXISTS automation_lines.equipment_history (
        id BIGSERIAL PRIMARY KEY,
        at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        agent_id INT,
        agent_name VARCHAR(100),
        slot INT,
        device_type VARCHAR(40),
        name VARCHAR(100),
        address VARCHAR(100),
        event VARCHAR(20) NOT NULL,
        old_sn VARCHAR(200),
        new_sn VARCHAR(200),
        old_line VARCHAR(100),
        new_line VARCHAR(100),
        old_station VARCHAR(100),
        new_station VARCHAR(100)
      );
      CREATE INDEX IF NOT EXISTS idx_equipment_history_at ON automation_lines.equipment_history (at DESC);
      CREATE INDEX IF NOT EXISTS idx_equipment_history_sn ON automation_lines.equipment_history (new_sn);
      -- Line / Station ของ PC (ตั้งที่โปรแกรม) — ส่งมาทุก report
      ALTER TABLE automation_lines.equipment_agents ADD COLUMN IF NOT EXISTS station VARCHAR(100);
      -- คำสั่งที่โปรแกรมรองรับ (read / start / stop) + ค่าตั้งของโปรแกรม (แก้จากหน้าเว็บได้, rev ใหม่กว่าชนะ)
      ALTER TABLE automation_lines.equipment_agents ADD COLUMN IF NOT EXISTS capabilities JSONB;
      ALTER TABLE automation_lines.equipment_agents ADD COLUMN IF NOT EXISTS config JSONB;
      ALTER TABLE automation_lines.equipment_agents ADD COLUMN IF NOT EXISTS config_rev INT NOT NULL DEFAULT 0;
    `);
};

// ตรวจสอบและเตรียมตารางใน Database
export const initDatabase = async () => {
  try {
    await pool.query(`CREATE SCHEMA IF NOT EXISTS auth;`);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS automation_lines;`);

    await migrateTaskAcceptedAt();
    await migratePmChecklist();

    await pool.query(`
      CREATE TABLE IF NOT EXISTS auth.audit_logs (
        id SERIAL PRIMARY KEY,
        employee_id INT,
        user_name VARCHAR(100) NOT NULL,
        role VARCHAR(50),
        device_id VARCHAR(100),
        action VARCHAR(50) NOT NULL,
        target VARCHAR(255) NOT NULL,
        details TEXT,
        ip_address VARCHAR(45) DEFAULT '127.0.0.1',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS auth.notifications (
        id SERIAL PRIMARY KEY,
        employee_id INT NOT NULL,
        line_id VARCHAR(50),
        task_id VARCHAR(50),
        title VARCHAR(255) NOT NULL,
        message TEXT NOT NULL,
        problem TEXT,
        task_type VARCHAR(50) DEFAULT 'general',
        is_read BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS auth.excel_configs (
        config_key VARCHAR(100) PRIMARY KEY,
        file_name VARCHAR(255) NOT NULL,
        drive_id VARCHAR(255) NOT NULL,
        drive_item_id VARCHAR(255) NOT NULL,
        table_name VARCHAR(100) DEFAULT 'OfficeForms.Table',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS automation_lines.line_stations (
        id SERIAL PRIMARY KEY,
        line_id VARCHAR(50) NOT NULL REFERENCES automation_lines.lines(id) ON DELETE CASCADE,
        station_id VARCHAR(50) NOT NULL REFERENCES automation_lines.station(id) ON DELETE CASCADE,
        sequence_order INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT unique_line_station UNIQUE (line_id, station_id)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS automation_lines.station_assignments (
        id SERIAL PRIMARY KEY,
        line_id VARCHAR(50) NOT NULL REFERENCES automation_lines.lines(id) ON DELETE CASCADE,
        station_id VARCHAR(50) REFERENCES automation_lines.station(id) ON DELETE SET NULL,
        element_id VARCHAR(100) NOT NULL,
        shift VARCHAR(10) NOT NULL DEFAULT 'a',
        operator_id VARCHAR(50) NOT NULL,
        operator_name VARCHAR(100) NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT unique_element_shift_assignment UNIQUE (line_id, element_id, shift)
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS automation_lines.station_exams (
        id SERIAL PRIMARY KEY,
        station_id VARCHAR(50) NOT NULL REFERENCES automation_lines.station(id) ON DELETE CASCADE,
        config_key VARCHAR(100) NOT NULL,
        min_score INT DEFAULT 80,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT unique_station_exam UNIQUE (station_id, config_key)
      );
    `);

    // 🧯 อาการงานเสีย (Defect Code) ของแต่ละ Station ของ MES + ประวัติการส่งงานเสียจากหน้า /MES (routes/defects.js)
    await pool.query(`
      CREATE TABLE IF NOT EXISTS automation_lines.defect_codes (
        id SERIAL PRIMARY KEY,
        station_name VARCHAR(100) NOT NULL,
        defect_code VARCHAR(50) NOT NULL,
        description VARCHAR(200) NOT NULL,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_by VARCHAR(30),
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        CONSTRAINT unique_station_defect_code UNIQUE (station_name, defect_code)
      );

      CREATE TABLE IF NOT EXISTS automation_lines.defect_logs (
        id SERIAL PRIMARY KEY,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        terminal VARCHAR(100),
        line VARCHAR(100),
        section VARCHAR(100),
        group_name VARCHAR(100),
        station VARCHAR(100),
        mo VARCHAR(50),
        model VARCHAR(100),
        sn VARCHAR(200),
        defect_id INT,
        defect_code VARCHAR(50),
        description VARCHAR(200),
        emp_no VARCHAR(30),
        emp_name VARCHAR(100),
        success BOOLEAN NOT NULL DEFAULT FALSE,
        mes_response TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_defect_logs_created_at ON automation_lines.defect_logs (created_at DESC);
    `);

    // 🔌 Chroma Tester (service chroma 5006) — เครื่องทดสอบ Chroma 19036 ผ่านคอมเทสหน้าเครื่อง (C# Station App)
    //  chroma_events = event ดิบจากคอมเทส (id uuid กันบันทึกซ้ำ) แล้วแตกลงตารางตามชนิด
    await pool.query(`
      CREATE TABLE IF NOT EXISTS automation_lines.chroma_stations (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) NOT NULL,
        ip VARCHAR(64) NOT NULL,
        port INT NOT NULL DEFAULT 8443,
        line VARCHAR(100),
        location VARCHAR(200),
        api_key_enc TEXT NOT NULL,
        cert_sha256 VARCHAR(64) NOT NULL,
        cert_pem TEXT NOT NULL,
        plc_config JSONB,
        last_seen TIMESTAMPTZ,
        last_status JSONB,
        created_by VARCHAR(30),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS automation_lines.chroma_events (
        id UUID PRIMARY KEY,
        station_id INT NOT NULL,
        type VARCHAR(40) NOT NULL,
        at TIMESTAMPTZ NOT NULL,
        employee_id VARCHAR(30),
        source VARCHAR(10),
        data JSONB,
        received_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_chroma_events_station_at ON automation_lines.chroma_events (station_id, at DESC);
      CREATE TABLE IF NOT EXISTS automation_lines.chroma_param_changes (
        id SERIAL PRIMARY KEY,
        event_id UUID,
        station_id INT NOT NULL,
        at TIMESTAMPTZ NOT NULL,
        employee_id VARCHAR(30),
        source VARCHAR(10),
        kind VARCHAR(30) NOT NULL,
        memory_no INT,
        memory_name VARCHAR(100),
        step INT,
        sub INT,
        mode VARCHAR(20),
        path VARCHAR(100),
        label VARCHAR(100),
        old_value TEXT,
        new_value TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_chroma_param_changes_station_at ON automation_lines.chroma_param_changes (station_id, at DESC);
      CREATE TABLE IF NOT EXISTS automation_lines.chroma_test_runs (
        id SERIAL PRIMARY KEY,
        event_id UUID UNIQUE,
        station_id INT NOT NULL,
        started_at TIMESTAMPTZ,
        ended_at TIMESTAMPTZ NOT NULL,
        source VARCHAR(10),
        sn VARCHAR(200),
        memory_no INT,
        memory_name VARCHAR(100),
        result VARCHAR(10) NOT NULL,
        fail_step INT,
        fail_code VARCHAR(50),
        fail_text TEXT,
        employee_id VARCHAR(30)
      );
      CREATE INDEX IF NOT EXISTS idx_chroma_test_runs_station_ended ON automation_lines.chroma_test_runs (station_id, ended_at DESC);
      CREATE TABLE IF NOT EXISTS automation_lines.chroma_test_steps (
        run_id INT NOT NULL REFERENCES automation_lines.chroma_test_runs(id) ON DELETE CASCADE,
        step_no INT NOT NULL,
        mode VARCHAR(20),
        outcome VARCHAR(20),
        state_codes VARCHAR(100),
        text TEXT,
        mets JSONB,
        test_time DOUBLE PRECISION,
        PRIMARY KEY (run_id, step_no)
      );
      CREATE TABLE IF NOT EXISTS automation_lines.chroma_oee_minutes (
        station_id INT NOT NULL,
        minute TIMESTAMPTZ NOT NULL,
        run_sec INT DEFAULT 0,
        stop_sec INT DEFAULT 0,
        alarm_sec INT DEFAULT 0,
        planned_stop_sec INT DEFAULT 0,
        total_delta INT DEFAULT 0,
        ok_delta INT DEFAULT 0,
        ng_delta INT DEFAULT 0,
        ideal_ct_ms INT,
        alarm_codes JSONB,
        tester_pass INT DEFAULT 0,
        tester_fail INT DEFAULT 0,
        PRIMARY KEY (station_id, minute)
      );
      -- ชนิดคอมเทส: chroma (Chroma 19036 Station) | thermistor (Themister_Real) — หน้า Test Config ใช้ร่วมกัน
      ALTER TABLE automation_lines.chroma_stations ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'chroma';
    `);

    await ensureEquipmentTables().catch((err) => console.error('❌ สร้างตารางอุปกรณ์ (SN) ไม่สำเร็จ:', err.message));

    await pool.query(`
      ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS email VARCHAR(255) DEFAULT NULL;
      ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS shift VARCHAR(10) DEFAULT NULL;
      ALTER TABLE auth.users ADD COLUMN IF NOT EXISTS last_device_id VARCHAR(100) DEFAULT NULL;
      
      ALTER TABLE auth.users ALTER COLUMN email DROP NOT NULL;
      ALTER TABLE auth.users ALTER COLUMN role DROP NOT NULL;

      ALTER TABLE auth.audit_logs ADD COLUMN IF NOT EXISTS device_id VARCHAR(100) DEFAULT NULL;

      ALTER TABLE auth.notifications ADD COLUMN IF NOT EXISTS task_type VARCHAR(50) DEFAULT 'general';
      ALTER TABLE automation_lines.tasks ADD COLUMN IF NOT EXISTS image_url TEXT;
      ALTER TABLE automation_lines.tasks ADD COLUMN IF NOT EXISTS images TEXT[] DEFAULT '{}';
      ALTER TABLE automation_lines.tasks ADD COLUMN IF NOT EXISTS task_type VARCHAR(50) DEFAULT 'general';
      ALTER TABLE automation_lines.tasks ADD COLUMN IF NOT EXISTS shift VARCHAR(10) DEFAULT 'a';
      ALTER TABLE automation_lines.tasks ADD COLUMN IF NOT EXISTS created_by INT DEFAULT NULL;

      ALTER TABLE automation_lines.tasks DROP CONSTRAINT IF EXISTS chk_task_type;
      ALTER TABLE automation_lines.tasks ADD CONSTRAINT chk_task_type 
        CHECK (task_type IN ('general', 'shift_handover', 'improvement', 'product_issue', 'pd_call_me'));
    `);

    console.log('PostgreSQL: Schemas & Tables initialized successfully');
  } catch (err) {
    console.error('Failed to initialize database tables:', err);
  }
};

