import { Module } from '@nestjs/common';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { EventsModule } from 'src/events/events.module';
import { TimeBlockTemplatesModule } from 'src/time-block-templates/time-block-templates.module';

@Module({
  imports: [EventsModule, TimeBlockTemplatesModule],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
