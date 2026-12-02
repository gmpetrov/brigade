// The models of the person's OpenAI-compatible endpoints (Account.endpoint): Pi runs them, as
// `endpoint/<account>/<model>`, beside HARNESS_MODELS.pi. Each endpoint lists its own, at its
// sign-in, so they come from the accounts rather than the contracts' list.
import {
  endpointModel,
  HARNESS_MODELS,
  type HarnessModel,
  type TeammateHarness,
} from '@brigade/contracts'
import { useApi, type Account } from '@/lib/api'

/** An endpoint's models, as picker entries: the endpoint's own id, and which endpoint it is. */
export function endpointModels(accounts: Account[] | undefined): HarnessModel[] {
  return (accounts ?? [])
    .filter((a) => a.provider === 'endpoint' && a.endpoint && a.status !== 'signing_in')
    .flatMap((a) =>
      a.endpoint!.models.map((model) => ({
        id: endpointModel(a.id, model),
        label: model,
        description: `On ${a.label}`,
      })),
    )
}

/** The person's endpoints' models (the accounts they may use). */
export function useEndpointModels(): HarnessModel[] {
  const accounts = useApi<Account[]>('/accounts')
  return endpointModels(accounts.data)
}

/** A harness's models to pick from: Pi's with the endpoints' after them. */
export const pickableModels = (
  harness: TeammateHarness,
  endpoints: readonly HarnessModel[],
): readonly HarnessModel[] =>
  harness === 'pi' ? [...HARNESS_MODELS.pi, ...endpoints] : HARNESS_MODELS[harness]
