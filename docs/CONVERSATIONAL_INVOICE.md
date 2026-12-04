# Emissão por mensagem ou áudio (Conversational Invoice)

> "Emite uma nota de 2.500 reais para a Padaria Bom Pão LTDA, CNPJ 11.222.333/0001-81, de consultoria empresarial referente a novembro, sem retenção de ISS."

O TaxAgent entende o pedido em português (digitado, transcrito do WhatsApp ou gravado no navegador), pergunta **só o que falta**, mostra um resumo e só depois de um **"sim" explícito** entrega o pedido ao Fiscal Autopilot. Todos os gates existentes continuam valendo: classificação do serviço, Tax Decision, readiness, A1, schemas e transmission permits.

## Princípios

1. **Nenhuma IA decide campo fiscal.** A transcrição de áudio pode usar um provedor de speech-to-text; a interpretação do texto é um parser determinístico (`invoice-message-parser.ts`).
2. **Nunca chuta.** Dois valores na mesma frase, CNPJ com dígito inválido, dois clientes com o mesmo nome ou competência no futuro viram pergunta, não suposição.
3. **Confirmação obrigatória.** O rascunho devolve `autopilot_request` + `confirmation_hash` (SHA-256 do pedido canônico). O `/confirm` recusa qualquer pedido diferente do que foi mostrado.
4. **Áudio não é armazenado.** Só o SHA-256 e o tamanho voltam para a trilha.
5. **Mesmas restrições do Autopilot**: hoje apenas `environment=test` (Produção Restrita).

## O que o parser entende

| Campo | Exemplos aceitos |
|---|---|
| Valor | `R$ 2.500,00`, `2500 reais`, `nota de 2500 para…`, `dois mil e quinhentos reais`, `1,5 mil`, `3 mil reais e 50 centavos` |
| Tomador | `CNPJ 11.222.333/0001-81`, `cnpj 11 222 333 0001 81` (ditado), CNPJ alfanumérico `12.ABC.345/01DE-35`, `CPF 529.982.247-25` |
| Nome | `para a Padaria Bom Pão LTDA`, `pra Acme`, `cliente Beta` (cliente salvo é reutilizado) |
| Serviço | `de consultoria empresarial`, `pelo serviço de assessoria…`, `referente a manutenção de jardim` |
| Competência | `referente a novembro` (último dia do mês; mês atual = hoje), `mês passado`, `competência 10/2026`, `05/11/2026` |
| Retenção ISS | `sem retenção`, `ISS não retido`, `com retenção pelo tomador`, `retenção pelo intermediário` |

Cancelamento por mensagem **não** é aceito nesta versão.

## API

Todas exigem API key (`invoices:write`) da mesma Company/ambiente.

### `POST /v1/fiscal/conversational/draft`

```json
{
  "company_id": "comp_...",
  "environment": "test",
  "message": "Emite uma nota de 2.500 reais para a Padaria Bom Pão LTDA, CNPJ 11.222.333/0001-81, de consultoria empresarial referente a novembro, sem retenção de ISS.",
  "answers": { "customer_city_code": "3530607" }
}
```

Respostas possíveis (`status`):

- `needs_input` → `questions[]` com `field` e `prompt` (e `options` quando há clientes parecidos). Reenvie a mesma mensagem com `answers`.
- `ready_to_confirm` → `summary` (texto para mostrar/ler ao usuário), `autopilot_request`, `confirmation_hash`.
- `not_an_invoice_request` → orientação para reformular.

### `POST /v1/fiscal/conversational/draft/audio`

`multipart/form-data` com `audio` (ogg/opus do WhatsApp, m4a, mp3, webm, wav; até 10 MB), `company_id`, `environment`. Devolve o mesmo rascunho + `transcript`.

### `POST /v1/fiscal/conversational/confirm`

Header `Idempotency-Key`. Corpo: `{ "autopilot_request": {...}, "confirmation_hash": "..." }` exatamente como vieram do rascunho. Retorna o Fiscal Intent; se o Autopilot ainda tiver uma pergunta (ex.: tipo de serviço), siga com `POST /v1/fiscal/autopilot/:id/answer`.

### `GET /v1/fiscal/conversational/capabilities`

Mostra se o áudio está habilitado e qual modelo de transcrição está ativo.

### Página `GET /v1/fiscal/conversational/app`

Cliente web mínimo (texto + gravador de voz). A API key fica só na memória da aba. Requer HTTPS para o microfone.

## Configuração do áudio

```env
TAXAGENT_TRANSCRIPTION_PROVIDER=openai   # disabled | openai | mock
TAXAGENT_TRANSCRIPTION_API_KEY=...       # ou OPENAI_API_KEY
TAXAGENT_TRANSCRIPTION_MODEL=whisper-1
```

Somente `api.openai.com` é aceito, a menos que `TAXAGENT_TRANSCRIPTION_ALLOW_CUSTOM_ENDPOINT=true` (mesma política do OCR).

## Canais sugeridos

- **WhatsApp** (SmartBots/Staff): o bot recebe a nota de voz, chama `/draft/audio`, responde com o `summary` e, no "sim", chama `/confirm`.
- **Staff (app)**: reaproveita o gravador de voz existente e a confirmação humana obrigatória do Smart Inbox.
- **ERPs/SaaS**: campo de texto livre "o que você quer faturar?" com o mesmo fluxo.

## Próximos passos

- Respostas por áudio sintetizado (TTS) do resumo para o canal WhatsApp.
- "Repetir a última nota do cliente X" usando o histórico de Fiscal Intents.
- Lote: "emite as notas mensais de todos os contratos ativos".
- Cancelamento conversacional com o mesmo padrão de confirmação e o safety gate de eventos.
