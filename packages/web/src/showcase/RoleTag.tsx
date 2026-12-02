import type { TeamRole } from '@gt3/shared';
import { ROLE_HEX } from '../lib/car-change';
import { roleLabel } from './text';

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
