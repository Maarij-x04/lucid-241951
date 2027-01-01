/**
 * Exact rational arithmetic (BigInt) and two-phase Simplex LP solver
 * with Bland's anti-cycling rule. Zero floating-point error.
 */

export type Rat = { readonly n: bigint; readonly d: bigint };

export function bigAbs(a: bigint): bigint {
  return a < 0n ? -a : a;
}

export function bigGcd(a: bigint, b: bigint): bigint {
  let x = bigAbs(a);
  let y = bigAbs(b);
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

export function bigLcm(a: bigint, b: bigint): bigint {
  if (a === 0n || b === 0n) return 0n;
  return (bigAbs(a) / bigGcd(a, b)) * bigAbs(b);
}

export const ZERO: Rat = { n: 0n, d: 1n };
export const ONE: Rat = { n: 1n, d: 1n };

export function rat(n: bigint | number, d: bigint | number = 1n): Rat {
  let bn = typeof n === "bigint" ? n : BigInt(n);
  let bd = typeof d === "bigint" ? d : BigInt(d);
  if (bd === 0n) throw new Error("Division by zero in rational");
  if (bn === 0n) return ZERO;
  if (bd < 0n) {
    bn = -bn;
    bd = -bd;
  }
  const g = bigGcd(bn, bd);
  return { n: bn / g, d: bd / g };
}

export function ratAdd(a: Rat, b: Rat): Rat {
  if (a.n === 0n) return b;
  if (b.n === 0n) return a;
  return rat(a.n * b.d + b.n * a.d, a.d * b.d);
}

export function ratSub(a: Rat, b: Rat): Rat {
  if (b.n === 0n) return a;
  if (a.n === 0n) return { n: -b.n, d: b.d };
  return rat(a.n * b.d - b.n * a.d, a.d * b.d);
}

export function ratMul(a: Rat, b: Rat): Rat {
  if (a.n === 0n || b.n === 0n) return ZERO;
  return rat(a.n * b.n, a.d * b.d);
}

export function ratDiv(a: Rat, b: Rat): Rat {
  if (b.n === 0n) throw new Error("Division by zero in rational");
  if (a.n === 0n) return ZERO;
  return rat(a.n * b.d, a.d * b.n);
}

export function ratNeg(a: Rat): Rat {
  return a.n === 0n ? ZERO : { n: -a.n, d: a.d };
}

export function ratCmp(a: Rat, b: Rat): number {
  const lhs = a.n * b.d;
  const rhs = b.n * a.d;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

export function ratEq(a: Rat, b: Rat): boolean {
  return a.n === b.n && a.d === b.d;
}

export function ratToString(a: Rat): string {
  return a.d === 1n ? a.n.toString() : `${a.n.toString()}/${a.d.toString()}`;
}

export function ratToNumber(a: Rat): number {
  // High-precision decimal conversion via scaled integer division
  const sign = a.n < 0n ? -1 : 1;
  const absN = bigAbs(a.n);
  const scale = 1000000000000n;
  const scaled = (absN * scale) / a.d;
  return (sign * Number(scaled)) / Number(scale);
}

export function ratToJson(a: Rat): {
  num: string;
  den: string;
  text: string;
  approx: number;
} {
  return {
    num: a.n.toString(),
    den: a.d.toString(),
    text: ratToString(a),
    approx: ratToNumber(a),
  };
}

/**
 * Convert nonnegative rational probability vector summing to 1 into minimal
 * positive integer ticket counts (preserving zero entries as 0).
 */
export function ratsToTickets(probs: Rat[]): {
  tickets: string[];
  total: string;
} {
  let lcm = 1n;
  for (const p of probs) {
    if (p.n > 0n) lcm = bigLcm(lcm, p.d);
  }
  const nums = probs.map((p) => (p.n > 0n ? (p.n * lcm) / p.d : 0n));
  let gcd = 0n;
  for (const x of nums) {
    if (x > 0n) gcd = gcd === 0n ? x : bigGcd(gcd, x);
  }
  if (gcd === 0n) gcd = 1n;
  const reduced = nums.map((x) => x / gcd);
  const total = reduced.reduce((s, x) => s + x, 0n);
  return {
    tickets: reduced.map((x) => x.toString()),
    total: total.toString(),
  };
}

/**
 * Exact maximin zero-sum matrix game solver using Two-Phase Rational Simplex.
 *
 * Given matrix M of size m (policies, rows) x n (cases/worlds, cols) with
 * nonnegative integer entries:
 *   Primal: maximize v s.t. sum_j p_j * M[j][w] >= v for all w, sum_j p_j = 1, p_j >= 0
 *   Dual:   minimize u s.t. sum_w q_w * M[j][w] <= u for all j, sum_w q_w = 1, q_w >= 0
 *
 * Transformation (shift by +1 so optimal value v' = v + 1 >= 1 > 0):
 *   Let M'[j][w] = M[j][w] + 1 > 0.
 *   Let y_j = p_j / v' >= 0.
 *   Primal LP in standard form:
 *     Minimize  sum_j y_j
 *     s.t.      sum_j M'[j][w] * y_j - s_w = 1   for w = 0..n-1
 *               y_j >= 0, s_w >= 0
 *   At optimality: v' = 1 / (sum_j y_j), v = v' - 1, p_j = y_j * v'.
 *   Dual variables z_w >= 0 satisfy sum_w M'[j][w] * z_w <= 1 for all j,
 *   and sum_w z_w = sum_j y_j = 1 / v'. So q_w = z_w * v'!
 *
 * Solved with exact BigInt rational arithmetic and Bland's rule!
 */
export interface GameSolution {
  value: Rat;
  p: Rat[]; // length m (policies)
  q: Rat[]; // length n (cases)
  tightCases: number[];
  tightPolicies: number[];
  pivots: number;
}

export function solveMaximinGame(matrix: number[][]): GameSolution {
  const m = matrix.length;
  if (m === 0) throw new Error("Empty policy matrix");
  const n = matrix[0].length;
  if (n === 0) throw new Error("Empty world matrix");

  // Fast dominance check for single policy or single world
  if (m === 1) {
    let minVal = matrix[0][0];
    let minIdx = 0;
    for (let w = 1; w < n; w++) {
      if (matrix[0][w] < minVal) {
        minVal = matrix[0][w];
        minIdx = w;
      }
    }
    const tightCases: number[] = [];
    for (let w = 0; w < n; w++) if (matrix[0][w] === minVal) tightCases.push(w);
    const q = Array.from({ length: n }, (_, w) => (w === minIdx ? ONE : ZERO));
    return {
      value: rat(minVal),
      p: [ONE],
      q,
      tightCases,
      tightPolicies: [0],
      pivots: 0,
    };
  }
  if (n === 1) {
    let maxVal = matrix[0][0];
    let maxIdx = 0;
    for (let j = 1; j < m; j++) {
      if (matrix[j][0] > maxVal) {
        maxVal = matrix[j][0];
        maxIdx = j;
      }
    }
    const tightPolicies: number[] = [];
    for (let j = 0; j < m; j++)
      if (matrix[j][0] === maxVal) tightPolicies.push(j);
    const p = Array.from({ length: m }, (_, j) => (j === maxIdx ? ONE : ZERO));
    return {
      value: rat(maxVal),
      p,
      q: [ONE],
      tightCases: [0],
      tightPolicies,
      pivots: 0,
    };
  }

  // Solve the DUAL directly in standard form with slack variables!
  // Wait: DUAL is:
  //   Maximize  sum_w z_w
  //   s.t.      sum_w M'[j][w] * z_w + slack_j = 1   for j = 0..m-1
  //             z_w >= 0, slack_j >= 0
  // OMG! RHS is ALL 1 > 0, so (slack_0..slack_{m-1}) is an IMMEDIATE feasible basis!
  // NO Phase I needed at all!
  // And since M'[j][w] = M[j][w] + 1 >= 1, the feasible region is bounded and nonempty!
  // Wait: let's double-check duality!
  //   max  1^T z   s.t.  M' z <= 1, z >= 0
  //   Dual: min 1^T y   s.t.  M'^T y >= 1, y >= 0
  //   At optimality: 1^T z* = 1^T y* = 1 / v'
  //   q_w = z*_w / (1^T z*)  (sums to 1, q >= 0, and M' q <= v' => M q <= v)
  //   p_j = y*_j / (1^T y*)  (sums to 1, p >= 0, and M'^T p >= v' => M^T p >= v)
  // And we read y*_j DIRECTLY from the final simplex tableau objective row (reduced costs of slack_j)!
  //
  // Even better: reduce redundant (dominated) rows BEFORE Simplex to keep tableau tiny!
  // A row j is weakly dominated by row k if M[k][w] >= M[j][w] for all w.
  // Actually wait: in the dual constraint M'[j] z <= 1, a SMALLER M[j][w] is redundant because
  // M'[k] z <= 1 implies M'[j] z <= M'[k] z <= 1!
  // Wait: let's keep only non-dominated policies for the LP, then map back and verify ALL original policies!
  const activePolicies: number[] = [];
  for (let j = 0; j < m; j++) {
    let dominated = false;
    for (let k = 0; k < m; k++) {
      if (k === j) continue;
      let ge = true;
      let gt = false;
      for (let w = 0; w < n; w++) {
        if (matrix[k][w] < matrix[j][w]) {
          ge = false;
          break;
        }
        if (matrix[k][w] > matrix[j][w]) gt = true;
      }
      if (ge && (gt || k < j)) {
        dominated = true;
        break;
      }
    }
    if (!dominated) activePolicies.push(j);
  }

  // Also eliminate dominated columns (a column w that is >= another column u in every active row is redundant)
  // Wait: if we eliminate column u? No, for the min over w, a LARGER column w >= u is redundant!
  const activeCols: number[] = [];
  for (let w = 0; w < n; w++) {
    let dominated = false;
    for (let u = 0; u < n; u++) {
      if (u === w) continue;
      let le = true;
      let lt = false;
      for (const j of activePolicies) {
        if (matrix[j][u] > matrix[j][w]) {
          le = false;
          break;
        }
        if (matrix[j][u] < matrix[j][w]) lt = true;
      }
      if (le && (lt || u < w)) {
        dominated = true;
        break;
      }
    }
    if (!dominated) activeCols.push(w);
  }

  const R = activePolicies.length;
  const C = activeCols.length;
  // Find minimum matrix entry to shift safely to positive
  let minEntry = Infinity;
  for (const j of activePolicies) {
    for (const w of activeCols) {
      if (matrix[j][w] < minEntry) minEntry = matrix[j][w];
    }
  }
  const shift = minEntry <= 0 ? BigInt(1 - minEntry) : 1n;

  // Build fraction-free integer Simplex tableau? Even cleaner: exact Rat tableau with BigInt!
  // Columns: 0..C-1 are z_c, C..C+R-1 are slack_r, C+R is RHS
  // Wait: use standard maximize c^T x with initial obj row = -c (so entering variable has obj[col] < 0).
  // Actually let's use Fraction-Free (all BigInt) Simplex!
  // For exact BigInt division, keeping each row reduced by its GCD prevents coefficient blow-up
  // while being ~10x faster than Rational structs on every cell!
  // Wait: actually, exact Rat array with shift=1n works effortlessly for R <= 40, C <= 16.
  // Let's use normalized row-wise Rat represented as integer rows + common row denominators? No,
  // standard Rat is ~100x simpler and bug-free; for R <= 60, C <= 16 let's double-check speed!
  // With row-scaled integer arithmetic (each row i has numerator array num[i] and denominator den[i]),
  // every pivot only computes a single LCM per row! Super fast and zero blow-up!
  const cols = C + R;
  const num: bigint[][] = [];
  const den: bigint[] = [];
  const basis: number[] = [];

  for (let r = 0; r < R; r++) {
    const row = new Array<bigint>(cols + 1).fill(0n);
    const j = activePolicies[r];
    for (let c = 0; c < C; c++) {
      row[c] = BigInt(matrix[j][activeCols[c]]) + shift;
    }
    row[C + r] = 1n;
    row[cols] = 1n; // RHS
    num.push(row);
    den.push(1n);
    basis.push(C + r);
  }
  // Objective row: maximize sum_c z_c => row: obj - sum_c z_c = 0
  // i.e. coeff of z_c is -1, coeff of slack_r is 0, RHS is 0.
  const objRow = new Array<bigint>(cols + 1).fill(0n);
  for (let c = 0; c < C; c++) objRow[c] = -1n;
  let objDen = 1n;

  function normalizeRow(arr: bigint[], d: bigint): bigint {
    let g = bigAbs(d);
    for (let k = 0; k < arr.length; k++) {
      if (arr[k] !== 0n) {
        g = bigGcd(g, arr[k]);
        if (g === 1n) return d;
      }
    }
    if (g > 1n) {
      for (let k = 0; k < arr.length; k++) arr[k] /= g;
      return d / g;
    }
    return d;
  }

  function eliminate(
    target: bigint[],
    tDen: bigint,
    pivotRow: bigint[],
    pDen: bigint,
    enterCol: number,
  ): bigint {
    const tVal = target[enterCol];
    if (tVal === 0n) return tDen;
    const pVal = pivotRow[enterCol];
    // target = target - (tVal/tDen) / (pVal/pDen) * pivotRow
    //        = (target * pVal * tDen_wait...)
    // Let's write clearly:
    // newTarget[k] / newDen = target[k]/tDen - (tVal * pDen)/(tDen * pVal) * (pivotRow[k]/pDen)
    //                       = (target[k] * pVal - tVal * pivotRow[k]) / (tDen * pVal)
    // Notice pDen cancels out cleanly!
    const factor = bigGcd(tVal, pVal);
    const a = pVal / factor; // multiply target
    const b = tVal / factor; // multiply pivotRow
    let sign = 1n;
    let newDen = tDen * a;
    if (newDen < 0n) {
      sign = -1n;
      newDen = -newDen;
    }
    for (let k = 0; k <= cols; k++) {
      target[k] = sign * (target[k] * a - b * pivotRow[k]);
    }
    return normalizeRow(target, newDen);
  }

  let pivots = 0;
  const maxPivots = 5000;

  while (pivots < maxPivots) {
    // Bland's rule: first column with negative objective coefficient
    let enterCol = -1;
    for (let c = 0; c < cols; c++) {
      if (objRow[c] < 0n) {
        enterCol = c;
        break;
      }
    }
    if (enterCol === -1) break; // Optimal!

    // Ratio test: minimize (RHS/den) / (a_col/den) = RHS / a_col for a_col > 0
    // Tie-break by smallest leaving basis variable index (Bland's rule)
    let leaveRow = -1;
    let bestNum = 0n;
    let bestDen = 1n;
    for (let r = 0; r < R; r++) {
      const a = num[r][enterCol];
      if (a <= 0n) continue;
      const rhs = num[r][cols];
      if (leaveRow === -1) {
        leaveRow = r;
        bestNum = rhs;
        bestDen = a;
      } else {
        const cmp = rhs * bestDen - bestNum * a;
        if (cmp < 0n || (cmp === 0n && basis[r] < basis[leaveRow])) {
          leaveRow = r;
          bestNum = rhs;
          bestDen = a;
        }
      }
    }
    if (leaveRow === -1) throw new Error("Unbounded LP (impossible)");

    // Normalize pivot row so pivot element becomes 1/1
    const pElem = num[leaveRow][enterCol];
    const pDen = den[leaveRow];
    // row[k] / pDen divided by pElem / pDen = row[k] / pElem
    const newRow = num[leaveRow].map((x) => (pElem < 0n ? -x : x));
    const newDen = bigAbs(pElem);
    num[leaveRow] = newRow;
    den[leaveRow] = normalizeRow(newRow, newDen);
    void pDen;

    // Eliminate enterCol from all other rows
    for (let r = 0; r < R; r++) {
      if (r === leaveRow) continue;
      den[r] = eliminate(
        num[r],
        den[r],
        num[leaveRow],
        den[leaveRow],
        enterCol,
      );
    }
    // Eliminate enterCol from objective row
    objDen = eliminate(objRow, objDen, num[leaveRow], den[leaveRow], enterCol);

    basis[leaveRow] = enterCol;
    pivots++;
  }

  if (pivots >= maxPivots) {
    throw new Error("Simplex exceeded maximum pivots");
  }

  // Optimal objective value: 1/v' = objRow[cols] / objDen
  const sumZ = rat(objRow[cols], objDen);
  const vPrime = ratDiv(ONE, sumZ);
  const value = ratSub(vPrime, rat(shift));

  // Extract dual weights z_c -> q_w
  const q: Rat[] = Array.from({ length: n }, () => ZERO);
  for (let r = 0; r < R; r++) {
    const col = basis[r];
    if (col < C) {
      const z = rat(num[r][cols], den[r]);
      q[activeCols[col]] = ratMul(z, vPrime);
    }
  }

  // Extract primal weights y_r (reduced costs of slack columns C+r) -> p_j
  const p: Rat[] = Array.from({ length: m }, () => ZERO);
  for (let r = 0; r < R; r++) {
    const y = rat(objRow[C + r], objDen);
    if (y.n > 0n) {
      p[activePolicies[r]] = ratMul(y, vPrime);
    }
  }

  // Verify ALL exact feasibility & optimality invariants!
  let pSum = ZERO;
  for (let j = 0; j < m; j++) {
    if (p[j].n < 0n) throw new Error("Primal p negative");
    pSum = ratAdd(pSum, p[j]);
  }
  if (!ratEq(pSum, ONE)) throw new Error("Primal p does not sum to 1");

  let qSum = ZERO;
  for (let w = 0; w < n; w++) {
    if (q[w].n < 0n) throw new Error("Dual q negative");
    qSum = ratAdd(qSum, q[w]);
  }
  if (!ratEq(qSum, ONE)) throw new Error("Dual q does not sum to 1");

  const tightCases: number[] = [];
  for (let w = 0; w < n; w++) {
    let exp = ZERO;
    for (let j = 0; j < m; j++) {
      if (p[j].n > 0n) exp = ratAdd(exp, ratMul(p[j], rat(matrix[j][w])));
    }
    const cmp = ratCmp(exp, value);
    if (cmp < 0) throw new Error(`Primal violated at case ${w}`);
    if (cmp === 0) tightCases.push(w);
  }

  const tightPolicies: number[] = [];
  for (let j = 0; j < m; j++) {
    let avg = ZERO;
    for (let w = 0; w < n; w++) {
      if (q[w].n > 0n) avg = ratAdd(avg, ratMul(q[w], rat(matrix[j][w])));
    }
    const cmp = ratCmp(avg, value);
    if (cmp > 0) throw new Error(`Dual violated at policy ${j}`);
    if (cmp === 0) tightPolicies.push(j);
    if (p[j].n > 0n && cmp !== 0) {
      throw new Error(`Complementary slackness violated at policy ${j}`);
    }
  }

  return { value, p, q, tightCases, tightPolicies, pivots };
}
