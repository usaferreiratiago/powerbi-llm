import { Module } from '@nestjs/common';
import { SemanticModelsController } from './semantic-models.controller';
import { SemanticModelsService } from './semantic-models.service';

@Module({ controllers: [SemanticModelsController], providers: [SemanticModelsService] })
export class SemanticModelsModule {}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
