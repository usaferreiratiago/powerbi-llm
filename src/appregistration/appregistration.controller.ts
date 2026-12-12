import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthUser,
  CurrentUser,
} from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { AppRegistrationService } from './appregistration.service';
import {
  TestCloudAppRegistrationDto,
  UpsertCloudAppRegistrationDto,
} from './dto/appregistration.dto';

@ApiTags('Multi-Tenant Cloud App Registrations')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('organizations/:orgId/app-registrations')
export class AppRegistrationController {
  constructor(private readonly appRegService: AppRegistrationService) {}

  @Get()
  @ApiOperation({
    summary:
      'List Azure, AWS, and GCP app registrations for an organization.',
  })
  @ApiQuery({
    name: 'provider',
    required: false,
    enum: ['AZURE', 'AWS', 'GCP'],
  })
  list(
    @Param('orgId') orgId: string,
    @CurrentUser() user: AuthUser,
    @Query('provider') provider?: string,
  ) {
    return this.appRegService.listRegistrations(orgId, user.sub, provider);
  }

  @Get(':registrationId')
  @ApiOperation({
    summary: 'Get a single cloud app registration for an organization.',
  })
  getOne(
    @Param('orgId') orgId: string,
    @Param('registrationId') registrationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.appRegService.getRegistration(orgId, registrationId, user.sub);
  }

  @Put()
  @ApiOperation({
    summary:
      'Create or update an Azure, AWS, or GCP app registration for an organization.',
  })
  upsert(
    @Param('orgId') orgId: string,
    @Body() dto: UpsertCloudAppRegistrationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.appRegService.upsertRegistration(orgId, dto, user.sub);
  }

  @Post(':registrationId/test')
  @ApiOperation({
    summary:
      'Validate configuration fields and optional OIDC discovery for a cloud app registration.',
  })
  test(
    @Param('orgId') orgId: string,
    @Param('registrationId') registrationId: string,
    @Body() dto: TestCloudAppRegistrationDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.appRegService.testRegistration(
      orgId,
      registrationId,
      dto,
      user.sub,
    );
  }

  @Delete(':registrationId')
  @ApiOperation({
    summary: 'Delete a cloud app registration from an organization.',
  })
  delete(
    @Param('orgId') orgId: string,
    @Param('registrationId') registrationId: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.appRegService.deleteRegistration(
      orgId,
      registrationId,
      user.sub,
    );
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */