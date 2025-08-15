# Shopify Metafield Migration Tool

A Node.js script that copies and converts metafields between Shopify stores, with automatic legacy-to-structured metafield type conversion.

## Features

- ✅ **Legacy to Structured Conversion**: Automatically converts legacy metafield types (`string`, `integer`, `json_string`) to modern structured types
- ✅ **Product & Variant Support**: Copies metafields for both products and their variants
- ✅ **Collection-Based Migration**: Target specific collections instead of all products
- ✅ **Rate Limit Handling**: Built-in retry logic with exponential backoff for API rate limits
- ✅ **Environment Variable Support**: Secure credential management via `.env` files
- ✅ **Detailed Logging**: Shows exactly which metafields are being copied and their types

## Setup

1. **Install dependencies:**
```bash
npm install
```

2. **Configure credentials:**
```bash
cp .env.example .env
# Edit .env with your actual store credentials
```

3. **Create private apps in both stores:**
   - Go to Settings → Apps and sales channels → Develop apps
   - Create private apps with Admin API access
   - Enable permissions for: Products (read), Product variants (read), Metafields (read/write), Collections (read)

## Usage

### Copy from Collection
```bash
# Copy metafields from products in a specific collection
node index.js --collection=best-sellers-1
```

### Copy All Products (Limited)
```bash
# Copy metafields from all products (limited to first few for safety)
node index.js
```

### List Collections
```bash
# See available collections in source store
node index.js --list-collections
```

### Test Mode
```bash
# Process only 1 product for testing
node index.js --test
```

## Environment Variables

| Variable | Description |
|----------|-------------|
| `SOURCE_SHOP` | Source store domain (e.g., `source-store.myshopify.com`) |
| `SOURCE_ACCESS_TOKEN` | Admin API access token for source store |
| `DEST_SHOP` | Destination store domain |
| `DEST_ACCESS_TOKEN` | Admin API access token for destination store |
| `API_VERSION` | Shopify API version (default: `2024-01`) |

## Metafield Type Conversions

| Legacy Type | Structured Type | Notes |
|------------|----------------|-------|
| `string` | `single_line_text_field` or `multi_line_text_field` | Based on newline content |
| `integer` | `number_integer` | Direct conversion |
| `json_string` | `json` | With JSON validation |

## Notes

- Script matches products by handle between stores
- Only processes products that exist in both stores
- Skips products not found in source store
- Rate limiting: 500ms delay between products
- Automatic retry on 429 (rate limit) and 5xx errors

## Example Output

```
Starting metafield copy with LEGACY→STRUCTURED conversion for 'best-sellers-1' collection (3 products max)...

Processing: Liquid Lash Extensions™ Mascara
  Added converted product metafield: yotpo.reviews_count (single_line_text_field)
  Added converted variant metafield: thrive.category (single_line_text_field) to TVG284
  ✓ Metafields copied successfully
```
