import { CircuitBreaker } from './circuit-breaker';

describe('CircuitBreaker', () => {
  it('opens after three failures, permits one half-open trial after 60 seconds, and closes on success', () => {
    let now = 10_000;
    const circuit = new CircuitBreaker(() => now);
    circuit.failure('provider-a');
    circuit.failure('provider-a');
    expect(circuit.allow('provider-a')).toBe(true);
    circuit.failure('provider-a');
    expect(circuit.allow('provider-a')).toBe(false);
    now += 60_000;
    expect(circuit.allow('provider-a')).toBe(true);
    expect(circuit.allow('provider-a')).toBe(false);
    circuit.success('provider-a');
    expect(circuit.allow('provider-a')).toBe(true);
  });
});
