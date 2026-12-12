import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common'
import { OrgAccessGuard } from '../common/guards/org-access.guard'
import {
  ChatService,
  ChatSessionDetail,
  ChatSessionSummary,
  TmdlChatResponse,
} from './chat.service'
import {
  AskTmdlChatDto,
  CreateChatSessionDto,
  UpdateChatSessionDto,
} from './dto/chat.dto'

type RequestWithUser = {
  user?: {
    id?: string
    sub?: string
    userId?: string
  }
}

@UseGuards(OrgAccessGuard)
@Controller('organizations/:orgId/chat')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  private extractActorId(req: RequestWithUser): string {
    return req.user?.id ?? req.user?.sub ?? req.user?.userId ?? 'system'
  }

  @Post('ask')
  async ask(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: AskTmdlChatDto,
    @Req() req: RequestWithUser,
  ): Promise<TmdlChatResponse> {
    return this.chatService.ask(orgId, this.extractActorId(req), dto)
  }

  @Get('sessions')
  async listSessions(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Query('mine') mine?: string,
    @Query('semanticModelId') semanticModelId?: string,
    @Query('limit') limit?: string,
    @Req() req?: RequestWithUser,
  ): Promise<{ items: ChatSessionSummary[] }> {
    const actorId = req ? this.extractActorId(req) : undefined
    const parsedLimit = limit ? Number(limit) : undefined

    const items = await this.chatService.listSessions(orgId, {
      userId:
        mine === 'true' && actorId && actorId !== 'system'
          ? actorId
          : undefined,
      semanticModelId,
      limit: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
    })

    return { items }
  }

  @Post('sessions')
  async createSession(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: CreateChatSessionDto,
    @Req() req: RequestWithUser,
  ): Promise<ChatSessionSummary> {
    return this.chatService.createSession(
      orgId,
      this.extractActorId(req),
      dto,
    )
  }

  @Get('sessions/:sessionId')
  async getSession(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
  ): Promise<ChatSessionDetail> {
    return this.chatService.getSession(orgId, sessionId)
  }

  @Patch('sessions/:sessionId')
  async updateSession(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() dto: UpdateChatSessionDto,
    @Req() req: RequestWithUser,
  ): Promise<ChatSessionSummary> {
    return this.chatService.updateSession(
      orgId,
      sessionId,
      this.extractActorId(req),
      dto,
    )
  }

  @Delete('sessions/:sessionId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteSession(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Req() req: RequestWithUser,
  ): Promise<void> {
    await this.chatService.deleteSession(
      orgId,
      sessionId,
      this.extractActorId(req),
    )
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */