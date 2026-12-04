import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationalInvoiceService, confirmationHash } from '../src/autopilot/conversational/conversational-invoice.service';
import { SpeechTranscriptionService } from '../src/autopilot/conversational/speech-transcription.service';

const TODAY = '2026-12-04';

function fixture(saved: Array<{ id: string; tax_id: string; name: string; city_code: string }> = []) {
  const started: Array<{ request: any; key: string }> = [];
  const customers = {
    async list(_companyId: string, query: string) {
      const q = String(query).toLowerCase().replace(/[^a-z0-9]/g, '');
      return saved.filter((c) => c.tax_id.replace(/\D/g, '').includes(q) || c.name.toLowerCase().replace(/[^a-z0-9]/g, '').includes(q));
    },
    async get(_companyId: string, id: string) {
      const found = saved.find((c) => c.id === id);
      if (!found) throw new Error('Customer not found');
      return found;
    },
  };
  const autopilot = {
    async start(request: any, key: string) {
      started.push({ request, key });
      return { id: 'fint_1', status: 'needs_input' };
    },
  };
  const service = new ConversationalInvoiceService(customers as any, autopilot as any, new SpeechTranscriptionService());
  return { service, started };
}

const FULL = 'Emite uma nota de 2.500 reais para a Padaria Bom Pão LTDA, CNPJ 11.222.333/0001-81, de consultoria empresarial referente a novembro, sem retenção de ISS.';

test('Conversational draft asks only for the new customer municipality and never emits', async () => {
  const { service, started } = fixture();
  const draft = await service.draftFromText('comp_1', 'test', FULL, undefined, TODAY);
  assert.equal(draft.status, 'needs_input');
  assert.deepEqual(draft.questions.map((q) => q.field), ['customer_city_code']);
  assert.equal(draft.fiscal_effects, false);
  assert.equal(started.length, 0);
});

test('Conversational draft is ready to confirm once the answer is given, with a stable confirmation hash', async () => {
  const { service } = fixture();
  const draft = await service.draftFromText('comp_1', 'test', FULL, { customer_city_code: '3530607' }, TODAY);
  assert.equal(draft.status, 'ready_to_confirm');
  assert.deepEqual(draft.autopilot_request, {
    company_id: 'comp_1', environment: 'test', competence: '2026-11-30',
    customer: { tax_id: '11222333000181', name: 'Padaria Bom Pão LTDA', city_code: '3530607' },
    service: { description: 'Serviços de consultoria empresarial', amount: 2500 },
    iss_withholding: 'not_withheld',
  });
  assert.match(draft.summary!, /R\$ 2\.500,00/);
  assert.match(draft.summary!, /30\/11\/2026/);
  assert.match(draft.summary!, /Produção Restrita/);
  assert.equal(draft.confirmation_hash, confirmationHash(draft.autopilot_request!));
});

test('Conversational draft reuses a saved customer by tax id', async () => {
  const { service } = fixture([{ id: 'cust_1', tax_id: '11.222.333/0001-81', name: 'Padaria Bom Pão LTDA', city_code: '3530607' }]);
  const draft = await service.draftFromText('comp_1', 'test', FULL, undefined, TODAY);
  assert.equal(draft.status, 'ready_to_confirm');
  assert.equal(draft.autopilot_request!.customer_id, 'cust_1');
  assert.equal(draft.autopilot_request!.customer, undefined);
  assert.deepEqual(draft.customer_match, { kind: 'saved', customer_id: 'cust_1' });
});

test('Conversational draft asks the user to choose between homonyms instead of guessing', async () => {
  const { service } = fixture([
    { id: 'cust_1', tax_id: '11222333000181', name: 'Acme Serviços', city_code: '3530607' },
    { id: 'cust_2', tax_id: '52998224725', name: 'Acme Serviços Ltda', city_code: '3550308' },
  ]);
  const draft = await service.draftFromText('comp_1', 'test', 'emite nota de 900 reais para Acme de consultoria empresarial', undefined, TODAY);
  assert.equal(draft.status, 'needs_input');
  const question = draft.questions.find((q) => q.field === 'customer_id');
  assert.ok(question);
  assert.equal(question!.options!.length, 2);
});

test('Conversational confirm requires the exact drafted request', async () => {
  const { service, started } = fixture([{ id: 'cust_1', tax_id: '11222333000181', name: 'Padaria Bom Pão LTDA', city_code: '3530607' }]);
  const draft = await service.draftFromText('comp_1', 'test', FULL, undefined, TODAY);
  const tampered = { ...draft.autopilot_request!, service: { ...draft.autopilot_request!.service, amount: 25000 } };
  await assert.rejects(service.confirm({ autopilot_request: tampered, confirmation_hash: draft.confirmation_hash! } as any, 'idem-1'), /confirmation_hash/);
  assert.equal(started.length, 0);

  const result = await service.confirm({ autopilot_request: draft.autopilot_request!, confirmation_hash: draft.confirmation_hash! } as any, 'idem-1');
  assert.equal(result.confirmed, true);
  assert.equal(started.length, 1);
  assert.equal(started[0].key, 'idem-1');
});

test('Conversational draft refuses non-invoice messages', async () => {
  const { service } = fixture();
  const draft = await service.draftFromText('comp_1', 'test', 'cancela a nota da Acme', undefined, TODAY);
  assert.equal(draft.status, 'not_an_invoice_request');
  assert.equal(draft.autopilot_request, undefined);
});

test('Audio drafts use the transcription provider, never persist audio and keep the transcript', async () => {
  const previous = process.env.TAXAGENT_TRANSCRIPTION_PROVIDER;
  try {
    const { service } = fixture([{ id: 'cust_1', tax_id: '11222333000181', name: 'Padaria Bom Pão LTDA', city_code: '3530607' }]);
    delete process.env.TAXAGENT_TRANSCRIPTION_PROVIDER;
    await assert.rejects(service.draftFromAudio('comp_1', 'test', { buffer: Buffer.from('x'), mimetype: 'audio/ogg' }, TODAY), /disabled/);

    process.env.TAXAGENT_TRANSCRIPTION_PROVIDER = 'mock';
    const spoken = 'gera nota de dois mil e quinhentos reais pra Padaria Bom Pão LTDA cnpj 11 222 333 0001 81 pelo serviço de consultoria empresarial';
    const draft = await service.draftFromAudio('comp_1', 'test', { buffer: Buffer.from(spoken), mimetype: 'text/plain' }, TODAY);
    assert.equal(draft.channel, 'audio');
    assert.equal(draft.transcript, spoken);
    assert.equal(draft.transcription!.audio_persisted, false);
    assert.equal(draft.transcription!.audio_sha256.length, 64);
    assert.equal(draft.status, 'ready_to_confirm');
    assert.equal(draft.autopilot_request!.service.amount, 2500);

    await assert.rejects(service.draftFromAudio('comp_1', 'test', { buffer: Buffer.from('x'), mimetype: 'image/png' }, TODAY), /Unsupported audio type/);
  } finally {
    if (previous === undefined) delete process.env.TAXAGENT_TRANSCRIPTION_PROVIDER;
    else process.env.TAXAGENT_TRANSCRIPTION_PROVIDER = previous;
  }
});
