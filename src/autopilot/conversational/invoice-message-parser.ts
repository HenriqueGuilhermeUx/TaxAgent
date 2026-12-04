/**
 * Conversational invoice parser (pt-BR).
 *
 * Turns a free-text or transcribed-audio request such as
 *   "Emite uma nota de 2.500 reais para a Padaria Bom Pão LTDA, CNPJ 12.345.678/0001-95,
 *    de consultoria empresarial referente a novembro, sem retenção de ISS"
 * into a structured draft for the Fiscal Autopilot.
 *
 * Design rules (fiscal safety):
 * - Deterministic and dependency-free: no LLM decides any fiscal field.
 * - Never guesses: ambiguous or invalid values are left empty and reported in `missing`/`warnings`.
 * - Never emits: the draft must be explicitly confirmed by a human before reaching the Autopilot.
 */

export type ConversationalIntent = 'issue_invoice' | 'unknown';
export type ConversationalWithholding = 'not_withheld' | 'customer' | 'intermediary';

export interface ParsedInvoiceMessage {
  intent: ConversationalIntent;
  customer: {
    tax_id?: string;
    tax_id_kind?: 'cnpj' | 'cpf';
    name?: string;
  };
  service: {
    description?: string;
    amount?: number;
  };
  competence?: string;
  competence_source?: 'explicit_date' | 'month' | 'relative';
  iss_withholding?: ConversationalWithholding;
  missing: string[];
  warnings: string[];
}

export interface ParseOptions {
  /** Local date (YYYY-MM-DD, America/Sao_Paulo) used to resolve "novembro", "mês passado", "hoje". */
  today: string;
}

const MONTHS: Record<string, number> = {
  janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6,
  julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12,
};

const UNITS: Record<string, number> = {
  zero: 0, um: 1, uma: 1, dois: 2, duas: 2, tres: 3, quatro: 4, cinco: 5, seis: 6, sete: 7, oito: 8, nove: 9,
  dez: 10, onze: 11, doze: 12, treze: 13, quatorze: 14, catorze: 14, quinze: 15, dezesseis: 16, dezessete: 17,
  dezoito: 18, dezenove: 19, vinte: 20, trinta: 30, quarenta: 40, cinquenta: 50, sessenta: 60, setenta: 70,
  oitenta: 80, noventa: 90, cem: 100, cento: 100, duzentos: 200, duzentas: 200, trezentos: 300, trezentas: 300,
  quatrocentos: 400, quatrocentas: 400, quinhentos: 500, quinhentas: 500, seiscentos: 600, seiscentas: 600,
  setecentos: 700, setecentas: 700, oitocentos: 800, oitocentas: 800, novecentos: 900, novecentas: 900,
};
const MULTIPLIERS: Record<string, number> = { mil: 1_000, milhao: 1_000_000, milhoes: 1_000_000 };

const INTENT_MARKERS = /\b(nota|notas|nf|nfs|nfse|nfs e|fatura|faturar|fature|emit[a-z]*|ger[ae]r?|gera)\b/;
const CANCEL_MARKERS = /\b(cancel[a-z]*|estorn[a-z]*|anul[a-z]*)\b/;

/** Lowercase, strip accents, keep digits and common separators. */
export function normalizeMessage(value: string): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseInvoiceMessage(message: string, options: ParseOptions): ParsedInvoiceMessage {
  const original = String(message ?? '').replace(/\s+/g, ' ').trim();
  const text = normalizeMessage(original);
  const result: ParsedInvoiceMessage = { intent: 'unknown', customer: {}, service: {}, missing: [], warnings: [] };

  if (!text) {
    result.missing.push('message');
    return result;
  }
  if (CANCEL_MARKERS.test(text)) {
    result.warnings.push('cancellation_not_supported_by_conversational_flow');
    return result;
  }
  result.intent = INTENT_MARKERS.test(text) ? 'issue_invoice' : 'unknown';
  if (result.intent === 'unknown') result.warnings.push('no_invoice_intent_detected');

  // Tax id first: its digits must not be mistaken for an amount.
  const taxId = extractTaxId(original);
  if (taxId.value) {
    result.customer.tax_id = taxId.value;
    result.customer.tax_id_kind = taxId.kind;
  }
  result.warnings.push(...taxId.warnings);

  const amount = extractAmount(text, taxId.rawSpans);
  if (amount.value !== undefined) result.service.amount = amount.value;
  result.warnings.push(...amount.warnings);

  const name = extractCustomerName(original);
  if (name) result.customer.name = name;

  const description = extractServiceDescription(original);
  if (description) result.service.description = description;

  const competence = extractCompetence(text, options.today);
  if (competence.value) {
    result.competence = competence.value;
    result.competence_source = competence.source;
  }
  result.warnings.push(...competence.warnings);

  const withholding = extractWithholding(text);
  if (withholding) result.iss_withholding = withholding;

  if (result.intent === 'issue_invoice') {
    if (result.service.amount === undefined) result.missing.push('service.amount');
    if (!result.service.description) result.missing.push('service.description');
    if (!result.customer.tax_id && !result.customer.name) result.missing.push('customer');
  }
  return result;
}

