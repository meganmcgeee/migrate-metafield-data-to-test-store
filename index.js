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

// Filter to include only specific metafields needed for variants and products
function isValidMetafield(metafield, isVariant = false) {
  const key = metafield.key.toLowerCase();
  const namespace = metafield.namespace.toLowerCase();
  
  if (isVariant) {
    // Variant-level metafields we want to copy (thrive namespace) - only those with definitions
    const variantKeys = [
      'for_your_eye_color',
      'category', 
      'product_type',
      'color'
    ];
    
    // Check thrive namespace first, then fall back to any namespace for filter.color (which gets renamed)
    if (namespace === 'thrive') {
      return variantKeys.some(targetKey => key === targetKey);
    } else if (namespace === 'filter' && key === 'color') {
      return true; // This gets renamed to thrive.color
    }
    return false;
  } else {
    // Product-level metafields we want to copy 
    const productKeys = [
      'skin_concern',
      'formulation', 
      'coverage',
      'value_sets',
      'automatic_free_shipping',
      'contains_spf',
      'key_ingredients'
    ];
    
    // Copy thrive namespace metafields and custom.key_ingredients
    return (namespace === 'thrive' && productKeys.some(targetKey => key === targetKey)) ||
           (namespace === 'custom' && key === 'key_ingredients');
  }
}

