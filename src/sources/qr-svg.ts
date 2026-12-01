/**
 * Minimal pure-TypeScript ISO/IEC 18004 QR Code SVG generator
 * (Byte mode, Error Correction Level M, Versions 1–6, up to 104 UTF-8 bytes).
 * Self-contained inside @spatial-tracker/sdk — zero runtime dependencies.
 */

const BLOCKS: Record<number, { eccCount: number; groups: Array<[number, number]> }> = {
  1: { eccCount: 10, groups: [[1, 16]] },
  2: { eccCount: 16, groups: [[1, 28]] },
  3: { eccCount: 26, groups: [[1, 44]] },
  4: { eccCount: 18, groups: [[2, 32]] },
  5: { eccCount: 24, groups: [[2, 43]] },
  6: { eccCount: 16, groups: [[4, 27]] },
};

const ALIGN: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
};

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let val = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = val;
    LOG[val] = i;
    val <<= 1;
    if (val & 0x100) val ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    EXP[i] = EXP[i - 255];
  }
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsEcc(data: number[], count: number): number[] {
  let generator = [1];
  for (let i = 0; i < count; i++) {
    const next = new Array<number>(generator.length + 1).fill(0);
    for (let j = 0; j < generator.length; j++) {
      next[j] ^= generator[j];
      next[j + 1] ^= gfMul(generator[j], EXP[i]);
    }
    generator = next;
  }
  const remainder = [...data, ...new Array<number>(count).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const factor = remainder[i];
    if (factor !== 0) {
      for (let j = 0; j < generator.length; j++) {
        remainder[i + j] ^= gfMul(generator[j], factor);
      }
    }
  }
  return remainder.slice(data.length);
}

function encodeCodewords(bytes: Uint8Array): { version: number; codewords: number[] } {
  let chosenVersion = 0;
  let chosenEcc = 0;
  let chosenGroups: Array<[number, number]> = [];
  let capacity = 0;

  for (let v = 1; v <= 6; v++) {
    const spec = BLOCKS[v];
    const cap = spec.groups.reduce((acc, [blocks, size]) => acc + blocks * size, 0);
    if (bytes.length + 2 <= cap) {
      chosenVersion = v;
      chosenEcc = spec.eccCount;
      chosenGroups = spec.groups;
      capacity = cap;
      break;
    }
  }
  if (!chosenVersion) {
    throw new Error(`QR payload too long (${bytes.length} bytes; max 104 bytes)`);
  }

  const bits: number[] = [0, 1, 0, 0];
  for (let i = 7; i >= 0; i--) bits.push((bytes.length >> i) & 1);
  for (let b = 0; b < bytes.length; b++) {
    const byte = bytes[b];
    for (let i = 7; i >= 0; i--) bits.push((byte >> i) & 1);
  }
  const terminator = Math.min(4, capacity * 8 - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    data.push(val);
  }
  let padIdx = 0;
  while (data.length < capacity) {
    data.push(padIdx % 2 === 0 ? 0xec : 0x11);
    padIdx += 1;
  }

  const blocks: number[][] = [];
  let start = 0;
  for (const [count, size] of chosenGroups) {
    for (let k = 0; k < count; k++) {
      blocks.push(data.slice(start, start + size));
      start += size;
    }
  }

  const eccs = blocks.map((block) => rsEcc(block, chosenEcc));
  const maxBlockLen = Math.max(...blocks.map((b) => b.length));
  const out: number[] = [];
  for (let i = 0; i < maxBlockLen; i++) {
    for (const block of blocks) {
      if (i < block.length) out.push(block[i]);
    }
  }
  for (let i = 0; i < chosenEcc; i++) {
    for (const ecc of eccs) {
      out.push(ecc[i]);
    }
  }
  return { version: chosenVersion, codewords: out };
}

function formatBits(mask: number): number {
  let value = ((0b00 << 3) | mask) << 10;
  for (let i = 14; i >= 10; i--) {
    if ((value >> i) & 1) {
      value ^= 0x537 << (i - 10);
    }
  }
  return ((((0b00 << 3) | mask) << 10) | value) ^ 0x5412;
}

