/**
 * db.js —— 身体记录库：$DSH_HOME/xixi-body/body.db
 *
 * 和 fish-soul 的 soul.db 完全分开：不同文件、不同连接、不同 DDL。
 * 不 ATTACH、不 import 鱼的代码、不读写 memory 表。
 *
 * 时间戳一律由 JS 传入（毫秒），SQL 里不用 CURRENT_TIMESTAMP。
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function dshHome() {
  const configured = process.env['DSH_HOME'];
  return configured === undefined || configured.trim() === ''
    ? join(homedir(), '.dsh')
    : resolve(configured);
}

export function bodyDir() {
  return join(dshHome(), 'xixi-body');
}

export function dbPath() {
  return join(bodyDir(), 'body.db');
}

/** 版本号写进 meta，后续加列时按它迁移。 */
export const SCHEMA_VERSION = 1;

const DDL = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 3000;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ── 饮食 ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS food (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL,
  alias         TEXT NOT NULL DEFAULT '',
  base_unit     TEXT NOT NULL DEFAULT 'g',
  serving_grams REAL,
  carbs         REAL NOT NULL DEFAULT 0,
  protein       REAL NOT NULL DEFAULT 0,
  fat           REAL NOT NULL DEFAULT 0,
  kcal          REAL NOT NULL DEFAULT 0,
  source        TEXT NOT NULL DEFAULT 'custom',
  owner_id      TEXT NOT NULL DEFAULT 'master',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  UNIQUE (owner_id, name)
);

CREATE TABLE IF NOT EXISTS meal_entry (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id    TEXT NOT NULL DEFAULT 'master',
  local_date  TEXT NOT NULL,
  eaten_at    INTEGER NOT NULL,
  meal        TEXT NOT NULL CHECK (meal IN ('breakfast', 'lunch', 'dinner', 'snack')),
  food_id     INTEGER REFERENCES food(id) ON DELETE SET NULL,
  food_name   TEXT NOT NULL,
  amount      REAL NOT NULL,
  unit        TEXT NOT NULL DEFAULT 'g',
  grams       REAL NOT NULL,
  carbs       REAL NOT NULL,
  protein     REAL NOT NULL,
  fat         REAL NOT NULL,
  kcal        REAL NOT NULL,
  sodium_mg   REAL NOT NULL DEFAULT 0,
  sugar_g     REAL NOT NULL DEFAULT 0,
  note        TEXT NOT NULL DEFAULT '',
  source      TEXT NOT NULL DEFAULT 'xixi',
  session_id  TEXT,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  deleted_at  INTEGER
);
CREATE INDEX IF NOT EXISTS ix_meal_day ON meal_entry (owner_id, local_date, deleted_at);

CREATE TABLE IF NOT EXISTS water_log (
  owner_id   TEXT NOT NULL DEFAULT 'master',
  local_date TEXT NOT NULL,
  ml         REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (owner_id, local_date)
);

