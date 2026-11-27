// Fast drop-in for makefun-diff 1.0.0 (make.fun's own line diff).
//
// Same answer, faster run. The reference (baseline/makefun-diff/vendor/
// makefun-diff/index.js, derived from jsdiff 9.0.0) spends its time
// building one linked-list path object per (d, k) step of Myers's search
// and one string per line in tokenize. This module does the same search
// with the same tie-break, but on integer line ids and with the search
// state kept in flat Int32Arrays, so the hot loop allocates nothing.
//
// The rule, restated from the reference header:
//  * a text is cut after every "\n" (a "\r" is part of its line); a last
//    line with no "\n" is a line too; two lines are equal only when they
//    are the same code units, newline or its absence included.
//  * the common prefix of lines is kept, then the common suffix of what
//    is left; between them Myers's greedy search runs from the first
//    lines, keeping on each diagonal the path reaching furthest into the
//    old text and, when a deletion and an insertion reach the same point,
//    the deletion's; it never moves past either text's end, prunes no
//    edge diagonal, and follows every run of lines equal in both as far
//    as it goes; the first path to reach both ends is the script.
//  * the patch is "makefun-diff/1 old=N new=M hunks=H deleted=D
//    inserted=I", then per hunk "@ os ol ns nl" and one line per line it
//    covers ("=" kept, "-" deleted, "+" inserted); each run of changes
//    lists deletions before insertions and shows up to 3 kept lines
//    before and after it; two runs at most 6 kept lines apart share a
//    hunk; a line ending its text with no newline is written with one
//    and followed by a line "%". Identical texts are the first line alone.
//
// How the search is stored: for each depth d, V[d] is an Int32Array of
// length 2d+1 holding, per diagonal k, the count x of old lines consumed
// by the furthest-reaching path of d edits on that diagonal *after* its
// snake (-1 where no path reaches that diagonal). The backtrack walks
// d down from the depth that first reached both ends, re-deriving at
// each step which predecessor the forward search picked (deletion when
// its reach is at least the insertion's, exactly the reference's
// tie-break, with the same end-of-text validity checks), then walks
// back along that step's snake. Nothing here changes which script is
// picked: the forward pass makes the same choice at every (d, k) as the
// reference, so the script, the runs and the patch are identical.

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
const OP_CHAR = ['=', '-', '+'];

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, part, hasNl) {
  return hasNl ? OP_CHAR[op] + part + '\n' : OP_CHAR[op] + part + '\n%\n';
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const oldText = input.old;
  const newText = input.new;

  // ---- lines, interned to integer ids ---------------------------------
  // One shared table, so the same line in both texts gets one id and a
  // line comparison is one integer comparison. Lines are the pieces of
  // split('\n') (no copies made by us), kept without their newline for
  // the patch output, with a flag per line for whether it had one. A
  // last line with no newline is a line too, and it must never compare
  // equal to the same text with a newline, so bare last lines intern
  // through their own table while sharing the id counter.
  const table = new Map();
  const bareTable = new Map();
  let nextId = 0;
  const oldParts = [];
  const newParts = [];
  const oldNl = [];
  const newNl = [];
  const oldIds = [];
  const newIds = [];
  const splitOld = oldText.split('\n');
  const splitNew = newText.split('\n');
  const lastOld = splitOld.length - 1;
  const lastNew = splitNew.length - 1;
  for (let i = 0; i < lastOld; i++) {
    const part = splitOld[i];
    let id = table.get(part);
    if (id === undefined) {
      id = nextId;
      nextId++;
      table.set(part, id);
    }
    oldParts.push(part);
    oldNl.push(1);
    oldIds.push(id);
  }
  if (splitOld[lastOld] !== '') {
    const part = splitOld[lastOld];
    let id = bareTable.get(part);
    if (id === undefined) {
      id = nextId;
      nextId++;
      bareTable.set(part, id);
    }
    oldParts.push(part);
    oldNl.push(0);
    oldIds.push(id);
  }
  for (let i = 0; i < lastNew; i++) {
    const part = splitNew[i];
    let id = table.get(part);
    if (id === undefined) {
      id = nextId;
      nextId++;
      table.set(part, id);
    }
    newParts.push(part);
    newNl.push(1);
    newIds.push(id);
  }
  if (splitNew[lastNew] !== '') {
    const part = splitNew[lastNew];
    let id = bareTable.get(part);
    if (id === undefined) {
      id = nextId;
      nextId++;
      bareTable.set(part, id);
    }
    newParts.push(part);
    newNl.push(0);
    newIds.push(id);
  }
  const aIds = Int32Array.from(oldIds);
  const bIds = Int32Array.from(newIds);
  const n0 = oldParts.length;
  const m0 = newParts.length;

  // ---- common prefix, then common suffix of what is left ---------------
  let prefix = 0;
  const prefixMax = n0 < m0 ? n0 : m0;
  while (prefix < prefixMax && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n0 - prefix && suffix < m0 - prefix && aIds[n0 - 1 - suffix] === bIds[m0 - 1 - suffix]) suffix++;
  const n = n0 - prefix - suffix;
  const m = m0 - prefix - suffix;
  // Views of just the middle lines, so the hot loops index from zero.
  const aMid = aIds.subarray(prefix, prefix + n);
  const bMid = bIds.subarray(prefix, prefix + m);

  // ---- Myers's greedy search, forward, V per depth ---------------------
  // All depths share one flat Int32Array, grown by doubling: V[d] lives
  // at vbuf[voff[d] .. voff[d] + 2d], index k + d. One buffer instead of
  // a fresh typed array per depth keeps the collector quiet. It starts
  // big enough for (D + 1)^2 ints up to D = 5792, past any case this
  // generator draws (about 3,800 edits), so it never grows mid-search.
  let vCap = 1 << 25;
  let vbuf = new Int32Array(vCap);
  let vtop = 0;
  const voff = [];
  const claim = (need) => {
    if (vtop + need > vCap) {
      let nextCap = vCap;
      while (nextCap < vtop + need) nextCap *= 2;
      const grown = new Int32Array(nextCap);
      grown.set(vbuf.subarray(0, vtop));
      vbuf = grown;
      vCap = nextCap;
    }
    const base = vtop;
    vtop += need;
    return base;
  };
  let depth = -1;
  {
    let x = 0;
    let y = 0;
    while (x < n && y < m && aMid[x] === bMid[y]) {
      x++;
      y++;
    }
    voff[0] = claim(1);
    vbuf[voff[0]] = x;
    if (x === n && y === m) depth = 0;
  }
  for (let d = 1; depth < 0 && d <= n + m; d++) {
    const base = claim(2 * d + 1);
    voff[d] = base;
    const prevBase = voff[d - 1];
    // Edge diagonal k = -d: only an insertion can reach it, from k + 1.
    {
      const qx = vbuf[prevBase];
      let x = -1;
      if (qx >= 0 && qx + d - 1 < m) x = qx;
      if (x < 0) {
        vbuf[base] = -1;
      } else {
        let y = x + d;
        while (x < n && y < m && aMid[x] === bMid[y]) {
          x++;
          y++;
        }
        vbuf[base] = x;
        if (x === n && y === m) depth = d;
      }
    }
    // Interior diagonals: both predecessors exist, so no range checks,
    // only the liveness and end-of-text checks each candidate needs.
    for (let k = -d + 2; depth < 0 && k <= d - 2; k += 2) {
      const pi = prevBase + k + d - 2;
      const qi = prevBase + k + d;
      const px = vbuf[pi];
      const qx = vbuf[qi];
      const delX = px >= 0 && px < n ? px + 1 : -1;
      const insX = qx >= 0 && qx - k - 1 < m ? qx : -1;
      let x;
      if (delX >= 0 && (insX < 0 || delX >= insX)) x = delX;
      else if (insX >= 0) x = insX;
      else {
        vbuf[base + k + d] = -1;
        continue;
      }
      let y = x - k;
      while (x < n && y < m && aMid[x] === bMid[y]) {
        x++;
        y++;
      }
      vbuf[base + k + d] = x;
      if (x === n && y === m) depth = d;
    }
    // Edge diagonal k = d: only a deletion can reach it, from k - 1.
    if (depth < 0) {
      const px = vbuf[prevBase + 2 * d - 2];
      let x = -1;
      if (px >= 0 && px < n) x = px + 1;
      if (x < 0) {
        vbuf[base + 2 * d] = -1;
      } else {
        let y = x - d;
        while (x < n && y < m && aMid[x] === bMid[y]) {
          x++;
          y++;
        }
        vbuf[base + 2 * d] = x;
        if (x === n && y === m) depth = d;
      }
    }
  }

  // ---- backtrack: the middle ops, newest first -------------------------
  const mid = new Int8Array(n + m);
  let w = n + m;
  let x = n;
  let y = m;
  let k = n - m;
  for (let d = depth; d >= 1; d--) {
    const prevBase = voff[d - 1];
    // The deletion predecessor k - 1 exists at depth d - 1 only while
    // k >= 2 - d; the insertion predecessor k + 1 only while k <= d - 2.
    // Reading outside V[d - 1] would pick up another depth's numbers.
    let delX = -1;
    if (k >= 2 - d) {
      const px = vbuf[prevBase + k + d - 2];
      if (px >= 0 && px < n) delX = px + 1;
    }
    let insX = -1;
    if (k <= d - 2) {
      const qx = vbuf[prevBase + k + d];
      if (qx >= 0 && qx - k - 1 < m) insX = qx;
    }
    let xStart;
    let isDel;
    if (delX >= 0 && (insX < 0 || delX >= insX)) {
      xStart = delX;
      isDel = true;
    } else {
      xStart = insX;
      isDel = false;
    }
    const yStart = xStart - k;
    while (x > xStart) {
      mid[--w] = KEEP;
      x--;
      y--;
    }
    mid[--w] = isDel ? DELETE : INSERT;
    if (isDel) {
      x = xStart - 1;
      y = yStart;
      k = k - 1;
    } else {
      x = xStart;
      y = yStart - 1;
      k = k + 1;
    }
  }
  while (x > 0) {
    mid[--w] = KEEP;
    x--;
    y--;
  }

  // ---- runs over the whole texts ---------------------------------------
  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  pushRun(KEEP, prefix);
  {
    let i = w;
    const end = n + m;
    while (i < end) {
      const kind = mid[i];
      let j = i + 1;
      while (j < end && mid[j] === kind) j++;
      pushRun(kind, j - i);
      i = j;
    }
  }
  pushRun(KEEP, suffix);

  // ---- change runs, then hunks, then the patch -------------------------
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prevC = h !== undefined ? h[h.length - 1] : undefined;
    if (prevC !== undefined && c.o - (prevC.o + prevC.dels) <= 2 * 3) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n0} new=${m0} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = first.o - 3 > 0 ? first.o - 3 : 0;
    const newStart = first.p - (first.o - oldStart);
    const after = n0 - (last.o + last.dels) < 3 ? n0 - (last.o + last.dels) : 3;
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let cursor = oldStart;
    for (const c of h) {
      for (; cursor < c.o; cursor++) out.push(written(KEEP, oldParts[cursor], oldNl[cursor]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, oldParts[c.o + i], oldNl[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, newParts[c.p + i], newNl[c.p + i]));
      cursor = c.o + c.dels;
    }
    for (; cursor < oldEnd; cursor++) out.push(written(KEEP, oldParts[cursor], oldNl[cursor]));
  }
  return out.join('');
}
