export const MATRIX_PRESETS = [
  { name: 'Identity', a: 1, b: 0, c: 0, d: 1 },
  { name: 'Shear X', a: 1, b: 1, c: 0, d: 1 },
  { name: '90° Rotation', a: 0, b: -1, c: 1, d: 0 },
  { name: 'Scale (2x, 0.5y)', a: 2, b: 0, c: 0, d: 0.5 },
  { name: 'Singular Collapse', a: 2, b: 4, c: 1, d: 2 },
];

export function runMatrixSimulation({ a = 1, b = 1, c = 0, d = 1 } = {}) {
  const det = a * d - b * c;
  const trace = a + d;
  const iHat = [a, c];
  const jHat = [b, d];

  const corners = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ].map(([x, y]) => [a * x + b * y, c * x + d * y]);

  // Render ASCII grid from x in [-3..3], y in [-3..3]
  const cols = 29;
  const rows = 13;
  const grid = Array.from({ length: rows }, () => Array(cols).fill(' '));

  const toGrid = (x, y) => {
    const gx = Math.round((x + 3) * ((cols - 1) / 6));
    const gy = Math.round((3 - y) * ((rows - 1) / 6));
    return [gx, gy];
  };

  for (let gx = 0; gx < cols; gx++) grid[Math.floor(rows / 2)][gx] = '─';
  for (let gy = 0; gy < rows; gy++) grid[gy][Math.floor(cols / 2)] = '│';
  grid[Math.floor(rows / 2)][Math.floor(cols / 2)] = '┼';

  const plotSampledLine = (p1, p2, ch) => {
    for (let t = 0; t <= 12; t++) {
      const x = p1[0] + ((p2[0] - p1[0]) * t) / 12;
      const y = p1[1] + ((p2[1] - p1[1]) * t) / 12;
      const [gx, gy] = toGrid(x, y);
      if (gx >= 0 && gx < cols && gy >= 0 && gy < rows) {
        grid[gy][gx] = ch;
      }
    }
  };

  plotSampledLine(corners[0], corners[1], 'i');
  plotSampledLine(corners[0], corners[3], 'j');
  plotSampledLine(corners[1], corners[2], '·');
  plotSampledLine(corners[3], corners[2], '·');

  const [ix, iy] = toGrid(iHat[0], iHat[1]);
  const [jx, jy] = toGrid(jHat[0], jHat[1]);
  if (ix >= 0 && ix < cols && iy >= 0 && iy < rows) grid[iy][ix] = 'I';
  if (jx >= 0 && jx < cols && jy >= 0 && jy < rows) grid[jy][jx] = 'J';

  return {
    matrix: [
      [a, b],
      [c, d],
    ],
    iHat,
    jHat,
    determinant: Number(det.toFixed(3)),
    trace: Number(trace.toFixed(3)),
    isSingular: Math.abs(det) < 1e-9,
    asciiLines: grid.map((r) => r.join('')),
  };
}

export function runBayesSimulation({
  prior = 0.01,
  sensitivity = 0.99,
  falsePositive = 0.01,
  trials = 2000,
  rng = Math.random,
} = {}) {
  const num = prior * sensitivity;
  const denom = num + (1 - prior) * falsePositive;
  const exactPosterior = denom > 0 ? num / denom : 0;

  let truePos = 0;
  let falsePos = 0;
  let trueNeg = 0;
  let falseNeg = 0;

  for (let i = 0; i < trials; i++) {
    const hasCondition = rng() < prior;
    const testsPositive = hasCondition ? rng() < sensitivity : rng() < falsePositive;
    if (hasCondition && testsPositive) truePos++;
    else if (!hasCondition && testsPositive) falsePos++;
    else if (!hasCondition && !testsPositive) trueNeg++;
    else falseNeg++;
  }

  const totalPos = truePos + falsePos;
  const empiricalPosterior = totalPos > 0 ? truePos / totalPos : 0;

  return {
    prior,
    sensitivity,
    falsePositive,
    trials,
    exactPosterior,
    empiricalPosterior,
    counts: { truePos, falsePos, trueNeg, falseNeg },
  };
}

