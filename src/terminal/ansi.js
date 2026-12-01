export const ANSI = {
  RESET: '\x1B[0m',
  BOLD: '\x1B[1m',
  DIM: '\x1B[2m',
  CYAN: '\x1B[36m',
  BLUE: '\x1B[34m',
  GREEN: '\x1B[32m',
  YELLOW: '\x1B[33m',
  RED: '\x1B[31m',
  MAGENTA: '\x1B[35m',
  BG_BLUE: '\x1B[44m',
  WHITE: '\x1B[37m',
  CLEAR_SCREEN: '\x1B[2J',
  CLEAR_LINE: '\x1B[K',
  SAVE_CURSOR: '\x1B[s',
  RESTORE_CURSOR: '\x1B[u',
  HIDE_CURSOR: '\x1B[?25l',
  SHOW_CURSOR: '\x1B[?25h',
  moveTo: (row, col = 1) => `\x1B[${row};${col}H`,
};

export function stripAnsi(str) {
  return String(str).replace(/\x1B\[[0-9;]*[A-Za-z]/g, '');
}

export function padVisible(str, width) {
  const s = String(str);
  const vis = stripAnsi(s).length;
  if (vis >= width) return s;
  return s + ' '.repeat(width - vis);
}

export function truncateVisible(str, maxWidth) {
  const clean = stripAnsi(str);
  if (clean.length <= maxWidth) return str;
  if (maxWidth <= 3) return clean.slice(0, maxWidth);
  return clean.slice(0, maxWidth - 3) + '...';
}

export function renderSingleLineProgress({ elapsedMs, durationMs, width = 28, label = 'Focus' }) {
  const ratio = durationMs > 0 ? Math.max(0, Math.min(1, elapsedMs / durationMs)) : 1;
  const filled = Math.floor(ratio * width);
  const empty = Math.max(0, width - filled);
  const pct = Math.round(ratio * 100);
  const secsLeft = Math.max(0, Math.ceil((durationMs - elapsedMs) / 1000));
  return `\r${ANSI.CYAN}${label}${ANSI.RESET} [${'█'.repeat(filled)}${'░'.repeat(empty)}] ${pct}% (${secsLeft}s left)${ANSI.CLEAR_LINE}`;
}
