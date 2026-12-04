import { Body, Controller, ForbiddenException, Get, Header, Headers, Post, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiKeyGuard } from '../../auth/api-key.guard';
import { TaxAgentAuthContext } from '../../auth/auth.types';
import { CurrentTaxAgentAuth } from '../../auth/current-auth.decorator';
import { RequireScope } from '../../auth/require-scope.decorator';
import { ConfirmConversationalInvoiceDto, CreateConversationalAudioDraftDto, CreateConversationalDraftDto } from './conversational-invoice.dto';
import { conversationalInvoiceHtml } from './conversational-invoice.page';
import { ConversationalInvoiceService } from './conversational-invoice.service';
import { AudioUploadedFile, MAX_AUDIO_BYTES } from './speech-transcription.service';

@ApiTags('fiscal-conversational')
@ApiBearerAuth()
@UseGuards(ApiKeyGuard)
@Controller('fiscal/conversational')
export class ConversationalInvoiceController {
  constructor(private readonly conversational: ConversationalInvoiceService) {}

  @Get('capabilities')
  @RequireScope('invoices:read')
  @ApiOperation({ summary: 'Report whether text and audio invoice requests are available for this deployment' })
  capabilities() {
    return {
      text: { enabled: true, language: 'pt-BR' },
      audio: this.conversational.transcriptionStatus(),
      requires_human_confirmation: true,
      supported_intents: ['issue_invoice'],
    };
  }

  @Post('draft')
  @RequireScope('invoices:write')
  @ApiOperation({ summary: 'Understand a pt-BR text request ("emite uma nota de 2.500 reais para ...") and return a draft to confirm. No fiscal effect.' })
  draft(@Body() dto: CreateConversationalDraftDto, @CurrentTaxAgentAuth() auth?: TaxAgentAuthContext) {
    this.assertAccess(dto.company_id, dto.environment, auth);
    return this.conversational.draftFromText(dto.company_id, dto.environment, dto.message, dto.answers);
  }

  @Post('draft/audio')
  @RequireScope('invoices:write')
  @UseInterceptors(FileInterceptor('audio', { limits: { fileSize: MAX_AUDIO_BYTES, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['audio', 'company_id', 'environment'],
      properties: {
        audio: { type: 'string', format: 'binary', description: 'Voice note (ogg/opus from WhatsApp, m4a, mp3, webm, wav). Max 10 MB. Not persisted.' },
        company_id: { type: 'string' },
        environment: { type: 'string', enum: ['test', 'production'] },
      },
    },
  })
  @ApiOperation({ summary: 'Transcribe a voice note and return the same draft as /draft, plus the transcript. No fiscal effect.' })
  draftAudio(
    @UploadedFile() audio: AudioUploadedFile | undefined,
    @Body() dto: CreateConversationalAudioDraftDto,
    @CurrentTaxAgentAuth() auth?: TaxAgentAuthContext,
  ) {
    this.assertAccess(dto.company_id, dto.environment, auth);
    return this.conversational.draftFromAudio(dto.company_id, dto.environment, audio);
  }

  @Post('confirm')
  @RequireScope('invoices:write')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: 'After explicit human confirmation, start the Fiscal Autopilot with the exact drafted request' })
  confirm(
    @Body() dto: ConfirmConversationalInvoiceDto,
    @Headers('idempotency-key') idempotencyKey: string,
    @CurrentTaxAgentAuth() auth?: TaxAgentAuthContext,
  ) {
    this.assertAccess(dto.autopilot_request?.company_id, dto.autopilot_request?.environment, auth);
    return this.conversational.confirm(dto, idempotencyKey);
  }

  private assertAccess(companyId: string, environment: 'test' | 'production', auth?: TaxAgentAuthContext): void {
    if (!auth) throw new ForbiddenException('API key authentication is required');
    if (auth.companyId !== companyId) throw new ForbiddenException('API key cannot operate another company');
    if (auth.environment !== environment) throw new ForbiddenException('API key environment does not match request environment');
  }
}

/** Public HTML shell (no data). Every API call from it still requires the API key typed into the tab. */
@ApiTags('fiscal-conversational')
@Controller('fiscal/conversational')
export class ConversationalInvoicePageController {
  @Get('app')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('Permissions-Policy', 'microphone=(self)')
  @Header('Content-Security-Policy', "default-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self' blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
  @ApiOperation({ summary: 'Browser page to request invoices by text or voice (HTTPS required for the microphone)' })
  page() {
    return conversationalInvoiceHtml();
  }
}
