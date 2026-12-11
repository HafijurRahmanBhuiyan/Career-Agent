interface CircuitState {
  failures: number;
  openedUntil: number;
  trialInFlight: boolean;
}

export class CircuitBreaker {
  private readonly states = new Map<string, CircuitState>();

  constructor(private readonly now: () => number = Date.now) {}

  allow(key: string): boolean {
    const state = this.states.get(key);
    if (state === undefined || state.openedUntil === 0) return true;
    if (this.now() < state.openedUntil || state.trialInFlight) return false;
    state.trialInFlight = true;
    return true;
  }

  success(key: string): void {
    this.states.delete(key);
  }

  failure(key: string): void {
    const state = this.states.get(key) ?? { failures: 0, openedUntil: 0, trialInFlight: false };
    state.failures += 1;
    state.trialInFlight = false;
    if (state.failures >= 3 || state.openedUntil !== 0) {
      state.openedUntil = this.now() + 60_000;
    }
    this.states.set(key, state);
  }

  getState(key: string): Readonly<CircuitState> | undefined {
    const state = this.states.get(key);
    return state === undefined ? undefined : { ...state };
  }
}