CREATE TABLE IF NOT EXISTS diet_target (
  owner_id   TEXT PRIMARY KEY,
  kcal       REAL NOT NULL,
  carbs      REAL NOT NULL,
  protein    REAL NOT NULL,
  fat        REAL NOT NULL,
  base_weight REAL,
  set_at     INTEGER,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS diet_preferences (
  owner_id TEXT PRIMARY KEY,
  workout_refill INTEGER NOT NULL CHECK (workout_refill IN (0, 1))
);

-- ── 身体 ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS profile (
  owner_id      TEXT PRIMARY KEY,
  sex           TEXT,
  birth_year    INTEGER,
  height_cm     REAL,
  activity      TEXT,
  goal          TEXT,
  target_weight REAL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS body_metric (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   TEXT NOT NULL DEFAULT 'master',
  local_date TEXT NOT NULL,
  weight_kg  REAL,
  body_fat   REAL,
  waist_cm   REAL,
  note       TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL DEFAULT 'xixi',
  created_at INTEGER NOT NULL,
  UNIQUE (owner_id, local_date)
);

-- ── 训练 ──────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS exercise (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  name      TEXT NOT NULL,
  alias     TEXT NOT NULL DEFAULT '',
  muscle    TEXT,
  equipment TEXT,
  met       REAL,
  archived  INTEGER NOT NULL DEFAULT 0,
  owner_id  TEXT NOT NULL DEFAULT 'master',
  created_at INTEGER NOT NULL,
  UNIQUE (owner_id, name)
);

CREATE TABLE IF NOT EXISTS workout (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   TEXT NOT NULL DEFAULT 'master',
  local_date TEXT NOT NULL,
  title      TEXT NOT NULL DEFAULT '',
  started_at INTEGER,
  ended_at   INTEGER,
  feeling    INTEGER,
  note       TEXT NOT NULL DEFAULT '',
  source     TEXT NOT NULL DEFAULT 'xixi',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_workout_day ON workout (owner_id, local_date);

CREATE TABLE IF NOT EXISTS workout_set (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  workout_id  INTEGER NOT NULL REFERENCES workout(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercise(id),
  set_index   INTEGER NOT NULL,
  weight_kg    REAL NOT NULL DEFAULT 0,
  bodyweight_kg REAL,
  reps        INTEGER NOT NULL,
  rpe         REAL,
  is_warmup   INTEGER NOT NULL DEFAULT 0,
  note        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS ix_set_workout ON workout_set (workout_id);
CREATE INDEX IF NOT EXISTS ix_set_exercise ON workout_set (exercise_id);

CREATE TABLE IF NOT EXISTS assessment (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id   TEXT NOT NULL DEFAULT 'master',
  kind       TEXT NOT NULL,              -- week / month
  range_from TEXT NOT NULL,
  range_to   TEXT NOT NULL,
  facts      TEXT NOT NULL,              -- 送进提示词的结构化数字（JSON）
  content    TEXT NOT NULL,              -- 助手写下的结论
  model      TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_assessment_time ON assessment (owner_id, created_at);

CREATE TABLE IF NOT EXISTS pr_event (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id    TEXT NOT NULL DEFAULT 'master',
  exercise_id INTEGER NOT NULL,
  kind        TEXT NOT NULL,
  value       REAL NOT NULL,
  achieved_on TEXT NOT NULL,
  set_id      INTEGER,
  created_at  INTEGER NOT NULL
);
`;

let db = null;

export function open() {
  if (db) return db;
  mkdirSync(bodyDir(), { recursive: true });
  db = new DatabaseSync(dbPath());
  db.exec(DDL);
  // 老库迁移：self-weight 动作要存体重快照
  try {
    const cols = db.prepare('PRAGMA table_info(workout_set)').all().map((c) => c.name);
    if (!cols.includes('bodyweight_kg')) db.exec('ALTER TABLE workout_set ADD COLUMN bodyweight_kg REAL');
    const mealCols = db.prepare('PRAGMA table_info(meal_entry)').all().map((c) => c.name);
    if (!mealCols.includes('sodium_mg')) db.exec('ALTER TABLE meal_entry ADD COLUMN sodium_mg REAL NOT NULL DEFAULT 0');
    if (!mealCols.includes('sugar_g')) db.exec('ALTER TABLE meal_entry ADD COLUMN sugar_g REAL NOT NULL DEFAULT 0');
    const exCols = db.prepare('PRAGMA table_info(exercise)').all().map((c) => c.name);
    if (!exCols.includes('archived')) db.exec('ALTER TABLE exercise ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
    const targetCols = db.prepare('PRAGMA table_info(diet_target)').all().map((c) => c.name);
    if (!targetCols.includes('base_weight')) db.exec('ALTER TABLE diet_target ADD COLUMN base_weight REAL');
    if (!targetCols.includes('set_at')) db.exec('ALTER TABLE diet_target ADD COLUMN set_at INTEGER');
  } catch { /* 表还没建好时下一轮再迁 */ }
  const row = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get();
  if (row === undefined) {
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION));
  }
  return db;
}

export function close() {
  try { db?.close(); } catch { /* 已关闭 */ }
  db = null;
}

/** /health 用：只读统计，缺库时返回 db:false，不抛。 */
export function stats(owner = 'master') {
  try {
    const conn = open();
    const count = (table) => conn.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE owner_id=?`).get(owner).n;
    return {
      db: true,
      schema: Number(conn.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value ?? 0),
      meals: count('meal_entry'),
      workouts: count('workout'),
      foods: count('food'),
      exercises: count('exercise')
    };
  } catch (error) {
    return { db: false, error: '存储暂时不可用', detail: String(error?.message ?? '').slice(0, 120) };
  }
}
