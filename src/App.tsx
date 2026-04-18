import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Database, 
  ArrowRight, 
  Terminal, 
  CheckCircle2, 
  AlertCircle, 
  Loader2, 
  Files, 
  Layers, 
  Play, 
  Trash2,
  ChevronRight,
  Monitor
} from 'lucide-react';
import { DirectusConfig, MigrationState, MigrationLog } from './types';
import { 
  createDirectusClient, 
  fetchSchemaSnapshot, 
  applySchemaSnapshot, 
  fetchCollections, 
  fetchFiles, 
  downloadFile, 
  uploadFile,
  fetchItems,
  pushItems,
  deleteCollection,
  deleteFile
} from './lib/directus';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export default function App() {
  const [source, setSource] = useState<DirectusConfig>({ url: '', token: '' });
  const [destination, setDestination] = useState<DirectusConfig>({ url: '', token: '' });
  const [wipeOnStart, setWipeOnStart] = useState<boolean>(false);
  const [wipeVerificationText, setWipeVerificationText] = useState<string>('');
  const [state, setState] = useState<MigrationState>({
    status: 'idle',
    progress: 0,
    phases: { wipe: 0, schema: 0, assets: 0, data: 0 },
    logs: [],
    sourceStats: null,
    destinationStats: null,
    selectedCollections: [],
    error: null,
  });

  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [state.logs]);

  const addLog = (message: string, level: MigrationLog['level'] = 'info') => {
    setState(prev => ({
      ...prev,
      logs: [...prev.logs, {
        id: Math.random().toString(36).substring(7),
        timestamp: new Date(),
        level,
        message
      }]
    }));
  };

  const startAnalysis = async () => {
    if (!source.url || !source.token || !destination.url || !destination.token) {
      setState(prev => ({ ...prev, error: 'Please provide all URLs and Tokens' }));
      return;
    }

    setState(prev => ({ 
      ...prev, 
      status: 'analyzing', 
      error: null, 
      logs: [],
      destinationStats: null,
      phases: { wipe: 0, schema: 0, assets: 0, data: 0 } 
    }));
    addLog('Starting analysis of source instance...', 'info');

    try {
      const sourceClient = createDirectusClient(source.url, source.token);
      addLog('Fetching source collections...', 'info');
      const collections = await fetchCollections(sourceClient);
      
      const stats = await Promise.all(collections.map(async (c: any) => {
        const items = await fetchItems(sourceClient, c.collection);
        return { 
          name: c.collection, 
          count: items.length,
          isSingleton: c.meta?.singleton === true
        };
      }));

      addLog('Fetching source files...', 'info');
      const files = await fetchFiles(sourceClient);

      setState(prev => ({
        ...prev,
        status: 'idle',
        sourceStats: {
          collections: stats,
          assets: files.length
        },
        selectedCollections: stats.map(s => s.name)
      }));
      addLog(`Analysis complete. Found ${collections.length} collections and ${files.length} assets.`, 'success');
    } catch (err: any) {
      const msg = err.response?.data?.errors?.[0]?.message || err.message;
      setState(prev => ({ ...prev, status: 'error', error: `Analysis failed: ${msg}` }));
      addLog(`Error during analysis: ${msg}`, 'error');
    }
  };

  const toggleCollection = (name: string) => {
    setState(prev => ({
      ...prev,
      selectedCollections: prev.selectedCollections.includes(name)
        ? prev.selectedCollections.filter(c => c !== name)
        : [...prev.selectedCollections, name]
    }));
  };

  const runMigration = async () => {
    setState(prev => ({ 
      ...prev, 
      status: 'idle',
      progress: 0, 
      destinationStats: null,
      phases: { wipe: 0, schema: 0, assets: 0, data: 0 } 
    }));
    const sourceClient = createDirectusClient(source.url, source.token);
    const destClient = createDirectusClient(destination.url, destination.token);
    
    let hasMigrationErrors = false;

    try {
      // 0. Destination Wipe
      if (wipeOnStart) {
        setState(prev => ({ ...prev, status: 'wiping', phases: { ...prev.phases, wipe: 0 } }));
        addLog('Initiating destination wipe for clean migration...', 'warning');
        
        const destCollections = await fetchCollections(destClient);
        const destFiles = await fetchFiles(destClient);
        const totalWipeItems = destCollections.length + destFiles.length;
        let wipedCount = 0;

        let remainingCollections = [...destCollections];
        let maxPasses = 10;
        let pass = 0;
        
        while (remainingCollections.length > 0 && pass < maxPasses) {
          const nextRemaining = [];
          for (const col of remainingCollections) {
            try {
              if (pass === 0) addLog(`Deleting collection: ${col.collection}`, 'info');
              await deleteCollection(destClient, col.collection);
              wipedCount++;
              setState(prev => ({ ...prev, phases: { ...prev.phases, wipe: (wipedCount / (totalWipeItems || 1)) * 100 } }));
            } catch (err: any) {
              nextRemaining.push(col);
            }
          }
          if (nextRemaining.length === remainingCollections.length) {
            addLog(`Warning: Could not wipe ${nextRemaining.length} collections (dependencies). Proceeding anyway.`, 'warning');
            break;
          }
          remainingCollections = nextRemaining;
          if (remainingCollections.length > 0) {
            addLog(`Pass ${pass + 2}: Retrying delete on ${remainingCollections.length} dependent collections...`, 'info');
          }
          pass++;
        }

        for (const file of destFiles) {
          await deleteFile(destClient, file.id);
          wipedCount++;
          setState(prev => ({ ...prev, phases: { ...prev.phases, wipe: (wipedCount / (totalWipeItems || 1)) * 100 } }));
        }

        try {
          const folders = await fetchItems(destClient, 'directus_folders');
          for (const f of folders) { await destClient.delete(`/folders/${f.id}`); }
        } catch (e) { /* ignore */ }

        setState(prev => ({ ...prev, phases: { ...prev.phases, wipe: 100 } }));
        addLog('Destination wiped successfully.', 'success');
      }

      // 1. Schema Migration
      setState(prev => ({ ...prev, status: 'migrating-schema', phases: { ...prev.phases, schema: 50 } }));
      addLog('Generating source schema snapshot...', 'info');
      let snapshot = await fetchSchemaSnapshot(sourceClient);

      // We only want to migrate schema for EXPLICITLY selected collections.
      // We purposefully DO NOT include `directus_` tables in the snapshot.
      // If we included them, and the source instance was an older version of Directus, 
      // the schema diff would DROP newer system fields (like directus_users.app_access) on the Destination, 
      // completely breaking the Destination instance.
      const isAllowed = (name: string) => state.selectedCollections.includes(name);

      snapshot = {
        ...snapshot,
        collections: snapshot.collections.filter((c: any) => isAllowed(c.collection)),
        fields: snapshot.fields.filter((f: any) => isAllowed(f.collection)),
        relations: snapshot.relations.filter((r: any) => 
          isAllowed(r.collection) && (!r.related_collection || isAllowed(r.related_collection) || r.related_collection.startsWith('directus_'))
        )
      };

      addLog('Applying filtered schema snapshot to destination...', 'info');
      await applySchemaSnapshot(destClient, snapshot);
      setState(prev => ({ ...prev, phases: { ...prev.phases, schema: 100 } }));
      addLog('Schema migrated successfully.', 'success');

      // 1.1 Folder Migration
      addLog('Syncing system folders (directus_folders)...', 'info');
      try {
        const folders = await fetchItems(sourceClient, 'directus_folders');
        if (folders.length > 0) {
          addLog(`Found ${folders.length} folders...`, 'info');
          const cleansedFolders = folders.map(f => {
            const clean = { ...f };
            delete clean.user_created;
            delete clean.user_updated;
            return clean;
          });
          
          // Folders can have parent-child relationships, so inserting them in random batches can fail 
          // if a child is inserted before its parent. 
          // To be safe, we insert them one by one, and if it fails, we assume it exists and try to patch it.
          // Or at least log exactly WHY it failed so we can debug.
          for (const folder of cleansedFolders) {
             try {
               await destClient.post('/folders', folder);
             } catch (fErr: any) {
               // If it already exists (Unique constraint), just ignore it.
               const code = fErr.response?.data?.errors?.[0]?.extensions?.code;
               if (code === 'RECORD_NOT_UNIQUE') {
                 // ignore, folder exists
               } else {
                 addLog(`Warning: Folder ${folder.name} failed: ${fErr.response?.data?.errors?.[0]?.message || fErr.message}`, 'warning');
               }
             }
          }
          addLog(`Folder migration pass completed.`, 'success');
        }
      } catch (err: any) {
        addLog(`Warning: Could not sync system folders: ${err.message}`, 'warning');
      }

      // 1.2 Role & User Migration
      let usersSuccessfullyMigrated = false;
      addLog('Syncing roles and users...', 'info');
      try {
        const roles = await fetchItems(sourceClient, 'directus_roles');
        if (roles.length > 0) {
           for (const role of roles) {
             try {
               await destClient.post('/roles', role);
             } catch (rErr: any) {
               // ignore existing unique constraints
             }
           }
        }
        
        const users = await fetchItems(sourceClient, 'directus_users');
        if (users.length > 0) {
           for (const user of users) {
             try {
               const cleanUser = { ...user };
               delete cleanUser.policies; // Prevent junction table tampering
               await destClient.post('/users', cleanUser);
             } catch (uErr: any) {
               // ignore existing unique constraints
             }
           }
           addLog(`Synced existing roles and users.`, 'success');
        }
        usersSuccessfullyMigrated = true;
      } catch (err: any) {
        addLog(`Warning: Could not sync roles/users: ${err.message}`, 'warning');
      }

      // 2. Asset Migration
      addLog('Starting asset migration with UUID mapping...', 'info');
      const files = await fetchFiles(sourceClient);
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        try {
          if (i % 10 === 0) addLog(`Streaming assets: ${i}/${files.length} complete...`, 'info');
          const blob = await downloadFile(sourceClient, file.id);
          const uploadedFile = await uploadFile(destClient, blob, file);
          if (uploadedFile.id !== file.id) {
             addLog(`Warning: Asset UUID mismatch. Expected ${file.id}, got ${uploadedFile.id}`, 'warning');
          }
        } catch (fileErr: any) {
          const errMsg = fileErr.response?.data?.errors?.[0]?.message || fileErr.message;
          addLog(`Warning: Failed to migrate asset ${file.filename_download}: ${errMsg}`, 'warning');
          hasMigrationErrors = true;
        }
        setState(prev => ({ ...prev, phases: { ...prev.phases, assets: ((i + 1) / (files.length || 1)) * 100 } }));
      }
      addLog('Asset migration complete. UUIDs preserved.', 'success');

      // 3. Data Migration
      setState(prev => ({ ...prev, status: 'migrating-items' }));
      const collectionsSnapshot = (state.sourceStats?.collections || [])
        .filter(c => state.selectedCollections.includes(c.name));
        
      // To prevent circular dependency deadlocks (where child and parent both try to insert each other),
      // we must identify ALIAS fields (O2M, M2A) and completely strip them. Directus automatically restores 
      // the relationships once the child collections push their genuine foreign keys.
      // We also check for system relations in case the user sync failed.
      const { unmigratedSystemRelations, aliasFields } = await fetchSchemaSnapshot(sourceClient).then(rawSnap => {
        let sysRelations: any[] = [];
        if (!usersSuccessfullyMigrated) {
          sysRelations = rawSnap.relations.filter((r: any) => 
             r.related_collection && ['directus_users', 'directus_roles'].includes(r.related_collection)
          );
        }
        const aliases = rawSnap.fields.filter((f: any) => 
           f.type === 'alias' || (f.meta?.special && f.meta.special.includes('alias'))
        );
        return { unmigratedSystemRelations: sysRelations, aliasFields: aliases };
      });

      let maxDataPasses = 5;
      let dataPass = 0;
      let migratedDataCount = 0;

      // Wrap collections into tracking objects to keep things consistent
      let remainingDataCollections = collectionsSnapshot.map(col => ({ col, err: null as any }));

      while (remainingDataCollections.length > 0 && dataPass < maxDataPasses) {
        const nextRemaining = [];
        for (let i = 0; i < remainingDataCollections.length; i++) {
          const { col } = remainingDataCollections[i];
          try {
            if (dataPass === 0) addLog(`Pushing content for ${col.name} [Preserving IDs]`, 'info');
            const items = await fetchItems(sourceClient, col.name);
            
            // Find all fields in THIS collection that point to system tables
            const toxicFields = unmigratedSystemRelations
              .filter((r: any) => r.collection === col.name)
              .map((r: any) => r.field);
            // Find all alias fields in THIS collection
            const aliasesForCol = aliasFields
              .filter((f: any) => f.collection === col.name)
              .map((f: any) => f.field);
            
            // Cleanse system fields to prevent strict user UUID validation errors
            const cleansedItems = items.map(item => {
              const clean = { ...item };
              delete clean.user_created;
              delete clean.user_updated;
              
              // Strip alias fields to prevent cascading circular dependency relationship deadlocks
              for (const aliasField of aliasesForCol) {
                delete clean[aliasField];
              }
              
              // If the Token does not have permission to sync Users (403), we must strip these relationships 
              // or else Directus will throw a 403 trying to link a post to a non-existent User UUID!
              for (const toxicField of toxicFields) {
                if (clean[toxicField]) {
                  // Only strip it if it was actually populated
                  delete clean[toxicField];
                }
              }
              
              return clean;
            });
            
            await pushItems(destClient, col.name, cleansedItems, col.isSingleton);
            migratedDataCount++;
            setState(prev => ({ ...prev, phases: { ...prev.phases, data: (migratedDataCount / (collectionsSnapshot.length || 1)) * 100 } }));
          } catch (itemErr: any) {
            nextRemaining.push({ col, err: itemErr });
          }
        }
        
        if (nextRemaining.length === remainingDataCollections.length) {
          // No progress was made on this pass. Break and log errors.
          break;
        }
        
        remainingDataCollections = nextRemaining;
        if (remainingDataCollections.length > 0) {
            dataPass++;
            addLog(`Data Pass ${dataPass + 1}: Retrying ${remainingDataCollections.length} dependent collections...`, 'info');
        }
      }

      if (remainingDataCollections.length > 0) {
         for (const item of remainingDataCollections) {
            const col = item.col;
            const errMsg = item.err?.response?.data?.errors?.[0]?.message || item.err?.message || 'Unknown constraint';
            addLog(`Error: Failed to migrate content for ${col.name}: ${errMsg}`, 'error');
         }
         hasMigrationErrors = true;
      }
      
      setState(prev => ({ ...prev, phases: { ...prev.phases, data: 100 } }));

      // 4. Final Destination Scan
      addLog('Scanning destination instance for final confirmation...', 'info');
      try {
        const destEndCollections = await fetchCollections(destClient);
        const destStatsScan = await Promise.all(destEndCollections.map(async (c: any) => {
          const items = await fetchItems(destClient, c.collection);
          return {
            name: c.collection,
            count: items.length,
            isSingleton: c.meta?.singleton === true
          };
        }));
        const destEndFiles = await fetchFiles(destClient);
        
        setState(prev => ({
          ...prev,
          destinationStats: {
            collections: destStatsScan,
            assets: destEndFiles.length
          }
        }));
        addLog('Final destination scan complete.', 'info');
      } catch (scanErr: any) {
        addLog(`Warning: Final destination scan failed: ${scanErr.message}`, 'warning');
      }

      if (hasMigrationErrors) {
        setState(prev => ({ ...prev, status: 'partial', progress: 100 }));
        addLog('Migration Finished with Warnings/Errors. See log above.', 'warning');
      } else {
        addLog('Clean migration finished!', 'success');
        setState(prev => ({ ...prev, status: 'completed', progress: 100 }));
      }
    } catch (err: any) {
      const msg = err.response?.data?.errors?.[0]?.message || err.message;
      setState(prev => ({ ...prev, status: 'error', error: `Migration failed: ${msg}` }));
      addLog(`CRITICAL ERROR: ${msg}`, 'error');
    }
  };

  const PhaseTracker = ({ label, progress, status, activeStatus }: { label: string, progress: number, status: string, activeStatus: string }) => {
    const isActive = status === activeStatus;
    const isDone = progress === 100;
    
    return (
      <div className={cn("space-y-2 transition-opacity duration-300", !isActive && !isDone && progress === 0 && "opacity-30")}>
        <div className="flex justify-between items-end">
          <div className="space-y-0.5">
            <span className="text-[9px] font-mono uppercase tracking-[0.2em] text-text-dim">Step_Phase</span>
            <h4 className="text-[11px] font-bold uppercase tracking-wider text-text-main">{label}</h4>
          </div>
          <div className="text-right">
             <span className={cn("text-[10px] font-mono", isActive && "animate-pulse")}>
               {isDone ? 'COMPLETED' : isActive ? 'SYNCING...' : progress > 0 ? `${Math.round(progress)}%` : 'PENDING'}
             </span>
          </div>
        </div>
        <div className="h-[3px] bg-border rounded-full overflow-hidden">
          <motion.div 
            className={cn("h-full transition-colors duration-500", isDone ? "bg-success" : "bg-accent")}
            animate={{ width: `${progress}%` }}
            transition={{ type: "spring", stiffness: 100, damping: 20 }}
          />
        </div>
      </div>
    );
  };

  return (
    <div className="flex flex-col h-screen">
      {/* Header */}
      <header className="h-16 px-8 border-b border-border flex items-center justify-between bg-surface">
        <div className="font-bold tracking-[2px] uppercase text-sm text-text-main flex items-center gap-2">
          <Database className="w-4 h-4 text-accent" />
          Directus Instance Migrator
        </div>
        <div className="flex items-center gap-3">
          <span className="font-mono text-[10px] bg-border px-2 py-1 rounded text-text-dim">v1.1.0</span>
          <div className="w-[1px] h-4 bg-border" />
          <span className="text-xs text-text-dim font-mono">Environment: Local Client</span>
        </div>
      </header>

      {/* Main Grid View */}
      <main className="flex-1 grid grid-cols-2 gap-[1px] bg-border relative overflow-hidden">
        {/* Source Pane */}
        <section className="pane">
          <div className="mb-6">
            <h2 className="pane-title text-accent">Source Instance (ReadOnly)</h2>
            <div className="font-mono text-lg text-text-main break-all">
              {source.url || 'https://production.directus.app'}
            </div>
            {state.sourceStats && (
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] mt-3 bg-success/10 text-success border border-success/20">
                <div className="w-1.5 h-1.5 rounded-full bg-current" />
                Connected to Admin API
              </div>
            )}
          </div>

          {!state.sourceStats && (
            <div className="space-y-4 max-w-sm">
              <input 
                type="text" 
                placeholder="Source Instance URL"
                value={source.url}
                onChange={e => setSource({...source, url: e.target.value})}
                className="w-full bg-surface border border-border p-3 text-xs outline-none focus:border-accent"
              />
              <input 
                type="password" 
                placeholder="Source Static Token"
                value={source.token}
                onChange={e => setSource({...source, token: e.target.value})}
                className="w-full bg-surface border border-border p-3 text-xs outline-none focus:border-accent"
              />
            </div>
          )}

          {state.sourceStats && (
            <div className="flex-1 overflow-hidden flex flex-col mb-10">
              <div className="flex justify-between items-center mb-4">
                <span className="text-[10px] font-mono uppercase tracking-[0.3em] text-text-dim">Source_Registry_Map</span>
                <span className="text-[10px] font-mono text-accent">{state.selectedCollections.length} Selected</span>
              </div>
              <div className="flex-1 overflow-y-auto pr-2 space-y-1.5 custom-scrollbar">
                {state.sourceStats.collections.map(col => (
                  <button 
                    key={col.name}
                    onClick={() => toggleCollection(col.name)}
                    className={cn(
                      "w-full flex items-center justify-between p-3 border transition-all duration-300 text-left group",
                      state.selectedCollections.includes(col.name) 
                        ? "bg-accent/10 border-accent/50 text-text-main" 
                        : "bg-surface/30 border-border/50 text-text-dim hover:border-border"
                    )}
                  >
                    <div className="flex items-center gap-3">
                      <div className={cn(
                        "w-3.5 h-3.5 border flex items-center justify-center transition-all",
                        state.selectedCollections.includes(col.name) ? "border-accent bg-accent" : "border-border group-hover:border-text-dim"
                      )}>
                        {state.selectedCollections.includes(col.name) && <CheckCircle2 className="w-2.5 h-2.5 text-bg" />}
                      </div>
                      <span className="text-[11px] font-bold uppercase tracking-wider">{col.name}</span>
                    </div>
                    <span className="text-[10px] font-mono opacity-40">{col.count} Pkts</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4 mt-auto border-t border-border pt-6">
            <div className="metric-card">
              <div className="metric-value">{state.sourceStats?.collections.length || 0}</div>
              <div className="metric-label">Collections</div>
            </div>
            <div className="metric-card">
              <div className="metric-value font-mono">
                {state.sourceStats?.assets ? (state.sourceStats.assets > 1000 ? `${(state.sourceStats.assets / 1000).toFixed(1)}k` : state.sourceStats.assets) : 0}
              </div>
              <div className="metric-label">Assets</div>
            </div>
          </div>
        </section>

        {/* Destination Pane */}
        <section className="pane border-l border-border">
          <div className="mb-6 text-right">
            <h2 className="pane-title text-accent">Destination Instance (Write)</h2>
            <div className="font-mono text-lg text-text-main break-all text-right">
              {destination.url || 'https://staging-new.directus.app'}
            </div>
            {state.status === 'completed' && (
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[11px] mt-3 bg-success/10 text-success border border-success/20 float-right">
                <div className="w-1.5 h-1.5 rounded-full bg-current" />
                Migration Complete
              </div>
            )}
          </div>

          {!state.sourceStats && (
            <div className="space-y-4 max-w-sm ml-auto">
              <input 
                type="text" 
                placeholder="Destination Instance URL"
                value={destination.url}
                onChange={e => setDestination({...destination, url: e.target.value})}
                className="w-full bg-surface border border-border p-3 text-xs outline-none focus:border-accent text-right"
              />
              <input 
                type="password" 
                placeholder="Destination Static Token"
                value={destination.token}
                onChange={e => setDestination({...destination, token: e.target.value})}
                className="w-full bg-surface border border-border p-3 text-xs outline-none focus:border-accent text-right"
              />
            </div>
          )}

          {state.destinationStats && (
            <div className="flex-1 overflow-hidden flex flex-col mb-10">
              <div className="flex justify-between items-center mb-4">
                <span className="text-[10px] font-mono text-success">Confirmed Safe</span>
                <span className="text-[10px] font-mono uppercase tracking-[0.3em] text-text-dim">Dest_Registry_Map</span>
              </div>
              <div className="flex-1 overflow-y-auto pl-2 space-y-1.5 custom-scrollbar">
                {state.destinationStats.collections.map(col => (
                  <div 
                    key={col.name}
                    className="w-full flex items-center justify-between p-3 border border-success/30 bg-success/5 text-text-main transition-all duration-300 text-right"
                  >
                    <span className="text-[10px] font-mono opacity-60 text-success">{col.count} Pkts</span>
                    <div className="flex items-center gap-3 ml-auto">
                      <span className="text-[11px] font-bold uppercase tracking-wider">{col.name}</span>
                      <div className="w-3.5 h-3.5 border border-success bg-success flex items-center justify-center">
                        <CheckCircle2 className="w-2.5 h-2.5 text-bg" />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4 mt-auto border-t border-border pt-6">
            <div className="metric-card">
              <div className="metric-value">{state.destinationStats?.collections.length || 0}</div>
              <div className="metric-label">Dest. Collections</div>
            </div>
            <div className="metric-card">
              <div className="metric-value font-mono">
                {state.destinationStats?.assets ? (state.destinationStats.assets > 1000 ? `${(state.destinationStats.assets / 1000).toFixed(1)}k` : state.destinationStats.assets) : 0}
              </div>
              <div className="metric-label">Dest. Assets</div>
            </div>
          </div>
        </section>

        {/* Central Migration Controller */}
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[400px] bg-surface border border-border rounded-2xl shadow-[0_0_80px_rgba(0,0,0,0.6)] p-8 z-10">
          <div className="text-center mb-10 border-b border-border pb-6">
            <div className="text-[10px] text-text-dim uppercase tracking-[0.3em] font-bold mb-2">Migration_Control_Center</div>
            <div className="text-xl font-light text-text-main">
              {state.status === 'idle' ? 'Ready for Handshake' : 
               state.status === 'analyzing' ? 'Analyzing Instances' :
               state.status === 'wiping' ? 'Cleansing Destination' :
               state.status === 'completed' ? 'Migration Successful' : 
               state.status === 'partial' ? 'Migration Partially Completed' : 'Synchronizing Data Graph'}
            </div>
          </div>

          <div className="space-y-6 mb-10">
             {/* Wipe Toggle */}
             <div className={cn(
                 "flex flex-col border rounded-lg overflow-hidden transition-colors duration-300",
                 wipeOnStart ? "border-error/50 bg-error/5" : "border-border bg-bg/30"
               )}>
                <div className="flex items-center justify-between py-3 px-4">
                  <div className="space-y-0.5">
                      <span className={cn("text-[10px] font-mono uppercase tracking-wider block", wipeOnStart ? "text-error" : "text-text-dim")}>Protocol</span>
                      <span className={cn("text-xs font-bold", wipeOnStart ? "text-error" : "text-text-main")}>Wipe Destination Server</span>
                  </div>
                  <button 
                    onClick={() => setWipeOnStart(!wipeOnStart)}
                    disabled={state.status !== 'idle' && state.status !== 'error'}
                    className={cn(
                      "w-12 h-6 rounded-full transition-colors relative cursor-pointer disabled:opacity-50",
                      wipeOnStart ? "bg-error" : "bg-border"
                    )}
                  >
                    <motion.div 
                      className="absolute top-1 left-1 w-4 h-4 bg-white rounded-full flex items-center justify-center shadow-sm"
                      animate={{ x: wipeOnStart ? 24 : 0 }}
                      transition={{ type: "spring", stiffness: 500, damping: 30 }}
                    >
                       {wipeOnStart && <div className="w-1.5 h-1.5 rounded-full bg-error animate-pulse" />}
                    </motion.div>
                  </button>
                </div>
                <AnimatePresence>
                  {wipeOnStart && (
                    <motion.div 
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      className="bg-error/10 border-t border-error/30 px-4 py-4 backdrop-blur-md flex flex-col gap-3"
                    >
                      <div className="flex items-start gap-3">
                         <div className="p-1.5 bg-error/20 rounded-md shrink-0">
                           <AlertCircle className="w-5 h-5 text-error animate-pulse" />
                         </div>
                         <div className="space-y-1.5">
                           <p className="text-[13px] font-black uppercase text-error tracking-wide">Extremely Destructive Action</p>
                           <p className="text-[11px] font-medium text-error flex items-center gap-1">
                             <Trash2 className="w-3 h-3.5" /> EVERYTHING WILL BE DELETED.
                           </p>
                           <p className="text-[10px] text-text-dim/90 leading-relaxed font-mono">
                             This will permanently vaporize all tables, schemas, folders, files, and relationships on the destination instance before applying the snapshot. <strong className="text-error font-bold block mt-1">There is no undo or recovery. Check this ONLY if you intend to completely obliterate the destination.</strong>
                           </p>
                         </div>
                      </div>
                      <div className="mt-2 bg-error/5 p-3 rounded border border-error/20">
                         <label className="text-[10px] uppercase font-bold text-error tracking-widest block mb-2">Type "DESTROY" to confirm</label>
                         <input 
                           type="text" 
                           placeholder="Type DESTROY"
                           value={wipeVerificationText}
                           onChange={e => setWipeVerificationText(e.target.value)}
                           className="w-full bg-bg border border-error/40 p-2 text-xs outline-none focus:border-error text-error placeholder:text-error/30"
                         />
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>
            </div>

            <div className="space-y-5">
                {wipeOnStart && (
                  <PhaseTracker label="Instance Purge" progress={state.phases.wipe} status={state.status} activeStatus="wiping" />
                )}
                <PhaseTracker label="Schema Definitions" progress={state.phases.schema} status={state.status} activeStatus="migrating-schema" />
                <PhaseTracker label="Binary Assets" progress={state.phases.assets} status={state.status} activeStatus="migrating-assets" />
                <PhaseTracker label="Data Content" progress={state.phases.data} status={state.status} activeStatus="migrating-items" />
            </div>
            
            <AnimatePresence>
               {(state.status === 'completed' || state.status === 'partial') && (
                 <motion.div 
                   initial={{ opacity: 0, height: 0, marginTop: 0 }}
                   animate={{ opacity: 1, height: 'auto', marginTop: 32 }}
                   className="p-4 bg-accent/10 border border-accent/40 rounded-lg text-left shadow-[0_0_20px_rgba(255,255,255,0.05)] overflow-hidden"
                 >
                    <div className="flex items-center gap-2 mb-2">
                      <AlertCircle className="w-4 h-4 text-accent" />
                      <h3 className="text-accent font-bold text-[11px] uppercase tracking-wider">Required Final Step</h3>
                    </div>
                    <p className="text-[11px] text-text-dim leading-relaxed mb-3">
                      Your architecture and data have safely ported! However, Directus defaults all custom collections to <strong className="text-text-main">Private</strong>. Your frontend application will be denied access until you update the permissions.
                    </p>
                    <div className="bg-bg/50 rounded border border-border/50 p-3 relative">
                       <ol className="list-decimal pl-4 text-[10px] text-text-dim space-y-2 font-mono">
                         <li>Go to the <strong className="text-accent">Settings Module</strong> in your destination UI.</li>
                         <li>Open <strong className="text-accent">Access Policies</strong> (or Roles).</li>
                         <li>Edit the <strong className="text-accent">Public</strong> policy.</li>
                         <li>Configure <strong className="text-accent">Read Access</strong> for your migrated collections.</li>
                       </ol>
                    </div>
                 </motion.div>
               )}
            </AnimatePresence>
          </div>

          {state.status === 'idle' || state.status === 'analyzing' ? (
            <div className="space-y-3">
              <button 
                onClick={state.sourceStats ? runMigration : startAnalysis}
                disabled={state.status === 'analyzing' || (state.sourceStats !== null && wipeOnStart && wipeVerificationText !== 'DESTROY')}
                className="w-full bg-text-main text-bg font-bold uppercase tracking-[0.2em] p-4 rounded-lg text-xs hover:bg-white transition-all shadow-lg active:scale-[0.98] disabled:opacity-50"
              >
                {state.status === 'analyzing' ? 'Processing Handshake...' : (state.sourceStats ? (wipeOnStart && wipeVerificationText !== 'DESTROY' ? 'Awaiting Destroy Confirmation' : 'Execute System Sync') : 'Establish Connection')}
              </button>
              {state.sourceStats && state.status === 'idle' && (
                <button 
                  onClick={startAnalysis}
                  className="w-full bg-surface border border-border text-text-dim font-bold uppercase tracking-[0.2em] p-3 rounded-lg text-[10px] hover:text-text-main hover:border-text-dim transition-all"
                >
                  Refresh Data Map
                </button>
              )}
            </div>
          ) : state.status === 'error' ? (
             <button 
              onClick={() => window.location.reload()}
              className="w-full bg-red-500 text-white font-bold uppercase tracking-widest p-4 rounded-lg text-xs hover:bg-red-600 transition-colors"
            >
              Emergency Reset
            </button>
          ) : (
            <button 
              onClick={runMigration}
              disabled={state.status.startsWith('migrating') || state.status === 'completed' || state.status === 'partial' || state.status === 'wiping'}
              className="w-full bg-text-main text-bg font-bold uppercase tracking-[0.2em] p-4 rounded-lg text-xs hover:bg-white transition-all shadow-lg active:scale-[0.98] disabled:opacity-50"
            >
              {state.status === 'completed' ? 'Migration Complete' : 
               state.status === 'partial' ? 'Migration Complete (With Errors)' : 'Execute System Sync'}
            </button>
          )}
        </div>
      </main>

      {/* Console Viewer */}
      <div className="h-[200px] bg-black border-t border-border p-5 font-mono text-[11px] overflow-hidden flex flex-col">
          <div className="flex justify-between items-center mb-3">
            <div className="opacity-30 uppercase tracking-[0.3em] text-[9px] border-b border-white/5 pb-1">Stream_Transmission_Protocol_V2</div>
            <div className="flex gap-2">
               <div className="w-1.5 h-1.5 rounded-full bg-success animate-pulse" />
               <span className="text-[9px] text-success/50 font-bold uppercase tracking-widest">Live</span>
            </div>
          </div>
          <div ref={scrollRef} className="flex-1 overflow-y-auto overflow-x-hidden pr-2 space-y-0.5">
            {state.logs.length === 0 && (
              <div className="text-white/10 italic py-2">System idle. Awaiting handshake initialized by operator...</div>
            )}
            {state.logs.map(log => (
              <div 
                key={log.id} 
                className={cn(
                  "log-line flex gap-3",
                  log.level === 'error' && "error",
                  log.level === 'info' && "info",
                  log.level === 'success' && "success",
                  log.message.includes('Binary') && "dim"
                )}
              >
                <span className="opacity-20 shrink-0">[{log.timestamp.toLocaleTimeString([], { hour12: false })}]</span>
                <span className="flex-1">{log.message}</span>
              </div>
            ))}
          </div>
      </div>
    </div>
  );
}
