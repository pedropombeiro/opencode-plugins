// The desktop view model: the pure pricing helpers plus the model catalog
// flattening, so setup.js only wires them to the host. The catalog arrives
// from GET /api/model, whose `data` entries carry providerID, modelID, name,
// and the per-million-token `cost` array pricing.ts expects.
import type { ModelLike } from './pricing.ts';

export {
  FALLBACK_RATES,
  findModel,
  formatCostToast,
  formatDuoCreditsToast,
  lookupDuoRate,
} from './pricing.ts';

interface CatalogModel {
  readonly providerID?: string;
  readonly id?: string;
  readonly modelID?: string;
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

interface CatalogResponse {
  readonly data?: readonly CatalogModel[];
}

// Flattens the model catalog into the ModelLike list pricing.ts expects.
export function flattenModels(response: CatalogResponse | undefined): ModelLike[] {
  const models: ModelLike[] = [];

  for (const model of response?.data ?? []) {
    if (!model.providerID) continue;

    models.push({
      providerID: model.providerID,
      modelID: model.modelID ?? model.id,
      id: model.id,
      name: model.name,
      cost: model.cost ? [model.cost] : undefined,
    });
  }

  return models;
}