// ---------------------------------------------------------------------------
// Tax id (CPF / CNPJ, including the alphanumeric CNPJ format)
// ---------------------------------------------------------------------------

interface TaxIdResult { value?: string; kind?: 'cnpj' | 'cpf'; warnings: string[]; rawSpans: string[] }

export function extractTaxId(original: string): TaxIdResult {
  const warnings: string[] = [];
  const rawSpans: string[] = [];
  const upper = original.toUpperCase();
  const candidates: Array<{ raw: string; compact: string }> = [];

  // 1) Formatted or compact CNPJ (numeric or alphanumeric) / CPF anywhere in the text.
  const formatted = /\b([0-9A-Z]{2}\.?[0-9A-Z]{3}\.?[0-9A-Z]{3}\/?[0-9A-Z]{4}-?\d{2}|\d{3}\.?\d{3}\.?\d{3}-?\d{2})\b/g;
  for (const match of upper.matchAll(formatted)) {
    const compact = match[1].replace(/[^0-9A-Z]/g, '');
    // Alphanumeric CNPJs still carry mostly digits; this avoids matching ordinary words.
    if ((compact.match(/\d/g) ?? []).length < 8) continue;
    candidates.push({ raw: match[1], compact });
  }

  // 2) Transcribed audio often splits digits: "CNPJ 12 345 678 0001 95".
  const keyword = /\b(CNPJ|CPF)\b[\s:.\-nº°]*((?:[0-9A-Z][\s.\/-]?){11,22})/g;
  for (const match of upper.matchAll(keyword)) {
    const kind = match[1];
    const compact = match[2].replace(/[^0-9A-Z]/g, '');
    const size = kind === 'CPF' ? 11 : 14;
    if (compact.length >= size) candidates.push({ raw: match[2].trim(), compact: compact.slice(0, size) });
  }

  const valid = new Map<string, 'cnpj' | 'cpf'>();
  let sawInvalid = false;
  for (const candidate of candidates) {
    rawSpans.push(candidate.raw);
    if (candidate.compact.length === 14 && isValidCnpj(candidate.compact)) valid.set(candidate.compact, 'cnpj');
    else if (/^\d{11}$/.test(candidate.compact) && isValidCpf(candidate.compact)) valid.set(candidate.compact, 'cpf');
    else if (candidate.compact.length === 14 || candidate.compact.length === 11) sawInvalid = true;
  }

  if (valid.size > 1) {
    warnings.push('multiple_tax_ids_found');
    return { warnings, rawSpans };
  }
  if (valid.size === 1) {
    const [[value, kind]] = [...valid.entries()];
    return { value, kind, warnings, rawSpans };
  }
  if (sawInvalid) warnings.push('invalid_tax_id_check_digits');
  return { warnings, rawSpans };
}

