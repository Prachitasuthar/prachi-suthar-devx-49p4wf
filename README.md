# Loomhaus homepage

Everything built for the assignment has the `loomhaus-` prefix. The other files are the unchanged Horizon theme, except `layout/theme.liquid`, `templates/index.json`, `templates/product.json`, `snippets/price.liquid` (price format), the header and footer groups, and the added "Loomhaus cart rule" theme settings.

| Part | Section | Styles / script |
| --- | --- | --- |
| Announcement bar, header | `loomhaus-announcement`, `loomhaus-header` | `loomhaus-header.css` |
| Banner, marquee | `loomhaus-hero`, `loomhaus-marquee` | `loomhaus-hero.css` |
| Product grid | `loomhaus-product-grid` | `loomhaus-grid.css` |
| Quick view | `loomhaus-quick-view` | `loomhaus-quick-view.css`, `loomhaus-product.js` |
| Featured product, product page | `loomhaus-featured-product` | `loomhaus-featured.css`, `loomhaus-product.js` |
| Cart drawer | `loomhaus-cart-drawer` | `loomhaus-cart.css`, `loomhaus-cart.js` |
| Footer | `loomhaus-footer` | `loomhaus-footer.css` |

## Data model

| Data | Where it lives |
| --- | --- |
| Compare-at price, description | Shopify product fields |
| Rating, review count | Standard metafields `reviews.rating`, `reviews.rating_count` |
| Badge | Metafield `loomhaus.badge` |
| Highlight box | Metafield `loomhaus.highlight` to metaobject `loomhaus_highlight` |
| Size ribbons | Metafield `loomhaus.size_ribbons` to a list of `loomhaus_size_ribbon` |
| Offer cards | Metafield `loomhaus.offers` to a list of `loomhaus_offer` |
| Colour swatches | Metaobject `loomhaus_swatch`, found by its handle (`black`, `white`) |

This data is edited in the Shopify admin: products, Content > Metaobjects, and Content > Menus.

## How it works

- **Cart:** each request to the Cart AJAX API also returns the drawer section's HTML, which replaces the panel. Liquid formats every price through one snippet, `loomhaus-price`.
- **Auto-add rule:** product, colour and size are in Theme settings > Loomhaus cart rule. The added line has a hidden `_auto_added` property, so it is never confused with the same product added by the shopper. It leaves the cart with the last matching item.
- **Quick view:** `/products/<handle>?section_id=loomhaus-quick-view` returns the product's popup content.
- **First variant:** `loomhaus-start-variant` picks the variant shown first, so the photo fits the name: a colour in the title (Floral **White** Top) wins. The banner takes its photo, name, colour and price from one product.
- **Gallery:** the featured product shows every product photo. The section's "Photos" setting can show one photo per colour instead.
- **Variants:** Liquid prints a JSON list with prices, save percentage and offer prices already worked out. The script only swaps text.

## Setup scripts

The theme does not use these. They filled the store once, through the Shopify CLI, and hold no passwords or keys.

1. `setup/import-products.mjs` creates the products from the CSV and skips any that already exist.
2. `setup/store-data.mjs` adds what the CSV does not have: metafields, metaobjects, compare-at price, footer menus and discount codes.
