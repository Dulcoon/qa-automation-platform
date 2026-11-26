import { Module } from '@nestjs/common';
import { DbModule } from './common/db.module';
import { QueueModule } from './common/queue.module';
import { ArtifactsModule } from './modules/artifacts/artifacts.module';
import { HealthModule } from './modules/health/health.module';
import { AuthModule } from './modules/auth/auth.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { AiConfigModule } from './modules/ai-config/ai-config.module';
import { InternalWorkersModule } from './modules/internal-workers/internal-workers.module';
import { EventsModule } from './modules/events/events.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { DiscoveryModule } from './modules/discovery/discovery.module';
import { TestCasesModule } from './modules/test-cases/test-cases.module';
import { TestSuitesModule } from './modules/test-suites/test-suites.module';
import { ExecutionsModule } from './modules/executions/executions.module';
import { FailureAnalysisModule } from './modules/failure-analysis/failure-analysis.module';
import { ReportsModule } from './modules/reports/reports.module';

@Module({
  imports: [
    DbModule,
    QueueModule,
    ArtifactsModule,
    HealthModule,
    AuthModule,
    ProjectsModule,
    AiConfigModule,
    InternalWorkersModule,
    EventsModule,
    DashboardModule,
    DiscoveryModule,
    TestCasesModule,
    TestSuitesModule,
    ExecutionsModule,
    FailureAnalysisModule,
    ReportsModule,
  ],
})
export class AppModule {}
