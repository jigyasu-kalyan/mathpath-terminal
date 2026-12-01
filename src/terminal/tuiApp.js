import fs from 'node:fs';
import path from 'node:path';
import { DOMAINS, GOALS, LEVELS, RESOURCE_TYPES, THOUGHT_PROBLEMS, TOPICS } from '../data/mathRoadmaps.js';
import {
  MATRIX_PRESETS,
  runBayesSimulation,
  runGradientDescent,
  runGraphBfs,
  runMatrixSimulation,
  runRsaStepper,
} from '../math/simulations.js';
import {
  pushChatMessageToFirebase,
  pushResourceToFirebase,
  syncResourcesWithFirebase,
} from '../services/firebaseSync.js';
import {
  buildPersonalizedRoadmap,
  renderAsciiProgressBar,
  renderRoadmapMarkdown,
} from '../utils/roadmapEngine.js';
import { ANSI, renderSingleLineProgress, truncateVisible } from './ansi.js';
import { parseKeyBuffer, wrapNext, wrapPrev } from './input.js';
import { inspectFileAndBytes } from './inspector.js';
import { ChildProcessRegistry } from './processTools.js';

const VIEWS = [
  { id: 'roadmap', key: '1', label: 'Roadmap' },
  { id: 'sims', key: '2', label: 'Math Sims' },
  { id: 'quiz', key: '3', label: 'Quizzes' },
  { id: 'community', key: '4', label: 'Community' },
  { id: 'system', key: '5', label: 'Focus & Sys' },
];

const SIM_TABS = ['matrix', 'bayes', 'gradient', 'rsa', 'bfs'];

export class MathPathTui {
  constructor(store) {
    this.store = store;
    this.children = new ChildProcessRegistry();

    this.activeView = 'roadmap';
    this.syncMode = 'local-sqlite';
    this.lastBytes = [];
    this.statusMessage = 'Ready. Use [1-5] tabs, Arrow keys to navigate, [Q] to quit.';

    // View 1: Roadmap state
    this.trackIndex = 0;
    this.topicIndex = 0;
    this.resourceIndex = 0;

    // View 2: Math Sims state
    this.simIndex = 0;
    this.matrixPresetIdx = 1;
    this.bayesPriors = [0.01, 0.05, 0.2, 0.5];
    this.bayesPriorIdx = 0;
    this.bayesResult = runBayesSimulation({ prior: 0.01 });
    this.gradRates = [0.1, 0.2, 0.5, 0.85, 1.02];
    this.gradRateIdx = 1;
    this.rsaPairs = [
      [11, 13],
      [17, 19],
      [23, 29],
    ];
    this.rsaPairIdx = 0;
    this.bfsTargets = ['D', 'E', 'F'];
    this.bfsTargetIdx = 2;

    // View 3: Quiz state
    this.quizIndex = 0;
    this.quizOptionIndex = 0;
    this.quizShowHint = false;
    this.quizFeedback = null;

    // View 4: Community state
    this.chatDomainIndex = 0;
    this.simulateChatFail = false;

    // View 5: Focus timer (\r) & child worker state
    this.focusTimerHandle = null;
    this.focusStartMs = 0;
    this.focusDurationMs = 15000;
    this.workerChild = null;
    this.workerFrozen = false;
    this.workerLogs = [];

    // Inline text/onboarding prompt state
    this.prompt = null;
    this.cleanedUp = false;
  }

  getRoadmapData() {
    const profile = this.store.getProfile();
    const completed = this.store.getCompletedTopicIds();
    const resources = this.store.getResources();
    const roadmap = buildPersonalizedRoadmap({
      selectedDomains: profile.selectedDomains,
      level: profile.level,
      goal: profile.goal,
      completedTopicIds: completed,
      resources,
    });
    return { profile, completed, resources, roadmap };
  }

  start() {
    if (!process.stdin.isTTY) {
      process.stderr.write('Interactive TUI requires a TTY. Use --help for pipe/CLI subcommands.\n');
      process.exit(1);
    }

    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdout.write(ANSI.HIDE_CURSOR);

    const profile = this.store.getProfile();
    if (!profile.hasOnboarded) {
      this.openOnboardingPrompt();
    }

    syncResourcesWithFirebase(this.store).then((res) => {
      this.syncMode = res.mode;
      this.render();
    });

    this.onStdinData = (buf) => this.handleInput(buf);
    this.onResize = () => this.render();
    this.onSigInt = () => this.exitCleanly(0);
    this.onSigTerm = () => this.exitCleanly(0);

    process.stdin.on('data', this.onStdinData);
    process.stdout.on('resize', this.onResize);
    process.on('SIGINT', this.onSigInt);
    process.on('SIGTERM', this.onSigTerm);

    this.render();
  }

  exitCleanly(code = 0) {
    if (this.cleanedUp) return;
    this.cleanedUp = true;

    if (this.focusTimerHandle) {
      clearInterval(this.focusTimerHandle);
      this.focusTimerHandle = null;
    }
    this.children.killAll();

    try {
      if (process.stdin.isTTY) {
        process.stdin.setRawMode(false);
      }
      process.stdin.pause();
      if (this.onStdinData) process.stdin.off('data', this.onStdinData);
      if (this.onResize) process.stdout.off('resize', this.onResize);
      process.off('SIGINT', this.onSigInt);
      process.off('SIGTERM', this.onSigTerm);
    } catch {
      // Ignore cleanup errors
    }

    process.stdout.write(ANSI.SHOW_CURSOR + ANSI.RESET + '\n');
    try {
      this.store.close();
    } catch {
      // Ignore
    }
    process.exit(code);
  }

