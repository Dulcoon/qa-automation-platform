import { Module } from '@nestjs/common';
import { Controller, Get } from '@nestjs/common';
import { okResponse } from '../../common/http';

@Controller('api/v1/health')
export class HealthController {
  @Get()
  getHealth() {
    return okResponse({
      status: 'ok',
      service: 'qa-platform-api',
      timestamp: new Date().toISOString(),
    });
  }
}

@Module({
  controllers: [HealthController],
})
export class HealthModule {}

