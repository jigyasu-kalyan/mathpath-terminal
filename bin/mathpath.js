#!/usr/bin/env node
import fs from 'node:fs';
import { DOMAINS, TOPICS } from '../src/data/mathRoadmaps.js';
import {
  runBayesSimulation,
  runGradientDescent,
  runGraphBfs,
  runMatrixSimulation,
  runRsaStepper,
} from '../src/math/simulations.js';
import { SqliteStore } from '../src/storage/sqliteStore.js';
import { inspectFileAndBytes } from '../src/terminal/inspector.js';
import { MathPathTui } from '../src/terminal/tuiApp.js';
import {
  buildPersonalizedRoadmap,
  renderAsciiProgressBar,
  renderRoadmapMarkdown,
} from '../src/utils/roadmapEngine.js';

function readPipedStdin() {
  if (process.stdin.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8').trim()));
    process.stdin.on('error', () => resolve(''));
  });
}

function printHelp() {
  process.stdout.write(`MathPath Terminal (Major Project — Problem Statement #354)

Usage:
  mathpath                       Launch interactive raw-mode TUI (requires TTY)
  mathpath roadmap [--pipe]      Print personalized roadmap (reads domain filter from stdin pipe)
  mathpath search <query>        Search topics and resources (find -> show)
  mathpath sim <type>            Run terminal math simulation: matrix | bayes | gradient | rsa | bfs
  mathpath complete <topicId>    Mark a topic complete in SQLite (+25 XP)
  mathpath export [--format md|json]  Stream roadmap to stdout (pipe-friendly)
  mathpath inspect [filePath]    Inspect inode, stat timestamps & hex/binary bytes (CLI-1)
  mathpath --help                Show this help message
`);
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (!cmd && process.stdin.isTTY) {
    const store = new SqliteStore();
    const tui = new MathPathTui(store);
    tui.start();
    return;
  }

  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    printHelp();
    return;
  }

  const store = new SqliteStore();
  try {
    const profile = store.getProfile();
    const completed = store.getCompletedTopicIds();
    const resources = store.getResources();

    if (cmd === 'roadmap') {
      const piped = await readPipedStdin();
      const domainArgIdx = args.indexOf('--domain');
      const domainFilter =
        domainArgIdx >= 0 ? args[domainArgIdx + 1] : piped || null;

      const selectedDomains = domainFilter
        ? domainFilter.split(',').map((s) => s.trim()).filter(Boolean)
        : profile.selectedDomains;

      const roadmap = buildPersonalizedRoadmap({
        selectedDomains,
        level: profile.level,
        goal: profile.goal,
        completedTopicIds: completed,
        resources,
      });

      process.stdout.write(
        `MathPath Roadmap for ${profile.name} (${profile.level} · ${profile.goal}) ${renderAsciiProgressBar(roadmap.overallPct, 18)}\n\n`
      );
      for (const track of roadmap.tracks) {
        process.stdout.write(`== ${track.domain.title} (${track.completedCount}/${track.totalCount}) ==\n`);
        for (const t of track.topics) {
          const mark = t.isCompleted ? '[x]' : t.status === 'ready' ? '[>]' : '[ ]';
          process.stdout.write(`  ${mark} ${t.id}: ${t.title} (${t.estimatedMinutes}m)\n`);
        }
        process.stdout.write('\n');
      }
      return;
    }

    if (cmd === 'search') {
      const query = args.slice(1).join(' ').trim().toLowerCase();
      if (!query) {
        process.stderr.write('Usage: mathpath search <query>\n');
        process.exitCode = 1;
        return;
      }
      const matchedTopics = TOPICS.filter(
        (t) =>
          t.title.toLowerCase().includes(query) ||
          t.summary.toLowerCase().includes(query)
      );
      const matchedResources = resources.filter(
        (r) =>
          r.title.toLowerCase().includes(query) ||
          (r.description || '').toLowerCase().includes(query)
      );
      process.stdout.write(`Topics (${matchedTopics.length}):\n`);
      matchedTopics.forEach((t) => process.stdout.write(`  - [${t.id}] ${t.title}\n`));
      process.stdout.write(`Resources (${matchedResources.length}):\n`);
      matchedResources.forEach((r) =>
        process.stdout.write(`  - [${r.type}] ${r.title} (${r.url || 'local'})\n`)
      );
      return;
    }

    if (cmd === 'sim') {
      const simType = (args[1] || 'matrix').toLowerCase();
      if (simType === 'matrix') {
        const res = runMatrixSimulation({ a: 1, b: 1, c: 0, d: 1 });
        process.stdout.write(`Matrix [[1,1],[0,1]] det=${res.determinant} trace=${res.trace}\n`);
        process.stdout.write(res.asciiLines.join('\n') + '\n');
      } else if (simType === 'bayes') {
        const res = runBayesSimulation({ prior: 0.01 });
        process.stdout.write(
          `Bayes (prior=1%): exact=${(res.exactPosterior * 100).toFixed(2)}% empirical=${(res.empiricalPosterior * 100).toFixed(2)}%\n`
        );
      } else if (simType === 'gradient') {
        const res = runGradientDescent({ learningRate: 0.2 });
        process.stdout.write(`${res.formula}\n${res.asciiLines.join('\n')}\n`);
      } else if (simType === 'rsa') {
        const res = runRsaStepper({ p: 11, q: 13, message: 42 });
        process.stdout.write(
          `RSA p=${res.p} q=${res.q} n=${res.n} e=${res.e} d=${res.d} m=${res.message} -> cipher=${res.cipher} -> decrypted=${res.decrypted}\n`
        );
      } else if (simType === 'bfs') {
        const res = runGraphBfs({ start: 'A', target: 'F' });
        process.stdout.write(
          `${res.graphAscii.join('\n')}\nVisit: ${res.visitOrder.join(' -> ')}\nShortest: ${res.shortestPath.join(' -> ')}\n`
        );
      } else {
        process.stderr.write(`Unknown simulation "${simType}". Choose: matrix|bayes|gradient|rsa|bfs\n`);
        process.exitCode = 1;
      }
      return;
    }

    if (cmd === 'complete') {
      const topicId = args[1];
      if (!topicId || !TOPICS.some((t) => t.id === topicId)) {
        process.stderr.write(`Invalid topicId. Valid IDs: ${TOPICS.map((t) => t.id).join(', ')}\n`);
        process.exitCode = 1;
        return;
      }
      const done = store.toggleCompletedTopic(topicId);
      process.stdout.write(`${topicId}: ${done ? 'completed' : 'unchecked'}\n`);
      return;
    }

    if (cmd === 'export') {
      const fmtIdx = args.indexOf('--format');
      const format = fmtIdx >= 0 ? args[fmtIdx + 1] : 'md';
      const roadmap = buildPersonalizedRoadmap({
        selectedDomains: profile.selectedDomains,
        level: profile.level,
        goal: profile.goal,
        completedTopicIds: completed,
        resources,
      });
      if (format === 'json') {
        process.stdout.write(JSON.stringify({ profile, roadmap }, null, 2) + '\n');
      } else {
        process.stdout.write(renderRoadmapMarkdown(roadmap, profile) + '\n');
      }
      return;
    }

    if (cmd === 'inspect') {
      const target = args[1] || store.dbPath;
      const info = inspectFileAndBytes(target);
      if (!info.exists) {
        process.stderr.write(`File not found: ${target}\n`);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(`File      : ${info.filePath}\n`);
      process.stdout.write(`Inode     : ${info.inode} (hard links: ${info.hardLinks})\n`);
      process.stdout.write(`Size      : ${info.sizeBytes} bytes\n`);
      process.stdout.write(`atime     : ${info.atime}\n`);
      process.stdout.write(`mtime     : ${info.mtime}\n`);
      process.stdout.write(`ctime     : ${info.ctime}\n`);
      process.stdout.write(`birthtime : ${info.birthtime}\n\n`);
      process.stdout.write(`Hex Bytes (xxd style):\n${info.hexLines.join('\n')}\n\n`);
      process.stdout.write(`Binary Bytes (xxd -b style):\n${info.binLines.join('\n')}\n`);
      return;
    }

    process.stderr.write(`Unknown command: ${cmd}\n`);
    printHelp();
    process.exitCode = 1;
  } finally {
    store.close();
  }
}

main();
