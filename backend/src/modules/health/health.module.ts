import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { DependencyCheck } from './checks/dependency-check';
import { HEALTH_CHECKS } from './checks/health-checks.token';
import { ReadinessService } from './checks/readiness.service';
import { HealthController } from './health.controller';

@Module({
  controllers: [HealthController],
  providers: [
    ReadinessService,
    {
      provide: HEALTH_CHECKS,
      inject: [PrismaService, RedisService],
      useFactory: (prisma: PrismaService, redis: RedisService): DependencyCheck[] => [
        {
          name: 'database',
          check: () => prisma.checkConnection(),
        },
        {
          name: 'redis',
          check: () => redis.checkConnection(),
        },
      ],
    },
  ],
})
export class HealthModule {}
