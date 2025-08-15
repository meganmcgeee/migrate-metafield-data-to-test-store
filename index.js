// Optional: load env vars from .env if present
try { require('dotenv').config(); } catch (_) {}

const API_VERSION = process.env.API_VERSION || '2024-01';

// Configuration for both stores - requires environment variables
const config = {
  source: {
    shopDomain: process.env.SOURCE_SHOP,
    accessToken: process.env.SOURCE_ACCESS_TOKEN
  },
  destination: {
    shopDomain: process.env.DEST_SHOP,
    accessToken: process.env.DEST_ACCESS_TOKEN
  }
};

// Validate required environment variables
if (!config.source.shopDomain || !config.source.accessToken || !config.destination.shopDomain || !config.destination.accessToken) {
  console.error('❌ Missing required environment variables:');
  if (!config.source.shopDomain) console.error('  - SOURCE_SHOP');
  if (!config.source.accessToken) console.error('  - SOURCE_ACCESS_TOKEN');
  if (!config.destination.shopDomain) console.error('  - DEST_SHOP');
  if (!config.destination.accessToken) console.error('  - DEST_ACCESS_TOKEN');
  console.error('\nPlease set these environment variables or create a .env file');
  process.exit(1);
}

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Filter to only include structured metafields (exclude legacy types)
function isStructuredMetafield(metafield) {
  const legacyTypes = ['string', 'integer', 'json_string'];
  return !legacyTypes.includes(metafield.type);
}

async function fetchWithRetry(url, options, accessToken, maxRetries = 5) {
  const mergedHeaders = {
    'X-Shopify-Access-Token': accessToken,
    'Content-Type': 'application/json',
    ...(options && options.headers ? options.headers : {})
  };

  let attempt = 0;
  while (true) {
    const response = await fetch(url, { ...(options || {}), headers: mergedHeaders });

    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After');
      const waitMs = retryAfter ? Math.ceil(parseFloat(retryAfter) * 1000) : Math.min(30000, (2 ** attempt) * 1000);
      attempt += 1;
      if (attempt > maxRetries) return response;
      await delay(waitMs);
      continue;
    }

    if (response.status >= 500 && response.status < 600 && attempt < maxRetries) {
      const backoff = Math.min(30000, (2 ** attempt) * 500);
      attempt += 1;
      await delay(backoff);
      continue;
    }

    return response;
  }
}

// Fetch metafields from source store
async function fetchSourceMetafields(productHandle) {
  try {
    // Find product by handle in source store
    const searchResponse = await fetchWithRetry(
      `https://${config.source.shopDomain}/admin/api/${API_VERSION}/products.json?handle=${productHandle}`,
      { method: 'GET' },
      config.source.accessToken
    );
    
    if (!searchResponse.ok) {
      console.log(`Product ${productHandle} not found in source store (API error: ${searchResponse.status})`);
      return null;
    }
    
    const searchJson = await searchResponse.json();
    if (!searchJson.products || searchJson.products.length === 0) {
      console.log(`Product ${productHandle} not found in source store`);
      return null;
    }
    
    const sourceProduct = searchJson.products[0];
    
    // Fetch product metafields
    const productMetafieldsResponse = await fetchWithRetry(
      `https://${config.source.shopDomain}/admin/api/${API_VERSION}/products/${sourceProduct.id}/metafields.json`,
      { method: 'GET' },
      config.source.accessToken
    );
    
    const allProductMetafields = productMetafieldsResponse.ok 
      ? (await productMetafieldsResponse.json()).metafields 
      : [];
    
    // Filter to only structured metafields
    const productMetafields = allProductMetafields.filter(isStructuredMetafield);
    
    // Fetch variant metafields
    const variantMetafields = {};
    for (const variant of sourceProduct.variants) {
      const variantMetafieldsResponse = await fetchWithRetry(
        `https://${config.source.shopDomain}/admin/api/${API_VERSION}/variants/${variant.id}/metafields.json`,
        { method: 'GET' },
        config.source.accessToken
      );
      
      if (variantMetafieldsResponse.ok) {
        const allMetafields = (await variantMetafieldsResponse.json()).metafields;
        // Filter to only structured metafields
        const structuredMetafields = allMetafields.filter(isStructuredMetafield);
        if (structuredMetafields.length > 0) {
          // Use SKU or options as key
          const variantKey = variant.sku || `${variant.option1}_${variant.option2}_${variant.option3}`;
          variantMetafields[variantKey] = structuredMetafields;
        }
      }
    }
    
    return {
      handle: productHandle,
      productMetafields: productMetafields.map(mf => ({
        namespace: mf.namespace,
        key: mf.key,
        value: mf.value,
        type: mf.type,
        description: mf.description
      })),
      variantMetafields: variantMetafields
    };
    
  } catch (error) {
    console.error(`Error fetching from source: ${error}`);
    return null;
  }
}

