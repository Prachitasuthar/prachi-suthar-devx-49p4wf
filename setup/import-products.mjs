/**
 * Creates the products from the CSV through the Shopify Admin API.
 *
 *   shopify store auth --store <store>.myshopify.com --scopes read_products,write_products,read_publications,write_publications
 *   node setup/import-products.mjs <file.csv> <store>.myshopify.com         check the file only
 *   node setup/import-products.mjs <file.csv> <store>.myshopify.com --run   create the products
 *
 * Titles, sizes, colours, prices and photos are used exactly as they are in the CSV.
 * A product whose handle is already in the store is skipped, never changed.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [csvPath, store, flag] = process.argv.slice(2);
if (!csvPath || !/^[a-z0-9-]+\.myshopify\.com$/.test(store || '')) {
  console.error('Usage: node setup/import-products.mjs <file.csv> <store>.myshopify.com [--run]');
  process.exit(1);
}

// 1. Read the CSV. Each row is one variant, and rows with the same handle are one product.
const rows = readFileSync(csvPath, 'utf8')
  .replace(/^\ufeff/, '')
  .trim()
  .split(/\r?\n/)
  .slice(1)
  .map((line) => line.split(','));
if (rows.some((row) => row.length !== 10)) throw new Error('Every row should have 10 columns.');

const products = new Map();
for (const [handle, title, , size, , color, price, image, , variantImage] of rows) {
  if (!products.has(handle)) products.set(handle, { handle, title, images: [], variants: [] });
  const product = products.get(handle);
  if (image) product.images.push(image);
  product.variants.push({ size, color, price, image: variantImage });
}

// 2. Turn each product into the shape the productSet mutation expects.
const file = (url) => ({ originalSource: url, contentType: 'IMAGE' });
const option = (name, position, values) => ({ name, position, values: [...new Set(values)].map((value) => ({ name: value })) });

const inputs = [...products.values()].map(({ handle, title, images, variants }) => ({
  handle,
  title,
  status: 'ACTIVE',
  productOptions: [
    option('Size', 1, variants.map((variant) => variant.size)),
    option('Color', 2, variants.map((variant) => variant.color)),
  ],
  files: images.map(file),
  variants: variants.map(({ size, color, price, image }) => ({
    optionValues: [
      { optionName: 'Size', name: size },
      { optionName: 'Color', name: color },
    ],
    price,
    file: file(image),
    // The CSV has no stock numbers, so stock is not counted.
    inventoryItem: { tracked: false },
  })),
}));
console.log(`${inputs.length} products, ${rows.length} variants in the CSV`);

if (flag !== '--run') {
  console.log('Checked only. Add --run to create the products.');
  process.exit();
}

// 3. Send them. The Shopify CLI is signed in to the store, so no password or key is kept here.
const work = mkdtempSync(join(tmpdir(), 'loomhaus-import-'));

function api(query, variables = {}) {
  const [queryFile, variableFile, outputFile] = ['query.graphql', 'variables.json', 'output.json'].map((name) => join(work, name));
  writeFileSync(queryFile, query);
  writeFileSync(variableFile, JSON.stringify(variables));
  const run = spawnSync(
    `shopify store execute --json --no-input --allow-mutations --store ${store} --query-file "${queryFile}" --variable-file "${variableFile}" --output-file "${outputFile}"`,
    { shell: true, encoding: 'utf8' }
  );
  if (run.status !== 0) throw new Error(run.stderr || run.stdout);
  const result = JSON.parse(readFileSync(outputFile, 'utf8'));
  return result.data ?? result;
}

function check({ userErrors }) {
  if (userErrors.length) throw new Error(userErrors.map((error) => error.message).join(', '));
}

const current = api('{ products(first: 250) { nodes { handle } } publications(first: 20) { nodes { id name } } }');
const existing = new Set(current.products.nodes.map((product) => product.handle));
const onlineStore = current.publications.nodes.find((publication) => publication.name === 'Online Store');
if (!onlineStore) throw new Error('The Online Store sales channel was not found.');

for (const input of inputs) {
  if (existing.has(input.handle)) {
    console.log('exists, skipped', input.handle);
    continue;
  }
  const { productSet } = api(
    `mutation ($input: ProductSetInput!) {
      productSet(synchronous: true, input: $input) { product { id } userErrors { message } }
    }`,
    { input }
  );
  check(productSet);

  // A new product is hidden until it is published to the Online Store.
  const { publishablePublish } = api(
    `mutation ($id: ID!, $input: [PublicationInput!]!) {
      publishablePublish(id: $id, input: $input) { userErrors { message } }
    }`,
    { id: productSet.product.id, input: [{ publicationId: onlineStore.id }] }
  );
  check(publishablePublish);
  console.log('created', input.handle);
}
