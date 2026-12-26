import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AiModule } from '../ai/ai.module';
import { CvController } from './cv.controller';
import { CvAiService } from './cv-ai.service';
import { CvService } from './cv.service';
import { RenderConcurrencyLimiter } from './pdf/render-concurrency-limiter';

@Module({
  imports: [AuthModule, AiModule],
  controllers: [CvController],
  providers: [
    CvService,
    CvAiService,
    {
      provide: RenderConcurrencyLimiter,
      useFactory: () => new RenderConcurrencyLimiter(),
    },
  ],
  exports: [CvService],
})
export class CvModule {}