// Convert legacy metafields to structured types, handling arrays properly
function convertToStructuredMetafield(metafield) {
  const converted = { ...metafield };
  
  // Rename filter.color to thrive.color
  if (metafield.namespace === 'filter' && metafield.key === 'color') {
    converted.namespace = 'thrive';
    console.log(`    Renaming ${metafield.namespace}.${metafield.key} to ${converted.namespace}.${converted.key}`);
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
  
  // Special handling for thrive.color to match existing definition
  if (converted.namespace === 'thrive' && converted.key === 'color') {
    // Always use single_line_text_field for thrive.color (not list type)
    converted.type = 'single_line_text_field';
    
        // Map values to match the exact allowed choices
    const valueMapping = {
      'red': 'Red',
      'blue': 'Blue', 
      'gold': 'Gold',
      'grey': 'Grey',
      'gray': 'Grey', // alternate spelling
      'pink': 'Pink',
      'berry': 'Berry',
      'black': 'Black',
      'brown': 'Brown',
      'cream': 'Cream',
      'green': 'Green',
      'peach': 'Peach',
      'white': 'White',
      'blonde': 'Blonde',
      'bronze': 'Bronze',
      'orange': 'Orange',
      'purple': 'Purple',
      'neutral': 'Neutral',
      'translucent': 'Translucent',
      'crystal': 'Translucent', // map crystal to translucent
      'nude': 'Neutral' // map nude to neutral
    };
    
    // Handle array values like ["Blue"] - extract first value and convert to single value
    let rawValue = converted.value;
    let finalValue = converted.value;
    
    if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      try {
        const parsed = JSON.parse(rawValue);
        if (Array.isArray(parsed) && parsed.length > 0) {
          rawValue = parsed[0].toString().toLowerCase();
          // For thrive.color, we want the single value, not the array
          finalValue = parsed[0].toString();
        }
      } catch (e) {
        rawValue = rawValue.toLowerCase();
      }
    } else {
      rawValue = rawValue.toLowerCase();
      finalValue = rawValue;
    }
    
    // Map compound values like "brown|gold" to primary color
    if (rawValue.includes('|')) {
      rawValue = rawValue.split('|')[0];
      finalValue = rawValue;
    }
    
    // Apply mapping to get the correct capitalization
    if (valueMapping[rawValue]) {
      converted.value = valueMapping[rawValue];
    } else {
      // Try to find a partial match for compound values
      const foundKey = Object.keys(valueMapping).find(key => rawValue.includes(key));
      if (foundKey) {
        converted.value = valueMapping[foundKey];
      } else {
        // Keep the processed value (not original array)
        converted.value = finalValue;
      }
    }
  }
  
  switch (metafield.type) {
    case 'string':
      // Check if the string value looks like a JSON array
      let isArray = false;
      let parsedArray = null;
      try {
        parsedArray = JSON.parse(metafield.value);
        isArray = Array.isArray(parsedArray);
      } catch (e) {
        // Not JSON, treat as regular string
      }
      
      if (isArray && parsedArray.length > 0) {
        // Convert arrays to appropriate list type
        if (typeof parsedArray[0] === 'string') {
          converted.type = 'list.single_line_text_field';
          console.log(`    Converting array metafield ${metafield.namespace}.${metafield.key} to list.single_line_text_field`);
        } else if (typeof parsedArray[0] === 'number') {
          converted.type = 'list.number_integer';
          console.log(`    Converting array metafield ${metafield.namespace}.${metafield.key} to list.number_integer`);
        } else {
          converted.type = 'json';
        }
      } else {
        // Convert string to single_line_text_field (or multi_line if it contains newlines)
        converted.type = metafield.value && metafield.value.includes('\n') 
          ? 'multi_line_text_field' 
          : 'single_line_text_field';
      }
      break;
    case 'integer':
      converted.type = 'number_integer';
      break;
    case 'json_string':
      // Check if it's an array
      try {
        const parsed = JSON.parse(metafield.value);
        if (Array.isArray(parsed) && parsed.length > 0) {
          // Determine the type of array items
          if (typeof parsed[0] === 'string') {
            converted.type = 'list.single_line_text_field';
            console.log(`    Converting JSON array metafield ${metafield.namespace}.${metafield.key} to list.single_line_text_field`);
          } else if (typeof parsed[0] === 'number') {
            converted.type = 'list.number_integer';
            console.log(`    Converting JSON array metafield ${metafield.namespace}.${metafield.key} to list.number_integer`);
          } else {
            converted.type = 'json';
          }
        } else {
          converted.type = 'json';
        }
        converted.value = JSON.stringify(parsed);
      } catch (e) {
        console.log(`    Warning: Invalid JSON in metafield ${metafield.namespace}.${metafield.key}, keeping as-is`);
        converted.type = 'single_line_text_field';
      }
      break;
    default:
      // Already structured, no conversion needed
      break;
  }
  
  return converted;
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
    
    // Filter and convert product metafields to structured types
    const structuredMetafields = allProductMetafields.filter(mf => isValidMetafield(mf, false));
    const productMetafields = structuredMetafields.map(convertToStructuredMetafield);
    
    console.log(`  Found ${structuredMetafields.length} metafields out of ${allProductMetafields.length} total`);
    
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
        // Filter and convert variant metafields to structured types
        const structuredVariantMetafields = allMetafields.filter(mf => isValidMetafield(mf, true));
        const convertedMetafields = structuredVariantMetafields.map(convertToStructuredMetafield);
        if (convertedMetafields.length > 0) {
          // Use SKU or options as key
          const variantKey = variant.sku || `${variant.option1}_${variant.option2}_${variant.option3}`;
          variantMetafields[variantKey] = convertedMetafields;
          console.log(`    Found ${convertedMetafields.length} metafields for variant ${variantKey}`);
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

// Create metafield definitions in destination store
async function createMetafieldDefinitions() {
  const definitions = [
    // Product-level definitions
    {
      namespace: 'thrive',
      key: 'skin_concern',
      name: 'Skin Concern',
      type: 'single_line_text_field',
      owner_type: 'product'
    },
    {
      namespace: 'thrive',
      key: 'formulation',
      name: 'Formulation',
      type: 'single_line_text_field',
      owner_type: 'product'
    },
    {
      namespace: 'thrive',
      key: 'coverage',
      name: 'Coverage',
      type: 'list.single_line_text_field',
      owner_type: 'product'
    },
    {
      namespace: 'thrive',
      key: 'value_sets',
      name: 'Value Sets',
      type: 'boolean',
      owner_type: 'product'
    },
    {
      namespace: 'thrive',
      key: 'automatic_free_shipping',
      name: 'Automatic Free Shipping',
      type: 'boolean',
      owner_type: 'product'
    },
    {
      namespace: 'thrive',
      key: 'contains_spf',
      name: 'Contains SPF',
      type: 'boolean',
      owner_type: 'product'
    },
    {
      namespace: 'thrive',
      key: 'key_ingredients',
      name: 'Key Ingredients',
      type: 'list.single_line_text_field',
      owner_type: 'product'
    },
    // Variant-level definitions
    {
      namespace: 'thrive',
      key: 'category',
      name: 'Category',
      type: 'single_line_text_field',
      owner_type: 'product_variant'
    },
    {
      namespace: 'thrive',
      key: 'product_type',
      name: 'Product Type',
      type: 'single_line_text_field',
      owner_type: 'product_variant'
    },
    {
      namespace: 'thrive',
      key: 'color',
      name: 'Color',
      type: 'single_line_text_field',
      owner_type: 'product_variant',
      validations: [
        {
          name: 'choices',
          value: ["Red", "Blue", "Gold", "Grey", "Pink", "Berry", "Black", "Brown", "Cream", "Green", "Peach", "White", "Blonde", "Bronze", "Orange", "Purple", "Neutral", "Translucent"]
        }
      ]
    },
    {
      namespace: 'thrive',
      key: 'finish',
      name: 'Finish',
      type: 'single_line_text_field',
      owner_type: 'product_variant'
    },
    {
      namespace: 'thrive',
      key: 'for_your_eye_color',
      name: 'For Your Eye Color',
      type: 'list.single_line_text_field',
      owner_type: 'product_variant'
    },
    {
      namespace: 'thrive',
      key: 'popular_color_franchises',
      name: 'Popular Color Franchises',
      type: 'single_line_text_field',
      owner_type: 'product_variant'
    }
  ];

  console.log('Creating metafield definitions in destination store...');
  
  for (const definition of definitions) {
    try {
      const response = await fetchWithRetry(
        `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/metafield_definitions.json`,
        { 
          method: 'POST', 
          body: JSON.stringify({ metafield_definition: definition }) 
        },
        config.destination.accessToken
      );
      
      if (response.ok) {
        console.log(`  ✅ Created definition: ${definition.namespace}.${definition.key} (${definition.owner_type})`);
      } else {
        const errorText = await response.text();
        // Don't fail if definition already exists
        if (response.status === 422 && errorText.includes('already exists')) {
          console.log(`  ℹ️ Definition already exists: ${definition.namespace}.${definition.key}`);
        } else {
          console.log(`  ❌ Failed to create definition: ${definition.namespace}.${definition.key} - ${response.status}`);
          console.log(`     Error: ${errorText}`);
        }
      }
    } catch (error) {
      console.log(`  ❌ Error creating definition ${definition.namespace}.${definition.key}: ${error.message}`);
    }
  }
  
  console.log('Metafield definitions setup complete.\n');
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
    
    // Apply product metafields - check if they exist first, then update or create
    for (const metafield of metafieldData.productMetafields) {
      // Check if metafield already exists
      const existingResponse = await fetchWithRetry(
        `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id}/metafields.json`,
        { method: 'GET' },
        config.destination.accessToken
      );
      
      let existingMetafield = null;
      if (existingResponse.ok) {
        const existingData = await existingResponse.json();
        existingMetafield = existingData.metafields.find(
          m => m.namespace === metafield.namespace && m.key === metafield.key
        );
      }
      
      let response;
      if (existingMetafield && !existingMetafield.definition_id) {
        // Delete unstructured metafield and recreate it so it can link to definition
        const deleteResponse = await fetchWithRetry(
          `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id}/metafields/${existingMetafield.id}.json`,
          { method: 'DELETE' },
          config.destination.accessToken
        );
        
        if (deleteResponse.ok) {
          // Now create the new metafield (it should link to existing definition)
          response = await fetchWithRetry(
            `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id}/metafields.json`,
            { method: 'POST', body: JSON.stringify({ metafield }) },
            config.destination.accessToken
          );
          
          if (response.ok) {
            console.log(`  ✅ Recreated product metafield: ${metafield.namespace}.${metafield.key} (${metafield.type})`);
          } else {
            const errorText = await response.text();
            console.log(`  ❌ Failed to recreate product metafield: ${metafield.namespace}.${metafield.key} - Status: ${response.status}`);
            console.log(`     Error: ${errorText}`);
          }
        } else {
          console.log(`  ❌ Failed to delete existing unstructured metafield: ${metafield.namespace}.${metafield.key}`);
        }
      } else if (existingMetafield) {
        // Update existing structured metafield (has definition_id)
        response = await fetchWithRetry(
          `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id}/metafields/${existingMetafield.id}.json`,
          { method: 'PUT', body: JSON.stringify({ metafield: { value: metafield.value } }) },
          config.destination.accessToken
        );
        
        if (response.ok) {
          console.log(`  ✅ Updated structured product metafield: ${metafield.namespace}.${metafield.key} (${metafield.type})`);
        } else {
          const errorText = await response.text();
          console.log(`  ❌ Failed to update product metafield: ${metafield.namespace}.${metafield.key} - Status: ${response.status}`);
          console.log(`     Error: ${errorText}`);
        }
      } else {
        // Create new metafield
        response = await fetchWithRetry(
          `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${destProduct.id}/metafields.json`,
          { method: 'POST', body: JSON.stringify({ metafield }) },
          config.destination.accessToken
        );
        
        if (response.ok) {
          console.log(`  ✅ Created product metafield: ${metafield.namespace}.${metafield.key} (${metafield.type})`);
        } else {
          const errorText = await response.text();
          console.log(`  ❌ Failed to create product metafield: ${metafield.namespace}.${metafield.key} - Status: ${response.status}`);
          console.log(`     Error: ${errorText}`);
        }
      }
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
          
          // Check if variant metafield already exists
          const existingResponse = await fetchWithRetry(
            `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${destVariant.id}/metafields.json`,
            { method: 'GET' },
            config.destination.accessToken
          );
          
          let existingMetafield = null;
          if (existingResponse.ok) {
            const existingData = await existingResponse.json();
            existingMetafield = existingData.metafields.find(
              m => m.namespace === cleanMetafield.namespace && m.key === cleanMetafield.key
            );
          }
          
          let response;
          if (existingMetafield && !existingMetafield.definition_id) {
            // Delete unstructured metafield and recreate it so it can link to definition
            const deleteResponse = await fetchWithRetry(
              `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${destVariant.id}/metafields/${existingMetafield.id}.json`,
              { method: 'DELETE' },
              config.destination.accessToken
            );
            
            if (deleteResponse.ok) {
              // Now create the new metafield (it should link to existing definition)
              response = await fetchWithRetry(
                `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${destVariant.id}/metafields.json`,
                { method: 'POST', body: JSON.stringify({ metafield: cleanMetafield }) },
                config.destination.accessToken
              );
              
              if (response.ok) {
                console.log(`  ✅ Recreated variant metafield: ${cleanMetafield.namespace}.${cleanMetafield.key} (${cleanMetafield.type}) to ${variantKey}`);
              } else {
                const errorText = await response.text();
                console.log(`  ❌ Failed to recreate variant metafield: ${cleanMetafield.namespace}.${cleanMetafield.key} - Status: ${response.status}`);
                console.log(`     Error: ${errorText}`);
              }
            } else {
              console.log(`  ❌ Failed to delete existing unstructured metafield: ${cleanMetafield.namespace}.${cleanMetafield.key}`);
            }
          } else if (existingMetafield) {
            // Update existing structured metafield (has definition_id)
            response = await fetchWithRetry(
              `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${destVariant.id}/metafields/${existingMetafield.id}.json`,
              { method: 'PUT', body: JSON.stringify({ metafield: { value: cleanMetafield.value } }) },
              config.destination.accessToken
            );
            
            if (response.ok) {
              console.log(`  ✅ Updated structured variant metafield: ${cleanMetafield.namespace}.${cleanMetafield.key} (${cleanMetafield.type}) to ${variantKey}`);
            } else {
              const errorText = await response.text();
              console.log(`  ❌ Failed to update variant metafield: ${cleanMetafield.namespace}.${cleanMetafield.key} - Status: ${response.status}`);
              console.log(`     Error: ${errorText}`);
            }
          } else {
            // Create new metafield
            response = await fetchWithRetry(
              `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${destVariant.id}/metafields.json`,
              { method: 'POST', body: JSON.stringify({ metafield: cleanMetafield }) },
              config.destination.accessToken
            );
            
            if (response.ok) {
              console.log(`  ✅ Created variant metafield: ${cleanMetafield.namespace}.${cleanMetafield.key} (${cleanMetafield.type}) to ${variantKey}`);
            } else {
              const errorText = await response.text();
              console.log(`  ❌ Failed to create variant metafield: ${cleanMetafield.namespace}.${cleanMetafield.key} - Status: ${response.status}`);
              console.log(`     Error: ${errorText}`);
            }
          }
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
    
    // First, create metafield definitions in destination store
    await createMetafieldDefinitions();
    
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

// Function to verify color metafields in destination store
async function verifyThriveMetafields(productHandles = ['brilliant-eye-brightener', 'liquid-lash-extensions-mascara', 'sheer-strength-hydrating-lip-tint', 'brilliant-face-highlighter-skin-perfecting-powder', 'bright-balance-hydrating-gel-cleanser']) {
  try {
    console.log('=== VERIFYING THRIVE METAFIELDS IN DESTINATION STORE ===\n');
    
    for (const handle of productHandles) {
      console.log(`Checking product: ${handle}`);
      
      // Get product from destination store
      const productResponse = await fetchWithRetry(
        `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products.json?handle=${handle}&fields=id,title,variants`,
        { method: 'GET' },
        config.destination.accessToken
      );
      
      if (!productResponse.ok) {
        console.log(`  Product not found or error: ${productResponse.status}`);
        continue;
      }
      
      const productJson = await productResponse.json();
      if (!productJson.products || productJson.products.length === 0) {
        console.log(`  Product not found`);
        continue;
      }
      
      const product = productJson.products[0];
      console.log(`  Found: ${product.title}`);
      
      // Check product-level color metafields
      const productMetafieldsResponse = await fetchWithRetry(
        `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/products/${product.id}/metafields.json`,
        { method: 'GET' },
        config.destination.accessToken
      );
      
      if (productMetafieldsResponse.ok) {
        const productMetafields = (await productMetafieldsResponse.json()).metafields;
        const allProductMetafields = productMetafields.filter(mf => isValidMetafield(mf, false));
        console.log(`  Product metafields: ${allProductMetafields.length}`);
        allProductMetafields.forEach(mf => {
          console.log(`    ${mf.namespace}.${mf.key} (${mf.type}) = ${mf.value}`);
        });
      }
      
      // Check variant-level color metafields for first few variants
      const variantsToCheck = product.variants.slice(0, 3);
      for (const variant of variantsToCheck) {
        const variantMetafieldsResponse = await fetchWithRetry(
          `https://${config.destination.shopDomain}/admin/api/${API_VERSION}/variants/${variant.id}/metafields.json`,
          { method: 'GET' },
          config.destination.accessToken
        );
        
        if (variantMetafieldsResponse.ok) {
          const variantMetafields = (await variantMetafieldsResponse.json()).metafields;
          const allVariantMetafields = variantMetafields.filter(mf => isValidMetafield(mf, true));
          if (allVariantMetafields.length > 0) {
            console.log(`  Variant ${variant.sku || variant.id} metafields: ${allVariantMetafields.length}`);
            allVariantMetafields.forEach(mf => {
              console.log(`    ${mf.namespace}.${mf.key} (${mf.type}) = ${mf.value}`);
            });
          }
        }
      }
      
      console.log('');
    }
    
  } catch (error) {
    console.error('Error verifying metafields:', error);
  }
}

// Run the copy process
// Check for flags
const collectionArg = process.argv.find(arg => arg.startsWith('--collection='));
const listFlag = process.argv.includes('--list-collections');
const verifyFlag = process.argv.includes('--verify');
const createDefinitionsFlag = process.argv.includes('--create-definitions');

    if (createDefinitionsFlag) {
    createMetafieldDefinitions();
} else if (verifyFlag) {
    verifyThriveMetafields();
} else if (listFlag) {
  listCollections();
} else if (collectionArg) {
  const collectionHandle = collectionArg.split('=')[1];
  copyCollectionMetafields(collectionHandle);
} else {
  copyAllMatchingProducts();
}