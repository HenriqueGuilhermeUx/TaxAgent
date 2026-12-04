import { BadRequestException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';

export type AudioUploadedFile = {
  buffer?: Buffer;
  originalname?: string;
  size?: number;
  mimetype?: string;
};

export interface TranscriptionResult {
  text: string;
  provider: 'openai' | 'mock';
  model: string;
  audio_sha256: string;
  audio_bytes: number;
  audio_persisted: false;
}

export const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const MAX_TRANSCRIPT_CHARS = 4000;
const DEFAULT_OPENAI_ENDPOINT = 'https://api.openai.com/v1/audio/transcriptions';
const TRANSCRIPTION_PROMPT = 'Pedido de emissão de nota fiscal de serviço no Brasil. Pode conter CNPJ, CPF, valores em reais, nome do cliente, descrição do serviço, mês de competência e retenção de ISS.';

/** WhatsApp voice notes are audio/ogg (opus); browsers record audio/webm; iOS records audio/mp4 (m4a). */
const ALLOWED_AUDIO_TYPES = new Set([
  'audio/ogg', 'audio/opus', 'application/ogg', 'audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/m4a', 'audio/x-m4a',
  'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/webm', 'video/webm', 'audio/flac', 'audio/x-flac',
]);

/**
 * Speech-to-text for the conversational invoice flow.
 *
 * - Disabled by default (TAXAGENT_TRANSCRIPTION_PROVIDER unset).
 * - `openai`: OpenAI-compatible /audio/transcriptions endpoint. Only api.openai.com is accepted unless
 *   TAXAGENT_TRANSCRIPTION_ALLOW_CUSTOM_ENDPOINT=true (same policy as the OCR provider).
 * - `mock`: for local development and tests; accepts a text/plain "audio" file and returns its content.
 *
 * Raw audio is never persisted: only its SHA-256 and size are returned for the audit trail.
 * The transcript is NEVER trusted as a fiscal decision; it only feeds the deterministic parser and a
 * mandatory human confirmation step.
 */
@Injectable()
export class SpeechTranscriptionService {
  provider(): 'disabled' | 'openai' | 'mock' {
    const value = String(process.env.TAXAGENT_TRANSCRIPTION_PROVIDER ?? '').trim().toLowerCase();
    if (value === 'openai') return 'openai';
    if (value === 'mock') return 'mock';
    return 'disabled';
  }

  status() {
    const provider = this.provider();
    return {
      provider,
      enabled: provider !== 'disabled',
      model: provider === 'openai' ? this.model() : provider === 'mock' ? 'mock' : null,
      max_audio_bytes: MAX_AUDIO_BYTES,
      audio_persisted: false,
    };
  }

  async transcribe(file: AudioUploadedFile | undefined): Promise<TranscriptionResult> {
    const provider = this.provider();
    if (provider === 'disabled') {
      throw new ServiceUnavailableException('Audio transcription is disabled. Set TAXAGENT_TRANSCRIPTION_PROVIDER=openai (or mock for development).');
    }
    if (!file?.buffer?.length) throw new BadRequestException('Select an audio file');
    if (file.buffer.length > MAX_AUDIO_BYTES) throw new BadRequestException('Audio file is larger than 10 MB');
    const mimetype = this.baseMimeType(file.mimetype);
    const audioSha256 = createHash('sha256').update(file.buffer).digest('hex');

    if (provider === 'mock') {
      if (mimetype !== 'text/plain' && !ALLOWED_AUDIO_TYPES.has(mimetype)) throw new BadRequestException(`Unsupported audio type: ${mimetype || 'unknown'}`);
      const text = mimetype === 'text/plain' ? file.buffer.toString('utf8') : String(process.env.TAXAGENT_TRANSCRIPTION_MOCK_TEXT ?? '');
      return this.result(text, 'mock', 'mock', audioSha256, file.buffer.length);
    }

    if (!ALLOWED_AUDIO_TYPES.has(mimetype)) throw new BadRequestException(`Unsupported audio type: ${mimetype || 'unknown'}`);
    const { endpoint, apiKey } = this.config();
    const model = this.model();
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(file.buffer)], { type: mimetype }), this.safeFilename(file.originalname, mimetype));
    form.append('model', model);
    form.append('language', 'pt');
    form.append('response_format', 'json');
    form.append('prompt', TRANSCRIPTION_PROMPT);

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs()),
      });
    } catch (error) {
      throw new ServiceUnavailableException(`Transcription provider unreachable: ${(error as Error)?.name ?? 'error'}`);
    }
    if (!response.ok) {
      // Never echo the provider body: it may contain request metadata.
      throw new ServiceUnavailableException(`Transcription provider returned HTTP ${response.status}`);
    }
    const payload = (await response.json().catch(() => undefined)) as { text?: unknown } | undefined;
    if (typeof payload?.text !== 'string') throw new ServiceUnavailableException('Transcription provider returned an unexpected payload');
    return this.result(payload.text, 'openai', model, audioSha256, file.buffer.length);
  }

  private result(text: string, provider: 'openai' | 'mock', model: string, audioSha256: string, bytes: number): TranscriptionResult {
    const clean = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TRANSCRIPT_CHARS);
    if (!clean) throw new BadRequestException('No speech was recognized in the audio');
    return { text: clean, provider, model, audio_sha256: audioSha256, audio_bytes: bytes, audio_persisted: false };
  }

  private config(): { endpoint: string; apiKey: string } {
    const apiKey = process.env.TAXAGENT_TRANSCRIPTION_API_KEY ?? process.env.OPENAI_API_KEY;
    if (!apiKey) throw new ServiceUnavailableException('TAXAGENT_TRANSCRIPTION_API_KEY (or OPENAI_API_KEY) is required for audio transcription');
    const url = new URL(process.env.TAXAGENT_TRANSCRIPTION_ENDPOINT ?? DEFAULT_OPENAI_ENDPOINT);
    if (url.protocol !== 'https:') throw new ServiceUnavailableException('Transcription endpoint must use HTTPS');
    if (url.hostname !== 'api.openai.com' && process.env.TAXAGENT_TRANSCRIPTION_ALLOW_CUSTOM_ENDPOINT !== 'true') {
      throw new ServiceUnavailableException('Transcription endpoint host is not approved (set TAXAGENT_TRANSCRIPTION_ALLOW_CUSTOM_ENDPOINT=true to allow it)');
    }
    return { endpoint: url.toString(), apiKey };
  }

  private model(): string {
    return String(process.env.TAXAGENT_TRANSCRIPTION_MODEL ?? 'whisper-1').trim() || 'whisper-1';
  }

  private timeoutMs(): number {
    return Math.min(120_000, Math.max(5_000, Number(process.env.TAXAGENT_TRANSCRIPTION_HTTP_TIMEOUT_MS ?? 60_000)));
  }

  private baseMimeType(value?: string): string {
    return String(value ?? '').split(';')[0].trim().toLowerCase();
  }

  private safeFilename(original: string | undefined, mimetype: string): string {
    const extension: Record<string, string> = {
      'audio/ogg': 'ogg', 'audio/opus': 'ogg', 'application/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
      'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'm4a', 'audio/wav': 'wav',
      'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/webm': 'webm', 'video/webm': 'webm', 'audio/flac': 'flac', 'audio/x-flac': 'flac',
    };
    const fromName = String(original ?? '').toLowerCase().match(/\.([a-z0-9]{2,5})$/)?.[1];
    return `audio.${fromName ?? extension[mimetype] ?? 'ogg'}`;
  }
}
