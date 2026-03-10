import { Controller, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../../common';
import { SlackWebhookRouterService } from './slack-webhook-router.service';

@Controller('slack')
@Public()
export class SlackWebhookController {
  constructor(private readonly router: SlackWebhookRouterService) {}

  @Post('webhook')
  async handleCanonicalWebhook(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.router.handle(request, response);
  }

  @Post('events')
  async handleEvents(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.router.handle(request, response);
  }

  @Post('interactive')
  async handleInteractive(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.router.handle(request, response);
  }

  @Post('commands')
  async handleCommands(
    @Req() request: Request,
    @Res() response: Response,
  ): Promise<void> {
    await this.router.handle(request, response);
  }
}
