import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { GoldenQuestionsController } from './goldenquestions.controller';
import { GoldenQuestionsService } from './goldenquestions.service';

@Module({
  imports: [PrismaModule],
  controllers: [GoldenQuestionsController],
  providers: [GoldenQuestionsService],
  exports: [GoldenQuestionsService],
})
export class GoldenQuestionsModule {}
