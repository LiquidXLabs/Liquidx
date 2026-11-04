import devnet from '@deployments/devnet.json';
import testnet from '@deployments/testnet.json';

export const stellar = testnet.stellar;
export const solana = devnet.solana;

export const HORIZON_URL = 'https://horizon-testnet.stellar.org';
/** Orchestrator base URL. The dev server proxies `/api`; hosted builds set VITE_ORCHESTRATOR_URL. */
export const ORCHESTRATOR_API: string = (import.meta.env.VITE_ORCHESTRATOR_URL ?? '/api').replace(/\/+$/, '');
