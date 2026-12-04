import assert from 'node:assert/strict';
import test from 'node:test';
import {
  evaluateNumberWords, extractAmount, extractCompetence, extractWithholding, isValidCnpj, isValidCpf, normalizeMessage, parseInvoiceMessage,
} from '../src/autopilot/conversational/invoice-message-parser';

const TODAY = { today: '2026-12-04' };

test('Conversational parser understands a complete typed request', () => {
  const parsed = parseInvoiceMessage(
    'Emite uma nota de 2.500 reais para a Padaria Bom Pão LTDA, CNPJ 11.222.333/0001-81, de consultoria empresarial referente a novembro, sem retenção de ISS.',
    TODAY,
  );
  assert.equal(parsed.intent, 'issue_invoice');
  assert.equal(parsed.customer.tax_id, '11222333000181');
  assert.equal(parsed.customer.tax_id_kind, 'cnpj');
  assert.equal(parsed.customer.name, 'Padaria Bom Pão LTDA');
  assert.equal(parsed.service.amount, 2500);
  assert.equal(parsed.service.description, 'Serviços de consultoria empresarial');
  assert.equal(parsed.competence, '2026-11-30');
  assert.equal(parsed.iss_withholding, 'not_withheld');
  assert.deepEqual(parsed.missing, []);
});

test('Conversational parser handles transcribed audio: spoken numbers and split CNPJ digits', () => {
  const parsed = parseInvoiceMessage('gera nota de dois mil e quinhentos reais pra Acme Serviços cnpj 11 222 333 0001 81 pelo serviço de assessoria empresarial', TODAY);
  assert.equal(parsed.service.amount, 2500);
  assert.equal(parsed.customer.tax_id, '11222333000181');
  assert.equal(parsed.customer.name, 'Acme Serviços');
  assert.equal(parsed.service.description, 'Serviços de assessoria empresarial');
});

test('Conversational parser reads CPF, cents and withholding by the customer', () => {
  const parsed = parseInvoiceMessage('Emitir NFS-e R$ 1.234,56 para João da Silva CPF 529.982.247-25 referente a manutenção de jardim, com retenção pelo tomador', TODAY);
  assert.equal(parsed.customer.tax_id, '52998224725');
  assert.equal(parsed.customer.tax_id_kind, 'cpf');
  assert.equal(parsed.service.amount, 1234.56);
  assert.equal(parsed.service.description, 'Manutenção de jardim');
  assert.equal(parsed.iss_withholding, 'customer');
});

test('Conversational parser accepts amounts without "reais" when said as "nota de 2500"', () => {
  assert.equal(parseInvoiceMessage('emite nota de 2500 para Acme Ltda', TODAY).service.amount, 2500);
  assert.equal(parseInvoiceMessage('nota no valor de 2 mil para Acme', TODAY).service.amount, 2000);
  assert.equal(parseInvoiceMessage('emite nota de R$ 1,5 mil para Acme', TODAY).service.amount, 1500);
  assert.equal(parseInvoiceMessage('faz uma nota de 3 mil reais e 50 centavos para Mercado Sol', TODAY).service.amount, 3000.5);
});

test('Conversational parser never guesses between conflicting values', () => {
  const amounts = parseInvoiceMessage('emite nota de 2.500 reais para Acme, ou melhor 3.000 reais', TODAY);
  assert.equal(amounts.service.amount, undefined);
  assert.ok(amounts.warnings.includes('multiple_amounts_found'));
  assert.ok(amounts.missing.includes('service.amount'));

  const invalid = parseInvoiceMessage('emite nota de 100 reais para Acme CNPJ 11.222.333/0001-82', TODAY);
  assert.equal(invalid.customer.tax_id, undefined);
  assert.ok(invalid.warnings.includes('invalid_tax_id_check_digits'));
});

test('Conversational parser does not read CNPJ digits or dates as money', () => {
  const parsed = parseInvoiceMessage('emite nota para Acme CNPJ 11222333000181 de 500 reais dia 05/11/2026', TODAY);
  assert.equal(parsed.service.amount, 500);
  assert.equal(parsed.customer.name, 'Acme');
  assert.equal(parsed.competence, '2026-11-05');
});

test('Conversational parser refuses cancellation and non-invoice messages', () => {
  const cancel = parseInvoiceMessage('cancela a nota da Acme', TODAY);
  assert.equal(cancel.intent, 'unknown');
  assert.ok(cancel.warnings.includes('cancellation_not_supported_by_conversational_flow'));
  assert.equal(parseInvoiceMessage('bom dia, tudo bem?', TODAY).intent, 'unknown');
});

test('Alphanumeric CNPJ (IN RFB 2.229/2024) and CPF check digits', () => {
  assert.equal(isValidCnpj('12.ABC.345/01DE-35'), true);
  assert.equal(isValidCnpj('12ABC34501DE36'), false);
  assert.equal(isValidCnpj('11.222.333/0001-81'), true);
  assert.equal(isValidCnpj('00000000000000'), false);
  assert.equal(isValidCpf('529.982.247-25'), true);
  assert.equal(isValidCpf('111.111.111-11'), false);
  const parsed = parseInvoiceMessage('emite nota de 500 reais para Beta CNPJ 12.ABC.345/01DE-35', TODAY);
  assert.equal(parsed.customer.tax_id, '12ABC34501DE35');
});

test('Competence resolution never lands in the future', () => {
  assert.deepEqual(extractCompetence(normalizeMessage('referente a novembro'), '2026-12-04').value, '2026-11-30');
  assert.deepEqual(extractCompetence(normalizeMessage('referente a dezembro'), '2026-12-04').value, '2026-12-04');
  assert.deepEqual(extractCompetence(normalizeMessage('mes passado'), '2026-01-10').value, '2025-12-31');
  assert.ok(extractCompetence(normalizeMessage('competencia 01/2027'), '2026-12-04').warnings.includes('competence_in_future'));
  assert.equal(extractCompetence(normalizeMessage('em fevereiro'), '2026-01-10').value, '2025-02-28');
});

test('Number words and withholding helpers', () => {
  assert.equal(evaluateNumberWords(['dois', 'mil', 'quinhentos', 'e', 'cinquenta']), 2550);
  assert.equal(evaluateNumberWords(['mil', 'e', 'duzentos']), 1200);
  assert.equal(extractAmount(normalizeMessage('nota de duzentos reais')).value, 200);
  assert.equal(extractWithholding(normalizeMessage('ISS não retido')), 'not_withheld');
  assert.equal(extractWithholding(normalizeMessage('com retenção pelo intermediário')), 'intermediary');
  assert.equal(extractWithholding(normalizeMessage('emite uma nota')), undefined);
});
