import {
  HARNESS_MODELS,
  type HarnessModel,
  loginOf,
  piRunsOn,
  type TeammateHarness,
} from '@brigade/contracts'

// The full catalog still identifies older saved models. Offer only routes Pi may run now.
export const pickableModels = (
  harness: TeammateHarness,
  features: readonly string[] | undefined,
): readonly HarnessModel[] =>
  harness === 'pi'
    ? HARNESS_MODELS.pi.filter((m) => piRunsOn(features, loginOf('pi', m.id)))
    : HARNESS_MODELS[harness]
