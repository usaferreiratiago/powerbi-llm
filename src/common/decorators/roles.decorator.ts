import { SetMetadata } from '@nestjs/common';
import { Role } from '../../generated/prisma/enums';
export const MIN_ROLE = 'minRole';
/** Minimum role required. Hierarchy: VIEWER < EDITOR < ADMIN < OWNER. */
export const Roles = (minRole: Role) => SetMetadata(MIN_ROLE, minRole);
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
