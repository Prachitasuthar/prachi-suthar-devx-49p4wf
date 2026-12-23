/**
 * Adds the store data that the Figma design needs but the product CSV does not have:
 * metafields, metaobjects, compare-at price, description, footer menus and discount codes.
 *
 * Import the CSV first, then run:
 *   shopify store auth --store <store>.myshopify.com --scopes read_products,write_products,read_metaobject_definitions,write_metaobject_definitions,read_metaobjects,write_metaobjects,read_online_store_navigation,write_online_store_navigation,read_discounts,write_discounts
 *   node setup/store-data.mjs <store>.myshopify.com
 *
 * It can be run again: whatever exists already is updated or skipped. It removes nothing.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const store = process.argv[2];
if (!/^[a-z0-9-]+\.myshopify\.com$/.test(store || '')) {
  console.error('Usage: node setup/store-data.mjs <store>.myshopify.com');
  process.exit(1);
}
const work = join(tmpdir(), 'loomhaus-store-data');
mkdirSync(work, { recursive: true });

/** Runs one Admin API request through the Shopify CLI. Files avoid shell quoting problems. */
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

/**
 * Mutations are queued and sent together as one aliased request, because each
 * CLI call takes seconds. Returns the payloads in the order they were queued.
 */
let queue = [];
const add = (label, field, args, selection = '') => queue.push({ label, field, args, selection });

function send() {
  const jobs = queue;
  queue = [];
  const variables = {};
  const declarations = [];
  const fields = jobs.map(({ field, args, selection }, index) => {
    const list = Object.entries(args).map(([name, [type, value]]) => {
      variables[`${name}${index}`] = value;
      declarations.push(`$${name}${index}: ${type}`);
      return `${name}: $${name}${index}`;
    });
    // productUpdate is the one mutation here whose errors have no code.
    const code = field === 'productUpdate' ? '' : 'code';
    return `m${index}: ${field}(${list.join(', ')}) { ${selection} userErrors { ${code} message } }`;
  });
  const data = api(`mutation (${declarations.join(', ')}) { ${fields.join('\n')} }`, variables);

  const failures = [];
  const payloads = jobs.map(({ label }, index) => {
    const payload = data[`m${index}`];
    const errors = payload.userErrors.filter((error) => !/taken|exists|in use|unique|already/i.test(`${error.code} ${error.message}`));
    if (errors.length) failures.push(`${label}: ${JSON.stringify(errors)}`);
    console.log(errors.length ? 'FAILED ' : payload.userErrors.length ? 'exists ' : 'done   ', label);
    return payload;
  });
  if (failures.length) throw new Error(failures.join('\n'));
  return payloads;
}

// 1. Metaobject definitions
const text = (key, name) => ({ key, name, type: 'single_line_text_field' });
const definitions = {
  loomhaus_highlight: ['Highlight', 'title', [text('title', 'Title'), text('text', 'Text'), text('link_label', 'Link label'), { key: 'link_url', name: 'Link', type: 'url' }]],
  loomhaus_size_ribbon: ['Size ribbon', 'label', [text('size', 'Size'), text('label', 'Label')]],
  loomhaus_offer: ['Offer', 'code', [text('code', 'Discount code'), { key: 'discount_percentage', name: 'Discount %', type: 'number_integer' }, text('description', 'Description')]],
  loomhaus_swatch: ['Colour swatch', 'name', [text('name', 'Colour name'), { key: 'color', name: 'Colour', type: 'color' }]],
};
for (const [type, [name, displayNameKey, fieldDefinitions]] of Object.entries(definitions)) {
  add(`metaobject definition ${type}`, 'metaobjectDefinitionCreate', {
    definition: ['MetaobjectDefinitionCreateInput!', { type, name, displayNameKey, access: { storefront: 'PUBLIC_READ' }, fieldDefinitions }],
  });
}
send();

const found = api(`{
  ${Object.keys(definitions).map((type) => `${type}: metaobjectDefinitionByType(type: "${type}") { id }`).join('\n')}
  featured: productByIdentifier(identifier: { handle: "classic-varsity-top" }) { id variants(first: 50) { nodes { id } } }
  navy: productByIdentifier(identifier: { handle: "navy-sport-jacket" }) { id }
}`);
if (!found.featured || !found.navy) throw new Error('Products not found. Import the CSV first.');

// 2. Metaobject entries and product metafield definitions
const entry = (type, handle, fields) =>
  add(
    `${type} / ${handle}`,
    'metaobjectUpsert',
    {
      handle: ['MetaobjectHandleInput!', { type, handle }],
      metaobject: ['MetaobjectUpsertInput!', { fields: Object.entries(fields).map(([key, value]) => ({ key, value: String(value) })) }],
    },
    'metaobject { id }'
  );
