import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Logger,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Public } from '../../common/decorator/public.decorator';
import { IResponse } from '../../common/types';
import { ReportInstallDto } from './dto/report-install.dto';
import { ZomaAttributionService } from './zoma-attribution.service';

/**
 * Public Gateway controller receiving mobile install referrer reports on first launch.
 */
@ApiTags('Attribution')
@Controller(['attribution', 'user/attribution'])
export class AttributionGatewayController {
  private readonly logger = new Logger(AttributionGatewayController.name);

  constructor(
    private readonly zomaAttributionService: ZomaAttributionService,
  ) {}

  @Public()
  @Post('install')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Report mobile app install referrer for ZomaGebeya attribution',
    description:
      'Public endpoint called once on first mobile app launch. Responds immediately and forwards attribution asynchronously.',
  })
  @ApiResponse({ status: 200, description: 'Install report received' })
  @ApiResponse({ status: 400, description: 'Invalid referrer payload' })
  reportInstall(@Body() dto: ReportInstallDto): IResponse<null> {
    void this.zomaAttributionService
      .reportInstall(dto.referrer_url, dto.install_begin_timestamp)
      .catch((error: unknown) => {
        this.logger.error('Background attribution error', error);
      });

    return IResponse.success('Install report received');
  }
}
