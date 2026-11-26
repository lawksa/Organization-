import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

/**
 * SQLite storage (built into Node 22+, nothing to install).
 * Every appointment query is scoped by user_id, so people never see each other's data.
 */
export function openDb(file) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,             -- Telegram user id
      name TEXT NOT NULL DEFAULT '',
      username TEXT,
      role TEXT NOT NULL DEFAULT 'member',  -- owner | member
      status TEXT NOT NULL DEFAULT 'new',  -- new | pending | allowed | blocked
      digest INTEGER NOT NULL DEFAULT 1,    -- morning summary on/off
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS appointments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      date TEXT NOT NULL,                 -- YYYY-MM-DD (first occurrence)
      time TEXT NOT NULL DEFAULT '',      -- HH:MM, '' = all day
      duration INTEGER NOT NULL DEFAULT 60,
      place TEXT NOT NULL DEFAULT '',
      with_whom TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      remind INTEGER NOT NULL DEFAULT 30, -- minutes before; 0 = none
      repeat TEXT NOT NULL DEFAULT '',    -- '' | daily | weekly | monthly
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS appointments_user ON appointments(user_id);
    CREATE TABLE IF NOT EXISTS reminders_sent (
      appointment_id INTEGER NOT NULL REFERENCES appointments(id) ON DELETE CASCADE,
      occurrence TEXT NOT NULL,           -- YYYY-MM-DD
      PRIMARY KEY (appointment_id, occurrence)
    );
    CREATE TABLE IF NOT EXISTS digests_sent (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL,
      PRIMARY KEY (user_id, day)
    );
  `);

  const q = (sql) => db.prepare(sql);
  const row = (r) => (r ? { ...r } : undefined);
  const apptRow = (r) =>
    r && {
      id: r.id, userId: r.user_id, title: r.title, date: r.date, time: r.time, duration: r.duration,
      place: r.place, with: r.with_whom, notes: r.notes, remind: r.remind, repeat: r.repeat,
    };

  return {
    raw: db,

    // ----- users -----
    getUser: (id) => row(q("SELECT * FROM users WHERE id = ?").get(id)),
    owner: () => row(q("SELECT * FROM users WHERE role = 'owner' LIMIT 1").get()),
    upsertUser({ id, name, username }) {
      q(`INSERT INTO users (id, name, username) VALUES (?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, username = excluded.username`).run(id, name || "", username || null);
      return row(q("SELECT * FROM users WHERE id = ?").get(id));
    },
    makeOwner(id) {
      q("UPDATE users SET role = 'member' WHERE role = 'owner' AND id != ?").run(id);
      q(`INSERT INTO users (id, role, status) VALUES (?, 'owner', 'allowed')
         ON CONFLICT(id) DO UPDATE SET role = 'owner', status = 'allowed'`).run(id);
    },
    setStatus: (id, status) => q("UPDATE users SET status = ? WHERE id = ? AND role != 'owner'").run(status, id),
    setDigest: (id, on) => q("UPDATE users SET digest = ? WHERE id = ?").run(on ? 1 : 0, id),
    listUsers: () => q("SELECT * FROM users ORDER BY role = 'owner' DESC, created_at").all().map(row),
    allowedUsers: () => q("SELECT * FROM users WHERE status = 'allowed'").all().map(row),

    // ----- appointments (always scoped to one user) -----
    addAppt(userId, a) {
      const r = q(`INSERT INTO appointments (user_id, title, date, time, duration, place, with_whom, notes, remind, repeat)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        userId, a.title, a.date, a.time || "", a.duration ?? 60, a.place || "", a.with || "", a.notes || "", a.remind ?? 30, a.repeat || "",
      );
      return apptRow(q("SELECT * FROM appointments WHERE id = ?").get(Number(r.lastInsertRowid)));
    },
    getAppt: (userId, id) => apptRow(q("SELECT * FROM appointments WHERE id = ? AND user_id = ?").get(id, userId)),
    listAppts: (userId) => q("SELECT * FROM appointments WHERE user_id = ? ORDER BY date, time").all(userId).map(apptRow),
    updateAppt(userId, id, c) {
      const cur = this.getAppt(userId, id);
      if (!cur) return undefined;
      const n = { ...cur, ...c };
      q(`UPDATE appointments SET title = ?, date = ?, time = ?, duration = ?, place = ?, with_whom = ?, notes = ?, remind = ?, repeat = ?
         WHERE id = ? AND user_id = ?`).run(n.title, n.date, n.time || "", n.duration, n.place || "", n.with || "", n.notes || "", n.remind, n.repeat || "", id, userId);
      // A new time means the reminder should fire again
      if (c.date !== undefined || c.time !== undefined || c.remind !== undefined) q("DELETE FROM reminders_sent WHERE appointment_id = ?").run(id);
      return this.getAppt(userId, id);
    },
    deleteAppt: (userId, id) => q("DELETE FROM appointments WHERE id = ? AND user_id = ?").run(id, userId).changes > 0,

    // ----- reminder bookkeeping -----
    reminderSent: (apptId, occ) => !!q("SELECT 1 FROM reminders_sent WHERE appointment_id = ? AND occurrence = ?").get(apptId, occ),
    markReminder: (apptId, occ) => q("INSERT OR IGNORE INTO reminders_sent VALUES (?, ?)").run(apptId, occ),
    digestSent: (userId, day) => !!q("SELECT 1 FROM digests_sent WHERE user_id = ? AND day = ?").get(userId, day),
    markDigest: (userId, day) => q("INSERT OR IGNORE INTO digests_sent VALUES (?, ?)").run(userId, day),
  };
}
