import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SEED_CHAT_MESSAGES, SEED_RESOURCES } from '../data/mathRoadmaps.js';

export function getDefaultDbPath() {
  if (process.env.MATHPATH_DB_PATH) {
    return process.env.MATHPATH_DB_PATH;
  }
  return path.join(os.homedir(), '.mathpath', 'mathpath.db');
}

export class SqliteStore {
  constructor(dbPath = getDefaultDbPath()) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.initSchema();
    this.seedDefaults();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS profile (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        name TEXT NOT NULL,
        selected_domains TEXT NOT NULL,
        level TEXT NOT NULL,
        goal TEXT NOT NULL,
        has_onboarded INTEGER NOT NULL DEFAULT 0,
        xp INTEGER NOT NULL DEFAULT 0,
        streak INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS completed_topics (
        topic_id TEXT PRIMARY KEY,
        completed_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bookmarks (
        resource_id TEXT PRIMARY KEY,
        saved_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS topic_notes (
        topic_id TEXT PRIMARY KEY,
        note TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS resources (
        id TEXT PRIMARY KEY,
        topic_id TEXT NOT NULL,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        url TEXT NOT NULL,
        author TEXT NOT NULL,
        upvotes INTEGER NOT NULL DEFAULT 1,
        goal_tags TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        synced INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        domain_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'delivered',
        is_self INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS quiz_attempts (
        problem_id TEXT PRIMARY KEY,
        solved INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_attempt_at INTEGER NOT NULL
      );
    `);
  }

  seedDefaults() {
    const existingProfile = this.db.prepare('SELECT id FROM profile WHERE id = 1').get();
    if (!existingProfile) {
      this.db
        .prepare(
          `INSERT INTO profile (id, name, selected_domains, level, goal, has_onboarded, xp, streak)
           VALUES (1, ?, ?, ?, ?, 0, 0, 0)`
        )
        .run(
          'Math Explorer',
          JSON.stringify(['linear-algebra', 'probability']),
          'beginner',
          'intuition'
        );
    }

    const resCount = this.db.prepare('SELECT COUNT(*) as cnt FROM resources').get().cnt;
    if (resCount === 0) {
      const insertRes = this.db.prepare(
        `INSERT OR IGNORE INTO resources
         (id, topic_id, type, title, description, url, author, upvotes, goal_tags, created_at, synced)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
      );
      for (const r of SEED_RESOURCES) {
        insertRes.run(
          r.id,
          r.topicId,
          r.type,
          r.title,
          r.description || '',
          r.url || '',
          r.author || 'Community',
          r.upvotes || 1,
          JSON.stringify(r.goalTags || ['intuition']),
          r.createdAt || Date.now()
        );
      }
    }

    const chatCount = this.db.prepare('SELECT COUNT(*) as cnt FROM chat_messages').get().cnt;
    if (chatCount === 0) {
      const insertMsg = this.db.prepare(
        `INSERT OR IGNORE INTO chat_messages
         (id, domain_id, sender_name, text, created_at, status, is_self)
         VALUES (?, ?, ?, ?, ?, ?, 0)`
      );
      for (const list of Object.values(SEED_CHAT_MESSAGES)) {
        for (const m of list) {
          insertMsg.run(
            m.id,
            m.domainId,
            m.senderName,
            m.text,
            m.createdAt,
            m.status || 'delivered'
          );
        }
      }
    }
  }

  getProfile() {
    const row = this.db.prepare('SELECT * FROM profile WHERE id = 1').get();
    return {
      name: row.name,
      selectedDomains: JSON.parse(row.selected_domains),
      level: row.level,
      goal: row.goal,
      hasOnboarded: Boolean(row.has_onboarded),
      xp: row.xp || 0,
      streak: row.streak || 0,
    };
  }

  saveProfile(patch) {
    const cur = this.getProfile();
    const next = { ...cur, ...patch };
    this.db
      .prepare(
        `UPDATE profile
         SET name = ?, selected_domains = ?, level = ?, goal = ?, has_onboarded = ?, xp = ?, streak = ?
         WHERE id = 1`
      )
      .run(
        next.name,
        JSON.stringify(next.selectedDomains),
        next.level,
        next.goal,
        next.hasOnboarded ? 1 : 0,
        next.xp,
        next.streak
      );
    return next;
  }

  getCompletedTopicIds() {
    return this.db
      .prepare('SELECT topic_id FROM completed_topics ORDER BY completed_at ASC')
      .all()
      .map((r) => r.topic_id);
  }

  toggleCompletedTopic(topicId) {
    const existing = this.db
      .prepare('SELECT topic_id FROM completed_topics WHERE topic_id = ?')
      .get(topicId);
    if (existing) {
      this.db.prepare('DELETE FROM completed_topics WHERE topic_id = ?').run(topicId);
      return false;
    }
    this.db
      .prepare('INSERT INTO completed_topics (topic_id, completed_at) VALUES (?, ?)')
      .run(topicId, Date.now());
    const prof = this.getProfile();
    this.saveProfile({ xp: prof.xp + 25 });
    return true;
  }

  getBookmarks() {
    return this.db
      .prepare('SELECT resource_id FROM bookmarks')
      .all()
      .map((r) => r.resource_id);
  }

  toggleBookmark(resourceId) {
    const existing = this.db
      .prepare('SELECT resource_id FROM bookmarks WHERE resource_id = ?')
      .get(resourceId);
    if (existing) {
      this.db.prepare('DELETE FROM bookmarks WHERE resource_id = ?').run(resourceId);
      return false;
    }
    this.db
      .prepare('INSERT INTO bookmarks (resource_id, saved_at) VALUES (?, ?)')
      .run(resourceId, Date.now());
    return true;
  }

  getNote(topicId) {
    const row = this.db
      .prepare('SELECT note FROM topic_notes WHERE topic_id = ?')
      .get(topicId);
    return row ? row.note : '';
  }

  saveNote(topicId, note) {
    this.db
      .prepare(
        `INSERT INTO topic_notes (topic_id, note, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(topic_id) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at`
      )
      .run(topicId, note, Date.now());
  }

  getResources() {
    return this.db
      .prepare('SELECT * FROM resources ORDER BY upvotes DESC, created_at DESC')
      .all()
      .map((r) => ({
        id: r.id,
        topicId: r.topic_id,
        type: r.type,
        title: r.title,
        description: r.description,
        url: r.url,
        author: r.author,
        upvotes: r.upvotes,
        goalTags: JSON.parse(r.goal_tags),
        createdAt: r.created_at,
        synced: Boolean(r.synced),
      }));
  }

  upsertResource(resource) {
    this.db
      .prepare(
        `INSERT INTO resources
         (id, topic_id, type, title, description, url, author, upvotes, goal_tags, created_at, synced)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           upvotes = MAX(resources.upvotes, excluded.upvotes),
           synced = excluded.synced`
      )
      .run(
        resource.id,
        resource.topicId,
        resource.type,
        resource.title,
        resource.description || '',
        resource.url || '',
        resource.author || 'Community',
        resource.upvotes || 1,
        JSON.stringify(resource.goalTags || ['intuition']),
        resource.createdAt || Date.now(),
        resource.synced === false ? 0 : 1
      );
  }

  upvoteResource(resourceId) {
    this.db.prepare('UPDATE resources SET upvotes = upvotes + 1 WHERE id = ?').run(resourceId);
  }

  getChatMessages(domainId) {
    return this.db
      .prepare('SELECT * FROM chat_messages WHERE domain_id = ? ORDER BY created_at ASC')
      .all(domainId)
      .map((m) => ({
        id: m.id,
        domainId: m.domain_id,
        senderName: m.sender_name,
        text: m.text,
        createdAt: m.created_at,
        status: m.status,
        isSelf: Boolean(m.is_self),
      }));
  }

  upsertChatMessage(msg) {
    this.db
      .prepare(
        `INSERT INTO chat_messages (id, domain_id, sender_name, text, created_at, status, is_self)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET status = excluded.status, text = excluded.text`
      )
      .run(
        msg.id,
        msg.domainId,
        msg.senderName,
        msg.text,
        msg.createdAt || Date.now(),
        msg.status || 'delivered',
        msg.isSelf ? 1 : 0
      );
  }

  recordQuizAttempt(problemId, isCorrect) {
    const cur = this.db
      .prepare('SELECT * FROM quiz_attempts WHERE problem_id = ?')
      .get(problemId);
    const solved = cur?.solved ? 1 : isCorrect ? 1 : 0;
    const attempts = (cur?.attempts || 0) + 1;
    this.db
      .prepare(
        `INSERT INTO quiz_attempts (problem_id, solved, attempts, last_attempt_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(problem_id) DO UPDATE SET
           solved = excluded.solved,
           attempts = excluded.attempts,
           last_attempt_at = excluded.last_attempt_at`
      )
      .run(problemId, solved, attempts, Date.now());

    const prof = this.getProfile();
    if (isCorrect) {
      this.saveProfile({ xp: prof.xp + 30, streak: prof.streak + 1 });
    } else {
      this.saveProfile({ streak: 0 });
    }
    return this.getProfile();
  }

  getSolvedProblemIds() {
    return this.db
      .prepare('SELECT problem_id FROM quiz_attempts WHERE solved = 1')
      .all()
      .map((r) => r.problem_id);
  }

  close() {
    this.db.close();
  }
}
