export * from './config';
export * from './types';
export { createBackendProvider } from './BackendFactory';
export { LocalDemoBackendProvider } from './localDemo/LocalDemoBackendProvider';
export { SupabaseBackendProvider } from './supabase/SupabaseBackendProvider';
export { createFoodBridgeSupabaseClient } from './supabase/supabaseClient';
