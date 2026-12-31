import type { ElementId } from './powers';

/**
 * One input frame for a fighter. Player input and enemy AI both produce these,
 * so fighter.ts never needs to know where a command came from.
 *
 * `moveX` is strafe (right positive), `moveZ` is forward (away from camera positive).
 * `lookYaw`/`lookPitch` are deltas in radians for this frame.
 */
export interface DuelCommand {
  moveX: number;
  moveZ: number;
  lookYaw: number;
  lookPitch: number;
  /** True on the frame the attack button goes down. */
  attack: boolean;
  /** Held guard. */
  guard: boolean;
  /** True on the frame dodge is pressed. */
  dodge: boolean;
  /** True on the frame jump is pressed. */
  jump: boolean;
  /** True on the frame lock-on is toggled. */
  lockOn: boolean;
  /** Power pressed this frame (slot 1-5), or null. */
  cast: ElementId | null;
}

export function emptyCommand(): DuelCommand {
  return {
    moveX: 0,
    moveZ: 0,
    lookYaw: 0,
    lookPitch: 0,
    attack: false,
    guard: false,
    dodge: false,
    jump: false,
    lockOn: false,
    cast: null,
  };
}

/** A command an AI fighter produces: movement plus the action flags it chose. */
export function aiCommand(opts: Partial<DuelCommand> = {}): DuelCommand {
  return { ...emptyCommand(), ...opts };
}