// Apply metafields to destination store
async function applyToDestination(metafieldData) {
  try {
    // Find product by handle in destination store
    const searchResponse = await fetchWithRetry(
      `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products.json?handle=${metafieldData.handle}`,
      { method: 'GET' },
      config.destination.accessToken
    );
    
    if (!searchResponse.ok) {
      console.log(`Product ${metafieldData.handle} not found in destination store (API error: ${searchResponse.status})`);
      return false;
    }
    
    const destSearchJson = await searchResponse.json();
    if (!destSearchJson.products || destSearchJson.products.length === 0) {
      console.log(`Product ${metafieldData.handle} not found in destination store`);
      return false;
    }
    
    const destProduct = destSearchJson.products[0];
    
    // Apply product metafields
    for (const metafield of metafieldData.productMetafields) {
      await fetchWithRetry(
        `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id}/metafields.json`,
        { method: 'POST', body: JSON.stringify({ metafield }) },
        config.destination.accessToken
      );
      console.log(`  Added product metafield: ${metafield.namespace}.${metafield.key}`);
    }
    
    // Apply variant metafields
    for (const destVariant of destProduct.variants) {
      const variantKey = destVariant.sku || `${destVariant.option1}_${destVariant.option2}_${destVariant.option3}`;
      
      if (metafieldData.variantMetafields[variantKey]) {
        for (const metafield of metafieldData.variantMetafields[variantKey]) {
          const cleanMetafield = {
            namespace: metafield.namespace,
            key: metafield.key,
            value: metafield.value,
            type: metafield.type,
            description: metafield.description
          };
          
          await fetchWithRetry(
            `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${destVariant.id}/metafields.json`,
            { method: 'POST', body: JSON.stringify({ metafield: cleanMetafield }) },
            config.destination.accessToken
          );
          console.log(`  Added variant metafield: ${cleanMetafield.namespace}.${cleanMetafield.key} to ${variantKey}`);
        }
      }
    }
    
    return true;
    
  } catch (error) {
    console.error(`Error applying to destination: ${error}`);
    return false;
  }
}

