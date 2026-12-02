import {
  Body,
  Controller,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common'
import { ChatService, TmdlChatResponse } from './chat.service'
import { AskTmdlChatDto } from './dto/chat.dto'

type RequestWithUser = {
  user?: {
    id?: string
    sub?: string
    userId?: string
  }
}

@Controller('organizations/:orgId/chat')
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Post('ask')
  async ask(
    @Param('orgId', ParseUUIDPipe) orgId: string,
    @Body() dto: AskTmdlChatDto,
    @Req() req: RequestWithUser,
  ): Promise<TmdlChatResponse> {
    const actorId =
      req.user?.id ?? req.user?.sub ?? req.user?.userId ?? 'system'
    return this.chatService.ask(orgId, actorId, dto)
  }
}