  openTextPrompt({ title, subtitle, initial = '', onSubmit }) {
    this.prompt = {
      kind: 'text',
      title,
      subtitle,
      value: initial,
      onSubmit,
    };
  }

  openOnboardingPrompt() {
    const prof = this.store.getProfile();
    this.prompt = {
      kind: 'onboarding',
      step: 0, // 0 = domains, 1 = level, 2 = goal
      cursor: 0,
      selectedDomains: new Set(prof.selectedDomains),
      levelIdx: Math.max(0, LEVELS.findIndex((l) => l.id === prof.level)),
      goalIdx: Math.max(0, GOALS.findIndex((g) => g.id === prof.goal)),
    };
  }

  handleInput(buf) {
    const key = parseKeyBuffer(buf);
    this.lastBytes = key.rawBytes;

    if (key.type === 'CTRL_C' || key.type === 'EOF') {
      this.exitCleanly(0);
      return;
    }

    if (this.prompt) {
      this.handlePromptInput(key);
      this.render();
      return;
    }

    // Stop focus timer if user hits Space/S/Esc during timer
    if (this.focusTimerHandle && (key.type === 'ESC' || key.char === 's' || key.char === 'S')) {
      clearInterval(this.focusTimerHandle);
      this.focusTimerHandle = null;
      this.statusMessage = 'Focus timer stopped.';
      this.render();
      return;
    }

    const ch = (key.char || '').toLowerCase();

    if (ch === 'q') {
      this.exitCleanly(0);
      return;
    }
    if (ch === '1') {
      this.activeView = 'roadmap';
      this.render();
      return;
    }
    if (ch === '2') {
      this.activeView = 'sims';
      this.render();
      return;
    }
    if (ch === '3') {
      this.activeView = 'quiz';
      this.render();
      return;
    }
    if (ch === '4') {
      this.activeView = 'community';
      this.render();
      return;
    }
    if (ch === '5') {
      this.activeView = 'system';
      this.render();
      return;
    }
    if (ch === 'p') {
      this.openOnboardingPrompt();
      this.render();
      return;
    }

    if (this.activeView === 'roadmap') this.handleRoadmapKey(key, ch);
    else if (this.activeView === 'sims') this.handleSimsKey(key, ch);
    else if (this.activeView === 'quiz') this.handleQuizKey(key, ch);
    else if (this.activeView === 'community') this.handleCommunityKey(key, ch);
    else if (this.activeView === 'system') this.handleSystemKey(key, ch);

    this.render();
  }

  handlePromptInput(key) {
    if (this.prompt.kind === 'text') {
      if (key.type === 'ESC') {
        this.prompt = null;
        this.statusMessage = 'Cancelled input.';
        return;
      }
      if (key.type === 'ENTER') {
        const val = this.prompt.value.trim();
        const cb = this.prompt.onSubmit;
        this.prompt = null;
        cb?.(val);
        return;
      }
      if (key.type === 'BACKSPACE') {
        this.prompt.value = this.prompt.value.slice(0, -1);
        return;
      }
      if (key.type === 'SPACE' || (key.type === 'CHAR' && key.char >= ' ')) {
        this.prompt.value += key.char;
      }
      return;
    }

    if (this.prompt.kind === 'onboarding') {
      const p = this.prompt;
      if (key.type === 'ESC') {
        this.prompt = null;
        return;
      }
      if (p.step === 0) {
        if (key.type === 'UP') p.cursor = wrapPrev(p.cursor, DOMAINS.length);
        else if (key.type === 'DOWN') p.cursor = wrapNext(p.cursor, DOMAINS.length);
        else if (key.type === 'SPACE') {
          const id = DOMAINS[p.cursor].id;
          if (p.selectedDomains.has(id) && p.selectedDomains.size > 1) p.selectedDomains.delete(id);
          else p.selectedDomains.add(id);
        } else if (key.type === 'ENTER') {
          p.step = 1;
          p.cursor = p.levelIdx;
        }
      } else if (p.step === 1) {
        if (key.type === 'UP') p.levelIdx = wrapPrev(p.levelIdx, LEVELS.length);
        else if (key.type === 'DOWN') p.levelIdx = wrapNext(p.levelIdx, LEVELS.length);
        else if (key.type === 'ENTER') {
          p.step = 2;
          p.cursor = p.goalIdx;
        }
      } else if (p.step === 2) {
        if (key.type === 'UP') p.goalIdx = wrapPrev(p.goalIdx, GOALS.length);
        else if (key.type === 'DOWN') p.goalIdx = wrapNext(p.goalIdx, GOALS.length);
        else if (key.type === 'ENTER') {
          this.store.saveProfile({
            selectedDomains: Array.from(p.selectedDomains),
            level: LEVELS[p.levelIdx].id,
            goal: GOALS[p.goalIdx].id,
            hasOnboarded: true,
          });
          this.trackIndex = 0;
          this.topicIndex = 0;
          this.prompt = null;
          this.statusMessage = 'Personalized roadmap updated in SQLite!';
        }
      }
    }
  }