// Main function to copy all matching products
async function copyAllMatchingProducts() {
  try {
    console.log('Starting metafield copy between stores...\n');
    
    // Get all products from destination store to find what needs metafields
    const destResponse = await fetchWithRetry(
      `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products.json?limit=250&fields=id,handle,title`,
      { method: 'GET' },
      config.destination.accessToken
    );
    
    if (!destResponse.ok) {
      throw new Error('Failed to fetch destination products');
    }
    
    const destJson = await destResponse.json();
    const destProducts = destJson.products || [];
    console.log(`Found ${destProducts.length} products in destination store\n`);
    
    let successCount = 0;
    let skipCount = 0;
    
    // Process each product
    for (const destProduct of destProducts) {
      console.log(`Processing: ${destProduct.title}`);
      
      // Fetch metafields from source
      const sourceMetafields = await fetchSourceMetafields(destProduct.handle);
      
      if (!sourceMetafields) {
        console.log(`  Skipped - not found in source store\n`);
        skipCount++;
        continue;
      }
      
      // Apply to destination
      const success = await applyToDestination(sourceMetafields);
      
      if (success) {
        console.log(`  ✓ Metafields copied successfully\n`);
        successCount++;
      } else {
        console.log(`  ✗ Failed to copy metafields\n`);
      }
      
      // Rate limit protection
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    
    console.log('\n=== Copy Complete ===');
    console.log(`Successfully copied: ${successCount} products`);
    console.log(`Skipped: ${skipCount} products`);
    
  } catch (error) {
    console.error('Error in main process:', error);
  }
}

// Function to copy metafields for products in a specific collection
async function copyCollectionMetafields(collectionHandle = 'best-sellers') {
  try {
    console.log(`Starting metafield copy with LEGACY→STRUCTURED conversion for '${collectionHandle}' collection (3 products max)...\n`);
    
    console.log(`Source: ${config.source.shopDomain}`);
    console.log(`Destination: ${config.destination.shopDomain}`);
    console.log(`API Version: ${API_VERSION}\n`);
    
    // Get the collection from source store
    console.log(`Fetching '${collectionHandle}' collection from source store...`);
    const collectionResponse = await fetchWithRetry(
      `https://${config.source.shopDomain}/admin/api/${API_VERSION}/collections.json?handle=${collectionHandle}`,
      { method: 'GET' },
      config.source.accessToken
    );
    
    if (!collectionResponse.ok) {
      console.error(`Collection API error: ${collectionResponse.status} ${collectionResponse.statusText}`);
      const errorText = await collectionResponse.text();
      console.error(`Response: ${errorText}`);
      return;
    }
    
    const collectionJson = await collectionResponse.json();
    if (!collectionJson.collections || collectionJson.collections.length === 0) {
      console.error(`Collection '${collectionHandle}' not found in source store`);
      return;
    }
    
    const collection = collectionJson.collections[0];
    console.log(`Found collection: ${collection.title} (${collection.products_count} products)`);
    
    // Get products from the collection
    const productsResponse = await fetchWithRetry(
      `https://${config.source.shopDomain}/admin/api/${API_VERSION}/collections/${collection.id}/products.json?limit=3&fields=id,handle,title`,
      { method: 'GET' },
      config.source.accessToken
    );
    
    if (!productsResponse.ok) {
      console.error(`Failed to fetch products from collection`);
      return;
    }
    
    const productsJson = await productsResponse.json();
    const sourceProducts = productsJson.products || [];
    console.log(`Processing ${sourceProducts.length} products from collection\n`);
    
    let successCount = 0;
    let skipCount = 0;
    
    // Process each product from the collection
    for (const sourceProduct of sourceProducts) {
      console.log(`Processing: ${sourceProduct.title} (${sourceProduct.handle})`);
      
      // Get metafields from source product
      const sourceMetafields = await fetchSourceMetafields(sourceProduct.handle);
      
      if (!sourceMetafields || sourceMetafields.productMetafields.length === 0) {
        console.log(`  No metafields found\n`);
        skipCount++;
        continue;
      }
      
      console.log(`  Found ${sourceMetafields.productMetafields.length} product metafields`);
      
      // Apply to destination store
      const success = await applyToDestination(sourceMetafields);
      
      if (success) {
        console.log(`  ✓ Metafields copied successfully\n`);
        successCount++;
      } else {
        console.log(`  ✗ Failed to copy metafields\n`);
        skipCount++;
      }
      
      // Rate limit protection
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    
    console.log('\n=== Collection Copy Complete ===');
    console.log(`Successfully copied: ${successCount} products`);
    console.log(`Skipped: ${skipCount} products`);
    
  } catch (error) {
    console.error('Error in collection copy:', error);
  }
}

// Function to list all collections
async function listCollections() {
  try {
    console.log('Fetching all collections from source store...\n');
    
    const collectionsResponse = await fetchWithRetry(
      `https://${config.source.shopDomain}/admin/api/${API_VERSION}/collections.json?limit=250&fields=id,handle,title`,
      { method: 'GET' },
      config.source.accessToken
    );
    
    if (!collectionsResponse.ok) {
      console.error(`Collections API error: ${collectionsResponse.status} ${collectionsResponse.statusText}`);
      return;
    }
    
    const collectionsJson = await collectionsResponse.json();
    const collections = collectionsJson.collections || [];
    
    console.log(`Found ${collections.length} collections:\n`);
    collections.forEach(collection => {
      console.log(`- ${collection.title} (handle: ${collection.handle})`);
    });
    
  } catch (error) {
    console.error('Error listing collections:', error);
  }
}

// Run the copy process
// Check for flags
const collectionArg = process.argv.find(arg => arg.startsWith('--collection='));
const listFlag = process.argv.includes('--list-collections');

if (listFlag) {
  listCollections();
} else if (collectionArg) {
  const collectionHandle = collectionArg.split('=')[1];
  copyCollectionMetafields(collectionHandle);
} else {
  copyAllMatchingProducts();
}