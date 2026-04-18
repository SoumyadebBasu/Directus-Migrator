import axios, { AxiosInstance } from 'axios';

export const createDirectusClient = (url: string, token: string): AxiosInstance => {
  return axios.create({
    baseURL: url.endsWith('/') ? url : `${url}/`,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    timeout: 60000, // 60 seconds timeout
  });
};

export interface DirectusSchema {
  version: number;
  directus: string;
  vendor: string;
  collections: any[];
  fields: any[];
  relations: any[];
}

export const fetchSchemaSnapshot = async (client: AxiosInstance): Promise<DirectusSchema> => {
  const response = await client.get('/schema/snapshot');
  return response.data.data;
};

export const applySchemaSnapshot = async (client: AxiosInstance, snapshot: DirectusSchema): Promise<void> => {
  // 1. Generate difference between target and snapshot
  // We append ?force=true because the Destination version might be different than the Source version.
  const diffResponse = await client.post('/schema/diff?force=true', snapshot, { timeout: 60000 });
  const diffPayload = diffResponse.data.data;
  
  if (!diffPayload || !diffPayload.hash) {
    throw new Error('Failed to generate schema diff: hash is missing');
  }

  // Check if there's actually a difference before trying to apply it
  // If the environments are already synced, diffPayload.diff might be empty
  if (diffPayload.diff) {
    // Because we specifically filtered our snapshot to ONLY include `selectedCollections`, 
    // the diff payload will automatically try to DROP every single unselected collection 
    // that exists on the destination, as well as ALL `directus_` system collections.
    // We strictly filter the diff object to ONLY permit schema operations on the 
    // collections we specifically sent in our snapshot.
    const validCollections = new Set(snapshot.collections.map(c => c.collection));
    
    // Some relations don't have a specific "collection" depending on structure, so default to safe filtering
    const filterDiff = (items: any[]) => {
       if (!items) return items;
       return items.filter(item => {
         return item.collection && validCollections.has(item.collection);
       });
    };
    
    diffPayload.diff.collections = filterDiff(diffPayload.diff.collections);
    diffPayload.diff.fields = filterDiff(diffPayload.diff.fields);
    diffPayload.diff.relations = filterDiff(diffPayload.diff.relations);
  }

  const hasDiffs = diffPayload.diff && (
    (diffPayload.diff.collections?.length > 0) || 
    (diffPayload.diff.fields?.length > 0) || 
    (diffPayload.diff.relations?.length > 0)
  );
  
  // 2. Apply the difference
  if (hasDiffs) {
    await client.post('/schema/apply?force=true', diffPayload, { timeout: 120000 });
  }
};

export const fetchCollections = async (client: AxiosInstance) => {
  const response = await client.get('/collections');
  return response.data.data.filter((c: any) => !c.collection.startsWith('directus_'));
};

export const fetchItems = async (client: AxiosInstance, collection: string) => {
  let allItems: any[] = [];
  let page = 1;
  const limit = 100;
  
  const endpoint = collection.startsWith('directus_') 
    ? `/${collection.replace('directus_', '')}` 
    : `/items/${collection}`;
  
  while (true) {
    const response = await client.get(endpoint, {
      params: {
        limit,
        page,
        offset: (page - 1) * limit
      },
    });
    
    const data = response.data.data;
    if (!data) break;
    
    const items = Array.isArray(data) ? data : [data];
    if (items.length === 0) break;
    
    allItems = [...allItems, ...items];
    
    // If it's a singleton (object) or we received fewer items than limit, we're done
    if (!Array.isArray(data) || items.length < limit) break;
    
    page++;
    if (page > 1000) break; 
  }
  return allItems;
};

export const pushItems = async (client: AxiosInstance, collection: string, items: any[], isSingleton: boolean = false) => {
  if (items.length === 0) return;
  
  const endpoint = collection.startsWith('directus_') 
    ? `/${collection.replace('directus_', '')}` 
    : `/items/${collection}`;
  
  if (isSingleton) {
    // Singletons are updated via PATCH using a single object, not an array
    await client.patch(endpoint, items[0]);
    return;
  }
  
  const batchSize = 50;
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    await client.post(endpoint, batch);
  }
};

export const fetchFiles = async (client: AxiosInstance) => {
  let allFiles: any[] = [];
  let page = 1;
  const limit = 100;

  while (true) {
    const response = await client.get('/files', {
      params: { limit, page }
    });
    
    const data = response.data.data;
    if (!data) break;
    
    const files = Array.isArray(data) ? data : [data];
    if (files.length === 0) break;
    
    allFiles = [...allFiles, ...files];
    if (files.length < limit) break;
    page++;
    if (page > 1000) break;
  }
  return allFiles;
};

export const downloadFile = async (client: AxiosInstance, id: string): Promise<Blob> => {
  const response = await client.get(`/assets/${id}`, {
    responseType: 'blob'
  });
  return response.data;
};

export const uploadFile = async (client: AxiosInstance, blob: Blob, fileMetadata: any): Promise<any> => {
  const formData = new FormData();
  
  // To preserve UUIDs and relations, we must keep the original ID
  const metadata = { ...fileMetadata };
  
  // Cleanse system fields to prevent strict user UUID validation errors, 
  // which might cause Directus to ignore the entire metadata block (including ID)
  delete metadata.user_created;
  delete metadata.user_updated;
  delete metadata.uploaded_by;
  delete metadata.modified_by;
  
  // STRIP STORAGE: The source might use 's3', 'google', etc. 
  // The destination might only have 'local'. By deleting it, Directus 
  // uses the destination's default storage adapter automatically.
  delete metadata.storage;
  
  // STRIP FOLDER: If folder sync fails (often due to permissions or 403s), 
  // trying to upload a file assigned to a non-existent folder UUID will throw a Foreign Key error.
  // It is safer to dump them all into the root folder on the destination.
  delete metadata.folder;

  // CRITICAL: In multipart/form-data with Busboy (which Directus uses), 
  // text fields (like `id` and `folder`) MUST be appended BEFORE the `file` blob.
  // Otherwise, Busboy starts processing the file stream and creates the DB record
  // before it ever encounters the ID field!
  Object.keys(metadata).forEach(key => {
    // Only upload primitives and non-null values
    // We send 'id' as well to ensure UUID parity
    if (metadata[key] !== null && typeof metadata[key] !== 'object') {
      formData.append(key, metadata[key]);
    }
  });

  // Append the file LAST
  formData.append('file', blob, fileMetadata.filename_download);

  const response = await client.post('/files', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return response.data.data;
};

export const deleteCollection = async (client: AxiosInstance, collectionName: string) => {
  await client.delete(`/collections/${collectionName}`);
};

export const deleteFile = async (client: AxiosInstance, id: string) => {
  await client.delete(`/files/${id}`);
};
