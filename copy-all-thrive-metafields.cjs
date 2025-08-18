require('dotenv').config();

// Environment variables
const API_VERSION = process.env.API_VERSION || '2024-01';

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
const requiredVars = ['SOURCE_SHOP', 'SOURCE_ACCESS_TOKEN', 'DEST_SHOP', 'DEST_ACCESS_TOKEN'];
for (const varName of requiredVars) {
  if (!process.env[varName]) {
    console.error(`❌ Environment variable ${varName} is required`);
    process.exit(1);
  }
}

console.log('✅ Configuration loaded successfully');
console.log(`Source store: ${config.source.shopDomain}`);
console.log(`Destination store: ${config.destination.shopDomain}`);
console.log(`API Version: ${API_VERSION}\n`);

// GraphQL fetch function
async function graphqlFetch(query, variables = {}, isSource = false) {
  const endpoint = isSource 
    ? `https://${config.source.shopDomain}/admin/api/${API_VERSION}/graphql.json`
    : `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/graphql.json`;
    
  const accessToken = isSource ? config.source.accessToken : config.destination.accessToken;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Shopify-Access-Token': accessToken,
    },
    body: JSON.stringify({ query, variables }),
  });

  const data = await response.json();
  
  if (data.errors) {
    console.error('GraphQL Error:', JSON.stringify(data.errors, null, 2));
    throw new Error(`GraphQL Error: ${data.errors[0]?.message}`);
  }
  
  return data.data;
}

