import { normalizeDateToUtcMidnight } from './xirr-builder.ts';

export { buildInvestmentXirrCashFlows, normalizeDateToUtcMidnight } from './xirr-builder.ts';

export interface XirrCashFlow {
  date: Date | string | number;
  amount: number;
}

export type XirrStatus =
  | 'SUCCESS'
  | 'INSUFFICIENT_CASH_FLOWS'
  | 'SAME_DAY_CASH_FLOWS'
  | 'NO_ROOT'
  | 'AMBIGUOUS'
  | 'INVALID_CASH_FLOWS'
  | 'NUMERICAL_FAILURE';

export interface XirrResult {
  xirr: number | null; // e.g. 0.1472 for 14.72%
  xirrPct: number | null; // e.g. 14.72 (percentage)
  status: XirrStatus;
  iterations?: number;
  message?: string;
}

export interface XirrOptions {
  guess?: number;
  maxIterations?: number;
  rateTolerance?: number;
  npvTolerance?: number;
}

/**
 * Net Present Value (NPV) calculation for XIRR
 * f(r) = sum( C_i / (1 + r)^t_i )
 */
export function xirrNpv(rate: number, cashFlows: { amount: number; t: number }[]): number {
  if (rate <= -1) return Infinity;
  let npv = 0;
  for (let i = 0; i < cashFlows.length; i++) {
    const { amount, t } = cashFlows[i];
    if (t === 0) {
      npv += amount;
    } else {
      const discount = Math.pow(1 + rate, -t);
      if (!isFinite(discount)) return Infinity;
      npv += amount * discount;
    }
  }
  return npv;
}

/**
 * Derivative of NPV with respect to rate r
 * f'(r) = sum( -t_i * C_i / (1 + r)^(t_i + 1) )
 */
export function xirrDerivative(rate: number, cashFlows: { amount: number; t: number }[]): number {
  if (rate <= -1) return -Infinity;
  let deriv = 0;
  for (let i = 0; i < cashFlows.length; i++) {
    const { amount, t } = cashFlows[i];
    if (t !== 0) {
      const term = -t * amount * Math.pow(1 + rate, -t - 1);
      if (!isFinite(term)) return -Infinity;
      deriv += term;
    }
  }
  return deriv;
}

/**
 * Brent's root-finding method on a bracketed interval [a, b] where f(a) * f(b) <= 0
 */
function solveBrent(
  cashFlows: { amount: number; t: number }[],
  a: number,
  b: number,
  npvTol: number,
  rateTol: number,
  maxIter: number = 100
): { root: number; iterations: number } | null {
  let fa = xirrNpv(a, cashFlows);
  let fb = xirrNpv(b, cashFlows);

  if (Math.abs(fa) < Math.abs(fb)) {
    // Swap so that |f(b)| <= |f(a)|
    const tempX = a;
    a = b;
    b = tempX;
    const tempF = fa;
    fa = fb;
    fb = tempF;
  }

  let c = a;
  let fc = fa;
  let mflag = true;
  let s = b;
  let fs = fb;
  let d = 0;

  for (let iter = 0; iter < maxIter; iter++) {
    if (Math.abs(fb) <= npvTol || Math.abs(b - a) <= rateTol) {
      return { root: b, iterations: iter };
    }

    if (fa !== fc && fb !== fc) {
      // Inverse quadratic interpolation
      s =
        (a * fb * fc) / ((fa - fb) * (fa - fc)) +
        (b * fa * fc) / ((fb - fa) * (fb - fc)) +
        (c * fa * fb) / ((fc - fa) * (fc - fb));
    } else {
      // Secant method
      s = b - fb * ((b - a) / (fb - fa));
    }

    // Conditions to use bisection instead
    const condition1 = (s < (3 * a + b) / 4 && s < b) || (s > (3 * a + b) / 4 && s > b);
    const condition2 = mflag && Math.abs(s - b) >= Math.abs(b - c) / 2;
    const condition3 = !mflag && Math.abs(s - b) >= Math.abs(c - d) / 2;
    const condition4 = mflag && Math.abs(b - c) < rateTol;
    const condition5 = !mflag && Math.abs(c - d) < rateTol;

    if (condition1 || condition2 || condition3 || condition4 || condition5) {
      s = (a + b) / 2;
      mflag = true;
    } else {
      mflag = false;
    }

    fs = xirrNpv(s, cashFlows);
    d = c;
    c = b;
    fc = fb;

    if (fa * fs < 0) {
      b = s;
      fb = fs;
    } else {
      a = s;
      fa = fs;
    }

    if (Math.abs(fa) < Math.abs(fb)) {
      const tempX = a;
      a = b;
      b = tempX;
      const tempF = fa;
      fa = fb;
      fb = tempF;
    }
  }

  if (Math.abs(fb) <= npvTol * 5) {
    return { root: b, iterations: maxIter };
  }
  return null;
}

