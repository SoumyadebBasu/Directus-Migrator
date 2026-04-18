
export interface DirectusConfig {
  url: string;
  token: string;
}

export type MigrationStatus = 'idle' | 'analyzing' | 'wiping' | 'migrating-schema' | 'migrating-assets' | 'migrating-items' | 'completed' | 'partial' | 'error';

export interface MigrationLog {
  id: string;
  timestamp: Date;
  level: 'info' | 'success' | 'warning' | 'error';
  message: string;
}

export interface CollectionStats {
  name: string;
  count: number;
  isSingleton?: boolean;
}

export interface MigrationState {
  status: MigrationStatus;
  progress: number;
  phases: {
    wipe: number;
    schema: number;
    assets: number;
    data: number;
  };
  logs: MigrationLog[];
  sourceStats: {
    collections: CollectionStats[];
    assets: number;
  } | null;
  destinationStats: {
    collections: CollectionStats[];
    assets: number;
  } | null;
  selectedCollections: string[];
  error: string | null;
}
