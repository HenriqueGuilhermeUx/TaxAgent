import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Detects newer official Produção Restrita XSD packages so the daily
 * schema-watch fails loudly when upstream publishes a new release
 * (e.g. NT009 release 4, expected 2026-12-24) instead of silently
 * validating against a superseded schema.
 *
 * Exit codes: 0 = pinned package is the latest announced (or the page
 * could not be read — warning only, gov.br flakiness must not mask the
 * real validation result); 1 = a newer package was announced.
 */

const DOC_PAGE =
  'https://www.gov.br/nfse/pt-br/biblioteca/documentacao-tecnica/producao-restrita/documentacao-tecnica-rtc-producao-restrita';

interface Registry {
  sources: { test: { id: string; schemaDate?: string; officialUrl?: string } };
}

async function main() {
  const registry = JSON.parse(
    await readFile(join(process.cwd(), 'schemas', 'registry.json'), 'utf8'),
  ) as Registry;
  const pinned = registry.sources.test.schemaDate;
  if (!pinned || !/^\d{8}$/.test(pinned)) {
    console.warn('::warning::schemas/registry.json sources.test.schemaDate missing/invalid; cannot detect newer official packages.');
    return;
  }

  let html: string;
  try {
    const response = await fetch(DOC_PAGE, {
      headers: { 'user-agent': 'TaxAgent-SchemaSync/0.12' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    html = await response.text();
  } catch (error) {
    console.warn(`::warning::Could not read official Produção Restrita documentation page (${error instanceof Error ? error.message : String(error)}); skipping newer-package detection this run.`);
    return;
  }

  const announced = new Set<string>();
  for (const match of html.matchAll(/Esquemas XSD Produ[çc][ãa]o Restrita\s+(\d{8})/gi)) announced.add(match[1]);
  for (const match of html.matchAll(/esquemas(?:_prod_restrita_|-xsd-producao-restrita-)(\d{8})\.zip/gi)) announced.add(match[1]);

  if (announced.size === 0) {
    console.warn('::warning::Official documentation page read, but no "Esquemas XSD Produção Restrita YYYYMMDD" package found; page layout may have changed. Review manually.');
    return;
  }

  const latest = [...announced].sort().at(-1)!;
  console.log(`Pinned Produção Restrita package: ${pinned} (${registry.sources.test.id}); latest announced upstream: ${latest}.`);
  if (latest > pinned) {
    console.error(
      `::error::Newer official Produção Restrita XSD package announced (${latest}) than the pinned one (${pinned}). ` +
        'Update schemas/registry.json (URL + CI-observed SHA-256 pin) and re-validate the DPS before homologating.',
    );
    process.exitCode = 1;
  }
}

void main();