export function runGradientDescent({ startX = -2.5, learningRate = 0.2, steps = 8 } = {}) {
  // Minimize f(x) = (x - 2)^2 + 1  => f'(x) = 2*(x - 2)
  const f = (x) => (x - 2) * (x - 2) + 1;
  const df = (x) => 2 * (x - 2);

  let x = startX;
  const history = [];
  for (let i = 0; i <= steps; i++) {
    const y = f(x);
    const grad = df(x);
    history.push({
      step: i,
      x: Number(x.toFixed(4)),
      fx: Number(y.toFixed(4)),
      grad: Number(grad.toFixed(4)),
    });
    x = x - learningRate * grad;
  }

  // ASCII parabola plot for x in [-3..7], y in [0..26]
  const width = 33;
  const height = 9;
  const canvas = Array.from({ length: height }, () => Array(width).fill(' '));
  for (let col = 0; col < width; col++) {
    const px = -3 + (col / (width - 1)) * 10;
    const py = f(px);
    const row = Math.max(0, Math.min(height - 1, height - 1 - Math.round((py / 26) * (height - 1))));
    canvas[row][col] = '·';
  }
  history.forEach((pt, idx) => {
    const col = Math.max(0, Math.min(width - 1, Math.round(((pt.x + 3) / 10) * (width - 1))));
    const row = Math.max(
      0,
      Math.min(height - 1, height - 1 - Math.round((pt.fx / 26) * (height - 1)))
    );
    canvas[row][col] = idx === history.length - 1 ? '*' : String(idx % 10);
  });

  return {
    formula: 'f(x) = (x - 2)^2 + 1  (minimum at x = 2)',
    learningRate,
    history,
    asciiLines: canvas.map((r) => r.join('')),
  };
}

function modPow(base, exp, mod) {
  let result = 1n;
  let b = BigInt(base) % BigInt(mod);
  let e = BigInt(exp);
  const m = BigInt(mod);
  while (e > 0n) {
    if (e % 2n === 1n) result = (result * b) % m;
    b = (b * b) % m;
    e /= 2n;
  }
  return Number(result);
}

function gcd(a, b) {
  while (b !== 0) {
    [a, b] = [b, a % b];
  }
  return a;
}

function modInverse(e, phi) {
  let [oldR, r] = [e, phi];
  let [oldS, s] = [1, 0];
  while (r !== 0) {
    const q = Math.floor(oldR / r);
    [oldR, r] = [r, oldR - q * r];
    [oldS, s] = [s, oldS - q * s];
  }
  return ((oldS % phi) + phi) % phi;
}

export function runRsaStepper({ p = 11, q = 13, message = 42 } = {}) {
  const n = p * q;
  const phi = (p - 1) * (q - 1);
  let e = 7;
  while (gcd(e, phi) !== 1 && e < phi) e += 2;
  const d = modInverse(e, phi);
  const safeMsg = ((message % n) + n) % n;
  const cipher = modPow(safeMsg, e, n);
  const decrypted = modPow(cipher, d, n);

  return {
    p,
    q,
    n,
    phi,
    e,
    d,
    message: safeMsg,
    cipher,
    decrypted,
    verified: decrypted === safeMsg,
  };
}

const SAMPLE_GRAPH = {
  A: ['B', 'C'],
  B: ['A', 'D', 'E'],
  C: ['A', 'F'],
  D: ['B'],
  E: ['B', 'F'],
  F: ['C', 'E'],
};

export function runGraphBfs({ start = 'A', target = 'F' } = {}) {
  const queue = [start];
  const visited = new Set([start]);
  const parent = { [start]: null };
  const visitOrder = [];

  while (queue.length > 0) {
    const node = queue.shift();
    visitOrder.push(node);
    if (node === target) break;
    for (const neighbor of SAMPLE_GRAPH[node] || []) {
      if (!visited.has(neighbor)) {
        visited.add(neighbor);
        parent[neighbor] = node;
        queue.push(neighbor);
      }
    }
  }

  const path = [];
  let cur = target;
  while (cur != null && visited.has(target)) {
    path.unshift(cur);
    cur = parent[cur];
  }

  return {
    graphAscii: [
      '      [A]',
      '     /   \\',
      '   [B]   [C]',
      '   / \\     \\',
      ' [D] [E]───[F]',
    ],
    start,
    target,
    visitOrder,
    shortestPath: path,
    distance: path.length > 0 ? path.length - 1 : -1,
  };
}
