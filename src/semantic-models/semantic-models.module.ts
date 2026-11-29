import { Module } from '@nestjs/common';
import { SemanticModelsController } from './semantic-models.controller';
import { SemanticModelsService } from './semantic-models.service';

@Module({ controllers: [SemanticModelsController], providers: [SemanticModelsService] })
export class SemanticModelsModule {}
