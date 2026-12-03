-- Sistem Presensi Asisten Terdistribusi
-- LOCAL DEVELOPMENT & E2E TESTING ONLY — NEVER RUN IN STAGING OR PRODUCTION!
-- Staging MUST apply only db/migrations/ + apps/api `npm run bootstrap:admin`
-- (using BOOTSTRAP_ADMIN_EMAIL and BOOTSTRAP_ADMIN_PASSWORD from infra/staging.env).
--
-- Idempotent Demo Seed Data (safe to re-run; sample credentials for local/demo only)
-- Demo Admin:     admin@lab.example.edu / NIM: ADM0001 / Password: Admin1234!
-- Demo Assistant: dinda@lab.example.edu / NIM: 24061001 / Password: Asisten1234!
-- Demo Assistant: fikri@lab.example.edu / NIM: 24061002 / Password: Asisten1234!
-- Demo Assistant: nabila@lab.example.edu / NIM: 24061003 / Password: Asisten1234!
-- Demo Assistant: arya@lab.example.edu  / NIM: 24061004 / Password: Asisten1234!

SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- 1. Users
INSERT IGNORE INTO users (user_id, nim, email, full_name, password_hash, role, status, created_at, updated_at) VALUES
('01938000-0000-7000-8000-000000000001', 'ADM0001',  'admin@lab.example.edu',  'Administrator Lab', '$2a$10$hkktRb8RhLcRrInhwPNhCO9ex3O3HCmZrftVSqH3ghSiJE94ZXqFy', 'ADMIN',     'ACTIVE', '2026-12-01 00:00:00.000', '2026-12-01 00:00:00.000'),
('01938000-0000-7000-8000-000000000101', '24061001', 'dinda@lab.example.edu',  'Dinda Pratiwi',     '$2a$10$Py5POi/mjZFVa.FzjOZBxe53LVjwIc1pj3HeQlLlUrRLn4Q3d.aVO', 'ASSISTANT', 'ACTIVE', '2026-12-01 00:00:00.000', '2026-12-01 00:00:00.000'),
('01938000-0000-7000-8000-000000000102', '24061002', 'fikri@lab.example.edu',  'Fikri Ramadhan',    '$2a$10$Py5POi/mjZFVa.FzjOZBxe53LVjwIc1pj3HeQlLlUrRLn4Q3d.aVO', 'ASSISTANT', 'ACTIVE', '2026-12-01 00:00:00.000', '2026-12-01 00:00:00.000'),
('01938000-0000-7000-8000-000000000103', '24061003', 'nabila@lab.example.edu', 'Nabila Putri',      '$2a$10$Py5POi/mjZFVa.FzjOZBxe53LVjwIc1pj3HeQlLlUrRLn4Q3d.aVO', 'ASSISTANT', 'ACTIVE', '2026-12-01 00:00:00.000', '2026-12-01 00:00:00.000'),
('01938000-0000-7000-8000-000000000104', '24061004', 'arya@lab.example.edu',   'Arya Pratama',      '$2a$10$Py5POi/mjZFVa.FzjOZBxe53LVjwIc1pj3HeQlLlUrRLn4Q3d.aVO', 'ASSISTANT', 'ACTIVE', '2026-12-01 00:00:00.000', '2026-12-01 00:00:00.000');

-- 2. Laboratories
INSERT IGNORE INTO labs (lab_id, lab_code, name, room, status, created_at, updated_at) VALUES
('01938000-0000-7000-8000-000000001001', 'LAB-JAR', 'Lab Jaringan',    'Ruang A.02', 'ACTIVE', '2026-12-01 00:00:00.000', '2026-12-01 00:00:00.000'),
('01938000-0000-7000-8000-000000001002', 'LAB-PRO', 'Lab Pemrograman', 'Ruang A.04', 'ACTIVE', '2026-12-01 00:00:00.000', '2026-12-01 00:00:00.000'),
('01938000-0000-7000-8000-000000001003', 'LAB-BD',  'Lab Basis Data',  'Ruang B.01', 'ACTIVE', '2026-12-01 00:00:00.000', '2026-12-01 00:00:00.000');