  handleRoadmapKey(key, ch) {
    const { roadmap, profile } = this.getRoadmapData();
    const tracks = roadmap.tracks;
    if (tracks.length === 0) return;
    this.trackIndex = Math.min(this.trackIndex, tracks.length - 1);
    const activeTrack = tracks[this.trackIndex];
    const topics = activeTrack.topics;
    this.topicIndex = Math.min(this.topicIndex, Math.max(0, topics.length - 1));
    const topic = topics[this.topicIndex];

    if (key.type === 'LEFT') {
      this.trackIndex = wrapPrev(this.trackIndex, tracks.length);
      this.topicIndex = 0;
      this.resourceIndex = 0;
    } else if (key.type === 'RIGHT' || key.type === 'TAB') {
      this.trackIndex = wrapNext(this.trackIndex, tracks.length);
      this.topicIndex = 0;
      this.resourceIndex = 0;
    } else if (key.type === 'UP') {
      this.topicIndex = wrapPrev(this.topicIndex, topics.length);
      this.resourceIndex = 0;
    } else if (key.type === 'DOWN') {
      this.topicIndex = wrapNext(this.topicIndex, topics.length);
      this.resourceIndex = 0;
    } else if (key.type === 'SPACE' || key.type === 'ENTER') {
      if (topic) {
        const nowDone = this.store.toggleCompletedTopic(topic.id);
        this.statusMessage = nowDone
          ? `Completed "${topic.title}" (+25 XP)!`
          : `Unmarked "${topic.title}".`;
      }
    } else if (ch === 'r' && topic?.resources?.length) {
      const res = topic.resources[this.resourceIndex % topic.resources.length];
      this.resourceIndex = wrapNext(this.resourceIndex, topic.resources.length);
      if (res.url) {
        this.children.openUrl(res.url);
        this.statusMessage = `Opened "${res.title}" in default browser.`;
      }
    } else if (ch === 'b' && topic?.resources?.length) {
      const res = topic.resources[this.resourceIndex % topic.resources.length];
      const saved = this.store.toggleBookmark(res.id);
      this.statusMessage = saved ? `Bookmarked "${res.title}".` : `Removed bookmark.`;
    } else if (ch === 'n' && topic) {
      this.openTextPrompt({
        title: `Study Note — ${topic.title}`,
        subtitle: 'Type your note and press Enter to save to SQLite (Esc to cancel):',
        initial: this.store.getNote(topic.id),
        onSubmit: (val) => {
          this.store.saveNote(topic.id, val);
          this.statusMessage = `Saved study note for "${topic.title}".`;
        },
      });
    } else if (ch === 'e') {
      const exportDir = path.join(process.cwd(), 'exports');
      fs.mkdirSync(exportDir, { recursive: true });
      const outPath = path.join(exportDir, 'roadmap.md');
      fs.writeFileSync(outPath, renderRoadmapMarkdown(roadmap, profile), 'utf8');
      this.statusMessage = `Exported roadmap Markdown to ${outPath}`;
    } else if (ch === 's' && topic?.simId) {
      this.simIndex = Math.max(0, SIM_TABS.indexOf(topic.simId));
      this.activeView = 'sims';
    }
  }

  handleSimsKey(key, ch) {
    if (key.type === 'LEFT') {
      this.simIndex = wrapPrev(this.simIndex, SIM_TABS.length);
      return;
    }
    if (key.type === 'RIGHT' || key.type === 'TAB') {
      this.simIndex = wrapNext(this.simIndex, SIM_TABS.length);
      return;
    }

    const sim = SIM_TABS[this.simIndex];
    if (sim === 'matrix' && (key.type === 'UP' || key.type === 'DOWN' || key.type === 'SPACE' || key.type === 'ENTER')) {
      this.matrixPresetIdx =
        key.type === 'UP'
          ? wrapPrev(this.matrixPresetIdx, MATRIX_PRESETS.length)
          : wrapNext(this.matrixPresetIdx, MATRIX_PRESETS.length);
    } else if (sim === 'bayes') {
      if (key.type === 'UP' || key.type === 'DOWN') {
        this.bayesPriorIdx =
          key.type === 'UP'
            ? wrapPrev(this.bayesPriorIdx, this.bayesPriors.length)
            : wrapNext(this.bayesPriorIdx, this.bayesPriors.length);
      }
      if (key.type === 'UP' || key.type === 'DOWN' || key.type === 'SPACE' || key.type === 'ENTER') {
        this.bayesResult = runBayesSimulation({ prior: this.bayesPriors[this.bayesPriorIdx] });
      }
    } else if (sim === 'gradient' && (key.type === 'UP' || key.type === 'DOWN' || key.type === 'SPACE')) {
      this.gradRateIdx =
        key.type === 'UP'
          ? wrapPrev(this.gradRateIdx, this.gradRates.length)
          : wrapNext(this.gradRateIdx, this.gradRates.length);
    } else if (sim === 'rsa' && (key.type === 'UP' || key.type === 'DOWN' || key.type === 'SPACE')) {
      this.rsaPairIdx =
        key.type === 'UP'
          ? wrapPrev(this.rsaPairIdx, this.rsaPairs.length)
          : wrapNext(this.rsaPairIdx, this.rsaPairs.length);
    } else if (sim === 'bfs' && (key.type === 'UP' || key.type === 'DOWN' || key.type === 'SPACE')) {
      this.bfsTargetIdx =
        key.type === 'UP'
          ? wrapPrev(this.bfsTargetIdx, this.bfsTargets.length)
          : wrapNext(this.bfsTargetIdx, this.bfsTargets.length);
    }
  }

