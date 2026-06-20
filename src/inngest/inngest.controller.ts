import { Controller, All, Req, Res, Logger } from '@nestjs/common';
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

  @Public()
  @All()
  async handleInngest(@Req() req: Request, @Res() res: Response): Promise<void> {
    this.logger.debug(`Inngest ${req.method} request received`);

    // Inngest's serve() returns an Express handler
    await inngestHandler(req, res);
  }
}
