import { BadRequestException, Injectable } from '@nestjs/common';
import { XMLBuilder } from 'fast-xml-parser';
import { CanonicalInvoiceInput, CanonicalService } from '../fiscal-core/fiscal.types';
import { DpsSequenceService } from './dps-sequence.service';
import { formatNfseDateTimeUtc } from './nfse-datetime';

export interface FiscalCompany { id: string; tax_id: string; municipal_registration: string | null; city_code: string; tax_regime?: string | null }
export interface DpsBuildResult { xml: string; id: string; sequence: number; series: string; verifiedLayout: boolean }
interface TaxIdentity { kind: 'CPF' | 'CNPJ'; xmlValue: string; typeCode: '1' | '2'; idValue: string }

export function normalizeTaxIdentity(value: string): TaxIdentity {
  const normalized = String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (/^\d{11}$/.test(normalized)) return { kind: 'CPF', xmlValue: normalized, typeCode: '1', idValue: `000${normalized}` };
  if (/^[A-Z0-9]{14}$/.test(normalized)) return { kind: 'CNPJ', xmlValue: normalized, typeCode: '2', idValue: normalized };
  throw new BadRequestException('CPF/CNPJ must contain 11 numeric positions (CPF) or 14 alphanumeric positions (CNPJ)');
}
export function normalizeDpsSeries(value: string): string {
  const series = String(value ?? '').trim();
  if (!/^(?:[0-9]{1,4}|[0-8][0-9]{4})$/.test(series)) throw new BadRequestException('DPS series must be numeric and match the active XSD (1-4 digits, or 5 digits up to 89999)');
  return series;
}
export function buildDpsId(cityCode: string, taxId: string, series: string, sequence: number): string {
  if (!/^\d{7}$/.test(cityCode)) throw new BadRequestException('DPS issuer city code must contain 7 digits');
  if (!Number.isSafeInteger(sequence) || sequence <= 0 || String(sequence).length > 15) throw new BadRequestException('DPS sequence must be a positive integer with at most 15 digits');
  const identity = normalizeTaxIdentity(taxId);
  const normalizedSeries = normalizeDpsSeries(series);
  return `DPS${cityCode}${identity.typeCode}${identity.idValue}${normalizedSeries.padStart(5, '0')}${String(sequence).padStart(15, '0')}`;
}
export function buildIbsCbsGroup(service: CanonicalService, environment: CanonicalInvoiceInput['environment'] = 'production'): Record<string, unknown> | undefined {
  const required = [service.operationIndicator, service.taxSituation, service.taxClassification];
  const anyRtc = required.some(Boolean) || service.finalConsumption !== undefined;
  if (!anyRtc) return undefined;
  if (required.some((value) => !value)) throw new BadRequestException('IBS/CBS group is incomplete: cIndOp, CST and cClassTrib must be supplied together');
  if (service.finalConsumption !== undefined && service.finalConsumption !== '0' && service.finalConsumption !== '1') throw new BadRequestException('indFinal/final_consumption must be 0 or 1 when supplied');
  if (!/^\d{6}$/.test(service.operationIndicator!)) throw new BadRequestException('cIndOp must contain exactly 6 numeric positions');
  if (!/^\d{3}$/.test(service.taxSituation!)) throw new BadRequestException('CST IBS/CBS must contain exactly 3 numeric positions');
  if (!/^\d{6}$/.test(service.taxClassification!)) throw new BadRequestException('cClassTrib must contain exactly 6 numeric positions');
  return {
    ...(environment === 'production' ? { finNFSe: 0, indDest: 0 } : {}),
    ...(service.finalConsumption !== undefined ? { indFinal: service.finalConsumption } : {}),
    cIndOp: service.operationIndicator,
    valores: {
      trib: environment === 'test'
        ? { CST: service.taxSituation, cClassTrib: service.taxClassification }
        : { gIBSCBS: { CST: service.taxSituation, cClassTrib: service.taxClassification } },
    },
  };
}
export function buildRegularRegimeGroup(taxRegime?: string | null): Record<string, unknown> {
  if (String(taxRegime ?? '').toLowerCase() !== 'regular') throw new BadRequestException('Current verified live builder supports tax_regime=regular only');
  return { opSimpNac: 1, regEspTrib: 0 };
}
export function buildMunicipalTaxGroup(service: CanonicalService, taxRegime?: string | null): Record<string, unknown> {
  buildRegularRegimeGroup(taxRegime);
  if (!service.issTaxation || !service.issWithholding) throw new BadRequestException('ISS group requires iss_taxation/tribISSQN and iss_withholding/tpRetISSQN');
  if (service.issRate !== undefined && (service.issRate < 0 || service.issRate > 9.99)) throw new BadRequestException('ISS rate must fit active XSD pAliq (0 to 9.99)');
  const tribMun = { tribISSQN: service.issTaxation, tpRetISSQN: service.issWithholding, ...(service.issRate !== undefined ? { pAliq: service.issRate.toFixed(2) } : {}) };
  return { tribMun, totTrib: { indTotTrib: 0 } };
}