// REST API fetch with retry logic
async function fetchWithRetry(url, options = {}, accessToken, maxRetries = 5) {
  const defaultOptions = {
    headers: {
      'X-Shopify-Access-Token': accessToken,
      'Content-Type': 'application/json',
      ...options.headers
    },
    ...options
  };

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url, defaultOptions);
      
      if (response.status === 429 || response.status >= 500) {
        const retryAfter = response.headers.get('retry-after');
        const delay = retryAfter ? parseInt(retryAfter) * 1000 : Math.pow(2, attempt) * 1000;
        console.log(`Rate limited or server error. Retrying in ${delay}ms... (attempt ${attempt}/${maxRetries})`);
        await new Promise(resolve => setTimeout(resolve, delay));
        continue;
      }

      return response;
    } catch (error) {
      if (attempt === maxRetries) throw error;
      const delay = Math.pow(2, attempt) * 1000;
      console.log(`Request failed: ${error.message}. Retrying in ${delay}ms...`);
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

// Filter for thrive metafields only
function isThriveMetafield(metafield) {
  return metafield.namespace === 'thrive' || 
         (metafield.namespace === 'filter' && metafield.key === 'color') ||
         (metafield.namespace === 'custom' && metafield.key === 'key_ingredients');
}

// Convert metafield types and handle renaming
function convertToStructuredMetafield(metafield) {
  const converted = { ...metafield };

  // Rename filter.color to thrive.color
  if (metafield.namespace === 'filter' && metafield.key === 'color') {
    converted.namespace = 'thrive';
  }

  // Convert legacy types to structured types
  switch (metafield.type) {
    case 'string':
      if (metafield.value.startsWith('[') && metafield.value.endsWith(']')) {
        try {
          const parsed = JSON.parse(metafield.value);
          if (Array.isArray(parsed)) {
            converted.type = 'list.single_line_text_field';
          } else {
            converted.type = 'single_line_text_field';
          }
        } catch (e) {
          converted.type = 'single_line_text_field';
        }
      } else {
        converted.type = metafield.value.length > 100 ? 'multi_line_text_field' : 'single_line_text_field';
      }
      break;
    case 'integer':
      converted.type = 'number_integer';
      break;
    case 'json_string':
      converted.type = 'json';
      break;
    case 'boolean':
      converted.type = 'boolean';
      break;
    default:
      break;
  }

  // Special handling for thrive.color
  if (converted.namespace === 'thrive' && converted.key === 'color') {
    converted.type = 'single_line_text_field';
    
    const colorMapping = {
      'blue': 'Blue', 'gold': 'Gold', 'pink': 'Pink', 'red': 'Red', 'purple': 'Berry',
      'grey': 'Grey', 'black': 'Black', 'brown': 'Brown', 'cream': 'Cream',
      'green': 'Green', 'peach': 'Peach', 'white': 'White', 'blonde': 'Blonde',
      'bronze': 'Bronze', 'orange': 'Orange', 'neutral': 'Neutral',
      'crystal': 'Translucent', 'crystal|sheer': 'Translucent'
    };

    if (converted.value.startsWith('[') && converted.value.endsWith(']')) {
      try {
        const parsed = JSON.parse(converted.value);
        if (Array.isArray(parsed) && parsed.length > 0) {
          converted.value = parsed[0].toString().toLowerCase();
        }
      } catch (e) {
        // Keep original if parsing fails
      }
    }

    const lowerValue = converted.value.toLowerCase();
    if (colorMapping[lowerValue]) {
      converted.value = colorMapping[lowerValue];
    } else {
      converted.value = converted.value.charAt(0).toUpperCase() + converted.value.slice(1).toLowerCase();
    }
  }

  // Special handling for other thrive metafields
  if (converted.namespace === 'thrive' && ['category', 'product_type', 'skin_concern', 'key_ingredients', 'coverage'].includes(converted.key)) {
    converted.type = 'single_line_text_field';
    
    if (converted.value.startsWith('[') && converted.value.endsWith(']')) {
      try {
        const parsed = JSON.parse(converted.value);
        if (Array.isArray(parsed) && parsed.length > 0) {
          if (converted.key === 'key_ingredients') {
            converted.value = parsed.join(', ');
          } else {
            converted.value = parsed[0].toString();
          }
        }
      } catch (e) {
        // Keep original if parsing fails
      }
    }
  }

  return converted;
}

// Get all products from destination store
async function getDestinationProducts() {
  console.log('=== FETCHING ALL DESTINATION PRODUCTS ===\n');
  
  const products = [];
  let hasNextPage = true;
  let cursor = null;
  
  while (hasNextPage) {
    const query = `
      query getProducts($first: Int!, $after: String) {
        products(first: $first, after: $after) {
          edges {
            node {
              id
              title
              handle
              variants(first: 100) {
                edges {
                  node {
                    id
                    sku
                    title
                  }
                }
              }
            }
            cursor
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    `;
    
    const variables = { first: 50 };
    if (cursor) {
      variables.after = cursor;
    }
    
    const data = await graphqlFetch(query, variables, false);
    
    products.push(...data.products.edges.map(edge => edge.node));
    
    hasNextPage = data.products.pageInfo.hasNextPage;
    cursor = data.products.pageInfo.endCursor;
    
    console.log(`Fetched ${products.length} products so far...`);
  }
  
  console.log(`\n✅ Found ${products.length} products in destination store\n`);
  return products;
}

// Get product data from source store by handle
async function getSourceProductData(handle) {
  const query = `
    query getProduct($handle: String!) {
      products(first: 1, query: $handle) {
        edges {
          node {
            id
            title
            handle
            variants(first: 100) {
              edges {
                node {
                  id
                  sku
                  title
                  price
                  weight
                  weightUnit
                  requiresShipping
                  taxable
                  barcode
                  compareAtPrice
                  selectedOptions {
                    name
                    value
                  }
                  metafields(first: 100) {
                    edges {
                      node {
                        id
                        namespace
                        key
                        value
                        type
                        description
                      }
                    }
                  }
                }
              }
            }
            metafields(first: 100) {
              edges {
                node {
                  id
                  namespace
                  key
                  value
                  type
                  description
                }
              }
            }
          }
        }
      }
    }
  `;
  
  try {
    const data = await graphqlFetch(query, { handle: `handle:${handle}` }, true);
    
    if (!data.products.edges || data.products.edges.length === 0) {
      return null;
    }
    
    const product = data.products.edges[0].node;
    const variants = product.variants.edges.map(edge => edge.node);
    const productMetafields = product.metafields.edges.map(edge => edge.node).filter(isThriveMetafield);
    
    return { product, variants, productMetafields };
  } catch (error) {
    console.log(`  ❌ Error fetching source product ${handle}: ${error.message}`);
    return null;
  }
}

// Create missing variants using GraphQL
async function createMissingVariants(sourceVariants, destProduct, destVariants) {
  const destSKUs = destVariants.map(v => v.sku);
  const missingVariants = sourceVariants.filter(v => !destSKUs.includes(v.sku));
  
  if (missingVariants.length === 0) {
    return [];
  }
  
  console.log(`  Creating ${missingVariants.length} missing variants...`);
  
  const createdVariants = [];
  
  for (const variant of missingVariants) {
    try {
      const variantInput = {
        productId: destProduct.id,
        sku: variant.sku,
        price: variant.price,
        compareAtPrice: variant.compareAtPrice,
        weight: variant.weight,
        weightUnit: variant.weightUnit,
        requiresShipping: variant.requiresShipping,
        taxable: variant.taxable,
        barcode: variant.barcode,
        options: variant.selectedOptions.map(opt => opt.value)
      };
      
      const mutation = `
        mutation productVariantCreate($input: ProductVariantInput!) {
          productVariantCreate(input: $input) {
            productVariant {
              id
              sku
              title
            }
            userErrors {
              field
              message
            }
          }
        }
      `;
      
      const result = await graphqlFetch(mutation, { input: variantInput }, false);
      
      if (result.productVariantCreate.userErrors.length > 0) {
        console.log(`    ❌ Failed to create variant ${variant.title}:`, result.productVariantCreate.userErrors[0]?.message);
      } else {
        const createdVariant = result.productVariantCreate.productVariant;
        console.log(`    ✅ Created variant: ${createdVariant.title}`);
        createdVariants.push({
          ...createdVariant,
          sourceVariant: variant
        });
      }
      
      // Add delay to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 200));
      
    } catch (error) {
      console.log(`    ❌ Error creating variant ${variant.title}: ${error.message}`);
    }
  }
  
  return createdVariants;
}

// Copy thrive metafields to product
async function copyProductThriveMetafields(productMetafields, destProductId) {
  const productId = destProductId.split('/').pop();
  let successCount = 0;
  
  for (const metafield of productMetafields) {
    const converted = convertToStructuredMetafield(metafield);
    
    try {
      // Check if metafield already exists
      const existingResponse = await fetchWithRetry(
        `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${productId}/metafields.json?namespace=${converted.namespace}&key=${converted.key}`,
        { method: 'GET' },
        config.destination.accessToken
      );

      if (existingResponse.ok) {
        const existingData = await existingResponse.json();
        
        if (existingData.metafields && existingData.metafields.length > 0) {
          const existingMetafield = existingData.metafields[0];
          
          // Update existing metafield
          const updateData = { id: existingMetafield.id, value: converted.value };
          const updateResponse = await fetchWithRetry(
            `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${productId}/metafields/${existingMetafield.id}.json`,
            { method: 'PUT', body: JSON.stringify({ metafield: updateData }) },
            config.destination.accessToken
          );

          if (updateResponse.ok) {
            console.log(`    ✅ Updated: ${converted.namespace}.${converted.key}`);
            successCount++;
          }
        } else {
          // Create new metafield
          const createResponse = await fetchWithRetry(
            `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${productId}/metafields.json`,
            { method: 'POST', body: JSON.stringify({ metafield: {
              namespace: converted.namespace,
              key: converted.key,
              value: converted.value,
              type: converted.type
            }}) },
            config.destination.accessToken
          );

          if (createResponse.ok) {
            console.log(`    ✅ Created: ${converted.namespace}.${converted.key}`);
            successCount++;
          } else {
            const errorText = await createResponse.text();
            console.log(`    ❌ Failed to create: ${converted.namespace}.${converted.key} - ${errorText.substring(0, 100)}`);
          }
        }
      }
      
      // Small delay to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 100));
      
    } catch (error) {
      console.log(`    ❌ Error processing ${converted.namespace}.${converted.key}: ${error.message}`);
    }
  }
  
  return successCount;
}

// Copy thrive metafields to variants
async function copyVariantThriveMetafields(sourceVariants, destProduct) {
  // Get updated destination variants
  const destVariantsResponse = await fetchWithRetry(
    `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id.split('/').pop()}/variants.json`,
    { method: 'GET' },
    config.destination.accessToken
  );
  
  const destVariants = (await destVariantsResponse.json()).variants;
  let totalSuccess = 0;
  
  for (const sourceVariant of sourceVariants) {
    const destVariant = destVariants.find(dv => dv.sku === sourceVariant.sku);
    
    if (!destVariant) {
      continue;
    }
    
    const thriveMetafields = sourceVariant.metafields.edges
      .map(edge => edge.node)
      .filter(isThriveMetafield)
      .map(convertToStructuredMetafield);
      
    if (thriveMetafields.length === 0) {
      continue;
    }
    
    console.log(`    Processing variant ${sourceVariant.title} (${thriveMetafields.length} thrive metafields)`);
    
    for (const metafield of thriveMetafields) {
      try {
        // Check if metafield already exists
        const existingResponse = await fetchWithRetry(
          `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${destVariant.id}/metafields.json?namespace=${metafield.namespace}&key=${metafield.key}`,
          { method: 'GET' },
          config.destination.accessToken
        );

        if (existingResponse.ok) {
          const existingData = await existingResponse.json();
          
          if (existingData.metafields && existingData.metafields.length > 0) {
            const existingMetafield = existingData.metafields[0];
            
            // Update existing metafield
            const updateData = { id: existingMetafield.id, value: metafield.value };
            const updateResponse = await fetchWithRetry(
              `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${destVariant.id}/metafields/${existingMetafield.id}.json`,
              { method: 'PUT', body: JSON.stringify({ metafield: updateData }) },
              config.destination.accessToken
            );

            if (updateResponse.ok) {
              console.log(`      ✅ Updated: ${metafield.namespace}.${metafield.key}`);
              totalSuccess++;
            }
          } else {
            // Create new metafield
            const createResponse = await fetchWithRetry(
              `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${destVariant.id}/metafields.json`,
              { method: 'POST', body: JSON.stringify({ metafield: {
                namespace: metafield.namespace,
                key: metafield.key,
                value: metafield.value,
                type: metafield.type
              }}) },
              config.destination.accessToken
            );

            if (createResponse.ok) {
              console.log(`      ✅ Created: ${metafield.namespace}.${metafield.key}`);
              totalSuccess++;
            } else {
              const errorText = await createResponse.text();
              if (!errorText.includes('does not exist in provided choices')) {
                console.log(`      ❌ Failed to create: ${metafield.namespace}.${metafield.key}`);
              }
            }
          }
        }
        
        // Small delay to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 50));
        
      } catch (error) {
        console.log(`      ❌ Error processing ${metafield.namespace}.${metafield.key}: ${error.message}`);
      }
    }
  }
  
  return totalSuccess;
}

// Process a single product
async function processProduct(destProduct, index, total) {
  console.log(`\n[${index + 1}/${total}] Processing: ${destProduct.title}`);
  
  try {
    // Get source product data
    const sourceData = await getSourceProductData(destProduct.handle);
    
    if (!sourceData) {
      console.log(`  ❌ Not found in source store`);
      return { success: false, reason: 'not_found' };
    }
    
    const { product: sourceProduct, variants: sourceVariants, productMetafields } = sourceData;
    
    console.log(`  📋 Found ${productMetafields.length} thrive product metafields`);
    console.log(`  🔢 Source variants: ${sourceVariants.length}, Dest variants: ${destProduct.variants.edges.length}`);
    
    // Create missing variants
    const destVariants = destProduct.variants.edges.map(edge => edge.node);
    const createdVariants = await createMissingVariants(sourceVariants, destProduct, destVariants);
    
    // Copy product metafields
    const productSuccess = await copyProductThriveMetafields(productMetafields, destProduct.id);
    
    // Copy variant metafields
    const variantSuccess = await copyVariantThriveMetafields(sourceVariants, destProduct);
    
    console.log(`  ✅ Success: Created ${createdVariants.length} variants, ${productSuccess} product metafields, ${variantSuccess} variant metafields`);
    
    return { 
      success: true, 
      createdVariants: createdVariants.length,
      productMetafields: productSuccess,
      variantMetafields: variantSuccess
    };
    
  } catch (error) {
    console.log(`  ❌ Error: ${error.message}`);
    return { success: false, reason: 'error' };
  }
}

// Main execution function
async function copyAllThriveMetafields() {
  try {
    console.log('=== THRIVE METAFIELDS MIGRATION FOR ALL PRODUCTS ===\n');
    
    // Get all destination products
    const destProducts = await getDestinationProducts();
    
    const stats = {
      processed: 0,
      successful: 0,
      failed: 0,
      notFound: 0,
      totalVariants: 0,
      totalProductMetafields: 0,
      totalVariantMetafields: 0
    };
    
    // Process products in batches to manage rate limits
    const batchSize = 5;
    for (let i = 0; i < destProducts.length; i += batchSize) {
      const batch = destProducts.slice(i, i + batchSize);
      
      for (const [batchIndex, product] of batch.entries()) {
        const globalIndex = i + batchIndex;
        const result = await processProduct(product, globalIndex, destProducts.length);
        
        stats.processed++;
        
        if (result.success) {
          stats.successful++;
          stats.totalVariants += result.createdVariants || 0;
          stats.totalProductMetafields += result.productMetafields || 0;
          stats.totalVariantMetafields += result.variantMetafields || 0;
        } else {
          if (result.reason === 'not_found') {
            stats.notFound++;
          } else {
            stats.failed++;
          }
        }
        
        // Add delay between products
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      
      // Log progress
      console.log(`\n📊 Progress: ${stats.processed}/${destProducts.length} products processed`);
      console.log(`   ✅ Successful: ${stats.successful}`);
      console.log(`   ❌ Failed: ${stats.failed}`);
      console.log(`   🔍 Not found: ${stats.notFound}`);
      
      // Longer delay between batches
      if (i + batchSize < destProducts.length) {
        console.log(`   ⏸️  Pausing 5 seconds between batches...\n`);
        await new Promise(resolve => setTimeout(resolve, 5000));
      }
    }
    
    console.log('\n=== MIGRATION COMPLETE ===');
    console.log(`📊 Final Statistics:`);
    console.log(`   Total products processed: ${stats.processed}`);
    console.log(`   ✅ Successful: ${stats.successful}`);
    console.log(`   ❌ Failed: ${stats.failed}`);
    console.log(`   🔍 Not found in source: ${stats.notFound}`);
    console.log(`   🆕 Total variants created: ${stats.totalVariants}`);
    console.log(`   📝 Total product metafields: ${stats.totalProductMetafields}`);
    console.log(`   🔢 Total variant metafields: ${stats.totalVariantMetafields}`);
    
  } catch (error) {
    console.error('❌ Migration failed:', error.message);
    process.exit(1);
  }
}

// Run the migration
copyAllThriveMetafields();
