/**
 * Adaptive One-Euro Filter (Casiez, Roussel, Vogel — CHI 2012).
 *
 * Eliminates high-frequency landmark micro-jitter when holding still (e.g.,
 * hovering a fingertip over a tiny UI target) while dropping phase lag
 * close to zero during rapid swipes or flicks.
 */

function smoothingAlpha(dtSec: number, cutoffHz: number): number {
  const safeDt = Math.max(1e-4, dtSec);
  const tau = 1 / (2 * Math.PI * Math.max(0.05, cutoffHz));
  return 1 / (1 + tau / safeDt);
}

export class OneEuroFilter {
  private prevValue: number | null = null;
  private prevDeriv = 0;
  private prevTimestampMs: number | null = null;

  constructor(
    public minCutoffHz = 1.4,
    public beta = 0.08,
    public dCutoffHz = 1.0,
  ) {}

  reset(): void {
    this.prevValue = null;
    this.prevDeriv = 0;
    this.prevTimestampMs = null;
  }

  filter(value: number, timestampMs: number): number {
    if (this.prevValue === null || this.prevTimestampMs === null) {
      this.prevValue = value;
      this.prevDeriv = 0;
      this.prevTimestampMs = timestampMs;
      return value;
    }

    const dtSec = Math.max(1 / 240, Math.min(0.25, (timestampMs - this.prevTimestampMs) / 1000));
    this.prevTimestampMs = timestampMs;

    const rawDeriv = (value - this.prevValue) / dtSec;
    const alphaD = smoothingAlpha(dtSec, this.dCutoffHz);
    const filteredDeriv = alphaD * rawDeriv + (1 - alphaD) * this.prevDeriv;
    this.prevDeriv = filteredDeriv;

    const cutoff = this.minCutoffHz + this.beta * Math.abs(filteredDeriv);
    const alpha = smoothingAlpha(dtSec, cutoff);
    const filtered = alpha * value + (1 - alpha) * this.prevValue;
    this.prevValue = filtered;
    return filtered;
  }
}

export class OneEuroFilter2D {
  private fx: OneEuroFilter;
  private fy: OneEuroFilter;

  constructor(minCutoffHz = 1.4, beta = 0.08, dCutoffHz = 1.0) {
    this.fx = new OneEuroFilter(minCutoffHz, beta, dCutoffHz);
    this.fy = new OneEuroFilter(minCutoffHz, beta, dCutoffHz);
  }

  configure(minCutoffHz: number, beta: number): void {
    this.fx.minCutoffHz = minCutoffHz;
    this.fx.beta = beta;
    this.fy.minCutoffHz = minCutoffHz;
    this.fy.beta = beta;
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
  }

  filter(x: number, y: number, timestampMs: number): { x: number; y: number } {
    return {
      x: this.fx.filter(x, timestampMs),
      y: this.fy.filter(y, timestampMs),
    };
  }
}