/** CNPJ check digits. Supports the alphanumeric CNPJ (IN RFB 2.229/2024): char value = ASCII - 48. */
export function isValidCnpj(value: string): boolean {
  const cnpj = String(value ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (!/^[0-9A-Z]{12}\d{2}$/.test(cnpj)) return false;
  if (/^(\d)\1{13}$/.test(cnpj)) return false;
  const values = [...cnpj].map((char) => char.charCodeAt(0) - 48);
  const digit = (length: number) => {
    const weights = length === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const sum = weights.reduce((acc, weight, index) => acc + values[index] * weight, 0);
    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };
  return digit(12) === values[12] && digit(13) === values[13];
}

export function isValidCpf(value: string): boolean {
  const cpf = String(value ?? '').replace(/\D/g, '');
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const digits = [...cpf].map(Number);
  const digit = (length: number) => {
    const sum = digits.slice(0, length).reduce((acc, d, index) => acc + d * (length + 1 - index), 0);
    const rest = (sum * 10) % 11;
    return rest === 10 ? 0 : rest;
  };
  return digit(9) === digits[9] && digit(10) === digits[10];
}

// ---------------------------------------------------------------------------
// Amount ("R$ 2.500,00", "2500 reais", "2 mil e quinhentos reais", "1,5 mil")
// ---------------------------------------------------------------------------

interface AmountResult { value?: number; warnings: string[] }

export function extractAmount(normalized: string, excludeSpans: string[] = []): AmountResult {
  let text = normalized;
  for (const span of excludeSpans) text = text.split(normalizeMessage(span)).join(' ');
  // Remove dates so "30/11/2026" is not read as money.
  text = text.replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, ' ');

  const found: number[] = [];
  const numberToken = '(?:\\d{1,3}(?:\\.\\d{3})+|\\d+)(?:,\\d{1,2})?';

  // R$ 2.500,00 | R$2500 | R$ 1,5 mil
  for (const match of text.matchAll(new RegExp(`r\\$\\s*(${numberToken})(\\s*(?:mil|milhao|milhoes)\\b)?`, 'g'))) {
    const base = parseBrazilianNumber(match[1]);
    if (base !== undefined) found.push(applyMultiplier(base, match[2]));
  }

  // "nota de 2500 para ..." / "no valor de 2.500" (voice requests often omit "reais").
  for (const match of text.matchAll(new RegExp(`\\b(?:nota(?:\\s+fiscal)?|nfs-?e|nf|fatura|valor)\\s+de\\s+(${numberToken})(?![\\d.,]?\\d)(\\s*(?:mil|milhao|milhoes)\\b)?(?!\\s*(?:mil|milhao|milhoes|reais|real)\\b)(?=\\s|[,;]|\\.(?:\\s|$)|$)`, 'g'))) {
    const base = parseBrazilianNumber(match[1]);
    if (base !== undefined) found.push(applyMultiplier(base, match[2]));
  }

  // "... reais" (optionally "e 50 centavos"), with digits and/or number words before it.
  for (const match of text.matchAll(/((?:[a-z0-9.,]+\s+){0,12}?)(reais|real)\b(?:\s+e\s+((?:[a-z0-9]+\s+){0,4}?)centavos?\b)?/g)) {
    const before = match[1];
    if (/r\$\s*$/.test(text.slice(0, match.index ?? 0))) continue;
    const words = trailingNumberWords(before);
    if (!words.length) continue;
    const value = evaluateNumberWords(words);
    if (value === undefined) continue;
    let cents = 0;
    if (match[3]) {
      const centWords = trailingNumberWords(match[3]);
      const centValue = centWords.length ? evaluateNumberWords(centWords) : undefined;
      if (centValue !== undefined && centValue < 100) cents = centValue / 100;
    }
    found.push(Math.round((value + cents) * 100) / 100);
  }

  const unique = [...new Set(found.filter((value) => Number.isFinite(value) && value > 0).map((v) => Math.round(v * 100) / 100))];
  if (unique.length > 1) return { warnings: ['multiple_amounts_found'] };
  if (unique.length === 1) return { value: unique[0], warnings: [] };
  return { warnings: [] };
}

function applyMultiplier(base: number, multiplierText?: string): number {
  const key = (multiplierText ?? '').trim();
  return key ? Math.round(base * (MULTIPLIERS[key] ?? 1) * 100) / 100 : base;
}

export function parseBrazilianNumber(token: string): number | undefined {
  const raw = String(token ?? '').trim();
  if (!raw) return undefined;
  let normalized: string;
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(raw)) normalized = raw.replace(/\./g, '').replace(',', '.');
  else if (/^\d+,\d{1,2}$/.test(raw)) normalized = raw.replace(',', '.');
  else if (/^\d+\.\d{1,2}$/.test(raw)) normalized = raw; // "2500.50" as typed by some keyboards
  else if (/^\d+$/.test(raw)) normalized = raw;
  else return undefined;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : undefined;
}

function isNumberWord(token: string): boolean {
  return token === 'e' || token in UNITS || token in MULTIPLIERS || parseBrazilianNumber(token) !== undefined;
}

