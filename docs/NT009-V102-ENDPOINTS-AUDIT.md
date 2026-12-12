# NT009 v1.02 — auditoria de endpoints Sefin/ADN v2 (12/12/2026)

Auditoria somente leitura. Nenhum comportamento de produção foi alterado por este documento.

## Fatos oficiais

- Releases 1, 2 e 3 da NT009 entraram em **Produção em 08/12/2026** (Release 3 em Produção Restrita em 07/12).
- Layout/schema NT009 = **versão 1.02**, disponível em **endpoints novos**:
  - Sefin Nacional (v2): `https://sefin.nfse.gov.br/v2/docs/index`
  - ADN (v2): `https://adn.nfse.gov.br/v2/docs/index.html`
- Os endpoints v2 aceitam **exclusivamente documentos 1.02**.
- Endpoints atuais permanecem durante a transição aceitando **1.01 (NT004 + NT007)**; descontinuação será anunciada em NT específica. Adequação integral recomendada até **01/01/2027**.
- **Release 4** prevista para **24/12/2026** (Produção Restrita e Produção).
- Documentação de homologação: NT009 v1.02, Anexos I/II Produção Restrita 1.02 de 20261208, Esquemas XSD Produção Restrita 20261208.

Fontes:
- https://www.gov.br/nfse/pt-br/noticias/releases-1-2-e-3-em-producao
- https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/documentacao-tecnica-rtc-producao-restrita
- https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/atualizacoes-e-implantacoes/cronograma-das-releases-da-nota-tecnica-009

## Onde o TaxAgent está hoje

| Superfície | Hoje | Observação |
|---|---|---|
| Registry `sources.test` | XSD Produção Restrita 20261208 (v1.02) após esta PR | URL oficial confirmada na página de documentação; SHA-256 observado do pacote oficial em 12/12/2026 e pinado; DPS fixture validada contra `DPS_v1.02.xsd` |
| Registry `sources.production` | `nfse-production-v1.01-20260209` (NT004) | Não promovido nesta PR — decisão de homologação |
| DPS builder (`src/xml-engine/dps-builder.service.ts`) | `versao="1.02"` em `test`, `"1.01"` em `production` após esta PR | Layout IBSCBS já era isolado por ambiente |
| Event builder (`src/xml-engine/event-builder.service.ts`) | idem | Cancelamento 101101 |
| Endpoint policy (`src/providers/nfse-national/nfse-endpoints.ts`) | oficial = `sefin.producaorestrita.nfse.gov.br/API/SefinNacional` (test) e `sefin.nfse.gov.br/SefinNacional` (production) | **Caminhos v2 ainda não são reconhecidos como oficiais** — configurar `NFSE_*_BASE_URL` para `/v2` hoje é recusado como endpoint não confiável (proteção do certificado A1), salvo `TAXAGENT_ALLOW_CUSTOM_NFSE_ENDPOINTS=true` |
| `.env.example` | `NFSE_TEST_BASE_URL=.../API/SefinNacional`, `NFSE_PRODUCTION_BASE_URL=.../SefinNacional`, ADN sem `/v2` | Idem |
| ADN (parâmetros/contribuintes) | hosts `adn[.producaorestrita].nfse.gov.br` sem prefixo de versão | ADN v2 de produção é `adn.nfse.gov.br/v2`; equivalente de Produção Restrita não confirmado nas fontes lidas |
| Atestações de conformidade (`schemas/conformance/`) | vinculadas ao `schema_id` ativo | Trocar o id de `test` invalida a atestação de test até regenerar (fail-closed, esperado) |

## O que falta para homologar no caminho v2 (decisão do Henrique)

2. **Confirmar os caminhos v2 de Produção Restrita** (Sefin e ADN) na documentação oficial/Swagger — as fontes lidas só confirmam os de produção (`/v2`).
3. **Reconhecer os caminhos v2 como oficiais** em `nfse-endpoints.ts` (allowlist por ambiente) + testes em `tests/nfse-endpoints.test.ts`, mantendo a recusa de endpoint não oficial para o A1. Não feito nesta PR porque muda a política de confiança do certificado e depende do item 2.
4. **Regenerar as atestações** de conformidade DPS/evento de `test` contra o schema 20261208.
5. **Teste real em Produção Restrita com o certificado A1 do CNPJ de Mogi** (passo do Henrique; nenhum certificado neste repo/PR): emissão DPS 1.02 no endpoint v2 de homologação + evento de cancelamento.
6. Só depois: promover `sources.production` e o `versao` de produção para 1.02, junto da troca de base URL para v2 — janela até 01/01/2027, observando a Release 4 (24/12/2026), que o schema-watch agora detecta.

## Riscos

- O nome do pacote mudou de padrão (`esquemas-xsd-producao-restrita-20261208.zip`); a URL antiga de outubro provavelmente saiu do ar, o que explica a falha do schema-watch em 11/12. O sync agora explica 404 e o vigia detecta pacote novo na página oficial.
- Layout 1.02 mudou a DPS: `finNFSe` e `indDest` obrigatórios em `infDPS` (`indDest` saiu do grupo IBSCBS). Builder de test ajustado e fixture validada contra o XSD; produção segue 1.01 intacta.
- Homologar contra 1.01 (endpoints atuais) continua possível na transição, mas valida o caminho que será descontinuado.
