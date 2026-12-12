import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import type { Membership } from '../../generated/prisma/client'
import { Role } from '../../generated/prisma/enums'
import { PrismaService } from '../../prisma/prisma.service'
import { MIN_ROLE } from '../decorators/roles.decorator'

const RANK: Record<Role, number> = {
  VIEWER: 1,
  EDITOR: 2,
  ADMIN: 3,
  OWNER: 4,
}

@Injectable()
export class OrgAccessGuard implements CanActivate {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest()
    const orgId: string | undefined = req.params?.orgId
    if (!orgId || !req.user?.sub) {
      throw new ForbiddenException()
    }

    const membership: Membership | null =
      await this.prisma.membership.findUnique({
        where: {
          userId_organizationId: {
            userId: req.user.sub,
            organizationId: orgId,
          },
        },
      })

    // Same error for "not a member" and "org does not exist": no tenant enumeration.
    if (!membership) {
      throw new ForbiddenException('No access to this organization')
    }

    const min = this.reflector.getAllAndOverride<Role>(MIN_ROLE, [
      ctx.getHandler(),
      ctx.getClass(),
    ])

    const membershipRole = membership.role as Role
    if (min && RANK[membershipRole] < RANK[min]) {
      throw new ForbiddenException('Insufficient role')
    }

    req.membership = membership
    return true
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */