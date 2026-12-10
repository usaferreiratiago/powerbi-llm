import { Module } from '@nestjs/common';
import { ReportViewerController } from './reportviewer.controller';
import { ReportViewerService } from './reportviewer.service';

@Module({
  controllers: [ReportViewerController],
  providers: [ReportViewerService],
  exports: [ReportViewerService],
})
export class ReportViewerModule {}
