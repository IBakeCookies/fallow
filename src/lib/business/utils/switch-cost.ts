// A negative cost bills as no switching rather than crediting the budget; NaN
// bills none too.
export function clampSwitchCost(switchCost: number): number {
	return Math.max(0, Number(switchCost) || 0);
}

/** The ceiling of the switch-cost field, in the hours the day stores it in. */
export const SWITCH_COST_MAX_HOURS = 1;