entry('loomhaus_highlight', 'keeps-its-shape', { title: 'Keeps its shape after 50+ washes', text: 'Heavyweight 320 GSM cotton, tested in our lab.', link_label: 'See test results' });
entry('loomhaus_size_ribbon', 'most-ordered', { size: 'S', label: 'Most Ordered' });
entry('loomhaus_size_ribbon', 'best-fit', { size: 'L', label: 'Best Fit' });
entry('loomhaus_offer', 'loom10', { code: 'LOOM10', discount_percentage: 10, description: 'Use code LOOM10 for 10% off' });
entry('loomhaus_offer', 'loom15', { code: 'LOOM15', discount_percentage: 15, description: 'Buy 2, code LOOM15 for 15% off' });
entry('loomhaus_swatch', 'black', { name: 'Black', color: '#1e1e1e' });
entry('loomhaus_swatch', 'white', { name: 'White', color: '#ffffff' });

const metafieldDefinition = (key, name, type, metaobjectType) =>
  add(`metafield definition loomhaus.${key}`, 'metafieldDefinitionCreate', {
    definition: [
      'MetafieldDefinitionInput!',
      { name, namespace: 'loomhaus', key, type, ownerType: 'PRODUCT', pin: true, validations: metaobjectType ? [{ name: 'metaobject_definition_id', value: found[metaobjectType].id }] : [] },
    ],
  });
metafieldDefinition('badge', 'Badge', 'single_line_text_field');
metafieldDefinition('highlight', 'Highlight', 'metaobject_reference', 'loomhaus_highlight');
metafieldDefinition('size_ribbons', 'Size ribbons', 'list.metaobject_reference', 'loomhaus_size_ribbon');
metafieldDefinition('offers', 'Offers', 'list.metaobject_reference', 'loomhaus_offer');
for (const key of ['rating', 'rating_count']) {
  add(`standard metafield reviews.${key}`, 'standardMetafieldDefinitionEnable', {
    ownerType: ['MetafieldOwnerType!', 'PRODUCT'],
    namespace: ['String', 'reviews'],
    key: ['String', key],
  });
}
const [highlight, mostOrdered, bestFit, loom10, loom15] = send().map((payload) => payload.metaobject?.id);

// 3. Product values from Figma
const field = (namespace, key, type, value) => ({ ownerId: found.featured.id, namespace, key, type, value });
add('Classic Varsity Top metafields', 'metafieldsSet', {
  metafields: [
    '[MetafieldsSetInput!]!',
    [
      field('loomhaus', 'badge', 'single_line_text_field', 'Loomhaus #1 Everyday Top'),
      field('loomhaus', 'highlight', 'metaobject_reference', highlight),
      field('loomhaus', 'size_ribbons', 'list.metaobject_reference', JSON.stringify([mostOrdered, bestFit])),
      field('loomhaus', 'offers', 'list.metaobject_reference', JSON.stringify([loom10, loom15])),
      field('reviews', 'rating', 'rating', JSON.stringify({ value: '4.6', scale_min: '1.0', scale_max: '5.0' })),
      field('reviews', 'rating_count', 'number_integer', '1240'),
    ],
  ],
});
add('Classic Varsity Top compare-at price', 'productVariantsBulkUpdate', {
  productId: ['ID!', found.featured.id],
  variants: ['[ProductVariantsBulkInput!]!', found.featured.variants.nodes.map(({ id }) => ({ id, compareAtPrice: '400.00' }))],
});
add('Navy Sports Jacket description', 'productUpdate', {
  product: ['ProductUpdateInput!', { id: found.navy.id, descriptionHtml: '<p>Long-sleeved navy waterproof jacket in thin polyester with a soft mesh inside. Keeps you dry in all weather.</p>' }],
});

// 4. Footer menus. The CSV has no collections or pages, so change these links in the admin when there are some.
const menu = (title, handle, url, links) =>
  add(`menu ${handle}`, 'menuCreate', {
    title: ['String!', title],
    handle: ['String!', handle],
    items: ['[MenuItemCreateInput!]!', links.map((label) => ({ title: label, type: 'HTTP', url }))],
  });
menu('Loomhaus Shop', 'loomhaus-shop', '/collections/all', ['Women', 'Men', 'New arrivals', 'Bestsellers']);
menu('Loomhaus Help', 'loomhaus-help', '/pages/contact', ['Shipping', 'Returns', 'Size guide', 'Contact us']);

// 5. Discount codes, so the codes on the offer cards work at checkout
const discount = (code, percentage, options) =>
  add(`discount ${code}`, 'discountCodeBasicCreate', {
    basicCodeDiscount: [
      'DiscountCodeBasicInput!',
      { title: code, code, startsAt: new Date().toISOString(), context: { all: 'ALL' }, customerGets: { value: { percentage }, items: { all: true } }, ...options },
    ],
  });
discount('LOOM10', 0.1, { appliesOncePerCustomer: true });
discount('LOOM15', 0.15, { minimumRequirement: { quantity: { greaterThanOrEqualToQuantity: '2' } } });
send();

console.log('\nStore data is ready.');
