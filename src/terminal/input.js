/**
 * Decodes raw stdin Buffer bytes into structured key events (CLI-3).
 * In raw mode, Ctrl+C arrives as byte 3 and arrow keys arrive as 3-byte
 * ANSI escape sequences: 27 91 65..68 (Up, Down, Right, Left).
 */
export function parseKeyBuffer(buf) {
  if (!buf || buf.length === 0) return { type: 'NONE', rawBytes: [] };
  const bytes = Array.from(buf);

  if (bytes[0] === 3) return { type: 'CTRL_C', rawBytes: bytes };
  if (bytes[0] === 4) return { type: 'EOF', rawBytes: bytes };
  if (bytes[0] === 9) return { type: 'TAB', rawBytes: bytes };
  if (bytes[0] === 13 || bytes[0] === 10) return { type: 'ENTER', rawBytes: bytes };
  if (bytes[0] === 127 || bytes[0] === 8) return { type: 'BACKSPACE', rawBytes: bytes };
  if (bytes[0] === 32) return { type: 'SPACE', char: ' ', rawBytes: bytes };

  if (bytes[0] === 27) {
    if (bytes.length >= 3 && bytes[1] === 91) {
      if (bytes[2] === 65) return { type: 'UP', rawBytes: bytes };
      if (bytes[2] === 66) return { type: 'DOWN', rawBytes: bytes };
      if (bytes[2] === 67) return { type: 'RIGHT', rawBytes: bytes };
      if (bytes[2] === 68) return { type: 'LEFT', rawBytes: bytes };
    }
    return { type: 'ESC', rawBytes: bytes };
  }

  const text = buf.toString('utf8');
  return { type: 'CHAR', char: text, rawBytes: bytes };
}

export function wrapNext(index, length) {
  if (length <= 0) return 0;
  return (index + 1) % length;
}

export function wrapPrev(index, length) {
  if (length <= 0) return 0;
  return (index - 1 + length) % length;
}
