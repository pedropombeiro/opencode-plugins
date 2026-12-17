// The desktop view model: the pure pricing helpers plus the provider catalog
// flattening, so setup.js only wires them to the host. The catalog arrives
// from GET /config/providers, the same shape the server SDK returns.
import type { ModelLike } from './pricing.ts';

export {
  FALLBACK_RATES,
  findModel,
  formatCostToast,
  formatDuoCreditsToast,
  lookupDuoRate,
} from './pricing.ts';

interface ProviderModel {
  readonly id?: string;
  readonly name?: string;
  readonly cost?: {
    readonly input?: number | null;
    readonly output?: number | null;
    readonly cache?: {
      readonly read?: number | null;
      readonly write?: number | null;
    } | null;
  } | null;
}

interface ProviderEntry {
  readonly id: string;
  readonly models?: Readonly<Record<string, ProviderModel>>;
}

export interface ProvidersResponse {
  readonly providers?: readonly ProviderEntry[];
}

// Flattens the provider catalog into the ModelLike list pricing.ts expects.
export function flattenProviders(response: ProvidersResponse | undefined): ModelLike[] {
  const models: ModelLike[] = [];

  for (const provider of response?.providers ?? []) {
    for (const [key, model] of Object.entries(provider.models ?? {})) {
      models.push({
        providerID: provider.id,
        modelID: model.id ?? key,
        id: model.id,
        name: model.name,
        cost: model.cost ? [model.cost] : undefined,
      });
    }
  }

  return models;
}
