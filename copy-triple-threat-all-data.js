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

// Robust fetch with retry logic and rate limiting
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

// Convert legacy metafield types to structured types and handle renaming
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
      // Check if it's a JSON array string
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
      // Keep existing structured types
      break;
  }

  // Special handling for thrive.color - force single_line_text_field and map values
  if (converted.namespace === 'thrive' && converted.key === 'color') {
    converted.type = 'single_line_text_field';
    
    // Color value mapping
    const colorMapping = {
      'blue': 'Blue',
      'gold': 'Gold', 
      'pink': 'Pink',
      'red': 'Red',
      'purple': 'Berry',
      'grey': 'Grey',
      'black': 'Black',
      'brown': 'Brown',
      'cream': 'Cream',
      'green': 'Green',
      'peach': 'Peach',
      'white': 'White',
      'blonde': 'Blonde',
      'bronze': 'Bronze',
      'orange': 'Orange',
      'neutral': 'Neutral',
      'crystal': 'Translucent',
      'crystal|sheer': 'Translucent'
    };

    // Handle array values for color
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

    // Apply color mapping
    const lowerValue = converted.value.toLowerCase();
    if (colorMapping[lowerValue]) {
      converted.value = colorMapping[lowerValue];
    } else {
      // Capitalize first letter if no mapping found
      converted.value = converted.value.charAt(0).toUpperCase() + converted.value.slice(1).toLowerCase();
    }
  }

  // Special handling for specific thrive metafields to match existing definitions
  if (converted.namespace === 'thrive' && (converted.key === 'category' || converted.key === 'product_type' || converted.key === 'skin_concern' || converted.key === 'key_ingredients' || converted.key === 'coverage')) {
    // Always use single_line_text_field for these metafields
    converted.type = 'single_line_text_field';
    
    // Handle array values - extract first value or convert array to string
    if (converted.value.startsWith('[') && converted.value.endsWith(']')) {
      try {
        const parsed = JSON.parse(converted.value);
        if (Array.isArray(parsed) && parsed.length > 0) {
          if (converted.key === 'key_ingredients') {
            // For ingredients, join array with commas
            converted.value = parsed.join(', ');
          } else {
            // For others, take first value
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

// Apply metafields to destination store
async function applyToDestination(metafieldData) {
  try {
    console.log(`Processing: ${metafieldData.handle}`);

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

    const searchJson = await searchResponse.json();
    if (!searchJson.products || searchJson.products.length === 0) {
      console.log(`Product ${metafieldData.handle} not found in destination store`);
      return false;
    }

    const destProduct = searchJson.products[0];
    console.log(`  Found product: ${destProduct.title} (ID: ${destProduct.id})`);

    let successCount = 0;

    // Apply product metafields
    for (const metafield of metafieldData.productMetafields) {
      try {
        // Check if metafield already exists
        const existingResponse = await fetchWithRetry(
          `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id}/metafields.json?namespace=${metafield.namespace}&key=${metafield.key}`,
          { method: 'GET' },
          config.destination.accessToken
        );

        if (existingResponse.ok) {
          const existingData = await existingResponse.json();
          
          if (existingData.metafields && existingData.metafields.length > 0) {
            const existingMetafield = existingData.metafields[0];
            
            // If unstructured (no definition_id), delete and recreate
            if (!existingMetafield.definition_id) {
              console.log(`  🔄 Deleting unstructured metafield: ${metafield.namespace}.${metafield.key}`);
              
              const deleteResponse = await fetchWithRetry(
                `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id}/metafields/${existingMetafield.id}.json`,
                { method: 'DELETE' },
                config.destination.accessToken
              );

              if (deleteResponse.ok) {
                // Create new metafield
                const createResponse = await fetchWithRetry(
                  `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id}/metafields.json`,
                  { method: 'POST', body: JSON.stringify({ metafield }) },
                  config.destination.accessToken
                );

                if (createResponse.ok) {
                  console.log(`  ✅ Recreated product metafield: ${metafield.namespace}.${metafield.key} (${metafield.type})`);
                  successCount++;
                } else {
                  const errorText = await createResponse.text();
                  console.log(`  ❌ Failed to recreate product metafield: ${metafield.namespace}.${metafield.key}`);
                  console.log(`     Status: ${createResponse.status} - ${errorText}`);
                }
              }
            } else {
              // Update existing structured metafield
              const updateData = { id: existingMetafield.id, value: metafield.value };
              const updateResponse = await fetchWithRetry(
                `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id}/metafields/${existingMetafield.id}.json`,
                { method: 'PUT', body: JSON.stringify({ metafield: updateData }) },
                config.destination.accessToken
              );

              if (updateResponse.ok) {
                console.log(`  ✅ Updated product metafield: ${metafield.namespace}.${metafield.key} (${metafield.type})`);
                successCount++;
              } else {
                const errorText = await updateResponse.text();
                console.log(`  ❌ Failed to update product metafield: ${metafield.namespace}.${metafield.key}`);
                console.log(`     Status: ${updateResponse.status} - ${errorText}`);
              }
            }
          } else {
            // Create new metafield
            const createResponse = await fetchWithRetry(
              `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id}/metafields.json`,
              { method: 'POST', body: JSON.stringify({ metafield }) },
              config.destination.accessToken
            );

            if (createResponse.ok) {
              console.log(`  ✅ Created product metafield: ${metafield.namespace}.${metafield.key} (${metafield.type})`);
              successCount++;
            } else {
              const errorText = await createResponse.text();
              console.log(`  ❌ Failed to create product metafield: ${metafield.namespace}.${metafield.key}`);
              console.log(`     Status: ${createResponse.status} - ${errorText}`);
            }
          }
        }
      } catch (error) {
        console.log(`  ❌ Error processing product metafield ${metafield.namespace}.${metafield.key}: ${error.message}`);
      }
    }

    // Apply variant metafields
    for (const variant of destProduct.variants) {
      const variantKey = variant.sku || `${variant.option1}_${variant.option2}_${variant.option3}`;
      const sourceVariantMetafields = metafieldData.variantMetafields[variantKey];

      if (sourceVariantMetafields && sourceVariantMetafields.length > 0) {
        for (const metafield of sourceVariantMetafields) {
          try {
            // Check if variant metafield already exists
            const existingResponse = await fetchWithRetry(
              `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${variant.id}/metafields.json?namespace=${metafield.namespace}&key=${metafield.key}`,
              { method: 'GET' },
              config.destination.accessToken
            );

            if (existingResponse.ok) {
              const existingData = await existingResponse.json();
              
              if (existingData.metafields && existingData.metafields.length > 0) {
                const existingMetafield = existingData.metafields[0];
                
                // If unstructured (no definition_id), delete and recreate
                if (!existingMetafield.definition_id) {
                  const deleteResponse = await fetchWithRetry(
                    `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${variant.id}/metafields/${existingMetafield.id}.json`,
                    { method: 'DELETE' },
                    config.destination.accessToken
                  );

                  if (deleteResponse.ok) {
                    // Create new metafield
                    const createResponse = await fetchWithRetry(
                      `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${variant.id}/metafields.json`,
                      { method: 'POST', body: JSON.stringify({ metafield }) },
                      config.destination.accessToken
                    );

                    if (createResponse.ok) {
                      console.log(`  ✅ Recreated variant metafield: ${metafield.namespace}.${metafield.key} (${metafield.type}) to ${variantKey}`);
                      successCount++;
                    } else {
                      const errorText = await createResponse.text();
                      console.log(`  ❌ Failed to recreate variant metafield: ${metafield.namespace}.${metafield.key} to ${variantKey}`);
                      console.log(`     Status: ${createResponse.status} - ${errorText}`);
                    }
                  }
                } else {
                  // Update existing structured metafield
                  const updateData = { id: existingMetafield.id, value: metafield.value };
                  const updateResponse = await fetchWithRetry(
                    `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${variant.id}/metafields/${existingMetafield.id}.json`,
                    { method: 'PUT', body: JSON.stringify({ metafield: updateData }) },
                    config.destination.accessToken
                  );

                  if (updateResponse.ok) {
                    console.log(`  ✅ Updated variant metafield: ${metafield.namespace}.${metafield.key} (${metafield.type}) to ${variantKey}`);
                    successCount++;
                  } else {
                    const errorText = await updateResponse.text();
                    console.log(`  ❌ Failed to update variant metafield: ${metafield.namespace}.${metafield.key} to ${variantKey}`);
                    console.log(`     Status: ${updateResponse.status} - ${errorText}`);
                  }
                }
              } else {
                // Create new metafield
                const createResponse = await fetchWithRetry(
                  `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${variant.id}/metafields.json`,
                  { method: 'POST', body: JSON.stringify({ metafield }) },
                  config.destination.accessToken
                );

                if (createResponse.ok) {
                  console.log(`  ✅ Created variant metafield: ${metafield.namespace}.${metafield.key} (${metafield.type}) to ${variantKey}`);
                  successCount++;
                } else {
                  const errorText = await createResponse.text();
                  console.log(`  ❌ Failed to create variant metafield: ${metafield.namespace}.${metafield.key} to ${variantKey}`);
                  console.log(`     Status: ${createResponse.status} - ${errorText}`);
                }
              }
            }
          } catch (error) {
            console.log(`  ❌ Error processing variant metafield ${metafield.namespace}.${metafield.key} for ${variantKey}: ${error.message}`);
          }
        }
      }
    }

    console.log(`  ✓ Metafields processed successfully (${successCount} operations)\n`);
    return true;

  } catch (error) {
    console.error(`Error processing ${metafieldData.handle}: ${error.message}\n`);
    return false;
  }
}

// Fetch all metafields from Triple Threat products in source store
async function fetchTripleThreatMetafields(productHandles) {
  const allMetafields = [];
  
  for (const handle of productHandles) {
    try {
      console.log(`Fetching metafields for: ${handle}`);
      
      // Find product by handle in source store
      const searchResponse = await fetchWithRetry(
        `https://${config.source.shopDomain}/admin/api/${API_VERSION}/products.json?handle=${handle}`,
        { method: 'GET' },
        config.source.accessToken
      );
      
      if (!searchResponse.ok) {
        console.log(`  Product ${handle} not found in source store (API error: ${searchResponse.status})`);
        continue;
      }
      
      const searchJson = await searchResponse.json();
      if (!searchJson.products || searchJson.products.length === 0) {
        console.log(`  Product ${handle} not found in source store`);
        continue;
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
      
      // Convert ALL product metafields to structured types (no filtering)
      const productMetafields = allProductMetafields.map(convertToStructuredMetafield);
      
      console.log(`  Found ${allProductMetafields.length} product metafields`);
      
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
          // Convert ALL variant metafields to structured types (no filtering)
          const convertedMetafields = allMetafields.map(convertToStructuredMetafield);
          
          if (convertedMetafields.length > 0) {
            const variantKey = variant.sku || `${variant.option1}_${variant.option2}_${variant.option3}`;
            variantMetafields[variantKey] = convertedMetafields;
            console.log(`    Found ${convertedMetafields.length} metafields for variant ${variantKey}`);
          }
        }
      }
      
      allMetafields.push({
        handle: handle,
        productMetafields: productMetafields.map(mf => ({
          namespace: mf.namespace,
          key: mf.key,
          value: mf.value,
          type: mf.type,
          description: mf.description
        })),
        variantMetafields: variantMetafields
      });
      
    } catch (error) {
      console.error(`Error fetching metafields for ${handle}: ${error.message}`);
    }
  }
  
  return allMetafields;
}

// Main execution
async function copyTripleThreatData() {
  try {
    console.log('=== COPYING ALL TRIPLE THREAT DATA ===\n');
    
    // Triple Threat product handles to copy
    const tripleThreatHandles = [
      'triple-threat-color-stick',
      'dream-chaser-blush-triple-threat'  // Bundle product that includes Triple Threat
    ];
    
    console.log(`Fetching metafields for ${tripleThreatHandles.length} Triple Threat products...\n`);
    
    // Fetch all metafields from source
    const allMetafields = await fetchTripleThreatMetafields(tripleThreatHandles);
    
    if (allMetafields.length === 0) {
      console.log('❌ No Triple Threat products found in source store');
      return;
    }
    
    console.log(`\n=== APPLYING METAFIELDS TO DESTINATION STORE ===\n`);
    
    let successCount = 0;
    
    // Apply metafields to destination
    for (const metafieldData of allMetafields) {
      const success = await applyToDestination(metafieldData);
      if (success) successCount++;
    }
    
    console.log('=== COPY COMPLETE ===');
    console.log(`Successfully copied: ${successCount} products`);
    console.log(`Failed: ${allMetafields.length - successCount} products`);
    
  } catch (error) {
    console.error('Fatal error:', error);
    process.exit(1);
  }
}

// Run the script
copyTripleThreatData();
