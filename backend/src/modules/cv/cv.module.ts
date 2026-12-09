import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CvController } from './cv.controller';
import { CvService } from './cv.service';
import { RenderConcurrencyLimiter } from './pdf/render-concurrency-limiter';

@Module({
  imports: [AuthModule],
  controllers: [CvController],
  providers: [
    CvService,
    {
      provide: RenderConcurrencyLimiter,
      useFactory: () => new RenderConcurrencyLimiter(),
    },
  ],
})
export class CvModule {}