  handleQuizKey(key, ch) {
    const prob = THOUGHT_PROBLEMS[this.quizIndex];
    if (key.type === 'LEFT') {
      this.quizIndex = wrapPrev(this.quizIndex, THOUGHT_PROBLEMS.length);
      this.quizOptionIndex = 0;
      this.quizShowHint = false;
      this.quizFeedback = null;
    } else if (key.type === 'RIGHT' || key.type === 'TAB') {
      this.quizIndex = wrapNext(this.quizIndex, THOUGHT_PROBLEMS.length);
      this.quizOptionIndex = 0;
      this.quizShowHint = false;
      this.quizFeedback = null;
    } else if (key.type === 'UP') {
      this.quizOptionIndex = wrapPrev(this.quizOptionIndex, prob.options.length);
    } else if (key.type === 'DOWN') {
      this.quizOptionIndex = wrapNext(this.quizOptionIndex, prob.options.length);
    } else if (ch === 'h') {
      this.quizShowHint = !this.quizShowHint;
    } else if (key.type === 'ENTER' || key.type === 'SPACE') {
      const correct = this.quizOptionIndex === prob.correctIndex;
      const prof = this.store.recordQuizAttempt(prob.id, correct);
      this.quizFeedback = {
        correct,
        text: correct
          ? `Correct! (+30 XP · Streak ${prof.streak}) ${prob.explanation}`
          : `Not quite (Streak reset). ${prob.explanation}`,
      };
    }
  }