@Injectable()
export class DpsBuilderService {
  constructor(private readonly sequences: DpsSequenceService) {}
  async build(input: CanonicalInvoiceInput, company: FiscalCompany): Promise<DpsBuildResult> { const sequence = await this.sequences.next(input.companyId, input.environment); return this.buildWithSequence(input, company, sequence); }
  buildPreview(input: CanonicalInvoiceInput, company: FiscalCompany, sequence = 1): DpsBuildResult { return this.buildWithSequence(input, company, sequence); }
  private buildWithSequence(input: CanonicalInvoiceInput, company: FiscalCompany, sequence: number): DpsBuildResult {
    const series = normalizeDpsSeries(process.env.TAXAGENT_DPS_SERIES ?? '1');
    const id = buildDpsId(company.city_code, company.tax_id, series, sequence);
    const providerIdentity = normalizeTaxIdentity(company.tax_id);
    if (providerIdentity.kind !== 'CNPJ') throw new BadRequestException('TaxAgent company issuance currently requires a CNPJ prestador');
    const customerIdentity = normalizeTaxIdentity(input.customer.taxId);
    const issuedAt = formatNfseDateTimeUtc(input.issuedAt ?? new Date());
    const competence = input.competence ?? issuedAt.slice(0, 10);
    const serviceLocationCityCode = input.service.serviceLocationCityCode ?? input.customer.cityCode;
    const municipalTax = buildMunicipalTaxGroup(input.service, company.tax_regime);
    const ibsCbs = buildIbsCbsGroup(input.service, input.environment);
    if (ibsCbs && (!input.service.nbsCode || !/^[0-9]{9}$/.test(input.service.nbsCode))) throw new BadRequestException('IBS/CBS requires a 9-digit NBS 2.0 cNBS');
    const verifiedLayout = process.env.TAXAGENT_DPS_BUILDER_MODE === 'verified';
    const doc = { DPS: { '@_xmlns': 'http://www.sped.fazenda.gov.br/nfse', '@_versao': input.environment === 'test' ? '1.02' : '1.01', infDPS: {
      '@_Id': id,
      tpAmb: input.environment === 'production' ? 1 : 2,
      dhEmi: issuedAt,
      verAplic: 'TaxAgent_0.12',
      serie: series,
      nDPS: sequence,
      dCompet: competence,
      tpEmit: 1,
      ...(input.environment === 'test' ? { finNFSe: 0 } : {}),
      cLocEmi: company.city_code,
      prest: { CNPJ: providerIdentity.xmlValue, ...(company.municipal_registration ? { IM: company.municipal_registration } : {}), regTrib: buildRegularRegimeGroup(company.tax_regime) },
      toma: {
        [customerIdentity.kind]: customerIdentity.xmlValue,
        xNome: input.customer.name,
        ...(input.customer.address ? { end: {
          endNac: { cMun: input.customer.address.cityCode, CEP: input.customer.address.postalCode },
          xLgr: input.customer.address.street,
          nro: input.customer.address.number,
          xBairro: input.customer.address.district,
        } } : {}),
      },
      ...(input.environment === 'test' ? { indDest: 0 } : {}),
      serv: {
        locPrest: { cLocPrestacao: serviceLocationCityCode },
        cServ: input.environment === 'test'
          ? { cTribNac: input.service.nationalServiceCode, ...(input.service.nbsCode ? { cNBS: input.service.nbsCode } : {}), xDescServ: input.service.description }
          : { cTribNac: input.service.nationalServiceCode, xDescServ: input.service.description, ...(input.service.nbsCode ? { cNBS: input.service.nbsCode } : {}) },
      },
      valores: { vServPrest: { vServ: input.service.amount.toFixed(2) }, trib: municipalTax },
      ...(ibsCbs ? { IBSCBS: ibsCbs } : {}),
    } } };
    const builder = new XMLBuilder({ ignoreAttributes: false, format: false });
    return { xml: `<?xml version="1.0" encoding="UTF-8"?>${builder.build(doc)}`, id, sequence, series, verifiedLayout };
  }
}