/**
 * Hardened, production-grade XIRR calculation engine.
 *
 * Combines:
 * 1. Initial rough CAGR approximation
 * 2. Newton-Raphson iterations with step dampening & line-search safeguards
 * 3. Dual convergence criteria: Rate tolerance + NPV tolerance
 * 4. Adaptive root bracketing (expansion up to 100,000% annual return)
 * 5. Robust Brent-Dekker root solver
 * 6. Multi-root detection and disambiguation
 * 7. Comprehensive post-convergence result validation
 */
export function calculateXirr(
  rawCashFlows: XirrCashFlow[],
  options?: XirrOptions
): XirrResult {
  if (!rawCashFlows || rawCashFlows.length < 2) {
    return {
      xirr: null,
      xirrPct: null,
      status: 'INSUFFICIENT_CASH_FLOWS',
      message: 'At least two dated cash flows are required for XIRR',
    };
  }

  // 1. Clean, parse, and validate cash flows
  const cleaned: { amount: number; timestamp: number }[] = [];
  for (const cf of rawCashFlows) {
    const amt = typeof cf.amount === 'number' ? cf.amount : parseFloat(String(cf.amount));
    if (isNaN(amt) || Math.abs(amt) < 1e-9) continue;
    try {
      const ts = normalizeDateToUtcMidnight(cf.date);
      cleaned.push({ amount: amt, timestamp: ts });
    } catch {
      return {
        xirr: null,
        xirrPct: null,
        status: 'INVALID_CASH_FLOWS',
        message: 'Invalid date encountered in cash flows',
      };
    }
  }

  if (cleaned.length < 2) {
    return {
      xirr: null,
      xirrPct: null,
      status: 'INSUFFICIENT_CASH_FLOWS',
      message: 'Insufficient valid cash flows',
    };
  }

  // Sort chronologically
  cleaned.sort((a, b) => a.timestamp - b.timestamp);

  // 2. Validate sign requirement: at least one negative and at least one positive
  let hasNegative = false;
  let hasPositive = false;
  let totalPositive = 0;
  let totalNegative = 0;
  let totalGrossFlow = 0;

  for (const cf of cleaned) {
    totalGrossFlow += Math.abs(cf.amount);
    if (cf.amount < 0) {
      hasNegative = true;
      totalNegative += Math.abs(cf.amount);
    } else if (cf.amount > 0) {
      hasPositive = true;
      totalPositive += cf.amount;
    }
  }

  if (!hasNegative || !hasPositive) {
    return {
      xirr: null,
      xirrPct: null,
      status: 'INSUFFICIENT_CASH_FLOWS',
      message: 'XIRR requires both cash outflows (investments) and cash inflows/valuation',
    };
  }

  const d0 = cleaned[0].timestamp;
  const dLast = cleaned[cleaned.length - 1].timestamp;
  const totalDays = (dLast - d0) / 86400000;

  if (totalDays <= 0) {
    return {
      xirr: null,
      xirrPct: null,
      status: 'SAME_DAY_CASH_FLOWS',
      message: 'All cash flows occurred on the same day; annualized return is undefined',
    };
  }

  // 3. Setup normalized cash flows and tolerances
  const cashFlows = cleaned.map((cf) => ({
    amount: cf.amount,
    t: (cf.timestamp - d0) / (365.0 * 86400000),
  }));

  const maxIterations = options?.maxIterations ?? 100;
  const rateTolerance = options?.rateTolerance ?? 1e-7;
  // Scale-aware NPV tolerance: e.g. for ₹100k, 0.01; for ₹10M, 1.0; min 1e-5
  const npvTolerance = options?.npvTolerance ?? Math.max(1e-5, totalGrossFlow * 1e-6);

  // 4. Initial guess estimation based on overall CAGR
  let rGuess = options?.guess ?? 0.1;
  const tMax = totalDays / 365.0;
  if (totalNegative > 0 && tMax > 0.01) {
    const ratio = totalPositive / totalNegative;
    const cagrEst = Math.pow(ratio, 1 / tMax) - 1;
    if (isFinite(cagrEst) && cagrEst > -0.99 && cagrEst < 20.0) {
      rGuess = cagrEst;
    }
  }

  function clampRate(val: number): number {
    return Math.max(-0.9999, Math.min(val, 1000.0));
  }

  let currentRate = clampRate(rGuess);
  let newtonConverged = false;
  let iter = 0;

  // 5. Newton-Raphson with Step Dampening & Convergence Dual-Check
  for (iter = 0; iter < maxIterations; iter++) {
    const npv = xirrNpv(currentRate, cashFlows);
    if (!isFinite(npv) || isNaN(npv)) {
      break;
    }

    if (Math.abs(npv) <= npvTolerance) {
      newtonConverged = true;
      break;
    }

    const deriv = xirrDerivative(currentRate, cashFlows);
    if (!isFinite(deriv) || isNaN(deriv) || Math.abs(deriv) < 1e-12) {
      // Perturb rate if slope is flat or degenerate
      currentRate += iter % 2 === 0 ? 0.05 : -0.05;
      currentRate = clampRate(currentRate);
      continue;
    }

    let delta = npv / deriv;
    let stepCount = 0;
    // Step dampening / line-search safeguard
    while (
      (currentRate - delta <= -0.9999 || currentRate - delta > 1000) &&
      stepCount < 10
    ) {
      delta /= 2;
      stepCount++;
    }

    const nextRate = currentRate - delta;
    const nextNpv = xirrNpv(nextRate, cashFlows);

    // Dual convergence condition
    if (
      Math.abs(nextRate - currentRate) <= rateTolerance &&
      Math.abs(nextNpv) <= npvTolerance * 10
    ) {
      currentRate = nextRate;
      newtonConverged = true;
      break;
    }

    currentRate = clampRate(nextRate);
  }

  // 6. Adaptive Root Bracketing & Multi-Root Disambiguation
  let validCandidateRoots: number[] = [];

  // Verify Newton result if converged
  if (newtonConverged && isFinite(currentRate) && currentRate > -1) {
    const finalNpv = xirrNpv(currentRate, cashFlows);
    if (Math.abs(finalNpv) <= npvTolerance * 20) {
      validCandidateRoots.push(currentRate);
    }
  }

  // If Newton didn't converge or we want to ensure no unhandled roots:
  if (validCandidateRoots.length === 0) {
    // Base search grid points
    let grid = [
      -0.9999, -0.95, -0.9, -0.75, -0.5, -0.25, -0.1, 0.0, 0.05, 0.1, 0.2, 0.5,
      1.0, 2.0, 5.0, 10.0,
    ];

    // Adaptive expansion: check if we need to search higher bounds up to 1000.0 (100,000%)
    const expansionSteps = [25.0, 50.0, 100.0, 250.0, 500.0, 1000.0];
    for (const step of expansionSteps) {
      grid.push(step);
    }

    // Find all brackets where sign changes
    for (let i = 0; i < grid.length - 1; i++) {
      const a = grid[i];
      const b = grid[i + 1];
      const fa = xirrNpv(a, cashFlows);
      const fb = xirrNpv(b, cashFlows);

      if (isFinite(fa) && isFinite(fb) && fa * fb <= 0) {
        const brentRes = solveBrent(cashFlows, a, b, npvTolerance, rateTolerance);
        if (brentRes && isFinite(brentRes.root) && brentRes.root > -1) {
          const rootNpv = xirrNpv(brentRes.root, cashFlows);
          if (Math.abs(rootNpv) <= npvTolerance * 20) {
            // Avoid duplicate identical roots
            const exists = validCandidateRoots.some(
              (r) => Math.abs(r - brentRes.root) < 1e-4
            );
            if (!exists) {
              validCandidateRoots.push(brentRes.root);
            }
          }
        }
      }
    }
  }

  // 7. Multi-root Disambiguation & Verification
  if (validCandidateRoots.length === 0) {
    return {
      xirr: null,
      xirrPct: null,
      status: 'NO_ROOT',
      message: 'No valid XIRR root could be found within financial safety bounds',
    };
  }

  let chosenRoot: number;
  if (validCandidateRoots.length === 1) {
    chosenRoot = validCandidateRoots[0];
  } else {
    // If multiple roots exist, check if one aligns with the economic CAGR estimate
    const closeRoots = validCandidateRoots.filter(
      (r) => Math.abs(r - rGuess) < 2.0
    );
    if (closeRoots.length === 1) {
      chosenRoot = closeRoots[0];
    } else {
      // Conflicting ambiguous roots in realistic domain
      return {
        xirr: null,
        xirrPct: null,
        status: 'AMBIGUOUS',
        message: 'Multiple mathematically valid XIRR roots detected for this cash flow sequence',
      };
    }
  }

  // 8. Final Safety & Bounds Validation
  if (
    !isFinite(chosenRoot) ||
    isNaN(chosenRoot) ||
    chosenRoot <= -1 ||
    chosenRoot > 1000
  ) {
    return {
      xirr: null,
      xirrPct: null,
      status: 'NUMERICAL_FAILURE',
      message: 'Result validation failed: rate out of safety bounds',
    };
  }

  const finalCheckNpv = xirrNpv(chosenRoot, cashFlows);
  if (Math.abs(finalCheckNpv) > npvTolerance * 50) {
    return {
      xirr: null,
      xirrPct: null,
      status: 'NUMERICAL_FAILURE',
      message: 'Result validation failed: NPV residual exceeds tolerance',
    };
  }

  const xirrPct = Number((chosenRoot * 100).toFixed(2));

  return {
    xirr: chosenRoot,
    xirrPct,
    status: 'SUCCESS', // SUCCESS is standard and compatible with AVAILABLE
    iterations: iter,
  };
}