/** Collect the contiguous run of number tokens that ends right before "reais". */
function trailingNumberWords(segment: string): string[] {
  const tokens = segment.trim().split(/\s+/).filter(Boolean);
  const run: string[] = [];
  for (let index = tokens.length - 1; index >= 0; index -= 1) {
    if (!isNumberWord(tokens[index])) break;
    run.unshift(tokens[index]);
  }
  while (run[0] === 'e') run.shift();
  return run;
}

/** Evaluate "2 mil e quinhentos", "dois mil quinhentos e cinquenta", "1,5 mil", "duzentos". */
export function evaluateNumberWords(tokens: string[]): number | undefined {
  let total = 0;
  let current = 0;
  let sawNumber = false;
  for (const token of tokens) {
    if (token === 'e') continue;
    if (token in MULTIPLIERS) {
      const multiplier = MULTIPLIERS[token];
      total += (current || 1) * multiplier;
      current = 0;
      sawNumber = true;
      continue;
    }
    const numeric = token in UNITS ? UNITS[token] : parseBrazilianNumber(token);
    if (numeric === undefined) return undefined;
    current += numeric;
    sawNumber = true;
  }
  if (!sawNumber) return undefined;
  return Math.round((total + current) * 100) / 100;
}

// ---------------------------------------------------------------------------
// Customer name and service description (kept with original casing)
// ---------------------------------------------------------------------------

const NAME_STOP = String.raw`(?=\s*[,;.!?]|\s+(?:cnpj|cpf|de\s+r\$|r\$|no\s+valor|valor|referente|pel[oa]s?\s+servi|servi[cç]os?\s+de|de\s+(?:consultoria|assessoria)|sem\s+reten|com\s+reten|compet[eê]ncia|de\s+\d+|dia\s+\d+|em\s+\d+|hoje|(?:do|no|deste|este)\s+m[eê]s|(?:de|em)\s+(?:janeiro|fevereiro|mar[cç]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro))\b|$)`;

export function extractCustomerName(original: string): string | undefined {
  const pattern = new RegExp(
    String.raw`\b(?:para|pra|ao\s+cliente|a\s+cliente|cliente|tomador(?:a)?)\s+(?:(?:a|o|à)\s+)?(?:empresa\s+|cliente\s+)?(.+?)` + NAME_STOP,
    'i',
  );
  const match = original.match(pattern);
  if (!match) return undefined;
  const name = match[1].trim().replace(/^(?:a|o)\s+/i, '');
  if (name.length < 2 || name.length > 200) return undefined;
  if (/^\d/.test(name)) return undefined;
  if (/^(mim|ele|ela|eles|elas|voce|você|o\s+mesmo)$/i.test(name)) return undefined;
  return name;
}

const DESCRIPTION_STOP = String.raw`(?=\s*[,;!?]|\.(?:\s|$)|\s+(?:para|pra|cnpj|cpf|sem\s+reten|com\s+reten|no\s+valor|de\s+r\$|r\$|compet[eê]ncia|referente\s+(?:a|ao|à)\s+(?:${Object.keys(MONTHS).join('|')}|mar[cç]o))\b|$)`;

export function extractServiceDescription(original: string): string | undefined {
  // "pelo(s) serviço(s) de X" / "serviço(s) de X"
  const service = original.match(new RegExp(String.raw`\b(?:pel[oa]s?\s+)?servi[cç]os?\s+de\s+(.+?)` + DESCRIPTION_STOP, 'i'));
  if (service && !isPeriodOnly(service[1])) return capitalize(`Serviços de ${service[1].trim()}`);

  // "de consultoria empresarial" / "assessoria de gestão"
  const consulting = original.match(new RegExp(String.raw`\b((?:consultoria|assessoria)\b.+?)` + DESCRIPTION_STOP, 'i'));
  if (consulting) return capitalize(`Serviços de ${consulting[1].trim()}`);

  // "referente a X" when X is not just a period
  const referente = original.match(new RegExp(String.raw`\breferente\s+(?:a|ao|aos|à|às)?\s*(.+?)` + DESCRIPTION_STOP, 'i'));
  if (referente && !isPeriodOnly(referente[1])) return capitalize(referente[1].trim());
  return undefined;
}

