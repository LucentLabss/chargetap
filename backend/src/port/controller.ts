/**
 * Port controller abstraction and simulated deadline-based power controller for charging ports.
 */
export interface PortHardwareState {
  portId: string;
  on: boolean;
  paidUntilMs: number | null;
  simulated: boolean;
}

export interface PortController {
  readonly simulated: boolean;
  grantPower(portId: string, paidUntilMs: number): void;
  getPortState(portId: string, nowMs: number): PortHardwareState;
}

export class SimulatedPortController implements PortController {
  readonly simulated = true;
  private readonly deadlines = new Map<string, number>();

  grantPower(portId: string, paidUntilMs: number): void {
    const existing = this.deadlines.get(portId) ?? 0;
    this.deadlines.set(portId, Math.max(existing, paidUntilMs));
  }

  getPortState(portId: string, nowMs: number): PortHardwareState {
    const deadline = this.deadlines.get(portId) ?? null;
    const on = deadline !== null && deadline > nowMs;
    return {
      portId,
      on,
      paidUntilMs: on ? deadline : null,
      simulated: true,
    };
  }
}
