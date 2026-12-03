import { Module } from '@nestjs/common';
import { AppModule } from '../src/app.module';
import { ValidationTestController } from './validation.controller';

@Module({
  imports: [AppModule],
  controllers: [ValidationTestController],
})
export class TestAppModule {}
