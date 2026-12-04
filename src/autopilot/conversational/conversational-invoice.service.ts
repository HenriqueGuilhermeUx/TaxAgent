import { BadRequestException, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { CustomersService } from '../../customers/customers.service';
import { CreateFiscalAutopilotDto } from '../dto/fiscal-autopilot.dto';
import { FiscalAutopilotService } from '../fiscal-autopilot.service';
import { ConfirmConversationalInvoiceDto, ConversationalDraftAnswersDto } from './conversational-invoice.dto';
import {
  formatBrl, formatDateBr, formatTaxId, isValidCnpj, isValidCpf, parseInvoiceMessage, ParsedInvoiceMessage, stableStringify,
} from './invoice-message-parser';
import { AudioUploadedFile, SpeechTranscriptionService, TranscriptionResult } from './speech-transcription.service';

type Environment = 'test' | 'production';
type PublicCustomer = { id: string; tax_id: string; name: string; city_code: string };

export interface ConversationalQuestion {
  field: string;
  prompt: string;
  options?: Array<{ value: string; label: string }>;
}

export type ConversationalDraftStatus = 'ready_to_confirm' | 'needs_input' | 'not_an_invoice_request';

export interface ConversationalDraft {
  status: ConversationalDraftStatus;
  channel: 'text' | 'audio';
  transcript?: string;
  transcription?: Omit<TranscriptionResult, 'text'>;
  understood: ParsedInvoiceMessage;
  customer_match?: { kind: 'saved' | 'new'; customer_id?: string };
  questions: ConversationalQuestion[];
  warnings: string[];
  summary?: string;
  autopilot_request?: CreateFiscalAutopilotDto;
  confirmation_hash?: string;
  next_action: { kind: string; message: string };
  fiscal_effects: false;
}

const CONFIRMATION_DOMAIN = 'taxagent.conversational-invoice.v1';

const WARNING_TEXT: Record<string, string> = {
  multiple_amounts_found: 'Encontrei mais de um valor na mensagem; informe o valor correto.',
  multiple_tax_ids_found: 'Encontrei mais de um CNPJ/CPF; informe qual é o do tomador.',
  invalid_tax_id_check_digits: 'O CNPJ/CPF informado tem dígitos verificadores inválidos.',
  competence_in_future: 'A competência informada está no futuro e foi ignorada.',
  invalid_competence_date: 'A data de competência informada não é válida.',
  competence_day_inferred_from_month: 'Usei o último dia do mês citado como competência (ou hoje, se for o mês atual). Confira no resumo.',
  cancellation_not_supported_by_conversational_flow: 'Cancelamento por mensagem ainda não é suportado; use o fluxo de cancelamento por evento.',
  no_invoice_intent_detected: 'Não identifiquei um pedido de emissão de nota nesta mensagem.',
};

/**
 * "Emitir nota por mensagem ou áudio".
 *
 * draft  → understands the message (deterministic parser), resolves the saved customer, asks only what is
 *          missing and returns a human summary + the exact Fiscal Autopilot request + confirmation_hash.
 * confirm → only after explicit human confirmation, hands the unchanged request to the Fiscal Autopilot,
 *          which keeps every existing gate (classification, Tax Decision, readiness, A1, permits).
 *
 * Nothing here creates fiscal artifacts by itself.
 */
@Injectable()
export class ConversationalInvoiceService {
  constructor(
    private readonly customers: CustomersService,
    private readonly autopilot: FiscalAutopilotService,
    private readonly transcription: SpeechTranscriptionService,
  ) {}

  transcriptionStatus() {
    return this.transcription.status();
  }

  async draftFromText(companyId: string, environment: Environment, message: string, answers?: ConversationalDraftAnswersDto, today = saoPauloDate()): Promise<ConversationalDraft> {
    const parsed = parseInvoiceMessage(message, { today });
    return this.buildDraft(companyId, environment, parsed, answers ?? {}, 'text', undefined);
  }

  async draftFromAudio(companyId: string, environment: Environment, file: AudioUploadedFile | undefined, today = saoPauloDate()): Promise<ConversationalDraft> {
    const transcription = await this.transcription.transcribe(file);
    const parsed = parseInvoiceMessage(transcription.text, { today });
    const { text, ...meta } = transcription;
    const draft = await this.buildDraft(companyId, environment, parsed, {}, 'audio', meta);
    return { ...draft, transcript: text };
  }

  async confirm(dto: ConfirmConversationalInvoiceDto, idempotencyKey: string) {
    const request = dto.autopilot_request;
    const expected = confirmationHash(request);
    if (expected !== String(dto.confirmation_hash ?? '').toLowerCase()) {
      throw new BadRequestException('confirmation_hash does not match autopilot_request. Generate a new draft and confirm the exact summary shown to the user.');
    }
    const result = await this.autopilot.start(request, idempotencyKey);
    return { channel: 'conversational', confirmed: true, confirmation_hash: expected, autopilot: result };
  }

  private async buildDraft(
    companyId: string,
    environment: Environment,
    parsed: ParsedInvoiceMessage,
    answers: ConversationalDraftAnswersDto,
    channel: 'text' | 'audio',
    transcription: Omit<TranscriptionResult, 'text'> | undefined,
  ): Promise<ConversationalDraft> {
    const warnings = parsed.warnings.map((code) => WARNING_TEXT[code] ?? code);
    const base = { channel, understood: parsed, warnings, fiscal_effects: false as const, ...(transcription ? { transcription } : {}) };

    if (parsed.intent !== 'issue_invoice') {
      return {
        ...base,
        status: 'not_an_invoice_request',
        questions: [],
        next_action: { kind: 'rephrase', message: 'Diga, por exemplo: "Emite uma nota de 2.500 reais para Acme LTDA, CNPJ ..., de consultoria empresarial referente a novembro".' },
      };
    }

    const questions: ConversationalQuestion[] = [];
    const amount = answers.amount ?? parsed.service.amount;
    const description = (answers.description ?? parsed.service.description)?.trim();
    const competence = answers.competence ?? parsed.competence;
    const withholding = answers.iss_withholding ?? parsed.iss_withholding;

    if (amount === undefined) questions.push({ field: 'amount', prompt: 'Qual é o valor do serviço?' });
    if (!description) questions.push({ field: 'description', prompt: 'Qual serviço foi prestado? Descreva como deve aparecer na nota.' });

    // Customer resolution: explicit choice > tax id > name. Never guesses between homonyms.
    const taxIdInput = answers.customer_tax_id ?? parsed.customer.tax_id;
    const nameInput = (answers.customer_name ?? parsed.customer.name)?.trim();
    let saved: PublicCustomer | undefined;
    let newCustomer: { tax_id?: string; name?: string; city_code?: string } | undefined;

    if (answers.customer_id) {
      saved = await this.customers.get(companyId, answers.customer_id) as PublicCustomer;
    } else if (taxIdInput) {
      const normalized = normalizeTaxId(taxIdInput);
      if (!isValidCnpj(normalized) && !isValidCpf(normalized)) {
        questions.push({ field: 'customer_tax_id', prompt: 'O CNPJ/CPF do cliente parece inválido. Pode informar novamente?' });
      } else {
        const matches = (await this.customers.list(companyId, normalized)) as PublicCustomer[];
        saved = matches.find((customer) => normalizeTaxId(customer.tax_id) === normalized);
        if (!saved) newCustomer = { tax_id: normalized, name: nameInput, city_code: answers.customer_city_code };
      }
    } else if (nameInput) {
      const matches = (await this.customers.list(companyId, nameInput)) as PublicCustomer[];
      const exact = matches.filter((customer) => sameName(customer.name, nameInput));
      const pool = exact.length ? exact : matches;
      if (pool.length === 1) {
        saved = pool[0];
      } else if (pool.length > 1) {
        questions.push({
          field: 'customer_id',
          prompt: `Encontrei mais de um cliente parecido com "${nameInput}". Qual deles?`,
          options: pool.slice(0, 5).map((customer) => ({ value: customer.id, label: `${customer.name} · ${formatTaxId(normalizeTaxId(customer.tax_id))}` })),
        });
      } else {
        newCustomer = { name: nameInput, city_code: answers.customer_city_code };
        questions.push({ field: 'customer_tax_id', prompt: `"${nameInput}" ainda não está salvo. Qual é o CNPJ ou CPF dele?` });
      }
    } else {
      questions.push({ field: 'customer', prompt: 'Para quem é a nota? Informe o nome e o CNPJ/CPF do cliente.' });
    }

    if (newCustomer) {
      if (!newCustomer.name) questions.push({ field: 'customer_name', prompt: 'Qual é o nome/razão social do cliente?' });
      if (!newCustomer.city_code) questions.push({ field: 'customer_city_code', prompt: 'Em qual município fica o cliente? Informe o código IBGE (ex.: 3530607 para Mogi das Cruzes).' });
    }

    if (questions.length) {
      return {
        ...base,
        status: 'needs_input',
        ...(saved ? { customer_match: { kind: 'saved' as const, customer_id: saved.id } } : {}),
        questions,
        next_action: { kind: 'answer_questions', message: 'Envie novamente a mesma mensagem com `answers` preenchidas (ou uma nova mensagem mais completa). Nada foi emitido.' },
      };
    }

    const request: CreateFiscalAutopilotDto = {
      company_id: companyId,
      environment,
      ...(competence ? { competence } : {}),
      ...(saved
        ? { customer_id: saved.id }
        : { customer: { tax_id: newCustomer!.tax_id!, name: newCustomer!.name!, city_code: newCustomer!.city_code! } }),
      service: { description: description!, amount: amount! },
      ...(withholding ? { iss_withholding: withholding } : {}),
    };

    const customerLabel = saved
      ? `${saved.name} (${formatTaxId(normalizeTaxId(saved.tax_id))})`
      : `${newCustomer!.name} (${formatTaxId(newCustomer!.tax_id!)}) · novo cliente, será salvo`;
    const withholdingLabel = withholding === 'not_withheld' ? 'ISS não retido'
      : withholding === 'customer' ? 'ISS retido pelo tomador'
        : withholding === 'intermediary' ? 'ISS retido pelo intermediário'
          : 'retenção de ISS será perguntada a seguir (ou usada a resposta salva para este cliente)';
    const summary = [
      `Emitir NFS-e de ${formatBrl(amount!)} para ${customerLabel}.`,
      `Serviço: ${description}.`,
      `Competência: ${competence ? formatDateBr(competence) : 'hoje'}.`,
      `${withholdingLabel.charAt(0).toUpperCase()}${withholdingLabel.slice(1)}.`,
      environment === 'test' ? 'Ambiente: Produção Restrita (teste, sem valor fiscal).' : 'Ambiente: PRODUÇÃO (nota com valor fiscal).',
      'Confirma?',
    ].join(' ');

    return {
      ...base,
      status: 'ready_to_confirm',
      customer_match: saved ? { kind: 'saved', customer_id: saved.id } : { kind: 'new' },
      questions: [],
      summary,
      autopilot_request: request,
      confirmation_hash: confirmationHash(request),
      next_action: {
        kind: 'confirm',
        message: 'Mostre o resumo ao usuário. Só depois de um "sim" explícito chame POST /v1/fiscal/conversational/confirm com autopilot_request, confirmation_hash e Idempotency-Key.',
      },
    };
  }
}

export function confirmationHash(request: CreateFiscalAutopilotDto): string {
  const canonical = {
    company_id: request.company_id,
    environment: request.environment,
    competence: request.competence,
    effective_at: request.effective_at,
    customer_id: request.customer_id,
    customer: request.customer
      ? { tax_id: normalizeTaxId(request.customer.tax_id), name: String(request.customer.name).trim(), city_code: request.customer.city_code }
      : undefined,
    service: { description: String(request.service?.description ?? '').trim(), amount: Number(request.service?.amount) },
    iss_withholding: request.iss_withholding,
    remember_iss_withholding: request.remember_iss_withholding,
  };
  return createHash('sha256').update(`${CONFIRMATION_DOMAIN}:${stableStringify(canonical)}`).digest('hex');
}

function normalizeTaxId(value: string): string {
  return String(value ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
}

function sameName(a: string, b: string): boolean {
  const norm = (value: string) => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return norm(a) === norm(b);
}

function saoPauloDate(): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${map.year}-${map.month}-${map.day}`;
}
