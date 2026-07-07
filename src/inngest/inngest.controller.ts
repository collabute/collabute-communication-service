import { Controller, Get, Post, Put, Req, Res, Logger } from '@nestjs/common';
import { serve } from 'inngest/express';
import type { Request, Response } from 'express';
import { Public } from '../common';
import { inngest } from './inngest.client';
import {
  slackEventFunctions,
  messageBufferFunctions,
  suggestionFunctions,
  teamsFunctions,
} from './functions';

// Create the Inngest serve handler
const inngestHandler = serve({
  client: inngest,
  functions: [
    ...slackEventFunctions,
    ...messageBufferFunctions,
    ...suggestionFunctions,
    ...teamsFunctions,
  ],
});

@Controller('inngest')
export class InngestController {
  private readonly logger = new Logger(InngestController.name);

  // Only the methods Inngest's serve API actually handles (GET/POST/PUT) are
  // routed here; other verbs must not reach the handler (CVE-2026-42047
  // defense-in-depth — see https://www.inngest.com/blog/cve-2026-42047).
  @Public()
  @Get()
  @Post()
  @Put()
  async handleInngest(@Req() req: Request, @Res() res: Response): Promise<void> {
    this.logger.debug(`Inngest ${req.method} request received`);

    // Inngest's serve() returns an Express handler
    await inngestHandler(req, res);
  }
}
