import fs from 'node:fs';

/**
 * Formats a Buffer into xxd-style hex and binary byte rows (CLI-1).
 */
export function formatBytesPreview(buf, maxBytes = 64) {
  const slice = buf.subarray(0, maxBytes);
  const hexLines = [];
  const binLines = [];

  for (let offset = 0; offset < slice.length; offset += 8) {
    const chunk = slice.subarray(offset, offset + 8);
    const addr = offset.toString(16).padStart(4, '0');
    const hexCols = Array.from(chunk)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(' ');
    const asciiCols = Array.from(chunk)
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
      .join('');
    hexLines.push(`${addr}: ${hexCols.padEnd(23, ' ')}  |${asciiCols}|`);

    if (offset < 24) {
      const binCols = Array.from(chunk.subarray(0, 4))
        .map((b) => b.toString(2).padStart(8, '0'))
        .join(' ');
      binLines.push(`${addr}: ${binCols}`);
    }
  }

  return { hexLines, binLines };
}

/**
 * Inspects file metadata (inode, links, atime/mtime/ctime/birthtime) and raw bytes (CLI-1).
 */
export function inspectFileAndBytes(filePath) {
  if (!fs.existsSync(filePath)) {
    return { exists: false, filePath };
  }
  const st = fs.statSync(filePath);
  const fd = fs.openSync(filePath, 'r');
  const buf = Buffer.alloc(Math.min(64, st.size));
  try {
    fs.readSync(fd, buf, 0, buf.length, 0);
  } finally {
    fs.closeSync(fd);
  }

  const { hexLines, binLines } = formatBytesPreview(buf, 64);

  return {
    exists: true,
    filePath,
    inode: st.ino,
    hardLinks: st.nlink,
    sizeBytes: st.size,
    atime: st.atime.toISOString(),
    mtime: st.mtime.toISOString(),
    ctime: st.ctime.toISOString(),
    birthtime: st.birthtime.toISOString(),
    hexLines,
    binLines,
  };
}
