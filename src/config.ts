/**
 * The card's configuration: the plan and the options beside it, validated once so the render and the
 * editor read typed values. [impl->dsn~view-contents~3]
 */
import { validatePlan, type Plan } from './plan.ts';

export interface CardConfig {
  type: string;
  plan: Plan;
  /** Draw every door and window in its state colour in every view; default true. */
  openings_in_all_views: boolean;
}

/**
 * The configuration Home Assistant passes, with the defaults filled in. Throws what an error card
 * shows: a missing plan, an invalid plan, or an option of the wrong type.
 */
export function cardConfig(input: unknown): CardConfig {
  if (typeof input !== 'object' || input === null || !('plan' in input)) throw new Error('home-plan-card: missing "plan"');
  const { type, plan, openings_in_all_views: all } = input as { type?: unknown; plan: unknown; openings_in_all_views?: unknown };
  if (all !== undefined && typeof all !== 'boolean') throw new Error('home-plan-card: "openings_in_all_views" must be true or false');
  const result = validatePlan(plan);
  if (!result.ok) throw new Error(`home-plan-card: invalid plan\n${result.errors.join('\n')}`);
  return { type: typeof type === 'string' ? type : 'custom:home-plan-card', plan: result.plan, openings_in_all_views: all ?? true };
}