function penalty(grid: number[][]): number {
  const size = grid.length;
  let score = 0;

  const scoreLines = (lines: number[][]) => {
    for (const line of lines) {
      let run = 1;
      for (let i = 1; i < size; i++) {
        if (line[i] === line[i - 1]) {
          run += 1;
        } else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
      const text = line.join("");
      let idx = 0;
      while ((idx = text.indexOf("10111010000", idx)) !== -1) {
        score += 40;
        idx += 11;
      }
      idx = 0;
      while ((idx = text.indexOf("00001011101", idx)) !== -1) {
        score += 40;
        idx += 11;
      }
    }
  };

  scoreLines(grid);
  const cols: number[][] = Array.from({ length: size }, (_, c) =>
    Array.from({ length: size }, (_, r) => grid[r][c]),
  );
  scoreLines(cols);

  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  let darkCount = 0;
  for (const row of grid) {
    for (const cell of row) darkCount += cell;
  }
  const darkPct = Math.floor((darkCount * 100) / (size * size));
  return score + Math.floor(Math.abs(darkPct - 50) / 5) * 10;
}

const MASKS: Array<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

export function encodeTrackerQrMatrix(text: string): number[][] {
  const bytes = new TextEncoder().encode(text);
  const { version, codewords } = encodeCodewords(bytes);
  const size = 17 + 4 * version;
  const grid: number[][] = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  const fixed: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );

  const put = (r: number, c: number, value: number) => {
    grid[r][c] = value;
    fixed[r][c] = true;
  };

  for (const [top, left] of [
    [0, 0],
    [0, size - 7],
    [size - 7, 0],
  ]) {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = top + r;
        const cc = left + c;
        if (rr >= 0 && rr < size && cc >= 0 && cc < size) {
          const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
          put(rr, cc, ring === 0 || ring === 1 || ring === 3 ? 1 : 0);
        }
      }
    }
  }

  for (let i = 8; i < size - 8; i++) {
    put(6, i, i % 2 === 0 ? 1 : 0);
    put(i, 6, i % 2 === 0 ? 1 : 0);
  }

  for (const r of ALIGN[version]) {
    for (const c of ALIGN[version]) {
      if (fixed[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          put(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1 ? 1 : 0);
        }
      }
    }
  }

  put(size - 8, 8, 1);

  for (let i = 0; i < 9; i++) {
    if (i !== 6) fixed[8][i] = true;
  }
  for (let i = 0; i < 8; i++) {
    if (i !== 6) fixed[i][8] = true;
  }
  for (let i = 0; i < 8; i++) fixed[8][size - 1 - i] = true;
  for (let i = 0; i < 7; i++) fixed[size - 1 - i][8] = true;

  const bits: number[] = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) bits.push((cw >> i) & 1);
  }

  let index = 0;
  let upward = true;
  let column = size - 1;
  while (column > 0) {
    if (column === 6) column -= 1;
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (const c of [column, column - 1]) {
        if (!fixed[row][c]) {
          grid[row][c] = index < bits.length ? bits[index] : 0;
          index += 1;
        }
      }
    }
    upward = !upward;
    column -= 2;
  }

  let bestScore = Infinity;
  let bestGrid: number[][] = grid;

  for (let maskNum = 0; maskNum < MASKS.length; maskNum++) {
    const rule = MASKS[maskNum];
    const candidate = grid.map((row, r) =>
      row.map((val, c) => val ^ (fixed[r][c] ? 0 : rule(r, c) ? 1 : 0)),
    );
    const info = formatBits(maskNum);
    for (let i = 0; i < 15; i++) {
      const bit = (info >> i) & 1;
      if (i < 6) candidate[i][8] = bit;
      else if (i < 8) candidate[i + 1][8] = bit;
      else if (i === 8) candidate[8][7] = bit;
      else candidate[8][14 - i] = bit;

      if (i < 8) candidate[8][size - 1 - i] = bit;
      else candidate[size - 15 + i][8] = bit;
    }
    candidate[size - 8][8] = 1;
    const score = penalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return bestGrid;
}

export function renderTrackerQrSvg(text: string, quiet = 4): string {
  const modules = encodeTrackerQrMatrix(text);
  const size = modules.length + quiet * 2;
  let path = "";
  for (let r = 0; r < modules.length; r++) {
    const row = modules[r];
    for (let c = 0; c < row.length; c++) {
      if (row[c]) {
        path += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#ffffff"/><path d="${path}" fill="#0a0c12"/></svg>`;
}

export function renderTrackerQrDataUri(text: string, quiet = 4): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderTrackerQrSvg(text, quiet))}`;
}
