/**
 * Adds the store data that the Figma design needs but the product CSV does not have:
 * metafields, metaobjects, compare-at price, description, footer menus and discount codes.
 *
 * Import the CSV first, then run:
 *   shopify store auth --store <store>.myshopify.com --scopes read_products,write_products,read_metaobject_definitions,write_metaobject_definitions,read_metaobjects,write_metaobjects,read_online_store_navigation,write_online_store_navigation,read_discounts,write_discounts
 *   node setup/store-data.mjs <store>.myshopify.com
 *
 * It can be run again: whatever exists already is updated or skipped.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const store = process.argv[2];
if (!/^[a-z0-9-]+\.myshopify\.com$/.test(store || '')) {
  console.error('Usage: node setup/store-data.mjs <store>.myshopify.com');
  process.exit(1);
}
const work = mkdtempSync(join(tmpdir(), 'loomhaus-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));

/** Runs one Admin API operation through the Shopify CLI. Files avoid shell quoting problems. */
function api(query, variables = {}) {
  const [queryFile, variableFile, outputFile] = ['query.graphql', 'variables.json', 'output.json'].map((name) => join(work, name));
  writeFileSync(queryFile, query);
  writeFileSync(variableFile, JSON.stringify(variables));
  const quote = (path) => `"${path}"`;
  const run = spawnSync(
    ['shopify store execute --json --no-input --allow-mutations', `--store ${store}`, `--query-file ${quote(queryFile)}`, `--variable-file ${quote(variableFile)}`, `--output-file ${quote(outputFile)}`].join(' '),
    { shell: true, encoding: 'utf8' }
  );
  if (run.status !== 0) throw new Error(run.stderr || run.stdout);
  const result = JSON.parse(readFileSync(outputFile, 'utf8'));
  return result.data ?? result;
}

/** Runs a mutation and stops on user errors, except the "already exists" kind. */
function mutate(label, query, variables) {
  const payload = Object.values(api(query, variables))[0];
  const errors = (payload.userErrors || []).filter((error) => !/taken|exists|in use|unique|already/i.test(`${error.code} ${error.message}`));
  if (errors.length) throw new Error(`${label}: ${JSON.stringify(errors)}`);
  console.log(payload.userErrors?.length ? 'exists ' : 'done   ', label);
  return payload;
}

const product = (handle) => {
  const found = api(`query ($handle: String!) { productByIdentifier(identifier: { handle: $handle }) { id variants(first: 50) { nodes { id } } } }`, { handle }).productByIdentifier;
  if (!found) throw new Error(`Product "${handle}" not found. Import the CSV first.`);
  return found;
};

// 1. Metaobject definitions
const text = (key, name) => ({ key, name, type: 'single_line_text_field' });
const definitions = {
  loomhaus_highlight: ['Highlight', 'title', [text('title', 'Title'), text('text', 'Text'), text('link_label', 'Link label'), { key: 'link_url', name: 'Link', type: 'url' }]],
  loomhaus_size_ribbon: ['Size ribbon', 'label', [text('size', 'Size'), text('label', 'Label')]],
  loomhaus_offer: ['Offer', 'code', [text('code', 'Discount code'), { key: 'discount_percentage', name: 'Discount %', type: 'number_integer' }, text('description', 'Description')]],
  loomhaus_swatch: ['Colour swatch', 'name', [text('name', 'Colour name'), { key: 'color', name: 'Colour', type: 'color' }]],
};
const definitionIds = {};
for (const [type, [name, displayNameKey, fieldDefinitions]] of Object.entries(definitions)) {
  mutate(`metaobject definition ${type}`, `mutation ($definition: MetaobjectDefinitionCreateInput!) { metaobjectDefinitionCreate(definition: $definition) { metaobjectDefinition { id } userErrors { code message } } }`, {
    definition: { type, name, displayNameKey, access: { storefront: 'PUBLIC_READ' }, fieldDefinitions },
  });
  definitionIds[type] = api(`query ($type: String!) { metaobjectDefinitionByType(type: $type) { id } }`, { type }).metaobjectDefinitionByType.id;
}

// 2. Metaobject entries
const entry = (type, handle, fields) =>
  mutate(`${type} / ${handle}`, `mutation ($handle: MetaobjectHandleInput!, $metaobject: MetaobjectUpsertInput!) { metaobjectUpsert(handle: $handle, metaobject: $metaobject) { metaobject { id } userErrors { code message } } }`, {
    handle: { type, handle },
    metaobject: { fields: Object.entries(fields).map(([key, value]) => ({ key, value: String(value) })) },
  }).metaobject.id;