  handleCommunityKey(key, ch) {
    const domain = DOMAINS[this.chatDomainIndex];
    if (key.type === 'LEFT') {
      this.chatDomainIndex = wrapPrev(this.chatDomainIndex, DOMAINS.length);
    } else if (key.type === 'RIGHT' || key.type === 'TAB') {
      this.chatDomainIndex = wrapNext(this.chatDomainIndex, DOMAINS.length);
    } else if (ch === 'f') {
      this.simulateChatFail = !this.simulateChatFail;
      this.statusMessage = `Chat Simulate Failure: ${this.simulateChatFail ? 'ON' : 'OFF'}`;
    } else if (ch === 'c') {
      this.openTextPrompt({
        title: `Post to ${domain.title} Study Room`,
        subtitle: 'Write your message (Enter to send with Optimistic UI, Esc to cancel):',
        onSubmit: async (text) => {
          if (!text) return;
          const prof = this.store.getProfile();
          const msg = {
            id: `msg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            domainId: domain.id,
            senderName: prof.name,
            text,
            createdAt: Date.now(),
            status: 'sending',
            isSelf: true,
          };
          this.store.upsertChatMessage(msg);
          this.render();
          try {
            const confirmed = await pushChatMessageToFirebase(
              domain.id,
              msg,
              this.simulateChatFail
            );
            this.store.upsertChatMessage(confirmed);
            this.statusMessage = `Message delivered to ${domain.shortTitle}.`;
          } catch {
            this.store.upsertChatMessage({ ...msg, status: 'failed' });
            this.statusMessage = `Message failed! Press [R] to retry failed messages.`;
          }
          this.render();
        },
      });
    } else if (ch === 'r') {
      const msgs = this.store.getChatMessages(domain.id);
      const failed = msgs.filter((m) => m.status === 'failed');
      if (failed.length === 0) {
        this.statusMessage = 'No failed messages to retry in this room.';
        return;
      }
      for (const m of failed) {
        this.store.upsertChatMessage({ ...m, status: 'sending' });
        pushChatMessageToFirebase(domain.id, m, this.simulateChatFail)
          .then((ok) => {
            this.store.upsertChatMessage(ok);
            this.statusMessage = 'Retried failed message -> delivered!';
            this.render();
          })
          .catch(() => {
            this.store.upsertChatMessage({ ...m, status: 'failed' });
            this.render();
          });
      }
    } else if (ch === 'a') {
      this.openTextPrompt({
        title: 'Contribute Community Resource (Title)',
        subtitle: 'Format: Title | URL (optional) — adds to current domain first topic:',
        onSubmit: async (raw) => {
          if (!raw) return;
          const [titlePart, urlPart] = raw.split('|').map((s) => s.trim());
          const targetTopic = TOPICS.find((t) => t.domainId === domain.id) || TOPICS[0];
          const prof = this.store.getProfile();
          const item = {
            id: `res-${Date.now()}`,
            topicId: targetTopic.id,
            type: 'problem',
            title: titlePart,
            description: `Contributed from MathPath Terminal by ${prof.name}`,
            url: urlPart || '',
            author: prof.name,
            upvotes: 1,
            goalTags: [prof.goal],
            createdAt: Date.now(),
            synced: false,
          };
          const syncRes = await pushResourceToFirebase(item);
          item.synced = syncRes.synced;
          this.store.upsertResource(item);
          this.statusMessage = `Added "${item.title}" to ${targetTopic.title}!`;
          this.render();
        },
      });
    } else if (ch === 'u') {
      const top = this.store.getResources()[0];
      if (top) {
        this.store.upvoteResource(top.id);
        this.statusMessage = `Upvoted "${top.title}"!`;
      }
    }
  }

  handleSystemKey(_key, ch) {
    if (ch === 's') {
      if (this.focusTimerHandle) {
        clearInterval(this.focusTimerHandle);
        this.focusTimerHandle = null;
        this.statusMessage = 'Focus timer cancelled.';
        return;
      }
      this.focusStartMs = Date.now();
      const targetRow = (process.stdout.rows || 28) - 2;
      this.focusTimerHandle = setInterval(() => {
        const elapsed = Date.now() - this.focusStartMs;
        // Direct \r single-line progress bar update via stdout.write (CLI-4)
        process.stdout.write(
          ANSI.moveTo(targetRow, 1) +
            renderSingleLineProgress({
              elapsedMs: elapsed,
              durationMs: this.focusDurationMs,
              width: 28,
              label: 'Focus Sprint',
            })
        );
        if (elapsed >= this.focusDurationMs) {
          clearInterval(this.focusTimerHandle);
          this.focusTimerHandle = null;
          const prof = this.store.getProfile();
          this.store.saveProfile({ xp: prof.xp + 15 });
          this.statusMessage = 'Focus Sprint complete! (+15 XP)';
          this.render();
        }
      }, 150);
      this.statusMessage = 'Running 15s \\r Focus Sprint progress bar...';
    } else if (ch === 'w') {
      if (this.workerChild) {
        this.statusMessage = `Worker already running (PID ${this.workerChild.pid}).`;
        return;
      }
      this.workerLogs = [];
      this.workerFrozen = false;
      this.workerChild = this.children.spawnStudyWorker(
        (buf) => {
          const line = buf.toString('utf8').trim();
          if (line) {
            this.workerLogs = [...this.workerLogs.slice(-4), line];
            if (this.activeView === 'system' && !this.focusTimerHandle) this.render();
          }
        },
        ({ signal }) => {
          this.workerChild = null;
          this.workerFrozen = false;
          this.statusMessage = `Child worker exited (signal: ${signal || 'none'}).`;
          if (this.activeView === 'system') this.render();
        }
      );
      this.statusMessage = `Spawned piped child worker PID ${this.workerChild.pid}.`;
    } else if (ch === 'z' && this.workerChild) {
      this.workerChild.kill('SIGSTOP');
      this.workerFrozen = true;
      this.statusMessage = `Sent SIGSTOP to PID ${this.workerChild.pid} (frozen in memory).`;
    } else if (ch === 'x' && this.workerChild) {
      this.workerChild.kill('SIGCONT');
      this.workerFrozen = false;
      this.statusMessage = `Sent SIGCONT to PID ${this.workerChild.pid} (resumed).`;
    } else if (ch === 'k' && this.workerChild) {
      const pid = this.workerChild.pid;
      this.workerChild.kill('SIGCONT');
      this.workerChild.kill('SIGTERM');
      this.statusMessage = `Sent SIGTERM to PID ${pid}.`;
    }
  }

  render() {
    const cols = Math.max(76, process.stdout.columns || 100);
    const rows = Math.max(24, process.stdout.rows || 30);
    const { profile, roadmap } = this.getRoadmapData();

    const lines = [];

    // Header
    const navStr = VIEWS.map((v) =>
      v.id === this.activeView
        ? `${ANSI.BG_BLUE}${ANSI.WHITE}${ANSI.BOLD} [${v.key}] ${v.label} ${ANSI.RESET}`
        : `${ANSI.DIM}[${v.key}] ${v.label}${ANSI.RESET}`
    ).join('  ');

    lines.push(
      `${ANSI.BOLD}${ANSI.CYAN}MathPath Terminal${ANSI.RESET} ${ANSI.DIM}(Major Project · Problem #354)${ANSI.RESET}   ${ANSI.GREEN}XP:${profile.xp}${ANSI.RESET} ${ANSI.YELLOW}Streak:${profile.streak}${ANSI.RESET}`
    );
    lines.push(`${navStr}   ${ANSI.DIM}[P] Tune  [Q] Quit${ANSI.RESET}`);
    lines.push('─'.repeat(Math.min(cols, 110)));

    if (this.prompt?.kind === 'onboarding') {
      lines.push(...this.renderOnboardingLines());
    } else if (this.prompt?.kind === 'text') {
      lines.push(...this.renderTextPromptLines());
    } else if (this.activeView === 'roadmap') {
      lines.push(...this.renderRoadmapLines(roadmap, profile, cols));
    } else if (this.activeView === 'sims') {
      lines.push(...this.renderSimsLines());
    } else if (this.activeView === 'quiz') {
      lines.push(...this.renderQuizLines(cols));
    } else if (this.activeView === 'community') {
      lines.push(...this.renderCommunityLines(cols));
    } else if (this.activeView === 'system') {
      lines.push(...this.renderSystemLines());
    }

    // Pad body so footer sticks neatly
    while (lines.length < rows - 3) {
      lines.push('');
    }
    const clipped = lines.slice(0, rows - 3).map((l) => truncateVisible(l, cols));
    clipped.push('─'.repeat(Math.min(cols, 110)));
    clipped.push(
      truncateVisible(
        `${ANSI.DIM}PID:${process.pid} | DB:${this.syncMode} | LastKeyBytes:[${this.lastBytes.join(',')}]${ANSI.RESET}`,
        cols
      )
    );
    clipped.push(truncateVisible(`${ANSI.YELLOW}▶ ${this.statusMessage}${ANSI.RESET}`, cols));

    process.stdout.write(ANSI.CLEAR_SCREEN + ANSI.moveTo(1, 1) + clipped.join('\n'));
  }

  renderOnboardingLines() {
    const p = this.prompt;
    const out = [
      `${ANSI.BOLD}${ANSI.MAGENTA}Personalize Your Mathematics Roadmap${ANSI.RESET} (Step ${p.step + 1}/3)`,
      '',
    ];
    if (p.step === 0) {
      out.push('Select your Areas of Interest (Up/Down to move, Space to toggle, Enter for next):');
      DOMAINS.forEach((d, idx) => {
        const ptr = idx === p.cursor ? `${ANSI.CYAN}▶${ANSI.RESET}` : ' ';
        const chk = p.selectedDomains.has(d.id) ? `${ANSI.GREEN}[✓]${ANSI.RESET}` : '[ ]';
        out.push(`  ${ptr} ${chk} ${ANSI.BOLD}${d.title}${ANSI.RESET} — ${ANSI.DIM}${d.tagline}${ANSI.RESET}`);
      });
    } else if (p.step === 1) {
      out.push('Select Current Knowledge Level (Up/Down, Enter for next):');
      LEVELS.forEach((l, idx) => {
        const sel = idx === p.levelIdx ? `${ANSI.CYAN}(●)${ANSI.RESET}` : '( )';
        out.push(`  ${sel} ${ANSI.BOLD}${l.label}${ANSI.RESET} — ${l.subtitle}`);
      });
    } else {
      out.push('Select Learning Goal (Up/Down, Enter to generate roadmap):');
      GOALS.forEach((g, idx) => {
        const sel = idx === p.goalIdx ? `${ANSI.CYAN}(●)${ANSI.RESET}` : '( )';
        out.push(`  ${sel} ${ANSI.BOLD}${g.label}${ANSI.RESET} — ${g.subtitle}`);
      });
    }
    return out;
  }

  renderTextPromptLines() {
    const p = this.prompt;
    return [
      `${ANSI.BOLD}${ANSI.CYAN}${p.title}${ANSI.RESET}`,
      `${ANSI.DIM}${p.subtitle}${ANSI.RESET}`,
      '',
      `  > ${p.value}${ANSI.BG_BLUE} ${ANSI.RESET}`,
      '',
      `${ANSI.DIM}[Enter] Submit   [Esc] Cancel${ANSI.RESET}`,
    ];
  }

  renderRoadmapLines(roadmap, profile, cols) {
    const out = [
      `${ANSI.BOLD}${profile.name}’s Roadmap${ANSI.RESET} (${profile.level} · ${profile.goal})   ${renderAsciiProgressBar(roadmap.overallPct, 20)}`,
    ];

    const trackTabs = roadmap.tracks
      .map((tr, i) =>
        i === this.trackIndex
          ? `${ANSI.BOLD}${ANSI.CYAN}[${tr.domain.shortTitle} ${tr.completedCount}/${tr.totalCount}]${ANSI.RESET}`
          : `${ANSI.DIM} ${tr.domain.shortTitle} ${tr.completedCount}/${tr.totalCount} ${ANSI.RESET}`
      )
      .join(' ');
    out.push(`Tracks (←/→): ${trackTabs}`);

    const track = roadmap.tracks[this.trackIndex];
    if (!track) return out;

    // ASCII dependency flow
    const chain = track.topics
      .map((t) => {
        const mark = t.isCompleted ? '✓' : t.status === 'ready' ? '▶' : '·';
        return `[${mark} ${t.title.split('&')[0].trim()}]`;
      })
      .join(' ──▶ ');
    out.push(`${ANSI.DIM}Path: ${chain}${ANSI.RESET}`);
    out.push('');

    track.topics.forEach((t, idx) => {
      const sel = idx === this.topicIndex ? `${ANSI.CYAN}▶${ANSI.RESET}` : ' ';
      const icon = t.isCompleted
        ? `${ANSI.GREEN}[✓]${ANSI.RESET}`
        : t.status === 'ready'
        ? `${ANSI.YELLOW}[●]${ANSI.RESET}`
        : `${ANSI.DIM}[ ]${ANSI.RESET}`;
      out.push(
        ` ${sel} ${icon} ${ANSI.BOLD}${t.title}${ANSI.RESET} ${ANSI.DIM}(${t.estimatedMinutes}m · ${t.level})${ANSI.RESET}`
      );
    });

    const cur = track.topics[this.topicIndex];
    if (cur) {
      out.push('');
      out.push(`${ANSI.BOLD}${ANSI.BLUE}Selected Node:${ANSI.RESET} ${cur.title}`);
      out.push(`  Summary : ${truncateVisible(cur.summary, cols - 14)}`);
      out.push(`  Key Idea: ${ANSI.YELLOW}${truncateVisible(cur.keyIdea, cols - 14)}${ANSI.RESET}`);
      const note = this.store.getNote(cur.id);
      if (note) out.push(`  My Note : ${ANSI.GREEN}${note}${ANSI.RESET}`);
      out.push(`  Resources (${cur.resources.length}):`);
      cur.resources.slice(0, 3).forEach((r, idx) => {
        const tag = RESOURCE_TYPES[r.type]?.tag || 'RES';
        const marker = idx === this.resourceIndex % Math.max(1, cur.resources.length) ? '→' : ' ';
        out.push(`   ${marker} [${tag}] ${r.title} ${ANSI.DIM}(▲${r.upvotes})${ANSI.RESET}`);
      });
    }

    out.push('');
    out.push(
      `${ANSI.DIM}Keys: [↑/↓] Topic  [←/→] Track  [Space] Complete  [S] Open Sim  [R] Open URL  [N] Note  [E] Export MD${ANSI.RESET}`
    );
    return out;
  }

  renderSimsLines() {
    const sim = SIM_TABS[this.simIndex];
    const header = SIM_TABS.map((s, idx) =>
      idx === this.simIndex ? `${ANSI.CYAN}${ANSI.BOLD}[${s.toUpperCase()}]${ANSI.RESET}` : `${ANSI.DIM}${s}${ANSI.RESET}`
    ).join('  ');

    const out = [`Interactive Math Simulations (←/→): ${header}`, ''];

    if (sim === 'matrix') {
      const preset = MATRIX_PRESETS[this.matrixPresetIdx];
      const res = runMatrixSimulation(preset);
      out.push(`${ANSI.BOLD}2D Linear Transformation Grid — Preset: ${preset.name}${ANSI.RESET}`);
      out.push(`Matrix: [[${preset.a}, ${preset.b}], [${preset.c}, ${preset.d}]]   det = ${res.determinant}   trace = ${res.trace} ${res.isSingular ? ANSI.RED + '(SINGULAR!)' + ANSI.RESET : ''}`);
      out.push(`Basis landing: i-hat -> (${res.iHat.join(', ')}),  j-hat -> (${res.jHat.join(', ')})`);
      out.push('');
      res.asciiLines.forEach((line) => out.push(`  ${line}`));
      out.push('');
      out.push(`${ANSI.DIM}[↑/↓ or Space] Cycle Matrix Presets${ANSI.RESET}`);
    } else if (sim === 'bayes') {
      const r = this.bayesResult;
      out.push(`${ANSI.BOLD}Bayes' Theorem & 2,000-Trial Monte Carlo Simulator${ANSI.RESET}`);
      out.push(`Prior P(H): ${(r.prior * 100).toFixed(0)}%  |  Sensitivity: 99%  |  False Positive: 1%`);
      out.push(`Exact Posterior P(H|+): ${ANSI.GREEN}${(r.exactPosterior * 100).toFixed(2)}%${ANSI.RESET}   |   Simulated (${r.trials} trials): ${ANSI.CYAN}${(r.empiricalPosterior * 100).toFixed(2)}%${ANSI.RESET}`);
      out.push('');
      out.push(`  True Positives : ${String(r.counts.truePos).padStart(4)}  ${'█'.repeat(Math.min(30, Math.ceil(r.counts.truePos / 20)))}`);
      out.push(`  False Positives: ${String(r.counts.falsePos).padStart(4)}  ${'█'.repeat(Math.min(30, Math.ceil(r.counts.falsePos / 20)))}`);
      out.push(`  True Negatives : ${r.counts.trueNeg}   |   False Negatives: ${r.counts.falseNeg}`);
      out.push('');
      out.push(`${ANSI.DIM}[↑/↓] Change Prior %   [Space] Re-run 2,000 Random Trials${ANSI.RESET}`);
    } else if (sim === 'gradient') {
      const lr = this.gradRates[this.gradRateIdx];
      const res = runGradientDescent({ learningRate: lr, steps: 7 });
      out.push(`${ANSI.BOLD}Gradient Descent ASCII Plotter — ${res.formula}${ANSI.RESET}`);
      out.push(`Learning Rate η = ${ANSI.CYAN}${lr}${ANSI.RESET} ${lr > 0.9 ? ANSI.RED + '(Overshooting/Diverging!)' : ''}`);
      res.asciiLines.forEach((line) => out.push(`  |${line}`));
      out.push(`  +${'-'.repeat(33)}`);
      const last = res.history[res.history.length - 1];
      out.push(`Final step (${last.step}): x = ${last.x}, f(x) = ${last.fx}, grad = ${last.grad}`);
      out.push(`${ANSI.DIM}[↑/↓ or Space] Cycle Learning Rate η${ANSI.RESET}`);
    } else if (sim === 'rsa') {
      const [p, q] = this.rsaPairs[this.rsaPairIdx];
      const r = runRsaStepper({ p, q, message: 42 });
      out.push(`${ANSI.BOLD}Modular Arithmetic & Toy RSA Encryption Stepper${ANSI.RESET}`);
      out.push(`1. Choose primes: p = ${r.p}, q = ${r.q}`);
      out.push(`2. Modulus n = p·q = ${r.n},  φ(n) = (p-1)(q-1) = ${r.phi}`);
      out.push(`3. Public key (e, n) = (${r.e}, ${r.n})   |   Private inverse d = ${r.d}`);
      out.push(`4. Plaintext m = ${r.message}  ──▶  Cipher c = m^e mod n = ${ANSI.YELLOW}${r.cipher}${ANSI.RESET}`);
      out.push(`5. Decrypt c^d mod n = ${ANSI.GREEN}${r.decrypted}${ANSI.RESET}  (Matches original: ${r.verified})`);
      out.push('');
      out.push(`${ANSI.DIM}[↑/↓ or Space] Cycle Prime Pairs${ANSI.RESET}`);
    } else if (sim === 'bfs') {
      const target = this.bfsTargets[this.bfsTargetIdx];
      const res = runGraphBfs({ start: 'A', target });
      out.push(`${ANSI.BOLD}Graph Theory — Breadth-First Shortest Path (Start: A → Target: ${target})${ANSI.RESET}`);
      res.graphAscii.forEach((l) => out.push(`  ${l}`));
      out.push('');
      out.push(`  BFS Visit Order : ${res.visitOrder.join(' → ')}`);
      out.push(`  Shortest Path   : ${ANSI.GREEN}${res.shortestPath.join(' → ')}${ANSI.RESET} (edges: ${res.distance})`);
      out.push(`${ANSI.DIM}[↑/↓ or Space] Cycle Target Node${ANSI.RESET}`);
    }

    return out;
  }

  renderQuizLines(cols) {
    const prob = THOUGHT_PROBLEMS[this.quizIndex];
    const solvedIds = new Set(this.store.getSolvedProblemIds());
    const solvedBadge = solvedIds.has(prob.id) ? `${ANSI.GREEN}[Solved]${ANSI.RESET}` : '[Unsolved]';

    const out = [
      `${ANSI.BOLD}Thought Problem ${this.quizIndex + 1}/${THOUGHT_PROBLEMS.length}${ANSI.RESET} ${solvedBadge}  ${ANSI.DIM}(←/→ switch problem)${ANSI.RESET}`,
      '',
      `  ${truncateVisible(prob.prompt, cols - 4)}`,
      '',
    ];

    prob.options.forEach((opt, idx) => {
      const ptr = idx === this.quizOptionIndex ? `${ANSI.CYAN}▶${ANSI.RESET}` : ' ';
      out.push(`  ${ptr} ${idx + 1}. ${opt}`);
    });

    if (this.quizShowHint) {
      out.push('');
      out.push(`  ${ANSI.YELLOW}Hint: ${prob.hint}${ANSI.RESET}`);
    }
    if (this.quizFeedback) {
      out.push('');
      const col = this.quizFeedback.correct ? ANSI.GREEN : ANSI.RED;
      out.push(`  ${col}${truncateVisible(this.quizFeedback.text, cols - 4)}${ANSI.RESET}`);
    }
    out.push('');
    out.push(`${ANSI.DIM}Keys: [↑/↓] Option  [Enter] Submit  [H] Toggle Hint  [←/→] Next Problem${ANSI.RESET}`);
    return out;
  }

  renderCommunityLines(cols) {
    const domain = DOMAINS[this.chatDomainIndex];
    const msgs = this.store.getChatMessages(domain.id);
    const out = [
      `${ANSI.BOLD}Community Study Room:${ANSI.RESET} ${ANSI.CYAN}${domain.title}${ANSI.RESET}  |  SimFail: ${this.simulateChatFail ? ANSI.RED + 'ON' : ANSI.GREEN + 'OFF'}${ANSI.RESET}`,
      `${ANSI.DIM}Rooms (←/→): ${DOMAINS.map((d, i) => (i === this.chatDomainIndex ? `[${d.shortTitle}]` : d.shortTitle)).join(' · ')}${ANSI.RESET}`,
      '',
    ];

    msgs.slice(-8).forEach((m) => {
      const tag =
        m.status === 'failed'
          ? `${ANSI.RED}[FAILED]${ANSI.RESET}`
          : m.status === 'sending'
          ? `${ANSI.YELLOW}[SENDING]${ANSI.RESET}`
          : `${ANSI.GREEN}[${m.status}]${ANSI.RESET}`;
      out.push(
        `  ${ANSI.BOLD}${m.senderName}:${ANSI.RESET} ${truncateVisible(m.text, cols - 30)} ${tag}`
      );
    });

    out.push('');
    out.push(
      `${ANSI.DIM}Keys: [C] Compose Message  [F] Toggle SimFail  [R] Retry Failed  [A] Contribute Resource  [U] Upvote Top${ANSI.RESET}`
    );
    return out;
  }

  renderSystemLines() {
    const stat = inspectFileAndBytes(this.store.dbPath);
    const workerState = !this.workerChild
      ? 'Not running'
      : this.workerFrozen
      ? `${ANSI.YELLOW}FROZEN (SIGSTOP) — PID ${this.workerChild.pid}${ANSI.RESET}`
      : `${ANSI.GREEN}RUNNING — PID ${this.workerChild.pid}${ANSI.RESET}`;

    const out = [
      `${ANSI.BOLD}Focus Timer (\\r Progress Bar), Child Signals & Byte/Inode Inspector${ANSI.RESET}`,
      `  Timer Status : ${this.focusTimerHandle ? ANSI.CYAN + 'Active (see bar below)' + ANSI.RESET : 'Idle — press [S] for 15s \\r progress sprint'}`,
      `  Child Worker : ${workerState}`,
      `  Piped Output : ${this.workerLogs.length ? this.workerLogs[this.workerLogs.length - 1] : '(press [W] to spawn piped worker, [Z] SIGSTOP, [X] SIGCONT, [K] SIGTERM)'}`,
      '',
    ];

    if (stat.exists) {
      out.push(`${ANSI.BOLD}SQLite DB File Inspector (fs.statSync + hex/binary bytes):${ANSI.RESET}`);
      out.push(`  Path  : ${stat.filePath}`);
      out.push(`  Inode : ${stat.inode}  |  Hard Links: ${stat.hardLinks}  |  Size: ${stat.sizeBytes} bytes`);
      out.push(`  Times : mtime=${stat.mtime}  ctime=${stat.ctime}`);
      stat.hexLines.slice(0, 3).forEach((l) => out.push(`  ${ANSI.DIM}${l}${ANSI.RESET}`));
      stat.binLines.slice(0, 2).forEach((l) => out.push(`  ${ANSI.DIM}bin ${l}${ANSI.RESET}`));
    }

    out.push('');
    out.push(`${ANSI.DIM}Keys: [S] Start/Stop \\r Timer  [W] Spawn Worker  [Z] SIGSTOP  [X] SIGCONT  [K] SIGTERM${ANSI.RESET}`);
    return out;
  }
}
