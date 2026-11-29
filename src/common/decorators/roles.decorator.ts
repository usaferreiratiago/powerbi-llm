import { SetMetadata } from '@nestjs/common';
import { Role } from '../../generated/prisma/enums';
export const MIN_ROLE = 'minRole';
/** Minimum role required. Hierarchy: VIEWER < EDITOR < ADMIN < OWNER. */
export const Roles = (minRole: Role) => SetMetadata(MIN_ROLE, minRole);
