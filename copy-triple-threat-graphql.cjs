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

// Get product data from source
async function getSourceProductData() {
  console.log('=== FETCHING SOURCE PRODUCT DATA ===\n');
  
  const query = `
    query getProduct($handle: String!) {
      products(first: 1, query: $handle) {
        edges {
          node {
            id
            title
            handle
            variants(first: 50) {
              edges {
                node {
                  id
                  sku
                  title
                  price
                  inventoryQuantity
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
                  image {
                    url
                    altText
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
  
  const data = await graphqlFetch(query, { handle: 'handle:triple-threat-color-stick' }, true);
  
  if (!data.products.edges || data.products.edges.length === 0) {
    throw new Error('Triple Threat Color Stick not found in source store');
  }
  
  const product = data.products.edges[0].node;
  const variants = product.variants.edges.map(edge => edge.node);
  const productMetafields = product.metafields.edges.map(edge => edge.node);
  
  console.log(`Found source product: ${product.title}`);
  console.log(`Variants: ${variants.length}`);
  console.log(`Product metafields: ${productMetafields.length}\n`);
  
  return { product, variants, productMetafields };
}

// Get destination product data
async function getDestinationProductData() {
  const query = `
    query getProduct($handle: String!) {
      products(first: 1, query: $handle) {
        edges {
          node {
            id
            title
            handle
            variants(first: 50) {
              edges {
                node {
                  id
                  sku
                  title
                }
              }
            }
          }
        }
      }
    }
  `;
  
  const data = await graphqlFetch(query, { handle: 'handle:triple-threat-color-stick' }, false);
  
  if (!data.products.edges || data.products.edges.length === 0) {
    throw new Error('Triple Threat Color Stick not found in destination store');
  }
  
  const product = data.products.edges[0].node;
  const variants = product.variants.edges.map(edge => edge.node);
  
  return { product, variants };
}

// Convert metafield types
function convertToStructuredMetafield(metafield) {
  const converted = { ...metafield };

  // Rename filter.color to thrive.color
  if (metafield.namespace === 'filter' && metafield.key === 'color') {
    console.log(`    Renaming filter.color to thrive.color`);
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

// Create missing variants using GraphQL
async function createMissingVariants(sourceVariants, destProduct, destVariants) {
  console.log('=== CREATING MISSING VARIANTS ===\n');
  
  const destSKUs = destVariants.map(v => v.sku);
  const missingVariants = sourceVariants.filter(v => !destSKUs.includes(v.sku));
  
  if (missingVariants.length === 0) {
    console.log('✅ All variants already exist in destination store\n');
    return [];
  }
  
  console.log(`Creating ${missingVariants.length} missing variants...\n`);
  
  const createdVariants = [];
  
  for (const variant of missingVariants) {
    try {
      console.log(`Creating variant: ${variant.title} (SKU: ${variant.sku})`);
      
      // Prepare variant input (excluding inventoryQuantity as it's not supported)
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
        console.log(`  ❌ Failed to create variant:`, result.productVariantCreate.userErrors);
      } else {
        const createdVariant = result.productVariantCreate.productVariant;
        console.log(`  ✅ Created variant: ${createdVariant.title} (ID: ${createdVariant.id})`);
        createdVariants.push({
          ...createdVariant,
          sourceVariant: variant
        });
      }
      
      // Add delay to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 500));
      
    } catch (error) {
      console.log(`  ❌ Error creating variant ${variant.title}: ${error.message}`);
    }
  }
  
  console.log(`\n✅ Created ${createdVariants.length} variants successfully\n`);
  return createdVariants;
}

// Copy metafields using REST API (GraphQL metafields API is complex)
async function copyMetafieldsToVariants(sourceVariants, destProduct) {
  console.log('=== COPYING VARIANT METAFIELDS ===\n');
  
  // Get updated destination variants
  const destVariantsResponse = await fetchWithRetry(
    `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id.split('/').pop()}/variants.json`,
    { method: 'GET' },
    config.destination.accessToken
  );
  
  const destVariants = (await destVariantsResponse.json()).variants;
  
  for (const sourceVariant of sourceVariants) {
    const destVariant = destVariants.find(dv => dv.sku === sourceVariant.sku);
    
    if (!destVariant) {
      console.log(`❌ Destination variant not found for SKU: ${sourceVariant.sku}`);
      continue;
    }
    
    console.log(`Processing variant: ${sourceVariant.title} (SKU: ${sourceVariant.sku})`);
    
    const metafields = sourceVariant.metafields.edges.map(edge => convertToStructuredMetafield(edge.node));
    
    console.log(`  Found ${metafields.length} metafields to copy`);
    
    for (const metafield of metafields) {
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
              console.log(`    ✅ Updated: ${metafield.namespace}.${metafield.key}`);
            } else {
              console.log(`    ❌ Failed to update: ${metafield.namespace}.${metafield.key}`);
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
              console.log(`    ✅ Created: ${metafield.namespace}.${metafield.key}`);
            } else {
              const errorText = await createResponse.text();
              console.log(`    ❌ Failed to create: ${metafield.namespace}.${metafield.key} - ${errorText}`);
            }
          }
        }
        
        // Small delay to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 100));
        
      } catch (error) {
        console.log(`    ❌ Error processing ${metafield.namespace}.${metafield.key}: ${error.message}`);
      }
    }
    
    console.log('');
  }
}

// Copy product metafields
async function copyProductMetafields(productMetafields, destProductId) {
  console.log('=== COPYING PRODUCT METAFIELDS ===\n');
  
  const productId = destProductId.split('/').pop();
  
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
            console.log(`✅ Updated product metafield: ${converted.namespace}.${converted.key}`);
          } else {
            console.log(`❌ Failed to update product metafield: ${converted.namespace}.${converted.key}`);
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
            console.log(`✅ Created product metafield: ${converted.namespace}.${converted.key}`);
          } else {
            const errorText = await createResponse.text();
            console.log(`❌ Failed to create product metafield: ${converted.namespace}.${converted.key} - ${errorText}`);
          }
        }
      }
      
      // Small delay to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 100));
      
    } catch (error) {
      console.log(`❌ Error processing product metafield ${converted.namespace}.${converted.key}: ${error.message}`);
    }
  }
  
  console.log('');
}

// Main execution function
async function copyTripleThreatDataWithGraphQL() {
  try {
    console.log('=== TRIPLE THREAT DATA MIGRATION WITH GRAPHQL ===\n');
    
    // 1. Get source product data
    const { product: sourceProduct, variants: sourceVariants, productMetafields } = await getSourceProductData();
    
    // 2. Get destination product data
    const { product: destProduct, variants: destVariants } = await getDestinationProductData();
    
    console.log('=== COMPARISON ===');
    console.log(`Source variants: ${sourceVariants.length}`);
    console.log(`Destination variants: ${destVariants.length}`);
    console.log(`Missing variants: ${sourceVariants.length - destVariants.length}\n`);
    
    // 3. Create missing variants
    const createdVariants = await createMissingVariants(sourceVariants, destProduct, destVariants);
    
    // 4. Copy product metafields
    await copyProductMetafields(productMetafields, destProduct.id);
    
    // 5. Copy variant metafields
    await copyMetafieldsToVariants(sourceVariants, destProduct);
    
    console.log('=== MIGRATION COMPLETE ===');
    console.log(`✅ Created ${createdVariants.length} new variants`);
    console.log(`✅ Copied ${productMetafields.length} product metafields`);
    console.log(`✅ Processed ${sourceVariants.length} variants with their metafields`);
    
  } catch (error) {
    console.error('❌ Migration failed:', error.message);
    process.exit(1);
  }
}

// Run the migration
copyTripleThreatDataWithGraphQL();
