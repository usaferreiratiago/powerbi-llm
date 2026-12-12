import { Module } from '@nestjs/common';
import { ReportViewerController } from './reportviewer.controller';
import { ReportViewerService } from './reportviewer.service';

@Module({
  controllers: [ReportViewerController],
  providers: [ReportViewerService],
  exports: [ReportViewerService],
})
export class ReportViewerModule {}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