-- 3. Active Static QR Tokens for Labs
INSERT IGNORE INTO lab_qr_codes (qr_id, lab_id, qr_version, qr_token, qr_payload, is_active, rotated_at, created_at) VALUES
('01938000-0000-7000-8000-000000002001', '01938000-0000-7000-8000-000000001001', 1, 'demo-token-lab-jar-v1', 'LABQR:v1:demo-token-lab-jar-v1', 1, '2026-12-01 00:00:00.000', '2026-12-01 00:00:00.000'),
('01938000-0000-7000-8000-000000002002', '01938000-0000-7000-8000-000000001002', 1, 'demo-token-lab-pro-v1', 'LABQR:v1:demo-token-lab-pro-v1', 1, '2026-12-01 00:00:00.000', '2026-12-01 00:00:00.000'),
('01938000-0000-7000-8000-000000002003', '01938000-0000-7000-8000-000000001003', 1, 'demo-token-lab-bd-v1',  'LABQR:v1:demo-token-lab-bd-v1',  1, '2026-12-01 00:00:00.000', '2026-12-01 00:00:00.000');

-- 4. Historical Completed Sample Attendance & Logbooks (leaving Dinda & Fikri free for immediate live check-in tests!)
INSERT IGNORE INTO attendance_sessions (
  attendance_id, user_id, lab_id, business_date,
  checked_in_at, checkout_scanned_at, checked_out_at, completed_at,
  status, version, created_at, updated_at
) VALUES
(
  '01938000-0000-7000-8000-000000003001',
  '01938000-0000-7000-8000-000000000103',
  '01938000-0000-7000-8000-000000001003',
  '2026-12-01',
  '2026-12-01 01:00:00.000',
  '2026-12-01 03:00:00.000',
  '2026-12-01 03:00:00.000',
  '2026-12-01 03:05:12.000',
  'COMPLETED', 3, '2026-12-01 01:00:00.000', '2026-12-01 03:05:12.000'
),
(
  '01938000-0000-7000-8000-000000003002',
  '01938000-0000-7000-8000-000000000104',
  '01938000-0000-7000-8000-000000001001',
  '2026-12-01',
  '2026-12-01 02:00:00.000',
  '2026-12-01 04:00:00.000',
  '2026-12-01 04:00:00.000',
  '2026-12-01 04:04:30.000',
  'COMPLETED', 3, '2026-12-01 02:00:00.000', '2026-12-01 04:04:30.000'
);

INSERT IGNORE INTO logbooks (
  logbook_id, attendance_id, status,
  raw_transcript, ai_formatted_text, final_text,
  source, stt_provider, formatter_provider,
  confirmed_at, version, created_at, updated_at
) VALUES
(
  '01938000-0000-7000-8000-000000004001',
  '01938000-0000-7000-8000-000000003001',
  'CONFIRMED',
  'tadi di lab basis data membantu praktikum modul normalisasi dan query join mahasiswa kelas b lalu merapikan komputer',
  '- Mendampingi praktikum Basis Data modul normalisasi dan query JOIN untuk kelas B.\n- Membantu mahasiswa memecahkan kendala koneksi database lokal.\n- Merapikan perangkat komputer dan memastikan ruangan tertib sebelum pulang.',
  '- Mendampingi praktikum Basis Data modul normalisasi dan query JOIN untuk kelas B.\n- Membantu mahasiswa memecahkan kendala koneksi MySQL lokal.\n- Merapikan perangkat komputer dan memastikan ruangan tertib sebelum pulang.',
  'AI_REVIEWED', 'router_a', 'router_a',
  '2026-12-01 03:05:12.000', 3, '2026-12-01 03:00:00.000', '2026-12-01 03:05:12.000'
),
(
  '01938000-0000-7000-8000-000000004002',
  '01938000-0000-7000-8000-000000003002',
  'CONFIRMED',
  NULL,
  NULL,
  '- Memandu praktikum konfigurasi routing statis dan VLAN pada Lab Jaringan.\n- Memeriksa kabel patch cord dan switch sebelum penutupan lab.',
  'MANUAL_FALLBACK', NULL, NULL,
  '2026-12-01 04:04:30.000', 2, '2026-12-01 04:00:00.000', '2026-12-01 04:04:30.000'
);

-- Record migration 001_init.sql as applied if seed runs alongside initdb
INSERT IGNORE INTO schema_migrations (version) VALUES ('001_init.sql');