function isPeriodOnly(value: string): boolean {
  const normalized = normalizeMessage(value).replace(/\b(de|do|da|mes|o|a)\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return true;
  return new RegExp(`^(?:${Object.keys(MONTHS).join('|')})(?:\\s+\\d{4})?$|^(?:passado|anterior|atual|este|deste|hoje)$`).test(normalized);
}

function capitalize(value: string): string {
  const trimmed = value.replace(/\s+/g, ' ').trim().replace(/[.]+$/, '');
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

// ---------------------------------------------------------------------------
// Competence
// ---------------------------------------------------------------------------

interface CompetenceResult { value?: string; source?: ParsedInvoiceMessage['competence_source']; warnings: string[] }

export function extractCompetence(normalized: string, today: string): CompetenceResult {
  const [ty, tm, td] = today.split('-').map(Number);
  if (!ty || !tm || !td) return { warnings: ['invalid_reference_date'] };

  const explicit = normalized.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
  if (explicit) {
    const iso = toIso(Number(explicit[3]), Number(explicit[2]), Number(explicit[1]));
    if (!iso) return { warnings: ['invalid_competence_date'] };
    if (iso > today) return { warnings: ['competence_in_future'] };
    return { value: iso, source: 'explicit_date', warnings: [] };
  }

  const monthYear = normalized.match(/\bcompetencia\s+(\d{1,2})\/(\d{4})\b/);
  if (monthYear) return monthCompetence(Number(monthYear[2]), Number(monthYear[1]), ty, tm, today);

  if (/\b(mes passado|mes anterior)\b/.test(normalized)) {
    const year = tm === 1 ? ty - 1 : ty;
    const month = tm === 1 ? 12 : tm - 1;
    return { ...monthCompetence(year, month, ty, tm, today), source: 'relative' };
  }
  if (/\b(hoje|este mes|deste mes|mes atual)\b/.test(normalized)) return { value: today, source: 'relative', warnings: [] };

  const monthName = normalized.match(new RegExp(`\\b(${Object.keys(MONTHS).join('|')})\\b(?:\\s+(?:de\\s+)?(\\d{4}))?`));
  if (monthName) {
    const month = MONTHS[monthName[1]];
    const year = monthName[2] ? Number(monthName[2]) : month > tm ? ty - 1 : ty;
    return monthCompetence(year, month, ty, tm, today);
  }
  return { warnings: [] };
}

function monthCompetence(year: number, month: number, ty: number, tm: number, today: string): CompetenceResult {
  if (month < 1 || month > 12) return { warnings: ['invalid_competence_date'] };
  if (year > ty || (year === ty && month > tm)) return { warnings: ['competence_in_future'] };
  // Current month: today. Past month: last day of that month (never after the emission date).
  const value = year === ty && month === tm ? today : toIso(year, month, new Date(Date.UTC(year, month, 0)).getUTCDate());
  return { value: value ?? undefined, source: 'month', warnings: ['competence_day_inferred_from_month'] };
}

function toIso(year: number, month: number, day: number): string | undefined {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// ISS withholding (only when explicitly said)
// ---------------------------------------------------------------------------

export function extractWithholding(normalized: string): ConversationalWithholding | undefined {
  if (/\b(sem retencao|nao (?:tem |ha |vai ter )?retencao|nao ret(?:em|er|ido|ida)|iss nao retido|sem reter)\b/.test(normalized)) return 'not_withheld';
  if (/\bretencao\b.*\bintermediario\b|\bintermediario\b.*\bret(?:em|er|encao)\b/.test(normalized)) return 'intermediary';
  if (/\b(com retencao|retencao (?:pelo|do) (?:tomador|cliente)|(?:tomador|cliente) (?:vai )?ret(?:em|er)|iss retido)\b/.test(normalized)) return 'customer';
  return undefined;
}

// ---------------------------------------------------------------------------
// Confirmation helpers
// ---------------------------------------------------------------------------

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`;
}

export function formatBrl(value: number): string {
  const [integer, cents] = value.toFixed(2).split('.');
  return `R$ ${integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${cents}`;
}

export function formatTaxId(value: string): string {
  if (value.length === 14) return `${value.slice(0, 2)}.${value.slice(2, 5)}.${value.slice(5, 8)}/${value.slice(8, 12)}-${value.slice(12)}`;
  if (value.length === 11) return `${value.slice(0, 3)}.${value.slice(3, 6)}.${value.slice(6, 9)}-${value.slice(9)}`;
  return value;
}

export function formatDateBr(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}
