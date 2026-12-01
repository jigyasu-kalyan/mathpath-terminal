import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { SEED_RESOURCES } from '../src/data/mathRoadmaps.js';
import {
  runBayesSimulation,
  runGradientDescent,
  runGraphBfs,
  runMatrixSimulation,
  runRsaStepper,
} from '../src/math/simulations.js';
import { SqliteStore } from '../src/storage/sqliteStore.js';
import { renderSingleLineProgress } from '../src/terminal/ansi.js';
import { parseKeyBuffer, wrapNext, wrapPrev } from '../src/terminal/input.js';
import { inspectFileAndBytes } from '../src/terminal/inspector.js';
import { buildPersonalizedRoadmap, renderRoadmapMarkdown } from '../src/utils/roadmapEngine.js';

const BIN_PATH = path.resolve('bin/mathpath.js');

test('parseKeyBuffer decodes raw arrow bytes, Ctrl+C (byte 3), and modulo wrap-around', () => {
  assert.equal(parseKeyBuffer(Buffer.from([27, 91, 65])).type, 'UP');
  assert.equal(parseKeyBuffer(Buffer.from([27, 91, 66])).type, 'DOWN');
  assert.equal(parseKeyBuffer(Buffer.from([27, 91, 67])).type, 'RIGHT');
  assert.equal(parseKeyBuffer(Buffer.from([27, 91, 68])).type, 'LEFT');
  assert.equal(parseKeyBuffer(Buffer.from([3])).type, 'CTRL_C');
  assert.equal(parseKeyBuffer(Buffer.from('h')).char, 'h');

  assert.equal(wrapNext(2, 3), 0);
  assert.equal(wrapPrev(0, 3), 2);
});

test('renderSingleLineProgress uses \\r carriage return and proportional fill', () => {
  const bar = renderSingleLineProgress({ elapsedMs: 5000, durationMs: 10000, width: 10 });
  assert.ok(bar.startsWith('\r'));
  assert.ok(bar.includes('█████░░░░░'));
  assert.ok(bar.includes('50%'));
});

test('math simulations produce mathematically valid outputs', () => {
  const mat = runMatrixSimulation({ a: 1, b: 1, c: 0, d: 1 });
  assert.equal(mat.determinant, 1);
  assert.deepEqual(mat.iHat, [1, 0]);
  assert.deepEqual(mat.jHat, [1, 1]);

  const singular = runMatrixSimulation({ a: 2, b: 4, c: 1, d: 2 });
  assert.equal(singular.isSingular, true);

  const bayes = runBayesSimulation({ prior: 0.01, sensitivity: 0.99, falsePositive: 0.01, trials: 500 });
  assert.ok(Math.abs(bayes.exactPosterior - 0.5) < 0.01);

  const gd = runGradientDescent({ startX: -2, learningRate: 0.2, steps: 12 });
  const finalPt = gd.history[gd.history.length - 1];
  assert.ok(Math.abs(finalPt.x - 2) < 0.05);

  const rsa = runRsaStepper({ p: 11, q: 13, message: 42 });
  assert.equal(rsa.n, 143);
  assert.equal(rsa.decrypted, 42);
  assert.equal(rsa.verified, true);

  const bfs = runGraphBfs({ start: 'A', target: 'F' });
  assert.deepEqual(bfs.shortestPath, ['A', 'C', 'F']);
  assert.equal(bfs.distance, 2);
});

test('SqliteStore persists profile, progress, notes, quizzes, and deduplicated chat', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mathpath-db-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const store = new SqliteStore(dbPath);

  try {
    store.saveProfile({ name: 'Jigyasu', selectedDomains: ['number-theory'], hasOnboarded: true });
    assert.equal(store.getProfile().name, 'Jigyasu');

    const done = store.toggleCompletedTopic('nt-primes');
    assert.equal(done, true);
    assert.equal(store.getProfile().xp, 25);

    store.saveNote('nt-primes', 'Euclid proof by contradiction');
    assert.equal(store.getNote('nt-primes'), 'Euclid proof by contradiction');

    const profAfterQuiz = store.recordQuizAttempt('qp-5', true);
    assert.equal(profAfterQuiz.xp, 55);
    assert.equal(profAfterQuiz.streak, 1);

    store.upsertChatMessage({
      id: 'm1',
      domainId: 'number-theory',
      senderName: 'Jigyasu',
      text: 'Hello RSA',
      createdAt: 1000,
      status: 'sending',
      isSelf: true,
    });
    store.upsertChatMessage({
      id: 'm1',
      domainId: 'number-theory',
      senderName: 'Jigyasu',
      text: 'Hello RSA',
      createdAt: 1000,
      status: 'delivered',
      isSelf: true,
    });
    const msgs = store.getChatMessages('number-theory').filter((m) => m.id === 'm1');
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].status, 'delivered');

    const stat = inspectFileAndBytes(dbPath);
    assert.equal(stat.exists, true);
    assert.ok(stat.inode > 0);
    assert.ok(stat.sizeBytes > 0);
    assert.ok(stat.hexLines.length > 0);
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('roadmapEngine and piped CLI subcommands work end-to-end', () => {
  const roadmap = buildPersonalizedRoadmap({
    selectedDomains: ['linear-algebra'],
    level: 'beginner',
    goal: 'intuition',
    completedTopicIds: ['la-vectors'],
    resources: SEED_RESOURCES,
  });
  assert.equal(roadmap.overallPct, 33);
  const md = renderRoadmapMarkdown(roadmap, { name: 'Tester', level: 'beginner', goal: 'intuition', xp: 25 });
  assert.ok(md.includes('Vectors & Geometric Intuition'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mathpath-cli-'));
  const dbPath = path.join(tmpDir, 'cli.db');
  const env = { ...process.env, MATHPATH_DB_PATH: dbPath };

  try {
    const piped = spawnSync(process.execPath, [BIN_PATH, 'roadmap', '--pipe'], {
      input: 'number-theory\n',
      encoding: 'utf8',
      env,
    });
    assert.equal(piped.status, 0);
    assert.ok(piped.stdout.includes('Number Theory'));

    const simOut = spawnSync(process.execPath, [BIN_PATH, 'sim', 'rsa'], {
      encoding: 'utf8',
      env,
    });
    assert.equal(simOut.status, 0);
    assert.ok(simOut.stdout.includes('decrypted=42'));

    const inspectOut = spawnSync(process.execPath, [BIN_PATH, 'inspect'], {
      encoding: 'utf8',
      env,
    });
    assert.equal(inspectOut.status, 0);
    assert.ok(inspectOut.stdout.includes('Inode'));
    assert.ok(inspectOut.stdout.includes('Hex Bytes'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
