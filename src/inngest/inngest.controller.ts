import { Controller, All, Req, Res, Logger } from '@nestjs/common';
import { serve } from 'inngest/express';
import type { Request, Response } from 'express';
import { Public } from '../common';
import { inngest } from './inngest.client';
import { slackEventFunctions, suggestionFunctions, teamsFunctions } from './functions';

// Create the Inngest serve handler
const inngestHandler = serve({
  client: inngest,
  functions: [...slackEventFunctions, ...suggestionFunctions, ...teamsFunctions],
});

@Controller('inngest')
export class InngestController {
  private readonly logger = new Logger(InngestController.name);

  // Only the methods Inngest's serve API actually handles (GET/POST/PUT) may
  // reach the handler; other verbs get a 405 (CVE-2026-42047 defense-in-depth
  // — see https://www.inngest.com/blog/cve-2026-42047). NOTE: this must be
  // @All() + an in-handler check — stacking @Get()/@Post()/@Put() overwrites
  // a single METHOD_METADATA value and registers only GET.
  @Public()
  @All()
  async handleInngest(@Req() req: Request, @Res() res: Response): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'PUT') {
      res.status(405).set('Allow', 'GET, POST, PUT').send('Method Not Allowed');
      return;
    }
    this.logger.debug(`Inngest ${req.method} request received`);

    // Inngest's serve() returns an Express handler
    await inngestHandler(req, res);
  }
}
