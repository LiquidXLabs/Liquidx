import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';

import {
  AlreadyDrippedError,
  FaucetDisabledError,
  FaucetInputError,
  FaucetLimitError,
  FaucetService,
} from './faucet.service';

@Controller('faucet')
export class FaucetController {
  constructor(@Inject(FaucetService) private readonly faucet: FaucetService) {}

  @Get()
  status() {
    return this.faucet.status();
  }

  @Post()
  async drip(@Body() body: { address?: string }) {
    try {
      return await this.faucet.drip(body?.address ?? '');
    } catch (e) {
      if (e instanceof FaucetInputError) throw new BadRequestException(e.message);
      if (e instanceof AlreadyDrippedError) throw new ConflictException(e.message);
      if (e instanceof FaucetLimitError) throw new HttpException(e.message, HttpStatus.TOO_MANY_REQUESTS);
      if (e instanceof FaucetDisabledError) throw new ServiceUnavailableException(e.message);
      throw e;
    }
  }
}
