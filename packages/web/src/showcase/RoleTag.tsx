import type { TeamRole } from '@paddock/shared';
import { ROLE_HEX } from '../lib/car-change';
import { roleLabel } from './text';

/**
 * A seat's name with its role color as a 2px underline, the way a car label
 * carries its livery: the name is always in words, the color only joins it.
 */
export function RoleTag({ role, className = '' }: { role: TeamRole; className?: string }) {
  return (
    <span
      className={`sc-tag ${className}`}
      data-role={role}
      style={{ ['--role' as string]: ROLE_HEX[role] }}
    >
      {roleLabel(role)}
    </span>
  );
}
