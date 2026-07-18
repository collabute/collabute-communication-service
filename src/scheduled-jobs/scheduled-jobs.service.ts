import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { runSlackMessageBufferTick } from '../inngest/functions/message-buffer.functions';
import {
  runOwnerNudgeScanTick,
  runNoResponseFollowUpScanTick,
  runSuggestionCleanupTick,
} from '../inngest/functions/suggestion.functions';
import {
  runTeamsMessageBufferTick,
  runTeamsOwnerNudgeScanTick,
  runTeamsNoResponseFollowUpScanTick,
  runTeamsSuggestionCleanupTick,
} from '../inngest/functions/teams.functions';
import { CronLockService } from './cron-lock.service';
import type { TickLogger } from './tick-logger';

/**
 * In-process schedulers for the hourly-or-faster ticks that used to run as
 * Inngest cron functions. Event-driven work stays on Inngest; these run here
 * because their tick volume alone dominated the Inngest plan quota.
 * Schedules are unchanged from the Inngest definitions (the buffer
 * processors and scans stay offset from each other to spread AI load).
 */
@Injectable()
export class ScheduledJobsService {
  private readonly logger = new Logger(ScheduledJobsService.name);

  private readonly tickLogger: TickLogger = {
    info: (message, meta) => this.logger.log(this.format(message, meta)),
    warn: (message, meta) => this.logger.warn(this.format(message, meta)),
    error: (message, meta) => this.logger.error(this.format(message, meta)),
  };

  constructor(private readonly lock: CronLockService) {}

  private format(message: string, meta?: unknown): string {
    return meta === undefined ? message : `${message} ${JSON.stringify(meta)}`;
  }

  @Cron('*/15 * * * *')
  async slackMessageBuffer(): Promise<void> {
    await this.lock.withLock('slack-message-buffer-processor', 870, () =>
      runSlackMessageBufferTick(this.tickLogger),
    );
  }

  @Cron('7,22,37,52 * * * *')
  async teamsMessageBuffer(): Promise<void> {
    await this.lock.withLock('teams-message-buffer-processor', 870, () =>
      runTeamsMessageBufferTick(this.tickLogger),
    );
  }

  @Cron('0 * * * *')
  async slackOwnerNudgeScan(): Promise<void> {
    await this.lock.withLock('slack-owner-nudge-scan', 3540, () =>
      runOwnerNudgeScanTick(this.tickLogger),
    );
  }

  @Cron('15 * * * *')
  async slackNoResponseFollowUpScan(): Promise<void> {
    await this.lock.withLock('slack-no-response-followup-scan', 3540, () =>
      runNoResponseFollowUpScanTick(this.tickLogger),
    );
  }

  @Cron('30 * * * *')
  async teamsOwnerNudgeScan(): Promise<void> {
    await this.lock.withLock('teams-owner-nudge-scan', 3540, () =>
      runTeamsOwnerNudgeScanTick(this.tickLogger),
    );
  }

  @Cron('45 * * * *')
  async teamsNoResponseFollowUpScan(): Promise<void> {
    await this.lock.withLock('teams-no-response-followup-scan', 3540, () =>
      runTeamsNoResponseFollowUpScanTick(this.tickLogger),
    );
  }

  @Cron('0 * * * *')
  async suggestionCleanup(): Promise<void> {
    await this.lock.withLock('suggestion-cleanup', 3540, () =>
      runSuggestionCleanupTick(this.tickLogger),
    );
  }

  @Cron('20 * * * *')
  async teamsSuggestionCleanup(): Promise<void> {
    await this.lock.withLock('teams-suggestion-cleanup', 3540, () =>
      runTeamsSuggestionCleanupTick(this.tickLogger),
    );
  }
}
