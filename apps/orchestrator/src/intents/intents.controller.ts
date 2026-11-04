import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';

import { ClientBusyError, DuplicateIntentError, type IntentRow } from '../db/intents.repository';
import { IntentsService, IntentValidationError, type SubmitIntentBody } from './intents.service';

@Controller('intents')
export class IntentsController {
  constructor(@Inject(IntentsService) private readonly intents: IntentsService) {}

  @Post()
  @HttpCode(202)
  async submit(@Body() body: SubmitIntentBody) {
    try {
      return present(await this.intents.submit(body));
    } catch (e) {
      if (e instanceof IntentValidationError) throw new BadRequestException(e.message);
      if (e instanceof ClientBusyError || e instanceof DuplicateIntentError) {
        throw new ConflictException(e.message);
      }
      throw e;
    }
  }

  @Get()
  async list(@Query('limit') limit?: string, @Query('client') client?: string) {
    if (client !== undefined && !/^G[A-Z2-7]{55}$/.test(client)) {
      throw new BadRequestException('client must be a Stellar G... address');
    }
    return (await this.intents.list(Number(limit ?? 20) || 20, client)).map(present);
  }

  @Get(':hash')
  async get(@Param('hash') hash: string) {
    if (!/^[0-9a-fA-F]{64}$/.test(hash)) throw new BadRequestException('hash must be 32 bytes of hex');
    const row = await this.intents.get(hash);
    if (!row) throw new NotFoundException();
    return present(row);
  }
}

function present(row: IntentRow) {
  return {
    intent_hash: row.intent_hash,
    status: row.status,
    client: row.client,
    amount: row.amount,
    fee: row.fee,
    expiry: Number(row.expiry),
    dest_wallet: row.dest_wallet,
    reserve_tx: row.reserve_tx,
    solana_sig: row.solana_sig,
    settle_tx: row.settle_tx,
    release_tx: row.release_tx,
    error: row.error,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
