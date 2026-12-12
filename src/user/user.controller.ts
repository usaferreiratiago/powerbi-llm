import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import {
  AssignOrganizationRoleDto,
  ChangeUserPasswordDto,
  CreateUserDto,
  UpdateUserAvatarDto,
  UpdateUserDto,
  UserQueryDto,
} from './dto/user.dto'
import {
  PaginatedUsersResponse,
  SafeUserResponse,
  UploadedAvatarFile,
  UserService,
} from './user.service'

type RequestWithUser = {
  user?: {
    id?: string
    sub?: string
    userId?: string
  }
}

@Controller('users')
export class UserController {
  constructor(private readonly userService: UserService) {}

  private resolveActorId(req: RequestWithUser): string {
    return req.user?.id ?? req.user?.sub ?? req.user?.userId ?? 'system'
  }

  @Get()
  async listUsers(
    @Query() query: UserQueryDto,
  ): Promise<PaginatedUsersResponse> {
    return this.userService.listUsers(query)
  }

  @Get('me')
  async getCurrentUser(
    @Req() req: RequestWithUser,
  ): Promise<SafeUserResponse> {
    const currentUserId = req.user?.id ?? req.user?.sub ?? req.user?.userId
    if (!currentUserId) {
      throw new BadRequestException('Authenticated user ID is not present in request.')
    }
    return this.userService.getUserById(currentUserId)
  }

  @Patch('me')
  async updateCurrentUser(
    @Req() req: RequestWithUser,
    @Body() dto: UpdateUserDto,
  ): Promise<SafeUserResponse> {
    const currentUserId = req.user?.id ?? req.user?.sub ?? req.user?.userId
    if (!currentUserId) {
      throw new BadRequestException('Authenticated user ID is not present in request.')
    }
    return this.userService.updateUser(currentUserId, dto, currentUserId)
  }

  @Put('me/avatar')
  async setCurrentUserAvatarUrl(
    @Req() req: RequestWithUser,
    @Body() dto: UpdateUserAvatarDto,
  ): Promise<SafeUserResponse> {
    const currentUserId = req.user?.id ?? req.user?.sub ?? req.user?.userId
    if (!currentUserId) {
      throw new BadRequestException('Authenticated user ID is not present in request.')
    }
    return this.userService.updateAvatarByUrl(currentUserId, dto, currentUserId)
  }

  @Post('me/avatar/upload')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 2 * 1024 * 1024 },
    }),
  )
  async uploadCurrentUserAvatar(
    @Req() req: RequestWithUser,
    @UploadedFile() file: UploadedAvatarFile,
  ): Promise<SafeUserResponse> {
    const currentUserId = req.user?.id ?? req.user?.sub ?? req.user?.userId
    if (!currentUserId) {
      throw new BadRequestException('Authenticated user ID is not present in request.')
    }
    return this.userService.uploadAvatarFile(currentUserId, file, currentUserId)
  }

  @Delete('me/avatar')
  async removeCurrentUserAvatar(
    @Req() req: RequestWithUser,
  ): Promise<SafeUserResponse> {
    const currentUserId = req.user?.id ?? req.user?.sub ?? req.user?.userId
    if (!currentUserId) {
      throw new BadRequestException('Authenticated user ID is not present in request.')
    }
    return this.userService.removeAvatar(currentUserId, currentUserId)
  }

  @Get(':userId')
  async getUserById(
    @Param('userId', ParseUUIDPipe) userId: string,
  ): Promise<SafeUserResponse> {
    return this.userService.getUserById(userId)
  }

  @Post()
  async createUser(
    @Body() dto: CreateUserDto,
    @Req() req: RequestWithUser,
  ): Promise<SafeUserResponse> {
    return this.userService.createUser(dto, this.resolveActorId(req))
  }

  @Patch(':userId')
  async updateUser(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateUserDto,
    @Req() req: RequestWithUser,
  ): Promise<SafeUserResponse> {
    return this.userService.updateUser(userId, dto, this.resolveActorId(req))
  }

  @Put(':userId/avatar')
  async setUserAvatarUrl(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateUserAvatarDto,
    @Req() req: RequestWithUser,
  ): Promise<SafeUserResponse> {
    return this.userService.updateAvatarByUrl(
      userId,
      dto,
      this.resolveActorId(req),
    )
  }

  @Post(':userId/avatar/upload')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: 2 * 1024 * 1024 },
    }),
  )
  async uploadUserAvatar(
    @Param('userId', ParseUUIDPipe) userId: string,
    @UploadedFile() file: UploadedAvatarFile,
    @Req() req: RequestWithUser,
  ): Promise<SafeUserResponse> {
    return this.userService.uploadAvatarFile(
      userId,
      file,
      this.resolveActorId(req),
    )
  }

  @Delete(':userId/avatar')
  async removeUserAvatar(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Req() req: RequestWithUser,
  ): Promise<SafeUserResponse> {
    return this.userService.removeAvatar(userId, this.resolveActorId(req))
  }

  @Patch(':userId/password')
  async changePassword(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: ChangeUserPasswordDto,
    @Req() req: RequestWithUser,
  ): Promise<{ success: true }> {
    return this.userService.changePassword(
      userId,
      dto,
      this.resolveActorId(req),
    )
  }

  @Put(':userId/memberships')
  async assignOrganizationRole(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: AssignOrganizationRoleDto,
    @Req() req: RequestWithUser,
  ): Promise<SafeUserResponse> {
    return this.userService.assignOrganizationRole(
      userId,
      dto,
      this.resolveActorId(req),
    )
  }

  @Delete(':userId/memberships/:organizationId')
  async removeOrganizationMembership(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Param('organizationId', ParseUUIDPipe) organizationId: string,
    @Req() req: RequestWithUser,
  ): Promise<SafeUserResponse> {
    return this.userService.removeOrganizationMembership(
      userId,
      organizationId,
      this.resolveActorId(req),
    )
  }

  @Delete(':userId')
  async deleteUser(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Req() req: RequestWithUser,
  ): Promise<{ deleted: true; id: string }> {
    return this.userService.deleteUser(userId, this.resolveActorId(req))
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