entry('loomhaus_swatch', 'black', { name: 'Black', color: '#1e1e1e' });
entry('loomhaus_swatch', 'white', { name: 'White', color: '#ffffff' });
const highlight = entry('loomhaus_highlight', 'keeps-its-shape', { title: 'Keeps its shape after 50+ washes', text: 'Heavyweight 320 GSM cotton, tested in our lab.', link_label: 'See test results' });
const ribbons = [entry('loomhaus_size_ribbon', 'most-ordered', { size: 'S', label: 'Most Ordered' }), entry('loomhaus_size_ribbon', 'best-fit', { size: 'L', label: 'Best Fit' })];
const offers = [
  entry('loomhaus_offer', 'loom10', { code: 'LOOM10', discount_percentage: 10, description: 'Use code LOOM10 for 10% off' }),
  entry('loomhaus_offer', 'loom15', { code: 'LOOM15', discount_percentage: 15, description: 'Buy 2, code LOOM15 for 15% off' }),
];

// 3. Product metafield definitions
const metafieldDefinition = (key, name, type, metaobjectType) =>
  mutate(`metafield definition loomhaus.${key}`, `mutation ($definition: MetafieldDefinitionInput!) { metafieldDefinitionCreate(definition: $definition) { createdDefinition { id } userErrors { code message } } }`, {
    definition: { name, namespace: 'loomhaus', key, type, ownerType: 'PRODUCT', pin: true, validations: metaobjectType ? [{ name: 'metaobject_definition_id', value: definitionIds[metaobjectType] }] : [] },
  });
metafieldDefinition('badge', 'Badge', 'single_line_text_field');
metafieldDefinition('highlight', 'Highlight', 'metaobject_reference', 'loomhaus_highlight');
metafieldDefinition('size_ribbons', 'Size ribbons', 'list.metaobject_reference', 'loomhaus_size_ribbon');
metafieldDefinition('offers', 'Offers', 'list.metaobject_reference', 'loomhaus_offer');
for (const key of ['rating', 'rating_count']) {
  mutate(`standard metafield reviews.${key}`, `mutation ($key: String!) { standardMetafieldDefinitionEnable(ownerType: PRODUCT, namespace: "reviews", key: $key) { createdDefinition { id } userErrors { code message } } }`, { key });
}

// 4. Product values from Figma
const featured = product('classic-varsity-top');
const field = (namespace, key, type, value) => ({ ownerId: featured.id, namespace, key, type, value });
mutate('Classic Varsity Top metafields', `mutation ($metafields: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $metafields) { metafields { id } userErrors { code message } } }`, {
  metafields: [
    field('loomhaus', 'badge', 'single_line_text_field', 'Loomhaus #1 Everyday Top'),
    field('loomhaus', 'highlight', 'metaobject_reference', highlight),
    field('loomhaus', 'size_ribbons', 'list.metaobject_reference', JSON.stringify(ribbons)),
    field('loomhaus', 'offers', 'list.metaobject_reference', JSON.stringify(offers)),
    field('reviews', 'rating', 'rating', JSON.stringify({ value: '4.6', scale_min: '1.0', scale_max: '5.0' })),
    field('reviews', 'rating_count', 'number_integer', '1240'),
  ],
});
mutate('Classic Varsity Top compare-at price', `mutation ($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { code message } } }`, {
  productId: featured.id,
  variants: featured.variants.nodes.map(({ id }) => ({ id, compareAtPrice: '400.00' })),
});
mutate('Navy Sports Jacket description', `mutation ($product: ProductUpdateInput!) { productUpdate(product: $product) { userErrors { message } } }`, {
  product: { id: product('navy-sport-jacket').id, descriptionHtml: '<p>Long-sleeved navy waterproof jacket in thin polyester with a soft mesh inside. Keeps you dry in all weather.</p>' },
});

// 5. Footer menus. The CSV has no collections or pages, so change these links in the admin when there are some.
const menu = (title, handle, links) =>
  mutate(`menu ${handle}`, `mutation ($title: String!, $handle: String!, $items: [MenuItemCreateInput!]!) { menuCreate(title: $title, handle: $handle, items: $items) { menu { id } userErrors { code message } } }`, {
    title,
    handle,
    items: links.map((label) => ({ title: label, type: 'HTTP', url: title.endsWith('Shop') ? '/collections/all' : '/pages/contact' })),
  });
menu('Loomhaus Shop', 'loomhaus-shop', ['Women', 'Men', 'New arrivals', 'Bestsellers']);
menu('Loomhaus Help', 'loomhaus-help', ['Shipping', 'Returns', 'Size guide', 'Contact us']);

// 6. Discount codes, so the codes on the offer cards work at checkout
const discount = (code, percentage, options) =>
  mutate(`discount ${code}`, `mutation ($discount: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $discount) { codeDiscountNode { id } userErrors { code message } } }`, {
    discount: { title: code, code, startsAt: new Date().toISOString(), context: { all: 'ALL' }, customerGets: { value: { percentage }, items: { all: true } }, ...options },
  });
discount('LOOM10', 0.1, { appliesOncePerCustomer: true });
discount('LOOM15', 0.15, { minimumRequirement: { quantity: { greaterThanOrEqualToQuantity: '2' } } });

console.log('\nStore data is ready.');
