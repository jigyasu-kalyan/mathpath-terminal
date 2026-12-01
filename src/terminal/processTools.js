import { spawn } from 'node:child_process';

export class ChildProcessRegistry {
  constructor() {
    this.children = new Set();
  }

  track(child) {
    this.children.add(child);
    child.on('exit', () => {
      this.children.delete(child);
    });
    return child;
  }

  openUrl(url) {
    if (!url || !/^https?:\/\//i.test(url)) return null;
    const cmd =
      process.platform === 'darwin'
        ? 'open'
        : process.platform === 'win32'
        ? 'cmd'
        : 'xdg-open';
    const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
    const child = spawn(cmd, args, { stdio: 'ignore', detached: false });
    return this.track(child);
  }

  /**
   * Spawns a lightweight child worker process with stdio: 'pipe' so the TUI
   * can demonstrate PID tracking, SIGSTOP (freeze), SIGCONT (resume), and SIGTERM (CLI-2/CLI-3).
   */
  spawnStudyWorker(onChunk, onExit) {
    const script = `
      let tick = 0;
      setInterval(() => {
        tick++;
        process.stdout.write(JSON.stringify({ pid: process.pid, tick, ts: Date.now() }) + '\\n');
      }, 1000);
    `;
    const child = spawn(process.execPath, ['-e', script], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.track(child);

    child.stdout.on('data', (buf) => {
      onChunk?.(buf);
    });
    child.on('exit', (code, signal) => {
      onExit?.({ code, signal });
    });
    return child;
  }

  killAll() {
    for (const child of this.children) {
      try {
        if (!child.killed) {
          child.kill('SIGCONT');
          child.kill('SIGTERM');
        }
      } catch {
        // Best-effort cleanup to prevent orphan processes
      }
    }
    this.children.clear();
  }
}
